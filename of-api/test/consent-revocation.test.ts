import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it } from "vitest";
import type { Customer } from "../src/data-source/index.js";
import type { SimulatedCustomerDataSource } from "../src/data-source/simulated/simulated-customer-data-source.js";
import { consentDetail, createFlow, csrfToken, location, panelLogin } from "./helpers/authorization-flow.js";
import { grantDirectly } from "./helpers/consents.js";
import { startTestServer, type TestServer } from "./helpers/server.js";
import { TestThirdParty, callApi, postForm } from "./helpers/third-party.js";

let server: TestServer;
let tpp: TestThirdParty;
let customer: Customer;
let flow: ReturnType<typeof createFlow>;

beforeAll(async () => {
  server = await startTestServer();
  tpp = await TestThirdParty.create();
  await tpp.register(server);
  await tpp.transition(server, "enable");
  customer = (server.dataSource as SimulatedCustomerDataSource).snapshot().customers[2]!;
  flow = createFlow(server, tpp, customer);
});

afterAll(async () => {
  await server.close();
});

beforeEach(() => {
  server.events.length = 0;
});

afterEach(() => {
  expect(server.events.filter((entry) => entry.event === "server_error")).toEqual([]);
});

async function grantWithRefresh() {
  const granted = await flow.grantConsent(consentDetail(), { scope: "openid offline_access customer_data", prompt: "consent" });
  expect(granted.token.refresh_token).toEqual(expect.any(String));
  const consent = await server.consents.get(granted.consentId);
  return { ...granted, grantId: consent.grantId! };
}

async function expectTokensGone(token: Record<string, any>, grantId: string) {
  expect(await flow.introspect(token.access_token)).toMatchObject({ status: 200, body: { active: false } });
  expect(await server.provider.AccessToken.find(token.access_token)).toBeUndefined();
  expect(await server.provider.RefreshToken.find(token.refresh_token)).toBeUndefined();
  expect(await server.provider.Grant.find(grantId)).toBeUndefined();
  expect(await server.db.oidcPayload.count({ where: { OR: [{ grantId }, { type: "Grant", id: grantId }] } })).toBe(0);
  const refreshed = await flow.refresh(token.refresh_token);
  expect(refreshed.status).toBe(400);
  expect(refreshed.body.error).toBe("invalid_grant");
}

async function clientCredentialsToken(client: TestThirdParty = tpp): Promise<string> {
  const response = await createFlow(server, client, customer).clientCredentials();
  expect(response.status).toBe(200);
  return response.body.access_token;
}

