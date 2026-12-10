import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { ConfigError, loadConfig } from "../src/config.js";
import type { CustomerDataSource } from "../src/data-source/index.js";
import type { SimulatedCustomerDataSource } from "../src/data-source/simulated/simulated-customer-data-source.js";
import { panelLogin } from "./helpers/authorization-flow.js";
import { ADMIN_TOKEN, validEnv } from "./helpers/env.js";
import { expectConforms } from "./helpers/openapi.js";
import { startTestServer, type TestServer } from "./helpers/server.js";

const PORTAL = "http://portal.test:3071";
let server: TestServer;

beforeAll(async () => {
  server = await startTestServer({ env: { CORS_ALLOWED_ORIGINS: `${PORTAL},https://portal.example` } });
});

afterAll(async () => {
  await server.close();
});

const preflight = (path: string, origin: string, method = "GET", headers = "authorization, x-admin-actor") =>
  fetch(`${server.baseUrl}${path}`, {
    method: "OPTIONS",
    headers: { origin, "access-control-request-method": method, "access-control-request-headers": headers },
  });

describe("cross-origin access for the portal", () => {
  it("answers the preflight of the configured portal on the administration, registry and test environment routes", async () => {
    for (const [path, method] of [
      ["/admin/third-parties", "GET"],
      ["/admin/third-parties/018f0000-0000-7000-8000-000000000000/enable", "POST"],
      ["/registry/third-parties", "POST"],
      ["/sandbox/consumers", "GET"],
    ] as const) {
      const response = await preflight(path, PORTAL, method);
      expect(response.status, path).toBe(204);
      expect(response.headers.get("access-control-allow-origin")).toBe(PORTAL);
      expect(response.headers.get("access-control-allow-methods")).toContain(method);
      expect(response.headers.get("access-control-allow-headers")).toContain("authorization");
      expect(response.headers.get("access-control-allow-headers")).toContain("x-admin-actor");
      expect(response.headers.get("access-control-allow-credentials")).toBeNull();
    }
  });

  it("adds the origin to real answers, errors included, and still requires the admin token", async () => {
    const listed = await fetch(`${server.baseUrl}/admin/third-parties`, { headers: { origin: PORTAL, authorization: `Bearer ${ADMIN_TOKEN}` } });
    expect(listed.status).toBe(200);
    expect(listed.headers.get("access-control-allow-origin")).toBe(PORTAL);
    expect(listed.headers.get("vary")).toContain("Origin");
    expect(listed.headers.get("access-control-expose-headers")).toContain("Retry-After");

    const anonymous = await fetch(`${server.baseUrl}/admin/third-parties`, { headers: { origin: PORTAL } });
    expect(anonymous.status).toBe(401);
    expect(anonymous.headers.get("access-control-allow-origin")).toBe(PORTAL);

    const invalid = await fetch(`${server.baseUrl}/registry/third-parties`, {
      method: "POST",
      headers: { origin: PORTAL, "content-type": "application/json" },
      body: "{}",
    });
    expect(invalid.status).toBe(400);
    expect(invalid.headers.get("access-control-allow-origin")).toBe(PORTAL);
  });

  it("ignores other origins and never opens the third-party or consumer routes", async () => {
    const foreign = await preflight("/admin/third-parties", "https://attacker.example");
    expect(foreign.status).toBe(401);
    expect(foreign.headers.get("access-control-allow-origin")).toBeNull();
    const foreignGet = await fetch(`${server.baseUrl}/admin/third-parties`, { headers: { origin: "https://attacker.example", authorization: `Bearer ${ADMIN_TOKEN}` } });
    expect(foreignGet.headers.get("access-control-allow-origin")).toBeNull();

    for (const path of ["/open-finance/customer", "/open-finance/application", "/consumer/login"]) {
      const response = await preflight(path, PORTAL, "POST");
      expect(response.headers.get("access-control-allow-origin"), path).toBeNull();
    }
  });

  it("accepts only bare origins in its configuration", () => {
    expect(loadConfig(validEnv()).corsAllowedOrigins).toEqual([]);
    expect(() => loadConfig(validEnv({ CORS_ALLOWED_ORIGINS: "http://portal.test:3071/admin" }))).toThrow(ConfigError);
    expect(() => loadConfig(validEnv({ CORS_ALLOWED_ORIGINS: "*" }))).toThrow(/CORS_ALLOWED_ORIGINS/);
  });
});

describe("test environment catalog", () => {
  it("lists the simulated consumers with the document that signs them in and their products", async () => {
    const response = await fetch(`${server.baseUrl}/sandbox/consumers`);
    expect(response.status).toBe(200);
    const body = (await response.json()) as { data_source: string; data: Record<string, any>[] };
    expectConforms("GET", "/sandbox/consumers", 200, body);
    const snapshot = (server.dataSource as SimulatedCustomerDataSource).snapshot();
    expect(body.data).toHaveLength(snapshot.customers.length);
    const first = snapshot.customers[0]!;
    expect(body.data[0]).toEqual({
      document_type: first.documentType,
      document_number: first.documentNumber,
      given_names: first.givenNames,
      family_names: first.familyNames,
      city: first.city,
      consumer_loans: snapshot.loans.filter((loan) => loan.customerId === first.id).length,
      deposit_accounts: snapshot.accounts.filter((account) => account.customerId === first.id).length,
    });
    expect(JSON.stringify(body)).not.toContain(first.id);
    expect(JSON.stringify(body)).not.toContain(first.email);
    await panelLogin(server, first);
  });

  it("does not exist with another customer data source", async () => {
    const core: CustomerDataSource = {
      kind: "core",
      findCustomer: async () => null,
      findCustomerByDocument: async () => null,
      listConsumerLoans: async () => [],
      findConsumerLoan: async () => null,
      listDepositAccounts: async () => [],
      checkHealth: async () => ({ ok: true }),
    };
    const other = await startTestServer({ dataSource: core });
    try {
      const response = await fetch(`${other.baseUrl}/sandbox/consumers`);
      expect(response.status).toBe(404);
      const body = await response.json();
      expectConforms("GET", "/sandbox/consumers", 404, body);
      expect(body).toMatchObject({ error: "sandbox_not_available" });
    } finally {
      await other.close();
    }
  });
});
