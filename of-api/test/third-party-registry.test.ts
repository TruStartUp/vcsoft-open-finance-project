import { afterAll, beforeAll, describe, expect, it } from "vitest";
import type { SimulatedCustomerDataSource } from "../src/data-source/simulated/simulated-customer-data-source.js";
import { grantDirectly } from "./helpers/consents.js";
import { startTestServer, type TestServer } from "./helpers/server.js";
import { REDIRECT_URI, TestThirdParty, randomNit } from "./helpers/third-party.js";

let server: TestServer;
let tpp: TestThirdParty;

beforeAll(async () => {
  server = await startTestServer();
  tpp = await TestThirdParty.create();
});

afterAll(async () => {
  await server.close();
});

async function register(body: unknown) {
  const response = await fetch(`${server.baseUrl}/registry/third-parties`, {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify(body),
  });
  return { status: response.status, body: (await response.json()) as Record<string, any> };
}

describe("third-party registration", () => {
  it("creates the third party and its application in pending status", async () => {
    const request = tpp.registration();
    const { status, body } = await register(request);
    expect(status).toBe(201);
    expect(body).toMatchObject({
      legal_name: request.legal_name,
      tax_id: request.tax_id,
      status: "pending",
      status_reason: null,
      status_history: [{ from: null, to: "pending", actor: "third_party:registration" }],
    });
    expect(body.applications).toHaveLength(1);
    expect(body.applications[0]).toMatchObject({
      client_name: "Comparador de Créditos",
      status: "active",
      redirect_uris: [REDIRECT_URI],
      grant_types: ["authorization_code", "refresh_token", "client_credentials"],
      scope: "openid offline_access customer_data consents applications",
      token_endpoint_auth_method: "private_key_jwt",
      jwks_uri: null,
      jwks: { keys: [tpp.publicJwk] },
    });
    expect(body.applications[0].client_id).toMatch(/^[A-Za-z0-9_-]{24}$/);
  });

  it("accepts a JWKS URI instead of an inline key set", async () => {
    const { status, body } = await register(tpp.registration({}, { jwks: undefined, jwks_uri: "https://tpp.example/jwks.json" }));
    expect(status).toBe(201);
    expect(body.applications[0]).toMatchObject({ jwks_uri: "https://tpp.example/jwks.json", jwks: null });
  });

  it("rejects a duplicate tax id", async () => {
    const request = tpp.registration();
    expect((await register(request)).status).toBe(201);
    const { status, body } = await register({ ...request, legal_name: "Otra Razón Social S.A.S." });
    expect(status).toBe(409);
    expect(body.error).toBe("third_party_already_registered");
  });

  it.each([
    ["no key material", {}, { jwks: undefined }, "application.jwks", "exactly one of jwks or jwks_uri is required"],
    ["both jwks and jwks_uri", {}, { jwks_uri: "https://tpp.example/jwks.json" }, "application.jwks", "exactly one of jwks or jwks_uri is required"],
    ["a private key", {}, { jwks: { keys: [{ kty: "EC", crv: "P-256", x: "x", y: "y", d: "secret" }] } }, "application.jwks.keys.0", "must be a public key (private key members are not allowed)"],
    ["an http redirect URI", {}, { redirect_uris: ["http://tpp.example/callback"] }, "application.redirect_uris.0", "must be an absolute https URL"],
    ["authorization_code without redirect URIs", {}, { redirect_uris: [] }, "application.redirect_uris", "is required for the authorization_code grant"],
    ["an unsupported grant type", {}, { grant_types: ["password"] }, "application.grant_types.0", "must be one of: authorization_code, refresh_token, client_credentials"],
    ["an unknown scope", {}, { scope: "openid admin" }, "application.scope", "must only contain: openid offline_access customer_data consents applications"],
    ["a NIT with a wrong check digit", { tax_id: "900123456-0" }, {}, "tax_id", "has an invalid check digit"],
    ["a malformed NIT", { tax_id: "900.123.456" }, {}, "tax_id", "must be a NIT with its check digit, e.g. 900123456-7"],
  ])("rejects %s", async (_label, overrides, application, path, message) => {
    const { status, body } = await register(tpp.registration(overrides, application));
    expect(status).toBe(400);
    expect(body.error).toBe("validation_failed");
    expect(body.details).toContainEqual({ path, message });
  });

  it("rejects unknown fields", async () => {
    const { status, body } = await register({ ...tpp.registration(), status: "enabled" });
    expect(status).toBe(400);
    expect(body.error).toBe("validation_failed");
    expect(body.details[0].message).toMatch(/status/);
  });

  it("rejects client metadata that the authorization server would not accept", async () => {
    const { status, body } = await register(tpp.registration({}, { redirect_uris: ["https://tpp.example/callback#fragment"] }));
    expect(status).toBe(400);
    expect(body.error).toBe("invalid_redirect_uri");
    expect(body.error_description).toMatch(/fragment/);
  });

  it("rejects a body that is not JSON", async () => {
    const response = await fetch(`${server.baseUrl}/registry/third-parties`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: "{",
    });
    expect(response.status).toBe(400);
    expect(await response.json()).toMatchObject({ error: "invalid_json" });
  });
});