describe("revocation with immediate effect", () => {
  it("invalidates a token issued before the consumer revokes from the panel", async () => {
    const { token, consentId, grantId } = await grantWithRefresh();
    const before = await flow.introspect(token.access_token);
    expect(before.body).toMatchObject({ active: true, authorization_details: [{ consent_id: consentId }] });
    const held = await server.provider.AccessToken.find(token.access_token);
    await expect(server.consents.assertConsentActive(held)).resolves.toMatchObject({ id: consentId, status: "ACTIVE" });

    const browser = await panelLogin(server, customer);
    const revoked = await browser.submit("/consumer/authorizations", `/consumer/authorizations/${consentId}/revoke`);
    expect(location(revoked)).toBe("/consumer/authorizations?resultado=revocada");

    await expectTokensGone(token, grantId);
    await expect(server.consents.assertConsentActive(held)).rejects.toMatchObject({
      status: 403,
      code: "consent_not_active",
      details: { reason: "consent_revoked" },
    });
    const detail = await server.consents.get(consentId);
    expect(detail.statusHistory.at(-1)).toMatchObject({ fromStatus: "ACTIVE", toStatus: "REVOKED", actor: "consumer", reason: "revoked_by_consumer" });
    const events = await server.accessLog.list({ consentId, eventType: "consent.revoked" }, { limit: 5 });
    expect(events).toHaveLength(1);
    expect(events[0]).toMatchObject({ outcome: "ALLOWED", subjectId: customer.id, thirdPartyId: tpp.thirdPartyId });
  });

  it("lets the third party read and terminate its consent through the API", async () => {
    const { token, consentId, grantId } = await grantWithRefresh();
    const apiToken = await clientCredentialsToken();

    const read = await callApi(server, tpp, "GET", `/open-finance/consents/${consentId}`, apiToken);
    expect(read.status).toBe(200);
    expect(read.body).toEqual({
      consent_id: consentId,
      status: "active",
      purpose: "credit_portability_assessment",
      purpose_description: "Estudiar el traslado de tu crédito de consumo",
      data_categories: ["customer_profile", "consumer_loans"],
      valid_from: expect.any(String),
      expires_at: expect.any(String),
      status_changed_at: expect.any(String),
      created_at: expect.any(String),
    });

    const terminated = await callApi(server, tpp, "DELETE", `/open-finance/consents/${consentId}`, apiToken);
    expect(terminated.status).toBe(200);
    expect(terminated.body).toMatchObject({ consent_id: consentId, status: "revoked" });
    await expectTokensGone(token, grantId);

    const again = await callApi(server, tpp, "DELETE", `/open-finance/consents/${consentId}`, apiToken);
    expect(again.status).toBe(409);
    expect(again.body).toMatchObject({ error: "invalid_status_transition", details: { from: "revoked", to: "revoked" } });

    const detail = await server.consents.get(consentId);
    expect(detail.statusHistory.at(-1)).toMatchObject({ toStatus: "REVOKED", actor: `third_party:${tpp.clientId}`, reason: "terminated_by_third_party" });
  });

  it("lets the administrator revoke a consent, with a reason", async () => {
    const { token, consentId, grantId } = await grantWithRefresh();
    const missing = await server.admin(`/consents/${consentId}/revoke`, { body: {} });
    expect(missing.status).toBe(400);
    expect(await missing.json()).toMatchObject({ error: "validation_failed", details: [{ path: "reason", message: "is required" }] });

    const response = await server.admin(`/consents/${consentId}/revoke`, { body: { reason: "Solicitud del consumidor por canal telefónico" } });
    expect(response.status).toBe(200);
    const body = (await response.json()) as Record<string, any>;
    expect(body).toMatchObject({ consent_id: consentId, status: "revoked", subject_id: customer.id, grant_id: grantId });
    expect(body.status_history.at(-1)).toEqual({
      from: "active",
      to: "revoked",
      reason: "Solicitud del consumidor por canal telefónico",
      actor: "admin:officer-1",
      occurred_at: expect.any(String),
    });
    await expectTokensGone(token, grantId);
  });

  it("revokes the consent when its authorization code is redeemed twice, and the token stops working", async () => {
    const watched = await TestThirdParty.create();
    await watched.register(server, { notification_uri: "http://127.0.0.1:9/consent-events" });
    await watched.transition(server, "enable");
    const watchedFlow = createFlow(server, watched, customer);
    const { browser, interaction, verifier } = await watchedFlow.startAuthorization();
    const code = (await watchedFlow.approve(browser, await watchedFlow.login(browser, interaction))).searchParams.get("code")!;

    const first = await watchedFlow.exchangeCode(code, verifier);
    expect(first.status).toBe(200);
    const token = String(first.body.access_token);
    const consentId = String(first.body.authorization_details[0].consent_id);
    const grantId = (await server.consents.get(consentId)).grantId!;
    expect((await callApi(server, watched, "GET", "/open-finance/customer", token)).status).toBe(200);

    const replay = await watchedFlow.exchangeCode(code, verifier);
    expect(replay.status).toBe(400);
    expect(replay.body.error).toBe("invalid_grant");

    const detail = await server.consents.get(consentId);
    expect(detail.status).toBe("REVOKED");
    expect(detail.statusHistory.at(-1)).toMatchObject({
      fromStatus: "ACTIVE",
      toStatus: "REVOKED",
      actor: "system:authorization_server",
      reason: "authorization_code_replay",
    });
    expect(await server.accessLog.list({ consentId, eventType: "consent.revoked" }, { limit: 5 })).toMatchObject([
      {
        outcome: "ALLOWED",
        reason: "authorization_code_replay",
        clientId: watched.clientId,
        subjectId: customer.id,
        details: { from: "active", to: "revoked", actor: "system:authorization_server" },
      },
    ]);
    expect(await server.accessLog.verify()).toMatchObject({ intact: true });

    const notifications = await server.db.consentNotification.findMany({ where: { consentId } });
    expect(notifications).toMatchObject([{ consentStatus: "REVOKED", reason: "authorization_code_replay", status: "PENDING" }]);
    await server.db.consentNotification.updateMany({ where: { consentId }, data: { status: "FAILED", lastError: "test_cleanup" } });

    const refused = await callApi(server, watched, "GET", "/open-finance/customer", token);
    expect(refused.status).toBe(401);
    expect(await watchedFlow.introspect(token)).toMatchObject({ status: 200, body: { active: false } });
    expect(await server.provider.AccessToken.find(token)).toBeUndefined();
    expect(await server.provider.Grant.find(grantId)).toBeUndefined();
    await expect(server.consents.revokeForGrant(grantId, { actor: "system:authorization_server", reason: "authorization_code_replay" })).resolves.toBeNull();
  });

  it("terminates the consent when the third party revokes its refresh token, without notifying it", async () => {
    const watched = await TestThirdParty.create();
    await watched.register(server, { notification_uri: "http://127.0.0.1:9/consent-events" });
    await watched.transition(server, "enable");
    const watchedFlow = createFlow(server, watched, customer);
    const { token, consentId } = await watchedFlow.grantConsent(consentDetail(), { scope: "openid offline_access customer_data", prompt: "consent" });
    expect(token.refresh_token).toEqual(expect.any(String));
    const grantId = (await server.consents.get(consentId)).grantId!;
    const revocation = `${server.config.issuer}/token/revocation`;

    const foreign = await postForm(revocation, { token: token.refresh_token, token_type_hint: "refresh_token", ...(await tpp.clientAuth(server)) });
    expect(foreign.status).toBe(400);
    expect(foreign.body.error).toBe("invalid_request");
    expect((await server.consents.get(consentId)).status).toBe("ACTIVE");

    const refreshRevoked = await postForm(revocation, { token: token.refresh_token, token_type_hint: "refresh_token", ...(await watched.clientAuth(server)) });
    expect(refreshRevoked.status).toBe(200);
    expect(await server.provider.Grant.find(grantId)).toBeUndefined();

    const detail = await server.consents.get(consentId);
    expect(detail.status).toBe("REVOKED");
    expect(detail.statusHistory.at(-1)).toMatchObject({
      fromStatus: "ACTIVE",
      toStatus: "REVOKED",
      actor: `third_party:${watched.clientId}`,
      reason: "refresh_token_revoked_by_third_party",
    });
    expect(await server.accessLog.list({ consentId, eventType: "consent.revoked" }, { limit: 5 })).toMatchObject([
      {
        outcome: "ALLOWED",
        reason: "refresh_token_revoked_by_third_party",
        clientId: watched.clientId,
        details: { from: "active", to: "revoked", actor: `third_party:${watched.clientId}` },
      },
    ]);
    expect(await server.accessLog.verify()).toMatchObject({ intact: true });
    expect(await server.db.consentNotification.count({ where: { consentId } })).toBe(0);
    const refreshed = await watchedFlow.refresh(token.refresh_token);
    expect(refreshed.status).toBe(400);
    expect(refreshed.body.error).toBe("invalid_grant");
    expect(await server.provider.AccessToken.find(token.access_token)).toBeUndefined();
  });

  it("terminates the consent when the third party revokes its access token, without notifying it", async () => {
    const watched = await TestThirdParty.create();
    await watched.register(server, { notification_uri: "http://127.0.0.1:9/consent-events" });
    await watched.transition(server, "enable");
    const watchedFlow = createFlow(server, watched, customer);
    const { token, consentId } = await watchedFlow.grantConsent(consentDetail(), { scope: "openid offline_access customer_data", prompt: "consent" });
    expect(token.refresh_token).toEqual(expect.any(String));
    const grantId = (await server.consents.get(consentId)).grantId!;
    const revocation = `${server.config.issuer}/token/revocation`;

    const foreign = await postForm(revocation, { token: token.access_token, token_type_hint: "access_token", ...(await tpp.clientAuth(server)) });
    expect(foreign.status).toBe(400);
    expect(foreign.body.error).toBe("invalid_request");
    expect((await server.consents.get(consentId)).status).toBe("ACTIVE");
    expect(await server.provider.AccessToken.find(token.access_token)).toBeDefined();
    expect(await server.provider.Grant.find(grantId)).toBeDefined();

    const accessRevoked = await postForm(revocation, { token: token.access_token, token_type_hint: "access_token", ...(await watched.clientAuth(server)) });
    expect(accessRevoked.status).toBe(200);
    expect(await server.provider.Grant.find(grantId)).toBeUndefined();

    const detail = await server.consents.get(consentId);
    expect(detail.status).toBe("REVOKED");
    expect(detail.statusHistory.at(-1)).toMatchObject({
      fromStatus: "ACTIVE",
      toStatus: "REVOKED",
      actor: `third_party:${watched.clientId}`,
      reason: "access_token_revoked_by_third_party",
    });
    expect(await server.accessLog.list({ consentId, eventType: "consent.revoked" }, { limit: 5 })).toMatchObject([
      {
        outcome: "ALLOWED",
        reason: "access_token_revoked_by_third_party",
        clientId: watched.clientId,
        details: { from: "active", to: "revoked", actor: `third_party:${watched.clientId}` },
      },
    ]);
    expect(await server.accessLog.verify()).toMatchObject({ intact: true });
    expect(await server.db.consentNotification.count({ where: { consentId } })).toBe(0);
    expect(await server.db.oidcPayload.count({ where: { OR: [{ grantId }, { type: "Grant", id: grantId }] } })).toBe(0);
    const refreshed = await watchedFlow.refresh(token.refresh_token);
    expect(refreshed.status).toBe(400);
    expect(refreshed.body.error).toBe("invalid_grant");
    expect(await watchedFlow.introspect(token.access_token)).toMatchObject({ status: 200, body: { active: false } });
  });

  it("revokes the consent and notifies the third party when a rotated refresh token is used again", async () => {
    const watched = await TestThirdParty.create();
    await watched.register(server, { notification_uri: "http://127.0.0.1:9/consent-events" });
    await watched.transition(server, "enable");
    const watchedFlow = createFlow(server, watched, customer);
    const { token, consentId } = await watchedFlow.grantConsent(consentDetail(), { scope: "openid offline_access customer_data", prompt: "consent" });
    const grantId = (await server.consents.get(consentId)).grantId!;

    const where = { type_id: { type: "RefreshToken", id: token.refresh_token } };
    const stored = await server.db.oidcPayload.findUniqueOrThrow({ where });
    const payload = stored.payload as { iat: number; exp: number };
    const remaining = payload.exp - Math.floor(Date.now() / 1000);
    await server.db.oidcPayload.update({ where, data: { payload: { ...payload, iat: payload.exp - 4 * remaining } } });

    const rotated = await watchedFlow.refresh(token.refresh_token);
    expect(rotated.status).toBe(200);
    expect(rotated.body.refresh_token).toEqual(expect.any(String));
    expect(rotated.body.refresh_token).not.toBe(token.refresh_token);
    expect((await server.consents.get(consentId)).status).toBe("ACTIVE");

    const replay = await watchedFlow.refresh(token.refresh_token);
    expect(replay.status).toBe(400);
    expect(replay.body.error).toBe("invalid_grant");

    const detail = await server.consents.get(consentId);
    expect(detail.status).toBe("REVOKED");
    expect(detail.statusHistory.at(-1)).toMatchObject({
      fromStatus: "ACTIVE",
      toStatus: "REVOKED",
      actor: "system:authorization_server",
      reason: "refresh_token_replay",
    });
    expect(await server.accessLog.list({ consentId, eventType: "consent.revoked" }, { limit: 5 })).toMatchObject([
      {
        outcome: "ALLOWED",
        reason: "refresh_token_replay",
        clientId: watched.clientId,
        subjectId: customer.id,
        details: { from: "active", to: "revoked", actor: "system:authorization_server" },
      },
    ]);
    expect(await server.accessLog.verify()).toMatchObject({ intact: true });

    const notifications = await server.db.consentNotification.findMany({ where: { consentId } });
    expect(notifications).toMatchObject([{ consentStatus: "REVOKED", reason: "refresh_token_replay", status: "PENDING" }]);
    await server.db.consentNotification.updateMany({ where: { consentId }, data: { status: "FAILED", lastError: "test_cleanup" } });

    expect(await server.provider.Grant.find(grantId)).toBeUndefined();
    const afterReplay = await watchedFlow.refresh(rotated.body.refresh_token);
    expect(afterReplay.status).toBe(400);
    expect(afterReplay.body.error).toBe("invalid_grant");
    expect(await watchedFlow.introspect(rotated.body.access_token)).toMatchObject({ status: 200, body: { active: false } });
  });

  it("refuses new tokens on a grant whose consent is no longer active", async () => {
    const { token, consentId } = await grantWithRefresh();
    await server.db.consent.update({ where: { id: consentId }, data: { status: "SUSPENDED" } });
    const refreshed = await flow.refresh(token.refresh_token);
    expect(refreshed.status).toBe(400);
    expect(refreshed.body.error).toBe("invalid_grant");
    expect(server.events.at(-1)?.detail).toBe("consent is not active (consent_suspended)");
    expect((await flow.introspect(token.access_token)).body).toEqual({ active: false });
    const denied = await server.accessLog.list({ consentId, eventType: "token.denied" }, { limit: 5 });
    expect(denied).toHaveLength(1);
    expect(denied[0]).toMatchObject({ outcome: "DENIED", reason: "consent_suspended", clientId: tpp.clientId, subjectId: customer.id });
  });
});

