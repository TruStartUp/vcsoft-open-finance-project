import { createHash } from "node:crypto";
import { readFileSync, readdirSync } from "node:fs";
import { join, relative } from "node:path";
import SwaggerParser from "@apidevtools/swagger-parser";
import express from "express";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import {
  API_REFERENCE_OFFLINE_OPTIONS,
  API_REFERENCE_SCRIPT_FILE,
  API_REFERENCE_SCRIPT_PATH,
  API_REFERENCE_SETUP_PATH,
  API_REFERENCE_SETUP_SCRIPT,
  OPENAPI_FILE,
  withSetupScript,
} from "../src/api-docs.js";
import { createApplication } from "../src/app.js";
import { ERROR_CODES } from "../src/error-codes.js";
import { withSecurity } from "../src/http/route-security.js";
import { createLogger } from "../src/logger.js";
import { listRoutes, type RegisteredRoute } from "./helpers/routes.js";
import { operations, spec } from "./helpers/openapi.js";
import { startTestServer, type TestServer } from "./helpers/server.js";

let server: TestServer;
let registered: RegisteredRoute[];
let foreignMounts: string[];

const OAUTH_MOUNT = "/oauth";
const key = (route: { method: string; path: string }) => `${route.method} ${route.path}`;

beforeAll(async () => {
  server = await startTestServer();
  const { app } = createApplication({ config: server.config, db: server.db, dataSource: server.dataSource, logger: createLogger("silent") });
  ({ routes: registered, foreignMounts } = listRoutes(app));
});

afterAll(async () => {
  await server.close();
});

function expectedSecurity(route: RegisteredRoute): Record<string, string[]>[] {
  return route.security.map(
    (security): Record<string, string[]> => (security.scheme === "dpop" ? { thirdPartyOAuth: [security.scope], dpopProof: [] } : { adminBearer: [] }),
  );
}

function sourceFiles(dir: string): string[] {
  return readdirSync(dir, { withFileTypes: true }).flatMap((entry) => {
    const path = join(dir, entry.name);
    if (entry.isDirectory()) return entry.name === "generated" ? [] : sourceFiles(path);
    return entry.name.endsWith(".ts") ? [path] : [];
  });
}

