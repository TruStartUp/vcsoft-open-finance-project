import { createHmac, randomBytes, timingSafeEqual } from "node:crypto";
import type { Request, Response } from "express";
import { AppError } from "../errors.js";

function sign(key: string, purpose: string, value: string): Buffer {
  return createHmac("sha256", key).update(`${purpose}\n${value}`).digest();
}

function verifySignature(keys: readonly string[], purpose: string, value: string, presented: string): boolean {
  const candidate = Buffer.from(presented, "base64url");
  return keys.some((key) => {
    const expected = sign(key, purpose, value);
    return candidate.length === expected.length && timingSafeEqual(candidate, expected);
  });
}

export function readCookie(req: Request, name: string): string | undefined {
  for (const part of (req.get("cookie") ?? "").split(";")) {
    const separator = part.indexOf("=");
    if (separator > 0 && part.slice(0, separator).trim() === name) return decodeURIComponent(part.slice(separator + 1).trim());
  }
  return undefined;
}

export class CsrfTokens {
  constructor(private readonly keys: readonly string[]) {}

  issue(binding: string): string {
    return sign(this.keys[0]!, "csrf", binding).toString("base64url");
  }

  assert(binding: string | undefined, presented: unknown): void {
    if (!binding || typeof presented !== "string" || presented.length === 0 || !verifySignature(this.keys, "csrf", binding, presented)) {
      throw new AppError("csrf_token_invalid", "The form is missing a valid anti-forgery token; reload the page and try again");
    }
  }
}

export interface ConsumerSession {
  subjectId: string;
  sessionId: string;
  expiresAt: number;
}

const SESSION_COOKIE = "of_consumer_session";
const LOGIN_COOKIE = "of_consumer_login";
const COOKIE_PATH = "/consumer";

export class ConsumerSessions {
  constructor(
    private readonly keys: readonly string[],
    private readonly ttlSeconds: number,
    private readonly secure: boolean,
  ) {}

  start(res: Response, subjectId: string): void {
    const session: ConsumerSession = {
      subjectId,
      sessionId: randomBytes(16).toString("base64url"),
      expiresAt: Date.now() + this.ttlSeconds * 1000,
    };
    const value = Buffer.from(JSON.stringify(session)).toString("base64url");
    res.cookie(SESSION_COOKIE, `${value}.${sign(this.keys[0]!, "session", value).toString("base64url")}`, this.#options(this.ttlSeconds));
    res.clearCookie(LOGIN_COOKIE, { path: COOKIE_PATH });
  }

  read(req: Request): ConsumerSession | null {
    const [value, signature] = (readCookie(req, SESSION_COOKIE) ?? "").split(".");
    if (!value || !signature || !verifySignature(this.keys, "session", value, signature)) return null;
    try {
      const session = JSON.parse(Buffer.from(value, "base64url").toString("utf8")) as ConsumerSession;
      return typeof session.subjectId === "string" && session.expiresAt > Date.now() ? session : null;
    } catch {
      return null;
    }
  }

  end(res: Response): void {
    res.clearCookie(SESSION_COOKIE, { path: COOKIE_PATH });
  }

  loginNonce(req: Request, res: Response): string {
    const existing = readCookie(req, LOGIN_COOKIE);
    if (existing && /^[A-Za-z0-9_-]{22}$/.test(existing)) return existing;
    const nonce = randomBytes(16).toString("base64url");
    res.cookie(LOGIN_COOKIE, nonce, this.#options(600));
    return nonce;
  }

  readLoginNonce(req: Request): string | undefined {
    return readCookie(req, LOGIN_COOKIE);
  }

  #options(maxAgeSeconds: number) {
    return { path: COOKIE_PATH, httpOnly: true, sameSite: "strict", secure: this.secure, maxAge: maxAgeSeconds * 1000 } as const;
  }
}