describe("admin authentication", () => {
  it("requires a bearer token", async () => {
    const response = await fetch(`${server.baseUrl}/admin/third-parties`);
    expect(response.status).toBe(401);
    expect(response.headers.get("www-authenticate")).toBe('Bearer realm="admin"');
    expect(await response.json()).toMatchObject({ error: "admin_token_missing" });
  });

  it.each(["Bearer wrong-token", "Basic YWRtaW46YWRtaW4=", "Bearer"])("rejects the header %s", async (authorization) => {
    const response = await fetch(`${server.baseUrl}/admin/third-parties`, { headers: { authorization } });
    expect(response.status).toBe(401);
    expect(await response.json()).toMatchObject({ error: "admin_token_invalid" });
  });

  it("rejects a malformed actor header", async () => {
    const response = await server.admin("/third-parties", { headers: { "x-admin-actor": "a b" } });
    expect(response.status).toBe(400);
    expect(await response.json()).toMatchObject({ error: "admin_actor_invalid" });
  });
});

describe("third-party lifecycle", () => {
  it("moves through enable, suspend, enable and revoke, recording each change", async () => {
    const third = await TestThirdParty.create();
    await third.register(server);

    const enabled = await third.transition(server, "enable", "Documentation verified");
    expect(enabled).toMatchObject({ status: "enabled", status_reason: "Documentation verified" });

    const suspended = await third.transition(server, "suspend", "Security review in progress");
    expect(suspended).toMatchObject({ status: "suspended", status_reason: "Security review in progress" });

    expect((await third.transition(server, "enable", "Review closed")).status).toBe("enabled");
    const revoked = await third.transition(server, "revoke", "Contract terminated");
    expect(revoked.status).toBe("revoked");
    expect(revoked.status_history.map((change: { from: string | null; to: string; actor: string }) => [change.from, change.to, change.actor])).toEqual([
      [null, "pending", "third_party:registration"],
      ["pending", "enabled", "admin:officer-1"],
      ["enabled", "suspended", "admin:officer-1"],
      ["suspended", "enabled", "admin:officer-1"],
      ["enabled", "revoked", "admin:officer-1"],
    ]);
  });

  it("appends every lifecycle change and application change to the chained access log, with its actor", async () => {
    const third = await TestThirdParty.create();
    const registered = await third.register(server);
    await third.transition(server, "enable", "Documentation verified");
    const subject = (server.dataSource as SimulatedCustomerDataSource).snapshot().customers[1]!.id;
    const consent = await grantDirectly(server.consents, subject, third.clientId);
    await third.transition(server, "suspend", "Security review in progress");
    await third.transition(server, "enable", "Review closed");
    const added = await server.admin(`/third-parties/${third.thirdPartyId}/applications`, {
      body: { client_name: "Servicio de conciliación", grant_types: ["client_credentials"], jwks: { keys: [third.publicJwk] } },
    });
    expect(added.status).toBe(201);
    const addedClientId = String(((await added.json()) as Record<string, unknown>).client_id);
    await third.transition(server, "revoke", "Contract terminated");

    const entries = await server.accessLog.list({ thirdPartyId: third.thirdPartyId }, { limit: 50 });
    const summary = entries.map((entry) => {
      const details = entry.details as Record<string, unknown>;
      return [entry.eventType, entry.clientId, entry.consentId, entry.reason, details["from"] ?? null, details["to"] ?? null, details["actor"]];
    });
    const both = [third.clientId, addedClientId];
    expect(summary).toEqual([
      ["third_party.registered", third.clientId, null, null, null, "pending", "third_party:registration"],
      ["third_party.enabled", null, null, "Documentation verified", "pending", "enabled", "admin:officer-1"],
      ["consent.requested", third.clientId, consent.id, "authorization_request", null, "requested", `third_party:${third.clientId}`],
      ["consent.granted", third.clientId, consent.id, "authorized_by_consumer", "requested", "active", "consumer"],
      ["third_party.suspended", null, null, "Security review in progress", "enabled", "suspended", "admin:officer-1"],
      ["consent.suspended", third.clientId, consent.id, "third_party_suspended", "active", "suspended", "admin:officer-1"],
      ["third_party.reenabled", null, null, "Review closed", "suspended", "enabled", "admin:officer-1"],
      ["consent.reactivated", third.clientId, consent.id, "third_party_reenabled", "suspended", "active", "admin:officer-1"],
      ["application.registered", addedClientId, null, null, null, null, "admin:officer-1"],
      ["third_party.revoked", null, null, "Contract terminated", "enabled", "revoked", "admin:officer-1"],
      ["consent.revoked", third.clientId, consent.id, "third_party_revoked", "active", "revoked", "admin:officer-1"],
    ]);
    expect(entries.every((entry) => entry.outcome === "ALLOWED")).toBe(true);
    expect(entries[0]!.details).toMatchObject({ client_ids: [registered.applications[0].client_id] });
    expect(entries.at(-2)!.details).toMatchObject({ client_ids: both });
    const lifecycle = entries.filter((entry) => entry.eventType.startsWith("third_party.") || entry.eventType === "application.registered");
    expect(lifecycle.every((entry) => typeof entry.requestId === "string" && entry.requestId.length > 0)).toBe(true);
    const suspension = entries.filter((entry) => entry.reason === "Security review in progress" || entry.reason === "third_party_suspended");
    expect(new Set(suspension.map((entry) => entry.requestId)).size).toBe(1);

    const verify = await server.admin("/access-log/verify");
    expect(verify.status).toBe(200);
    expect(await verify.json()).toMatchObject({ intact: true });
  });

  it("lists third parties filtered by status", async () => {
    const pending = await TestThirdParty.create();
    await pending.register(server);
    const response = await server.admin("/third-parties?status=pending");
    expect(response.status).toBe(200);
    const { data } = (await response.json()) as { data: { id: string; status: string }[] };
    expect(data.every((thirdParty) => thirdParty.status === "pending")).toBe(true);
    expect(data.map((thirdParty) => thirdParty.id)).toContain(pending.thirdPartyId);

    const invalid = await server.admin("/third-parties?status=active");
    expect(invalid.status).toBe(400);
    expect(await invalid.json()).toMatchObject({
      error: "validation_failed",
      details: [{ path: "status", message: "must be pending, enabled, suspended or revoked" }],
    });
  });

  it("requires a reason to suspend or revoke", async () => {
    const third = await TestThirdParty.create();
    await third.register(server);
    await third.transition(server, "enable");
    for (const action of ["suspend", "revoke"]) {
      const response = await server.admin(`/third-parties/${third.thirdPartyId}/${action}`, { body: {} });
      expect(response.status).toBe(400);
      expect(await response.json()).toMatchObject({ error: "reason_required" });
    }
  });

  it.each([
    ["pending", [], "suspend", ["enabled", "revoked"]],
    ["enabled", ["enable"], "enable", ["suspended", "revoked"]],
    ["revoked", ["revoke"], "enable", []],
    ["revoked", ["enable", "revoke"], "suspend", []],
  ] as const)("rejects an invalid transition from %s", async (from, steps, action, allowed) => {
    const third = await TestThirdParty.create();
    await third.register(server);
    for (const step of steps) await third.transition(server, step);
    const response = await server.admin(`/third-parties/${third.thirdPartyId}/${action}`, { body: { reason: "Not allowed" } });
    expect(response.status).toBe(409);
    expect(await response.json()).toMatchObject({
      error: "invalid_status_transition",
      details: { from, to: { enable: "enabled", suspend: "suspended", revoke: "revoked" }[action], allowed },
    });
  });

  it("adds applications to a third party but not once it is revoked", async () => {
    const third = await TestThirdParty.create();
    await third.register(server);
    const application = { client_name: "Servicio de conciliación", grant_types: ["client_credentials"], jwks: { keys: [third.publicJwk] } };

    const added = await server.admin(`/third-parties/${third.thirdPartyId}/applications`, { body: application });
    expect(added.status).toBe(201);
    expect(await added.json()).toMatchObject({ client_name: "Servicio de conciliación", grant_types: ["client_credentials"], redirect_uris: [] });

    await third.transition(server, "revoke");
    const rejected = await server.admin(`/third-parties/${third.thirdPartyId}/applications`, { body: application });
    expect(rejected.status).toBe(409);
    expect(await rejected.json()).toMatchObject({ error: "third_party_revoked" });
  });

  it("answers 404 for unknown third parties and actions", async () => {
    for (const path of ["/third-parties/0190a1b2-0000-7000-8000-000000000000", "/third-parties/not-a-uuid"]) {
      const response = await server.admin(path);
      expect(response.status).toBe(404);
      expect(await response.json()).toMatchObject({ error: "third_party_not_found" });
    }
    const third = await TestThirdParty.create();
    await third.register(server);
    const unknownAction = await server.admin(`/third-parties/${third.thirdPartyId}/constructor`, { body: {} });
    expect(unknownAction.status).toBe(404);
    expect(await unknownAction.json()).toMatchObject({ error: "route_not_found" });
  });

  it("generates NITs with valid check digits for the suite", () => {
    expect(randomNit()).toMatch(/^9\d{8}-\d$/);
  });
});
