import jwt from "jsonwebtoken";
import {AppDataSource} from "../data-source";
import {AuthSession} from "../entity/AuthSession";
import {UsuarioLogin} from "../entity/UsuarioLogin";
import {InvalidAccessToken, isInvalidGrant, refreshTokens, SiauClaims, SiauTokens, verifyAccessToken} from "./siau";
import {randomBytes} from "crypto";
import {EntityManager} from "typeorm";

const MAX_SIAU_SESSION_MS = 10 * 60 * 60 * 1000;
const REFRESH_AHEAD_MS = 60 * 1000;

export class SiauUnavailable extends Error {}

export async function findOrCreateSiauUser(claims: SiauClaims): Promise<UsuarioLogin> {
    const repo = AppDataSource.getRepository(UsuarioLogin);
    let user = await repo.findOneBy({externalKey: claims.externalKey});
    if (!user) {
        user = repo.create({
            nombre: claims.name,
            nombreUsuario: null,
            clave: null,
            externalKey: claims.externalKey,
            rol: "Administrador",
        });
        try {
            return await repo.save(user);
        } catch (error: any) {
            if (error?.code !== "ER_DUP_ENTRY" && error?.driverError?.code !== "ER_DUP_ENTRY") throw error;
            user = await repo.findOneBy({externalKey: claims.externalKey});
            if (!user) throw error;
        }
    }
    if (user.nombre !== claims.name) {
        user.nombre = claims.name;
        await repo.save(user);
    }
    return user;
}

export async function createSiauSession(user: UsuarioLogin, claims: SiauClaims, tokens: SiauTokens): Promise<AuthSession> {
    const now = new Date();
    const session = AppDataSource.getRepository(AuthSession).create({
        id: randomBytes(32).toString("hex"),
        usuario: user,
        authMethod: "SIAU",
        createdAt: now,
        expiresAt: new Date(Math.min(now.getTime() + MAX_SIAU_SESSION_MS, tokens.refreshExpiresAt.getTime())),
        accessToken: tokens.accessToken,
        refreshToken: tokens.refreshToken,
        sid: claims.sid,
        accessExpiresAt: new Date(Math.min(tokens.accessExpiresAt.getTime(), claims.exp * 1000)),
        refreshExpiresAt: tokens.refreshExpiresAt,
    });
    return AppDataSource.getRepository(AuthSession).save(session);
}

function sameIdentity(session: AuthSession, claims: SiauClaims): boolean {
    return session.usuario.externalKey === claims.externalKey && session.sid === claims.sid;
}

type RefreshResult = {status: "ok"; session: AuthSession} | {status: "invalid" | "unavailable"};

export async function currentSiauSession(id: string): Promise<AuthSession | null> {
    const result = await AppDataSource.transaction(async (manager: EntityManager): Promise<RefreshResult> => {
        const repo = manager.getRepository(AuthSession);
        const session = await repo.createQueryBuilder("session")
            .leftJoinAndSelect("session.usuario", "usuario")
            .setLock("pessimistic_write")
            .where("session.id = :id", {id})
            .getOne();
        if (!session || session.authMethod !== "SIAU") return {status: "invalid"};
        const now = Date.now();
        if (session.expiresAt.getTime() <= now || !session.refreshToken || !session.accessToken || !session.sid ||
            !session.usuario?.externalKey || !session.refreshExpiresAt || session.refreshExpiresAt.getTime() <= now) {
            await repo.delete(id);
            return {status: "invalid"};
        }

        if (!session.accessExpiresAt) {
            const unverified = jwt.decode(session.accessToken);
            const tokenExpired = typeof unverified !== "string" && unverified &&
                typeof unverified.exp === "number" && unverified.exp * 1000 <= now;
            if (!tokenExpired) {
                try {
                    const claims = await verifyAccessToken(session.accessToken);
                    if (!sameIdentity(session, claims)) throw new InvalidAccessToken("Sesión SIAU distinta");
                    session.accessExpiresAt = new Date(claims.exp * 1000);
                    await repo.save(session);
                } catch (error) {
                    if (error instanceof InvalidAccessToken) {
                        await repo.delete(id);
                        return {status: "invalid"};
                    }
                    return {status: "unavailable"};
                }
            }
        }

        if (session.accessExpiresAt && session.accessExpiresAt.getTime() > Date.now() + REFRESH_AHEAD_MS) {
            return {status: "ok", session};
        }

        let tokens: SiauTokens;
        try {
            tokens = await refreshTokens(session.refreshToken);
        } catch (error) {
            if (isInvalidGrant(error)) {
                await repo.delete(id);
                return {status: "invalid"};
            }
            if (session.accessExpiresAt && session.accessExpiresAt.getTime() > Date.now()) return {status: "ok", session};
            return {status: "unavailable"};
        }

        // Guardar el refresh rotatorio antes de consultar JWKS: el anterior ya no sirve.
        session.accessToken = tokens.accessToken;
        session.refreshToken = tokens.refreshToken;
        session.refreshExpiresAt = tokens.refreshExpiresAt;
        session.expiresAt = new Date(Math.min(session.expiresAt.getTime(), tokens.refreshExpiresAt.getTime()));
        session.accessExpiresAt = null;
        await repo.save(session);
        try {
            const claims = await verifyAccessToken(tokens.accessToken);
            if (!sameIdentity(session, claims)) throw new InvalidAccessToken("Sesión SIAU distinta");
            session.accessExpiresAt = new Date(Math.min(tokens.accessExpiresAt.getTime(), claims.exp * 1000));
            await repo.save(session);
            return {status: "ok", session};
        } catch (error) {
            if (error instanceof InvalidAccessToken) {
                await repo.delete(id);
                return {status: "invalid"};
            }
            return {status: "unavailable"};
        }
    });
    if (result.status === "unavailable") throw new SiauUnavailable("SIAU temporalmente no disponible");
    return result.status === "ok" ? result.session : null;
}
