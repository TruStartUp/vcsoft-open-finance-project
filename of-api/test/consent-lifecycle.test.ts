import { setTimeout as sleep } from "node:timers/promises";
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it } from "vitest";
import { ConsentService } from "../src/consents/consent-service.js";
import { CONSENT_TRANSITIONS } from "../src/consents/lifecycle.js";
import type { Customer } from "../src/data-source/index.js";
import type { SimulatedCustomerDataSource } from "../src/data-source/simulated/simulated-customer-data-source.js";
import { DAY_MS, consentDetail, createFlow, csrfToken, location, pkce } from "./helpers/authorization-flow.js";
import { decision, grantDirectly } from "./helpers/consents.js";
import { startTestServer, type TestServer } from "./helpers/server.js";
import { TestThirdParty } from "./helpers/third-party.js";

let server: TestServer;
let tpp: TestThirdParty;
let customer: Customer;
let flow: ReturnType<typeof createFlow>;

beforeAll(async () => {
  server = await startTestServer();
  tpp = await TestThirdParty.create();
  await tpp.register(server);
  await tpp.transition(server, "enable");
  customer = (server.dataSource as SimulatedCustomerDataSource).snapshot().customers[1]!;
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

const history = (changes: { fromStatus: string | null; toStatus: string; actor: string; reason: string | null }[]) =>
  changes.map(({ fromStatus, toStatus, actor, reason }) => ({ from: fromStatus, to: toStatus, actor, reason }));

async function enabledThirdParty() {
  const other = await TestThirdParty.create();
  await other.register(server);
  await other.transition(server, "enable");
  return other;
}

describe("granting a consent", () => {
  it("creates the consent, its evidence and an unambiguous link to the grant in the same decision", async () => {
    const detail = consentDetail();
    const started = Date.now();
    const { browser, interaction, verifier } = await flow.startAuthorization(detail);
    const consentStep = await flow.login(browser, interaction);
    const callback = await flow.approve(browser, consentStep, { "user-agent": "NavegadorDePrueba/1.0" });
    const token = await flow.exchangeCode(callback.searchParams.get("code")!, verifier);
    expect(token.status).toBe(200);
    const consentId = token.body.authorization_details[0].consent_id as string;

    const consent = await server.consents.get(consentId);
    expect(consent).toMatchObject({
      subjectId: customer.id,
      thirdPartyId: tpp.thirdPartyId,
      application: { clientId: tpp.clientId },
      purpose: "credit_portability_assessment",
      purposeDescription: "Estudiar el traslado de tu crédito de consumo",
      dataCategories: ["customer_profile", "consumer_loans"],
      validUntil: new Date(detail.expires_at),
      status: "ACTIVE",
      authorizationDetails: detail,
    });
    expect(consent.validFrom!.getTime()).toBeGreaterThanOrEqual(started);

    const accessToken = await server.provider.AccessToken.find(token.body.access_token);
    expect(accessToken!.grantId).toBe(consent.grantId);
    const grant = await server.provider.Grant.find(consent.grantId!);
    expect(grant).toMatchObject({ accountId: customer.id, clientId: tpp.clientId, rar: [{ ...detail, consent_id: consentId }] });

    expect(consent.evidence).toMatchObject({
      channel: "MODULE_WEB",
      termsVersion: "2026-11",
      sessionReference: consentStep.split("/").at(-1),
      userAgent: "NavegadorDePrueba/1.0",
      ipAddress: expect.stringMatching(/127\.0\.0\.1$/),
      presented: {
        third_party: { legal_name: "Fintech de Pruebas S.A.S.", tax_id: expect.stringMatching(/^9\d{8}-\d$/) },
        application: "Comparador de Créditos",
        purpose: {
          code: "credit_portability_assessment",
          label: "Estudio de portabilidad de tu crédito",
          description: "Estudiar el traslado de tu crédito de consumo",
        },
        data_categories: [
          { code: "customer_profile", label: "Datos de identificación y contacto", description: expect.any(String) },
          { code: "consumer_loans", label: "Créditos de consumo y sus condiciones", description: expect.any(String) },
        ],
        valid_until: new Date(detail.expires_at).toISOString(),
        terms_version: "2026-11",
      },
    });
    expect(consent.evidence!.capturedAt.getTime()).toBeGreaterThanOrEqual(started);

    expect(history(consent.statusHistory)).toEqual([
      { from: null, to: "REQUESTED", actor: `third_party:${tpp.clientId}`, reason: "authorization_request" },
      { from: "REQUESTED", to: "ACTIVE", actor: "consumer", reason: "authorized_by_consumer" },
    ]);
    expect(consent.statusHistory[0]!.occurredAt.getTime()).toBeLessThanOrEqual(consent.statusHistory[1]!.occurredAt.getTime());

    const entries = await server.accessLog.list({ consentId }, { limit: 10 });
    expect(entries.map((entry) => [entry.eventType, entry.outcome])).toEqual([
      ["consent.requested", "ALLOWED"],
      ["consent.granted", "ALLOWED"],
      ["token.issued", "ALLOWED"],
    ]);
    expect(entries[2]).toMatchObject({
      thirdPartyId: tpp.thirdPartyId,
      clientId: tpp.clientId,
      subjectId: customer.id,
      dataCategories: ["customer_profile", "consumer_loans"],
      details: { grant_type: "authorization_code", scope: "customer_data", token_type: "DPoP" },
    });
  });

  it("records a rejection with its evidence and without a grant", async () => {
    const { browser, interaction } = await flow.startAuthorization();
    const consentStep = await flow.login(browser, interaction);
    const callback = await flow.reject(browser, consentStep);
    expect(callback.searchParams.get("error")).toBe("access_denied");

    const rejected = await server.db.consent.findFirstOrThrow({
      where: { evidence: { sessionReference: consentStep.split("/").at(-1) } },
      include: { evidence: true, statusHistory: { orderBy: { occurredAt: "asc" } } },
    });
    expect(rejected).toMatchObject({ status: "REJECTED", grantId: null, validFrom: null, subjectId: customer.id });
    expect(rejected.evidence).toMatchObject({ channel: "MODULE_WEB", termsVersion: "2026-11" });
    expect(history(rejected.statusHistory)).toEqual([
      { from: null, to: "REQUESTED", actor: `third_party:${tpp.clientId}`, reason: "authorization_request" },
      { from: "REQUESTED", to: "REJECTED", actor: "consumer", reason: "rejected_by_consumer" },
    ]);
    const entries = await server.accessLog.list({ consentId: rejected.id }, { limit: 10 });
    expect(entries.map((entry) => entry.eventType)).toEqual(["consent.requested", "consent.rejected"]);
  });

  it("records one decision per authorization session", async () => {
    const { browser, interaction } = await flow.startAuthorization();
    const consentStep = await flow.login(browser, interaction);
    const token = csrfToken(await (await browser.get(consentStep)).text());
    location(await browser.post(`${consentStep}/confirm`, { csrf_token: token }));
    const second = await browser.post(`${consentStep}/confirm`, { csrf_token: token });
    expect(second.status).toBe(409);
    expect(second.headers.get("content-type")).toMatch(/^text\/html/);
    expect(await second.text()).toContain("Ya respondiste esta solicitud");
    expect(await server.db.consentEvidence.count({ where: { sessionReference: consentStep.split("/").at(-1) } })).toBe(1);
  });

  it("refuses more than one consent detail in a single request", async () => {
    const { status, body } = await flow.pushAuthorizationRequest(tpp, {
      code_challenge: pkce().challenge,
      code_challenge_method: "S256",
      authorization_details: JSON.stringify([consentDetail(), consentDetail({ purpose: "personal_finance_management" })]),
    });
    expect(status).toBe(400);
    expect(body).toEqual({
      error: "invalid_authorization_details",
      error_description: "only one customer_data_access detail is allowed per request; each purpose needs its own consent",
    });
  });
});

describe("consent lifecycle", () => {
  it("allows exactly the transitions of the lifecycle", () => {
    const allowed = Object.entries(CONSENT_TRANSITIONS).flatMap(([from, targets]) => targets.map((to) => `${from}->${to}`));
    expect(allowed.sort()).toEqual(
      [
        "REQUESTED->ACTIVE",
        "REQUESTED->REJECTED",
        "ACTIVE->REVOKED",
        "ACTIVE->EXPIRED",
        "ACTIVE->SUSPENDED",
        "SUSPENDED->ACTIVE",
        "SUSPENDED->REVOKED",
        "SUSPENDED->EXPIRED",
      ].sort(),
    );
  });

  it("revokes an active consent once and refuses to revoke it again", async () => {
    const consent = await grantDirectly(server.consents, customer.id, tpp.clientId);
    const revoked = await server.consents.revoke(consent.id, { kind: "consumer", subjectId: customer.id });
    expect(revoked.status).toBe("REVOKED");
    await expect(server.consents.revoke(consent.id, { kind: "consumer", subjectId: customer.id })).rejects.toMatchObject({
      status: 409,
      code: "invalid_status_transition",
      details: { from: "revoked", to: "revoked", allowed: [] },
    });
    const detail = await server.consents.get(consent.id);
    expect(history(detail.statusHistory).at(-1)).toEqual({ from: "ACTIVE", to: "REVOKED", actor: "consumer", reason: "revoked_by_consumer" });
  });

  it("refuses to revoke a rejected consent", async () => {
    const rejected = await server.consents.reject(decision(customer.id, tpp.clientId));
    await expect(server.consents.revoke(rejected.id, { kind: "admin", actor: "admin:officer-1" }, { reason: "Prueba" })).rejects.toMatchObject({
      code: "invalid_status_transition",
      details: { from: "rejected", to: "revoked" },
    });
  });

  it("does not let a consumer revoke someone else's consent", async () => {
    const consent = await grantDirectly(server.consents, customer.id, tpp.clientId);
    await expect(server.consents.revoke(consent.id, { kind: "consumer", subjectId: "someone-else" })).rejects.toMatchObject({
      status: 404,
      code: "consent_not_found",
    });
    expect((await server.consents.get(consent.id)).status).toBe("ACTIVE");
  });

  it("refuses to activate a consent whose validity has already ended", async () => {
    await expect(server.consents.approve(decision(customer.id, tpp.clientId, { expires_at: new Date(Date.now() - 1000).toISOString() }), async () => "never"))
      .rejects.toMatchObject({ status: 400, code: "consent_request_expired" });
  });

  it("computes expiry when queried and records it on the next transition attempt", async () => {
    const consent = await grantDirectly(server.consents, customer.id, tpp.clientId, { expires_at: new Date(Date.now() + DAY_MS).toISOString() });
    const later = new ConsentService(server.db, server.accessLog, () => new Date(Date.now() + 2 * DAY_MS));
    const token = { grantId: consent.grantId!, clientId: tpp.clientId, accountId: customer.id };

    await expect(server.consents.assertConsentActive(token)).resolves.toMatchObject({ id: consent.id });
    expect(await later.checkToken(token)).toEqual({ active: false, reason: "consent_expired" });
    await expect(later.assertConsentActive(token)).rejects.toMatchObject({ status: 403, code: "consent_not_active", details: { reason: "consent_expired" } });

    await expect(later.revoke(consent.id, { kind: "consumer", subjectId: customer.id })).rejects.toMatchObject({
      code: "invalid_status_transition",
      details: { from: "expired", to: "revoked" },
    });
    const detail = await server.consents.get(consent.id);
    expect(detail.status).toBe("EXPIRED");
    expect(history(detail.statusHistory).at(-1)).toEqual({ from: "ACTIVE", to: "EXPIRED", actor: "system:expiry", reason: "validity_ended" });
  });

  it("rejects tokens that do not match the consent they point to", async () => {
    const consent = await grantDirectly(server.consents, customer.id, tpp.clientId);
    expect(await server.consents.checkToken(undefined)).toEqual({ active: false, reason: "token_not_active" });
    expect(await server.consents.checkToken({ clientId: tpp.clientId })).toEqual({ active: false, reason: "token_without_consent" });
    expect(await server.consents.checkToken({ grantId: "unknown", clientId: tpp.clientId, accountId: customer.id })).toEqual({
      active: false,
      reason: "consent_not_found",
    });
    expect(await server.consents.checkToken({ grantId: consent.grantId!, clientId: "other-client", accountId: customer.id })).toEqual({
      active: false,
      reason: "consent_mismatch",
    });
    expect(await server.consents.checkToken({ grantId: consent.grantId!, clientId: tpp.clientId, accountId: "other-customer" })).toEqual({
      active: false,
      reason: "consent_mismatch",
    });
  });
});

describe("cascades from the third-party lifecycle", () => {
  it("suspends active consents, revokes them on demand and reactivates only those still valid", async () => {
    const other = await enabledThirdParty();
    const lasting = await grantDirectly(server.consents, customer.id, other.clientId);
    const revokedMeanwhile = await grantDirectly(server.consents, customer.id, other.clientId);
    const shortLived = await grantDirectly(server.consents, customer.id, other.clientId, { expires_at: new Date(Date.now() + 1500).toISOString() });
    const alreadyRevoked = await grantDirectly(server.consents, customer.id, other.clientId);
    await server.consents.revoke(alreadyRevoked.id, { kind: "consumer", subjectId: customer.id });

    await other.transition(server, "suspend", "Revisión de seguridad");
    for (const consent of [lasting, revokedMeanwhile, shortLived]) {
      const detail = await server.consents.get(consent.id);
      expect(detail.status).toBe("SUSPENDED");
      expect(history(detail.statusHistory).at(-1)).toEqual({ from: "ACTIVE", to: "SUSPENDED", actor: "admin:officer-1", reason: "third_party_suspended" });
    }
    expect((await server.consents.get(alreadyRevoked.id)).status).toBe("REVOKED");

    await server.consents.revoke(revokedMeanwhile.id, { kind: "consumer", subjectId: customer.id });
    expect(history((await server.consents.get(revokedMeanwhile.id)).statusHistory).at(-1)).toMatchObject({ from: "SUSPENDED", to: "REVOKED" });

    await sleep(1600);
    await other.transition(server, "enable", "Revisión cerrada");
    expect(history((await server.consents.get(lasting.id)).statusHistory).at(-1)).toEqual({
      from: "SUSPENDED",
      to: "ACTIVE",
      actor: "admin:officer-1",
      reason: "third_party_reenabled",
    });
    expect(history((await server.consents.get(shortLived.id)).statusHistory).at(-1)).toEqual({
      from: "SUSPENDED",
      to: "EXPIRED",
      actor: "system:expiry",
      reason: "validity_ended",
    });
    expect((await server.consents.get(revokedMeanwhile.id)).status).toBe("REVOKED");

    const events = await server.accessLog.list({ consentId: lasting.id }, { limit: 10 });
    expect(events.map((entry) => entry.eventType)).toEqual(["consent.requested", "consent.granted", "consent.suspended", "consent.reactivated"]);
  });

  it("revokes active and suspended consents when the third party is revoked", async () => {
    const other = await enabledThirdParty();
    const active = await grantDirectly(server.consents, customer.id, other.clientId);
    await other.transition(server, "suspend", "Revisión de seguridad");
    const suspended = active;
    const third = await enabledThirdParty();
    const stillActive = await grantDirectly(server.consents, customer.id, third.clientId);

    await other.transition(server, "revoke", "Habilitación retirada");
    await third.transition(server, "revoke", "Habilitación retirada");

    expect(history((await server.consents.get(suspended.id)).statusHistory).at(-1)).toEqual({
      from: "SUSPENDED",
      to: "REVOKED",
      actor: "admin:officer-1",
      reason: "third_party_revoked",
    });
    expect(history((await server.consents.get(stillActive.id)).statusHistory).at(-1)).toEqual({
      from: "ACTIVE",
      to: "REVOKED",
      actor: "admin:officer-1",
      reason: "third_party_revoked",
    });
  });

  it("cuts the tokens of a suspended third party's consents and keeps the refresh token for reactivation", async () => {
    const other = await enabledThirdParty();
    const otherFlow = createFlow(server, other, customer);
    const { token, consentId } = await otherFlow.grantConsent(consentDetail(), { scope: "openid offline_access customer_data", prompt: "consent" });
    expect(token.refresh_token).toEqual(expect.any(String));
    const { grantId } = await server.consents.get(consentId);

    await other.transition(server, "suspend", "Revisión de seguridad");
    expect(await server.provider.AccessToken.find(token.access_token)).toBeUndefined();
    expect(await server.provider.RefreshToken.find(token.refresh_token)).toBeDefined();
    expect((await server.consents.get(consentId)).status).toBe("SUSPENDED");

    await other.transition(server, "enable", "Revisión cerrada");
    const refreshed = await otherFlow.refresh(token.refresh_token);
    expect(refreshed.status).toBe(200);
    expect(refreshed.body.authorization_details[0].consent_id).toBe(consentId);
    expect((await server.provider.AccessToken.find(refreshed.body.access_token))!.grantId).toBe(grantId);
  });
});

describe("maintenance", () => {
  it("records due expiries idempotently", async () => {
    const due = await grantDirectly(server.consents, customer.id, tpp.clientId, { expires_at: new Date(Date.now() + DAY_MS).toISOString() });
    const later = new ConsentService(server.db, server.accessLog, () => new Date(Date.now() + 400 * DAY_MS));

    expect(await later.expireDue()).toBeGreaterThanOrEqual(1);
    expect(await later.expireDue()).toBe(0);

    const detail = await server.consents.get(due.id);
    expect(detail.status).toBe("EXPIRED");
    expect(detail.statusHistory.filter((change) => change.toStatus === "EXPIRED")).toHaveLength(1);
    expect(await server.db.consent.count({ where: { status: { in: ["ACTIVE", "SUSPENDED"] } } })).toBe(0);
    expect((await server.accessLog.list({ consentId: due.id, eventType: "consent.expired" }, { limit: 10 })).length).toBe(1);
  });
});
