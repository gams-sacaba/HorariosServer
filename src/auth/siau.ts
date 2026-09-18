import axios from "axios";
import {createHash, randomBytes} from "crypto";
import {Request, Response} from "express";
import jwt, {JwtPayload} from "jsonwebtoken";
import jwksClient from "jwks-rsa";
import {LessThan} from "typeorm";
import {AppDataSource} from "../data-source";
import {OAuthTransaction} from "../entity/OAuthTransaction";
import {readCookie} from "./session";

const OAUTH_COOKIE = "horarios_oauth";
const TRANSACTION_MS = 5 * 60 * 1000;
const oauthCookieOptions = {
    httpOnly: true,
    sameSite: "lax" as const,
    secure: process.env.NODE_ENV === "production",
    path: "/",
};

function required(name: string): string {
    const value = process.env[name]?.trim();
    if (!value) throw new Error(`Falta la variable ${name}`);
    return value;
}

export function siauConfig() {
    const publicUrl = required("IDENTITY_HUB_PUBLIC_URL");
    const internalUrl = process.env.IDENTITY_HUB_INTERNAL_URL?.trim() || publicUrl;
    const clientId = required("OAUTH_CLIENT_ID");
    const clientSecret = required("OAUTH_CLIENT_SECRET");
    const horariosUrl = required("HORARIOS_PUBLIC_URL").replace(/\/+$/, "");
    const uiUrl = required("HORARIOS_UI_URL");
    for (const value of [publicUrl, internalUrl, horariosUrl, uiUrl]) {
        const url = new URL(value);
        if (!['http:', 'https:'].includes(url.protocol)) throw new Error("URL OAuth no válida");
    }
    return {
        publicUrl, internalUrl, clientId, clientSecret, uiUrl,
        callbackUrl: `${horariosUrl}/api/auth/siau/callback`,
    };
}

export async function beginOAuth(res: Response): Promise<string> {
    const config = siauConfig();
    const now = new Date();
    const verifier = randomBytes(32).toString("base64url");
    const transaction = AppDataSource.getRepository(OAuthTransaction).create({
        id: randomBytes(32).toString("hex"),
        state: randomBytes(32).toString("hex"),
        codeVerifier: verifier,
        createdAt: now,
        expiresAt: new Date(now.getTime() + TRANSACTION_MS),
    });
    const repo = AppDataSource.getRepository(OAuthTransaction);
    await repo.delete({expiresAt: LessThan(now)});
    await repo.save(transaction);
    res.cookie(OAUTH_COOKIE, transaction.id, {...oauthCookieOptions, maxAge: TRANSACTION_MS});

    const authorize = new URL(`${config.publicUrl.replace(/\/+$/, "")}/oauth/authorize`);
    authorize.searchParams.set("response_type", "code");
    authorize.searchParams.set("client_id", config.clientId);
    authorize.searchParams.set("redirect_uri", config.callbackUrl);
    authorize.searchParams.set("state", transaction.state);
    authorize.searchParams.set("code_challenge", createHash("sha256").update(verifier).digest("base64url"));
    authorize.searchParams.set("code_challenge_method", "S256");
    return authorize.toString();
}

export async function consumeOAuth(req: Request, res: Response, state: string | null): Promise<string | null> {
    const id = readCookie(req, OAUTH_COOKIE);
    res.clearCookie(OAUTH_COOKIE, oauthCookieOptions);
    if (!id || !/^[a-f0-9]{64}$/.test(id)) return null;
    return AppDataSource.transaction(async manager => {
        const repo = manager.getRepository(OAuthTransaction);
        const transaction = await repo.createQueryBuilder("oauth")
            .setLock("pessimistic_write")
            .where("oauth.id = :id", {id})
            .getOne();
        if (!transaction) return null;
        await repo.delete(id);
        if (!state || state !== transaction.state || transaction.expiresAt.getTime() <= Date.now()) return null;
        return transaction.codeVerifier;
    });
}

export interface SiauClaims {
    externalKey: string;
    name: string;
    sid: string;
    exp: number;
}

export class InvalidAccessToken extends Error {}

let cachedJwksUrl: string | null = null;
let cachedJwks: ReturnType<typeof jwksClient> | null = null;

