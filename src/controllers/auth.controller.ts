import {NextFunction, Request, Response} from "express";
import bcrypt from "bcrypt";
import {UsuarioLogin} from "../entity/UsuarioLogin";
import {IpUsuario} from "../entity/IpUsuario";
import {clearSessionCookie, createSession, deleteSession, getSession, readSessionCookie, setSessionCookie} from "../auth/session";
import {currentSiauSession, SiauUnavailable} from "../auth/siau-session";
import {isSiauRequestError, logoutSiauSession} from "../auth/siau";
import logger from "../logger/logger";

export const login = async (req: Request, res: Response, next: NextFunction) => {
    try {
        const {usuario, clave} = req.body;
        if (typeof usuario !== "string" || typeof clave !== "string") {
            return res.status(400).json({mensaje: "Usuario y contraseña requeridos"});
        }
        const usuarioBD = await UsuarioLogin.findOneBy({nombreUsuario: usuario});
        if (!usuarioBD) return res.status(401).json({mensaje: "Usuario no encontrado"});
        if (!usuarioBD.clave || !await bcrypt.compare(clave, usuarioBD.clave)) {
            return res.status(401).json({mensaje: "La contraseña es incorrecta"});
        }

        const ip = (req.ip || req.connection.remoteAddress || "").replace(/^::ffff:/, "");
        const yaExiste = await IpUsuario.findOneBy({ip, usuario: {id: usuarioBD.id}});
        if (!yaExiste) {
            const ipUsuario = new IpUsuario();
            ipUsuario.ip = ip;
            ipUsuario.usuario = usuarioBD;
            await ipUsuario.save();
        }

        const session = await createSession(usuarioBD, "LOCAL");
        setSessionCookie(res, session.id, session.expiresAt);
        return res.json({id: usuarioBD.id, nombre: usuarioBD.nombre, rol: usuarioBD.rol});
    } catch (err) {
        next(err);
    }
};

export const me = async (req: Request, res: Response, next: NextFunction) => {
    try {
        let session = await getSession(readSessionCookie(req));
        if (!session) return res.status(401).json({mensaje: "Sesión no válida"});
        if (session.authMethod === "SIAU") {
            session = await currentSiauSession(session.id);
            if (!session) return res.status(401).json({mensaje: "Sesión no válida"});
        }
        const {id, nombre, rol} = session.usuario;
        return res.json({id, nombre, rol, authMethod: session.authMethod});
    } catch (err) {
        if (err instanceof SiauUnavailable) return res.status(503).json({mensaje: err.message});
        next(err);
    }
};

export const logout = async (req: Request, res: Response, next: NextFunction) => {
    const sessionId = readSessionCookie(req);
    try {
        try {
            const session = await getSession(sessionId);
            if (session?.authMethod === "SIAU" && session.sid) {
                try {
                    await logoutSiauSession(session.sid);
                } catch (error) {
                    if (!isSiauRequestError(error)) throw error;
                    logger.warn(`No fue posible cerrar la sesión en SIAU: ${error instanceof Error ? error.message : error}`);
                }
            }
        } finally {
            try {
                await deleteSession(sessionId);
            } finally {
                clearSessionCookie(res);
            }
        }
        return res.sendStatus(204);
    } catch (err) {
        next(err);
    }
};
