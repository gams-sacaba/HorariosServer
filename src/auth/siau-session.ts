import jwt from "jsonwebtoken";
import {AppDataSource} from "../data-source";
import {AuthSession} from "../entity/AuthSession";
import {UsuarioLogin} from "../entity/UsuarioLogin";
import {InvalidAccessToken, isInvalidGrant, isSiauUnavailable, refreshTokens, SiauClaims, SiauTokens, verifyAccessToken} from "./siau";
import {randomBytes} from "crypto";
import {EntityManager, QueryFailedError} from "typeorm";

const MAX_SIAU_SESSION_MS = 10 * 60 * 60 * 1000;
const REFRESH_AHEAD_MS = 60 * 1000;

export class SiauUnavailable extends Error {}

function isDuplicateEntry(error: unknown): boolean {
    return error instanceof QueryFailedError &&
        "code" in error.driverError && error.driverError.code === "ER_DUP_ENTRY";
}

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
        } catch (error) {
            if (!isDuplicateEntry(error)) throw error;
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
    const repo = AppDataSource.getRepository(AuthSession);
    const session = repo.create({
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
    return repo.save(session);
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
                let claims: SiauClaims;
                try {
                    claims = await verifyAccessToken(session.accessToken);
                } catch (error) {
                    if (error instanceof InvalidAccessToken) {
                        await repo.delete(id);
                        return {status: "invalid"};
                    }
                    if (isSiauUnavailable(error)) return {status: "unavailable"};
                    throw error;
                }
                if (!sameIdentity(session, claims)) {
                    await repo.delete(id);
                    return {status: "invalid"};
                }
                session.accessExpiresAt = new Date(claims.exp * 1000);
                await repo.save(session);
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
            if (!isSiauUnavailable(error)) throw error;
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
        let claims: SiauClaims;
        try {
            claims = await verifyAccessToken(tokens.accessToken);
        } catch (error) {
            if (error instanceof InvalidAccessToken) {
                await repo.delete(id);
                return {status: "invalid"};
            }
            if (isSiauUnavailable(error)) return {status: "unavailable"};
            throw error;
        }
        if (!sameIdentity(session, claims)) {
            await repo.delete(id);
            return {status: "invalid"};
        }
        session.accessExpiresAt = new Date(Math.min(tokens.accessExpiresAt.getTime(), claims.exp * 1000));
        await repo.save(session);
        return {status: "ok", session};
    });
    if (result.status === "unavailable") throw new SiauUnavailable("SIAU temporalmente no disponible");
    return result.status === "ok" ? result.session : null;
}

export async function deleteSiauSessionsBySid(sid: string): Promise<void> {
    await AppDataSource.getRepository(AuthSession).delete({authMethod: "SIAU", sid});
}
