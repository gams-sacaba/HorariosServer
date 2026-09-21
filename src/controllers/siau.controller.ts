import {NextFunction, Request, Response} from "express";
import {createSiauSession, deleteSiauSessionsBySid, findOrCreateSiauUser} from "../auth/siau-session";
import {beginOAuth, consumeOAuth, exchangeCode, InvalidAccessToken, InvalidLogoutToken, isInvalidGrant, isSiauUnavailable, siauConfig, verifyAccessToken, verifyLogoutToken} from "../auth/siau";
import {setSessionCookie} from "../auth/session";

export const siauLogin = async (_req: Request, res: Response, next: NextFunction) => {
    try {
        return res.redirect(await beginOAuth(res));
    } catch (error) {
        next(error);
    }
};

export const siauCallback = async (req: Request, res: Response, next: NextFunction) => {
    try {
        const state = typeof req.query.state === "string" ? req.query.state : null;
        const verifier = await consumeOAuth(req, res, state);
        if (!verifier) return res.status(400).json({mensaje: "Transacción OAuth no válida"});

        if (req.query.error === "access_denied") {
            const destination = new URL(siauConfig().uiUrl);
            destination.searchParams.set("siau", "access_denied");
            return res.redirect(destination.toString());
        }
        if (req.query.error) return res.status(400).json({mensaje: "Autorización SIAU rechazada"});
        const code = typeof req.query.code === "string" ? req.query.code : null;
        if (!code) return res.status(400).json({mensaje: "Código OAuth no válido"});

        const tokens = await exchangeCode(code, verifier);
        const claims = await verifyAccessToken(tokens.accessToken);
        const user = await findOrCreateSiauUser(claims);
        const session = await createSiauSession(user, claims, tokens);
        setSessionCookie(res, session.id, session.expiresAt);
        return res.redirect(siauConfig().uiUrl);
    } catch (error) {
        if (isInvalidGrant(error) || error instanceof InvalidAccessToken) {
            return res.status(401).json({mensaje: "Credenciales SIAU no válidas"});
        }
        if (isSiauUnavailable(error)) {
            return res.status(503).json({mensaje: "SIAU temporalmente no disponible"});
        }
        next(error);
    }
};

export const siauBackchannelLogout = async (req: Request, res: Response, next: NextFunction) => {
    res.setHeader("Cache-Control", "no-store");
    try {
        const logoutToken = req.body?.logout_token;
        if (typeof logoutToken !== "string" || !logoutToken) {
            return res.status(400).json({mensaje: "logout_token es obligatorio"});
        }
        const sid = await verifyLogoutToken(logoutToken);
        await deleteSiauSessionsBySid(sid);
        return res.sendStatus(204);
    } catch (error) {
        if (error instanceof InvalidLogoutToken) {
            return res.status(401).json({mensaje: "logout_token no válido"});
        }
        if (isSiauUnavailable(error)) {
            return res.status(503).json({mensaje: "SIAU temporalmente no disponible"});
        }
        next(error);
    }
};