describe("third-party consent API authentication", () => {
  let consentId: string;
  let apiToken: string;

  beforeAll(async () => {
    consentId = (await grantDirectly(server.consents, customer.id, tpp.clientId)).id;
    apiToken = await clientCredentialsToken();
  });

  const path = () => `/open-finance/consents/${consentId}`;

  it("requires a DPoP-bound token", async () => {
    const response = await fetch(`${server.baseUrl}${path()}`);
    expect(response.status).toBe(401);
    expect(response.headers.get("www-authenticate")).toBe('DPoP algs="ES256 PS256", error="invalid_token"');
    expect(await response.json()).toMatchObject({ error: "invalid_token" });
  });

  it("rejects the bearer scheme for a DPoP-bound token", async () => {
    const { status, body } = await callApi(server, tpp, "GET", path(), apiToken, { scheme: "Bearer" });
    expect(status).toBe(401);
    expect(body.error).toBe("invalid_token");
  });

  it.each([
    ["for another URL", { htu: "https://elsewhere.example/open-finance/consents" }, "DPoP proof htu mismatch"],
    ["for another method", { htm: "DELETE" }, "DPoP proof htm mismatch"],
    ["that is stale", { iat: Math.floor(Date.now() / 1000) - 600 }, "DPoP proof iat is not recent enough"],
    ["for another token", { ath: "AAAA" }, "DPoP proof ath mismatch"],
  ])("rejects a proof %s", async (_label, overrides, description) => {
    const url = `${server.baseUrl}${path()}`;
    const proof = await tpp.dpopProof("GET", url, apiToken, overrides);
    const { status, body } = await callApi(server, tpp, "GET", path(), apiToken, { proof });
    expect(status).toBe(401);
    expect(body).toMatchObject({ error: "invalid_dpop_proof", error_description: description });
  });

  it("rejects a proof signed with a key the token is not bound to", async () => {
    const stranger = await TestThirdParty.create();
    const proof = await stranger.dpopProof("GET", `${server.baseUrl}${path()}`, apiToken);
    const { status, body } = await callApi(server, tpp, "GET", path(), apiToken, { proof });
    expect(status).toBe(401);
    expect(body).toMatchObject({ error: "invalid_token", error_description: "The access token is not bound to this DPoP key" });
  });

  it("rejects a replayed proof", async () => {
    const proof = await tpp.dpopProof("GET", `${server.baseUrl}${path()}`, apiToken);
    expect((await callApi(server, tpp, "GET", path(), apiToken, { proof })).status).toBe(200);
    const replay = await callApi(server, tpp, "GET", path(), apiToken, { proof });
    expect(replay.status).toBe(401);
    expect(replay.body).toMatchObject({ error: "invalid_dpop_proof", error_description: "DPoP proof was already used" });
  });

  it("requires the consents scope", async () => {
    const { token } = await flow.grantConsent();
    const { status, body } = await callApi(server, tpp, "GET", path(), token.access_token);
    expect(status).toBe(403);
    expect(body).toMatchObject({ error: "insufficient_scope" });
  });

  it("hides other third parties' consents and records the attempt", async () => {
    const other = await TestThirdParty.create();
    await other.register(server);
    await other.transition(server, "enable");
    const otherToken = await clientCredentialsToken(other);

    const read = await callApi(server, other, "GET", path(), otherToken);
    expect(read.status).toBe(404);
    expect(read.body).toMatchObject({ error: "consent_not_found" });
    const terminate = await callApi(server, other, "DELETE", path(), otherToken);
    expect(terminate.status).toBe(404);
    expect((await server.consents.get(consentId)).status).toBe("ACTIVE");

    const attempts = await server.accessLog.list({ consentId, thirdPartyId: other.thirdPartyId }, { limit: 5 });
    expect(attempts.map((entry) => [entry.eventType, entry.outcome, entry.reason])).toEqual([
      ["consent.read", "DENIED", "consent_not_owned"],
      ["consent.revoked", "DENIED", "consent_not_owned"],
    ]);
  });

  it("stops serving a third party as soon as it is suspended", async () => {
    const other = await TestThirdParty.create();
    await other.register(server);
    await other.transition(server, "enable");
    const otherToken = await clientCredentialsToken(other);
    await other.transition(server, "suspend", "Revisión de seguridad");
    const { status, body } = await callApi(server, other, "GET", path(), otherToken);
    expect(status).toBe(401);
    expect(body.error).toBe("invalid_token");
  });
});

