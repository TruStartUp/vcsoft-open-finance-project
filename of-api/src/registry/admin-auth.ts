import { createHash, timingSafeEqual } from "node:crypto";
import type { RequestHandler } from "express";
import { AppError } from "../errors.js";
import { withSecurity } from "../http/route-security.js";

const BEARER = /^Bearer ([A-Za-z0-9\-._~+/]+=*)$/;
const ACTOR = /^[A-Za-z0-9._@-]{1,64}$/;

export function requireAdminToken(expectedSha256Hex: string): RequestHandler {
  const expected = Buffer.from(expectedSha256Hex, "hex");
  const handler: RequestHandler = (req, res, next) => {
    const header = req.get("authorization");
    if (!header) throw new AppError("admin_token_missing", "An admin bearer token is required");
    const match = BEARER.exec(header);
    const presented = match ? createHash("sha256").update(match[1]!).digest() : null;
    if (!presented || !timingSafeEqual(presented, expected)) {
      throw new AppError("admin_token_invalid", "The admin bearer token is not valid");
    }
    const actor = req.get("x-admin-actor");
    if (actor !== undefined && !ACTOR.test(actor)) {
      throw new AppError("admin_actor_invalid", "X-Admin-Actor must be 1 to 64 characters of letters, digits, '.', '_', '@' or '-'");
    }
    res.locals.actor = `admin:${actor ?? "service"}`;
    next();
  };
  return withSecurity(handler, { scheme: "admin" });
}
