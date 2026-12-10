import { randomBytes } from "node:crypto";
import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { apiReference } from "@scalar/express-api-reference";
import { Router, type RequestHandler } from "express";

export const OPENAPI_FILE = fileURLToPath(new URL("../openapi.yaml", import.meta.url));
export const API_REFERENCE_SCRIPT_FILE = fileURLToPath(new URL("../vendor/scalar/standalone.js", import.meta.url));
export const API_REFERENCE_SCRIPT_PATH = "/api/docs/scalar.js";
export const API_REFERENCE_SETUP_PATH = "/api/docs/setup.js";

// The bundle's schema library probes Function("") to pick a JIT path; jitless mode skips the probe,
// so the page runs under a CSP without 'unsafe-eval' and reports no violation.
export const API_REFERENCE_SETUP_SCRIPT = "globalThis.__zod_globalConfig = Object.assign(globalThis.__zod_globalConfig || {}, { jitless: true });\n";

export const API_REFERENCE_OFFLINE_OPTIONS = {
  showDeveloperTools: "never",
  hideClientButton: true,
  agent: { disabled: true },
  mcp: { disabled: true },
} as const;

export function withSetupScript(html: string, nonce: string): string {
  const marker = `<script src="${API_REFERENCE_SCRIPT_PATH}"`;
  if (!html.includes(marker)) throw new Error("the API reference page no longer loads its script as expected");
  return html.replace(marker, `<script src="${API_REFERENCE_SETUP_PATH}" nonce="${nonce}"></script>\n    ${marker}`);
}

export function createApiDocsRouter(options: { specFile?: string; scriptFile?: string } = {}): Router {
  const spec = readFileSync(options.specFile ?? OPENAPI_FILE, "utf8");
  const script = readFileSync(options.scriptFile ?? API_REFERENCE_SCRIPT_FILE);
  const router = Router();

  router.get("/openapi.yaml", (_req, res) => {
    res.type("application/yaml").set("Cache-Control", "no-cache").send(spec);
  });

  router.get("/docs/scalar.js", (_req, res) => {
    res.type("text/javascript").set("Cache-Control", "public, max-age=3600").send(script);
  });

  router.get("/docs/setup.js", (_req, res) => {
    res.type("text/javascript").set("Cache-Control", "public, max-age=3600").send(API_REFERENCE_SETUP_SCRIPT);
  });

  router.get("/docs", (req, res, next) => {
    const nonce = randomBytes(16).toString("base64");
    res.set({
      "Content-Security-Policy": [
        "default-src 'none'",
        `script-src 'nonce-${nonce}' 'self'`,
        "style-src 'self' 'unsafe-inline'",
        "font-src 'self' data:",
        "img-src 'self' data:",
        "connect-src 'self'",
        "frame-ancestors 'none'",
        "base-uri 'none'",
        "form-action 'none'",
      ].join("; "),
      "Cache-Control": "no-store",
    });
    const render = apiReference({
      url: "/api/openapi.yaml",
      cdn: API_REFERENCE_SCRIPT_PATH,
      nonce,
      pageTitle: "Open finance API",
      withDefaultFonts: false,
      telemetry: false,
      ...API_REFERENCE_OFFLINE_OPTIONS,
    }) as unknown as RequestHandler;
    const send = res.send.bind(res);
    res.send = (body: unknown) => send(withSetupScript(String(body), nonce));
    render(req, res, next);
  });

  return router;
}
