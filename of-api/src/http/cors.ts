import type { RequestHandler } from "express";

const ALLOWED_METHODS = "GET, POST, OPTIONS";
const ALLOWED_HEADERS = "authorization, content-type, x-admin-actor, x-request-id";
const EXPOSED_HEADERS = "Retry-After, X-Request-Id";

export function cors(allowedOrigins: readonly string[]): RequestHandler {
  const allowed = new Set(allowedOrigins);
  return (req, res, next) => {
    const origin = req.get("origin");
    res.vary("Origin");
    if (!origin || !allowed.has(origin)) {
      next();
      return;
    }
    res.set({ "Access-Control-Allow-Origin": origin, "Access-Control-Expose-Headers": EXPOSED_HEADERS });
    if (req.method === "OPTIONS" && req.get("access-control-request-method")) {
      res
        .set({ "Access-Control-Allow-Methods": ALLOWED_METHODS, "Access-Control-Allow-Headers": ALLOWED_HEADERS, "Access-Control-Max-Age": "600" })
        .status(204)
        .end();
      return;
    }
    next();
  };
}
