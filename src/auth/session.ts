import {randomBytes} from "crypto";
import {Request, Response} from "express";
import {AppDataSource} from "../data-source";
import {AuthMethod, AuthSession} from "../entity/AuthSession";
import {UsuarioLogin} from "../entity/UsuarioLogin";

const COOKIE_NAME = "horarios_session";
const SESSION_DURATION_MS = 24 * 60 * 60 * 1000;
const cookieOptions = {
    httpOnly: true,
    sameSite: "lax" as const,
    secure: process.env.NODE_ENV === "production",
    path: "/",
};

function isSessionId(id: string | null): id is string {
    return typeof id === "string" && /^[a-f0-9]{64}$/.test(id);
}

export async function createSession(usuario: UsuarioLogin, authMethod: AuthMethod): Promise<AuthSession> {
    const now = new Date();
    const repo = AppDataSource.getRepository(AuthSession);
    const session = repo.create({
        id: randomBytes(32).toString("hex"),
        usuario,
        authMethod,
        createdAt: now,
        expiresAt: new Date(now.getTime() + SESSION_DURATION_MS),
    });
    return repo.save(session);
}

export async function getSession(id: string | null): Promise<AuthSession | null> {
    if (!isSessionId(id)) return null;
    const repo = AppDataSource.getRepository(AuthSession);
    const session = await repo.findOne({where: {id}, relations: {usuario: true}});
    if (!session) return null;
    if (session.expiresAt.getTime() <= Date.now()) {
        await repo.delete(id);
        return null;
    }
    return session;
}

export async function deleteSession(id: string | null): Promise<void> {
    if (isSessionId(id)) await AppDataSource.getRepository(AuthSession).delete(id);
}

export function readCookie(req: Request, name: string): string | null {
    const cookie = req.headers.cookie?.split(";").find(part => part.trim().startsWith(`${name}=`));
    return cookie?.trim().slice(name.length + 1) || null;
}

export function readSessionCookie(req: Request): string | null {
    return readCookie(req, COOKIE_NAME);
}

export function setSessionCookie(res: Response, id: string, expiresAt: Date): void {
    res.cookie(COOKIE_NAME, id, {...cookieOptions, maxAge: Math.max(0, expiresAt.getTime() - Date.now())});
}

export function clearSessionCookie(res: Response): void {
    res.clearCookie(COOKIE_NAME, cookieOptions);
}
