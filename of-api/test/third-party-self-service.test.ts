import { randomUUID } from "node:crypto";
import { exportJWK, generateKeyPair } from "jose";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { expectConforms } from "./helpers/openapi.js";
import { startTestServer, type TestServer } from "./helpers/server.js";
import { TestThirdParty, callApi, postForm } from "./helpers/third-party.js";

let server: TestServer;
let tpp: TestThirdParty;
let steady: TestThirdParty;
let tokenEndpoint: string;

const ASSERTION_TYPE = "urn:ietf:params:oauth:client-assertion-type:jwt-bearer";

async function requestToken(client: TestThirdParty, scope: string, assertion?: string) {
  return postForm(
    tokenEndpoint,
    {
      grant_type: "client_credentials",
      scope,
      client_id: client.clientId,
      client_assertion_type: ASSERTION_TYPE,
      client_assertion: assertion ?? (await client.clientAssertion(server.config.issuer)),
    },
    { DPoP: await client.dpopProof("POST", tokenEndpoint) },
  );
}

async function managementToken(client: TestThirdParty = tpp): Promise<string> {
  const { status, body } = await requestToken(client, "applications");
  expect(status).toBe(200);
  expect(body.scope).toBe("applications");
  return body.access_token;
}

beforeAll(async () => {
  server = await startTestServer();
  tokenEndpoint = `${server.config.issuer}/token`;
  tpp = await TestThirdParty.create();
  await tpp.register(server, { notification_uri: "https://hooks.tpp.example/consent-events" });
  await tpp.transition(server, "enable");
  steady = await TestThirdParty.create();
  await steady.register(server);
  await steady.transition(server, "enable");
});

afterAll(async () => {
  await server.close();
});

describe("application self-management", () => {
  it("lets the third party read its own application and status with the applications scope", async () => {
    const { status, body, headers } = await callApi(server, tpp, "GET", "/open-finance/application", await managementToken());
    expect(status).toBe(200);
    expect(headers.get("cache-control")).toBe("no-store");
    expectConforms("GET", "/open-finance/application", 200, body);
    expect(body).toMatchObject({
      client_id: tpp.clientId,
      notification_uri: "https://hooks.tpp.example/consent-events",
      third_party: { id: tpp.thirdPartyId, status: "enabled" },
    });
  });

  it("requires the applications scope, which consumer grants never carry", async () => {
    const consents = await requestToken(tpp, "consents");
    const refused = await callApi(server, tpp, "GET", "/open-finance/application", consents.body.access_token);
    expect(refused.status).toBe(403);
    expect(refused.body).toMatchObject({ error: "insufficient_scope" });
    expect(refused.headers.get("www-authenticate")).toContain('scope="applications"');

    const narrow = await TestThirdParty.create();
    await narrow.register(server, { scope: "openid offline_access customer_data consents" });
    await narrow.transition(server, "enable");
    expect((await requestToken(narrow, "applications")).status).toBe(400);
  });

  it("updates the notification URI, records who changed what, and can stop the notifications", async () => {
    const token = await managementToken();
    const updated = await callApi(server, tpp, "PATCH", "/open-finance/application", token, { body: { notification_uri: "https://hooks.tpp.example/v2/events" } });
    expect(updated.status).toBe(200);
    expectConforms("PATCH", "/open-finance/application", 200, updated.body);
    expect(updated.body.notification_uri).toBe("https://hooks.tpp.example/v2/events");
    expect((await server.db.application.findUniqueOrThrow({ where: { clientId: tpp.clientId } })).notificationUri).toBe("https://hooks.tpp.example/v2/events");

    const [entry] = await server.accessLog.list({ thirdPartyId: tpp.thirdPartyId, eventType: "application.updated" }, { limit: 5 });
    expect(entry).toMatchObject({
      outcome: "ALLOWED",
      clientId: tpp.clientId,
      reason: "updated_by_third_party",
      details: { actor: `third_party:${tpp.clientId}`, changed: ["notification_uri"] },
    });

    const cleared = await callApi(server, tpp, "PATCH", "/open-finance/application", token, { body: { notification_uri: null } });
    expect(cleared.body.notification_uri).toBeNull();
  });

  it("rotates the signing keys: the new key authenticates the client and the old one stops working", async () => {
    const next = await generateKeyPair("ES256", { extractable: true });
    const nextKid = randomUUID();
    const nextPublic = { ...(await exportJWK(next.publicKey)), kid: nextKid, alg: "ES256", use: "sig" };

    const overlap = await callApi(server, tpp, "PATCH", "/open-finance/application", await managementToken(), {
      body: { jwks: { keys: [tpp.publicJwk, nextPublic] } },
    });
    expect(overlap.status).toBe(200);
    expect(overlap.body.jwks.keys.map((key: { kid: string }) => key.kid)).toEqual([tpp.publicJwk.kid, nextKid]);
    const withNew = await requestToken(tpp, "applications", await tpp.clientAssertion(server.config.issuer, { kid: nextKid, key: next.privateKey }));
    expect(withNew.status).toBe(200);

    const rotated = await callApi(server, tpp, "PATCH", "/open-finance/application", withNew.body.access_token, { body: { jwks: { keys: [nextPublic] } } });
    expect(rotated.status).toBe(200);
    const withOld = await requestToken(tpp, "applications");
    expect(withOld.status).toBe(401);
    expect(withOld.body.error).toBe("invalid_client");
    const stillNew = await requestToken(tpp, "consents", await tpp.clientAssertion(server.config.issuer, { kid: nextKid, key: next.privateKey }));
    expect(stillNew.status).toBe(200);

    const entries = await server.accessLog.list({ thirdPartyId: tpp.thirdPartyId, eventType: "application.updated" }, { limit: 10 });
    expect(entries.at(-1)).toMatchObject({ details: { changed: ["jwks"] } });
  });

  it.each([
    ["an empty change", {}, ""],
    ["both jwks and jwks_uri", { jwks: { keys: [{ kty: "EC", crv: "P-256", x: "x", y: "y" }] }, jwks_uri: "https://tpp.example/jwks" }, "jwks"],
    ["a private key", { jwks: { keys: [{ kty: "EC", crv: "P-256", x: "x", y: "y", d: "secret" }] } }, "jwks.keys.0"],
    ["a plain http notification URI", { notification_uri: "http://hooks.tpp.example/events" }, "notification_uri"],
    ["a member that cannot change", { client_name: "Otro nombre" }, ""],
  ])("refuses %s", async (_label, body, path) => {
    const outcome = await callApi(server, steady, "PATCH", "/open-finance/application", await managementToken(steady), { body });
    expect(outcome.status).toBe(400);
    expect(outcome.body.error).toBe("validation_failed");
    expect(outcome.body.details.map((detail: { path: string }) => detail.path)).toContain(path);
  });

  it("stops answering once the third party is suspended", async () => {
    const other = await TestThirdParty.create();
    await other.register(server);
    await other.transition(server, "enable");
    const token = await managementToken(other);
    await other.transition(server, "suspend", "Security incident under review");
    const refused = await callApi(server, other, "PATCH", "/open-finance/application", token, { body: { notification_uri: null } });
    expect(refused.status).toBe(401);
    expect(refused.body.error).toBe("invalid_token");
  });
});