describe("administrator consent queries", () => {
  it("lists and filters consents without personal data beyond the subject id", async () => {
    const subject = (server.dataSource as SimulatedCustomerDataSource).snapshot().customers[3]!;
    const first = await grantDirectly(server.consents, subject.id, tpp.clientId);
    const second = await grantDirectly(server.consents, subject.id, tpp.clientId, { purpose: "personal_finance_management" });
    await server.consents.revoke(first.id, { kind: "consumer", subjectId: subject.id });

    const all = (await (await server.admin(`/consents?subject_id=${subject.id}`)).json()) as Record<string, any>;
    expect(all.data.map((consent: { consent_id: string }) => consent.consent_id)).toEqual([second.id, first.id]);
    expect(Object.keys(all.data[0]).sort()).toEqual(
      [
        "client_id",
        "consent_id",
        "created_at",
        "data_categories",
        "expires_at",
        "purpose",
        "purpose_description",
        "status",
        "status_changed_at",
        "subject_id",
        "third_party_id",
        "valid_from",
      ].sort(),
    );
    expect(JSON.stringify(all)).not.toContain(subject.documentNumber);

    const revoked = (await (await server.admin(`/consents?subject_id=${subject.id}&status=revoked`)).json()) as Record<string, any>;
    expect(revoked.data.map((consent: { consent_id: string }) => consent.consent_id)).toEqual([first.id]);
    const byPurpose = (await (await server.admin(`/consents?subject_id=${subject.id}&purpose=personal_finance_management`)).json()) as Record<string, any>;
    expect(byPurpose.data.map((consent: { consent_id: string }) => consent.consent_id)).toEqual([second.id]);

    const page1 = (await (await server.admin(`/consents?subject_id=${subject.id}&limit=1`)).json()) as Record<string, any>;
    expect(page1).toMatchObject({ data: [{ consent_id: second.id }], next_before: second.id });
    const page2 = (await (await server.admin(`/consents?subject_id=${subject.id}&limit=1&before=${page1.next_before}`)).json()) as Record<string, any>;
    expect(page2.data.map((consent: { consent_id: string }) => consent.consent_id)).toEqual([first.id]);

    const invalid = await server.admin("/consents?status=paused");
    expect(invalid.status).toBe(400);
    expect(await invalid.json()).toMatchObject({ error: "validation_failed", details: [{ path: "status" }] });
  });

  it("shows a consent with its evidence and history, and its access history", async () => {
    const { consentId } = await flow.grantConsent();
    const detail = (await (await server.admin(`/consents/${consentId}`)).json()) as Record<string, any>;
    expect(detail.evidence).toMatchObject({ channel: "module_web", terms_version: "2026-11", presented: { application: "Comparador de Créditos" } });
    expect(detail.status_history.map((change: { to: string }) => change.to)).toEqual(["requested", "active"]);

    const log = (await (await server.admin(`/access-log?consent_id=${consentId}`)).json()) as Record<string, any>;
    expect(log.data.map((entry: { event_type: string }) => entry.event_type)).toEqual(["consent.requested", "consent.granted", "token.issued"]);
    expect(log.data[1]).toMatchObject({ outcome: "allowed", consent_id: consentId, previous_hash: log.data[1].previous_hash, hash: expect.stringMatching(/^[0-9a-f]{64}$/) });

    expect((await server.admin("/consents/not-a-uuid")).status).toBe(404);
    expect((await fetch(`${server.baseUrl}/admin/consents`)).status).toBe(401);
  });
});

describe("consent screen protection", () => {
  it("does not accept a decision without the anti-forgery token of its own session", async () => {
    const { browser, interaction } = await flow.startAuthorization();
    const consentStep = await flow.login(browser, interaction);
    const other = await flow.startAuthorization();
    const otherToken = csrfToken(await (await other.browser.get(other.interaction)).text());

    const forms: Record<string, string>[] = [{}, { csrf_token: "forged" }, { csrf_token: otherToken }];
    for (const form of forms) {
      const response = await browser.post(`${consentStep}/confirm`, form);
      expect(response.status).toBe(403);
      expect(response.headers.get("content-type")).toMatch(/^text\/html/);
      expect(await response.text()).toContain("<code>csrf_token_invalid</code>");
    }
    const login = await other.browser.post(`${other.interaction}/login`, { document_type: customer.documentType, document_number: customer.documentNumber });
    expect(login.status).toBe(403);
    expect(await server.db.consentEvidence.count({ where: { sessionReference: consentStep.split("/").at(-1) } })).toBe(0);
  });
});