export async function verifyAccessToken(token: string): Promise<SiauClaims> {
    const config = siauConfig();
    const decoded = jwt.decode(token, {complete: true});
    if (!decoded || typeof decoded === "string" || decoded.header.alg !== "RS256" ||
        typeof decoded.header.kid !== "string" || !decoded.header.kid) {
        throw new InvalidAccessToken("Cabecera JWT no válida");
    }
    const jwksUrl = `${config.internalUrl.replace(/\/+$/, "")}/.well-known/jwks.json`;
    if (!cachedJwks || cachedJwksUrl !== jwksUrl) {
        cachedJwks = jwksClient({jwksUri: jwksUrl, cache: true, cacheMaxAge: 600000, cacheMaxEntries: 5, timeout: 5000});
        cachedJwksUrl = jwksUrl;
    }
    const key = await cachedJwks.getSigningKey(decoded.header.kid);
    let payload: string | JwtPayload;
    try {
        payload = jwt.verify(token, key.getPublicKey(), {
            algorithms: ["RS256"],
            issuer: config.publicUrl,
            audience: config.clientId,
        });
    } catch {
        throw new InvalidAccessToken("Firma o claims JWT no válidos");
    }
    if (typeof payload === "string" ||
        payload.iss !== config.publicUrl ||
        !(payload.aud === config.clientId || Array.isArray(payload.aud) && payload.aud.includes(config.clientId)) ||
        typeof payload.exp !== "number" || payload.exp * 1000 <= Date.now() ||
        typeof payload.externalKey !== "string" || !payload.externalKey || payload.externalKey.length > 191 ||
        typeof payload.name !== "string" || !payload.name || payload.name.length > 255 ||
        typeof payload.sid !== "string" || !payload.sid || payload.sid.length > 255) {
        throw new InvalidAccessToken("Claims SIAU no válidos");
    }
    return {externalKey: payload.externalKey, name: payload.name, sid: payload.sid, exp: payload.exp};
}

export interface SiauTokens {
    accessToken: string;
    refreshToken: string;
    accessExpiresAt: Date;
    refreshExpiresAt: Date;
}

function formValue(value: string): string {
    return new URLSearchParams({value}).toString().slice("value=".length);
}

async function tokenRequest(fields: Record<string, string>): Promise<SiauTokens> {
    const config = siauConfig();
    const basic = Buffer.from(`${formValue(config.clientId)}:${formValue(config.clientSecret)}`).toString("base64");
    const response = await axios.post(`${config.internalUrl.replace(/\/+$/, "")}/oauth/token`, new URLSearchParams(fields).toString(), {
        headers: {"Content-Type": "application/x-www-form-urlencoded", Authorization: `Basic ${basic}`},
        timeout: 10000,
        maxRedirects: 0,
    });
    const body = response.data;
    if (!body || typeof body.access_token !== "string" || !body.access_token ||
        typeof body.refresh_token !== "string" || !body.refresh_token ||
        body.token_type !== "Bearer" ||
        typeof body.expires_in !== "number" || !Number.isFinite(body.expires_in) || body.expires_in <= 0 ||
        typeof body.refresh_token_expires_in !== "number" ||
        !Number.isFinite(body.refresh_token_expires_in) || body.refresh_token_expires_in <= 0) {
        throw new Error("Respuesta OAuth no válida");
    }
    const now = Date.now();
    return {
        accessToken: body.access_token,
        refreshToken: body.refresh_token,
        accessExpiresAt: new Date(now + body.expires_in * 1000),
        refreshExpiresAt: new Date(now + body.refresh_token_expires_in * 1000),
    };
}

export function isInvalidGrant(error: unknown): boolean {
    return axios.isAxiosError(error) && error.response?.data?.error === "invalid_grant";
}

export async function exchangeCode(code: string, verifier: string): Promise<SiauTokens> {
    return tokenRequest({grant_type: "authorization_code", code, redirect_uri: siauConfig().callbackUrl, code_verifier: verifier});
}

export async function refreshTokens(refreshToken: string): Promise<SiauTokens> {
    return tokenRequest({grant_type: "refresh_token", refresh_token: refreshToken});
}