describe("OpenAPI document", () => {
  it("is a valid OpenAPI 3.1 document", async () => {
    expect(spec.openapi).toBe("3.1.0");
    await expect(SwaggerParser.validate(structuredClone(spec) as never)).resolves.toBeDefined();
  });

  it("documents every registered route, and nothing that is not registered", () => {
    const documented = operations()
      .filter((operation) => !operation.path.startsWith(`${OAUTH_MOUNT}/`))
      .map(key)
      .sort();
    expect(documented).toEqual(registered.map(key).sort());
    expect(new Set(registered.map(key)).size).toBe(registered.length);
  });

  it("documents exactly the authorization server endpoints that discovery publishes", async () => {
    expect(foreignMounts).toEqual([OAUTH_MOUNT]);
    const discovery = (await (await fetch(`${server.config.issuer}/.well-known/openid-configuration`)).json()) as Record<string, unknown>;
    const published = [
      "authorization_endpoint",
      "token_endpoint",
      "pushed_authorization_request_endpoint",
      "introspection_endpoint",
      "revocation_endpoint",
      "jwks_uri",
    ].map((member) => {
      expect(discovery[member], member).toEqual(expect.any(String));
      return new URL(String(discovery[member])).pathname;
    });
    const endpoints = Object.entries(discovery)
      .filter(([member, value]) => (member.endsWith("_endpoint") || member === "jwks_uri") && typeof value === "string")
      .map(([, value]) => new URL(String(value)).pathname);
    const documented = Object.keys(spec.paths).filter((path) => path.startsWith(`${OAUTH_MOUNT}/`));
    expect(documented.sort()).toEqual([...new Set([...endpoints, ...published, `${OAUTH_MOUNT}/.well-known/openid-configuration`])].sort());
  });

  it("declares on each operation the security and scope its middleware enforces", () => {
    const byKey = new Map(operations().map((operation) => [key(operation), operation.operation]));
    const mismatches = registered.flatMap((route) => {
      const declared = byKey.get(key(route))?.security ?? [];
      const expected = expectedSecurity(route);
      return JSON.stringify(declared) === JSON.stringify(expected) ? [] : [{ route: key(route), declared, expected }];
    });
    expect(mismatches).toEqual([]);
    expect(registered.filter((route) => route.path.startsWith("/open-finance/products")).every((route) => route.security[0]?.scheme === "dpop" && route.security[0].scope === "customer_data")).toBe(true);
  });

  it("reads the enforced scope from the middleware itself", () => {
    const app = express();
    const router = express.Router();
    router.get("/probe", withSecurity((_req, _res, next) => next(), { scheme: "dpop", scope: "consents" }), (_req, res) => {
      res.end();
    });
    app.use("/open-finance", router);
    expect(listRoutes(app).routes).toEqual([{ method: "GET", path: "/open-finance/probe", security: [{ scheme: "dpop", scope: "consents" }] }]);
  });

  it("declares only scopes that the authorization server can grant", () => {
    const flows = spec.components.securitySchemes!.thirdPartyOAuth.flows;
    const grantable = new Set([...Object.keys(flows.authorizationCode.scopes), ...Object.keys(flows.clientCredentials.scopes)]);
    for (const route of registered) {
      for (const security of route.security) {
        if (security.scheme === "dpop") expect(grantable.has(security.scope), security.scope).toBe(true);
      }
    }
  });

  it("lists every error code the module can emit, with its HTTP status", () => {
    const catalog = (spec.components.schemas!.ErrorCode.oneOf as { const: string; "x-http-status": number }[]).map((entry) => [
      entry.const,
      entry["x-http-status"],
    ]);
    expect(Object.fromEntries(catalog)).toEqual(Object.fromEntries(Object.entries(ERROR_CODES).map(([code, { status }]) => [code, status])));
  });

  it("documents 503 on every operation that needs the database", () => {
    const withoutDatabase = new Set([
      "GET /health",
      "GET /api/openapi.yaml",
      "GET /api/docs",
      "GET /api/docs/scalar.js",
      "GET /api/docs/setup.js",
      "GET /sandbox/consumers",
      "GET /open-finance/notifications/jwks",
      "GET /admin/access-log/checkpoint/jwks",
      "GET /oauth/.well-known/openid-configuration",
      "GET /oauth/jwks",
      "GET /consumer",
      "GET /consumer/login",
      "POST /consumer/logout",
    ]);
    const missing = operations()
      .filter((operation) => !withoutDatabase.has(key(operation)) && !operation.operation.responses?.["503"])
      .map(key);
    expect(missing).toEqual([]);
  });

  it("has no catalog code that the source never uses", () => {
    const root = join(OPENAPI_FILE, "..", "src");
    const sources = sourceFiles(root)
      .filter((file) => relative(root, file) !== "error-codes.ts")
      .map((file) => readFileSync(file, "utf8"))
      .join("\n");
    const unused = Object.keys(ERROR_CODES).filter((code) => !sources.includes(`"${code}"`));
    expect(unused).toEqual([]);
  });

  it("answers errors only through the shared error handler, whose codes are typed by the catalog", () => {
    const root = join(OPENAPI_FILE, "..", "src");
    const bypasses = sourceFiles(root)
      .filter((file) => relative(root, file) !== "errors.ts")
      .filter((file) => /\.json\(\s*\{\s*error\b/.test(readFileSync(file, "utf8")))
      .map((file) => relative(root, file));
    expect(bypasses).toEqual([]);
  });
});

describe("served documentation", () => {
  it("serves the document as YAML", async () => {
    const response = await fetch(`${server.baseUrl}/api/openapi.yaml`);
    expect(response.status).toBe(200);
    expect(response.headers.get("content-type")).toMatch(/^application\/yaml/);
    expect(await response.text()).toBe(readFileSync(OPENAPI_FILE, "utf8"));
  });

  it("serves the browsable reference and its script from the module itself, under a nonce-based policy", async () => {
    const response = await fetch(`${server.baseUrl}/api/docs`);
    expect(response.status).toBe(200);
    expect(response.headers.get("content-type")).toMatch(/^text\/html/);
    const html = await response.text();
    const csp = response.headers.get("content-security-policy")!;
    const nonce = /'nonce-([^']+)'/.exec(csp)![1]!;
    expect(csp).toContain("default-src 'none'");
    expect(csp).toContain(`script-src 'nonce-${nonce}' 'self'`);
    expect(csp).toContain("connect-src 'self'");
    expect(csp).not.toMatch(/https?:/);
    expect(html).toContain(`src="${API_REFERENCE_SCRIPT_PATH}" nonce="${nonce}"`);
    expect(html.indexOf(`src="${API_REFERENCE_SETUP_PATH}" nonce="${nonce}"`)).toBeGreaterThan(-1);
    expect(html.indexOf(`src="${API_REFERENCE_SETUP_PATH}"`)).toBeLessThan(html.indexOf(`src="${API_REFERENCE_SCRIPT_PATH}"`));
    expect(html).toContain("/api/openapi.yaml");
    expect(html).not.toMatch(/(src|href)="https?:/);

    const script = await fetch(new URL(API_REFERENCE_SCRIPT_PATH, server.baseUrl));
    expect(script.status).toBe(200);
    expect(script.headers.get("content-type")).toMatch(/^text\/javascript/);
    expect(script.headers.get("x-content-type-options")).toBe("nosniff");
    const body = Buffer.from(await script.arrayBuffer());
    expect(createHash("sha256").update(body).digest("hex")).toBe(createHash("sha256").update(readFileSync(API_REFERENCE_SCRIPT_FILE)).digest("hex"));
    expect(createHash("sha256").update(body).digest("hex")).toBe("dcb027152bf20bf2f6dcd66e8f9fb073c1a9e274cf0b94b939a7d99ab8947060");

    const setup = await fetch(new URL(API_REFERENCE_SETUP_PATH, server.baseUrl));
    expect(setup.status).toBe(200);
    expect(setup.headers.get("content-type")).toMatch(/^text\/javascript/);
    expect(await setup.text()).toBe(API_REFERENCE_SETUP_SCRIPT);
    const config: { __zod_globalConfig?: Record<string, unknown> } = { __zod_globalConfig: { locale: "es" } };
    new Function("globalThis", API_REFERENCE_SETUP_SCRIPT)(config);
    expect(config.__zod_globalConfig).toEqual({ locale: "es", jitless: true });

    const again = await fetch(`${server.baseUrl}/api/docs`);
    expect(again.headers.get("content-security-policy")).not.toContain(nonce);
  });

  it("turns off the reference's features that depend on Scalar's hosted services", async () => {
    const html = await (await fetch(`${server.baseUrl}/api/docs`)).text();
    const served = /Scalar\.createApiReference\('#app', (\{[\s\S]*?\})\)\s*<\/script>/.exec(html);
    expect(served).not.toBeNull();
    const configuration = JSON.parse(served![1]!) as Record<string, unknown>;
    expect(configuration).toMatchObject({
      url: "/api/openapi.yaml",
      telemetry: false,
      showDeveloperTools: "never",
      hideClientButton: true,
      agent: { disabled: true },
      mcp: { disabled: true },
    });
    expect(configuration).toMatchObject(API_REFERENCE_OFFLINE_OPTIONS);

    const bundle = readFileSync(API_REFERENCE_SCRIPT_FILE, "utf8");
    expect(bundle).toContain("disabled:()=>v.value.showDeveloperTools===`never`");
    expect(bundle).toContain("e.configuration?.showDeveloperTools===`never`||typeof window>`u`?!1");
    expect(bundle).toContain("agent?.disabled?!1:");
    expect(bundle).toContain("{mcp:e,hideClientButton:t}=v.value;return e?.disabled?t?null:`client`");
  });

  it("leaves the reference's colour mode unset, so it follows the system preference", async () => {
    const html = await (await fetch(`${server.baseUrl}/api/docs`)).text();
    const configuration = JSON.parse(/Scalar\.createApiReference\('#app', (\{[\s\S]*?\})\)\s*<\/script>/.exec(html)![1]!) as Record<string, unknown>;
    expect(configuration).not.toHaveProperty("darkMode");
    expect(configuration).not.toHaveProperty("forceDarkModeState");
    const bundle = readFileSync(API_REFERENCE_SCRIPT_FILE, "utf8");
    expect(bundle).toContain("initialColorMode:{true:`dark`,false:`light`,undefined:`system`}[String(v.value.darkMode)]");
  });

  it("keeps the pinned bundle within a CSP without 'unsafe-eval': its only Function probe is skipped in jitless mode", () => {
    const bundle = readFileSync(API_REFERENCE_SCRIPT_FILE, "utf8");
    expect(bundle).toContain("globalThis.__zod_globalConfig");
    expect(bundle.match(/\bFunction\(``\)/g)).toHaveLength(1);
    expect(bundle).toMatch(/if\([A-Za-z0-9_$]+\.jitless\|\|[^{]*\)return!1;try\{return Function\(``\),!0\}/);
    expect(bundle).not.toMatch(/[^A-Za-z0-9_$.]eval\(/);
    expect(() => withSetupScript("<html><body></body></html>", "n")).toThrow(/no longer loads its script/);
  });
});
