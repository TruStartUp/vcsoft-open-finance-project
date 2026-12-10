import { createServer, type IncomingHttpHeaders, type Server } from "node:http";
import type { AddressInfo } from "node:net";
import { createLocalJWKSet, decodeJwt, jwtVerify, type JWTPayload } from "jose";
import { afterAll, afterEach, beforeAll, describe, expect, it } from "vitest";
import { ConsentService } from "../src/consents/consent-service.js";
import type { Customer } from "../src/data-source/index.js";
import type { SimulatedCustomerDataSource } from "../src/data-source/simulated/simulated-customer-data-source.js";
import { withTransaction } from "../src/db.js";
import type { ExchangeProfile } from "../src/exchange/profile.js";
import { createLogger } from "../src/logger.js";
import { ConsentNotificationDispatcher, type DispatcherSettings } from "../src/notifications/dispatcher.js";
import { createConsentNotificationOutbox } from "../src/notifications/outbox.js";
import { registrationInputSchema } from "../src/registry/schemas.js";
import { DAY_MS } from "./helpers/authorization-flow.js";
import { grantDirectly } from "./helpers/consents.js";
import { flatProfile } from "./helpers/flat-profile.js";
import { expectConforms } from "./helpers/openapi.js";
import { startTestServer, type TestServer } from "./helpers/server.js";
import { TestThirdParty } from "./helpers/third-party.js";

interface Received {
  headers: IncomingHttpHeaders;
  body: string;
}

class Receiver {
  readonly requests: Received[] = [];
  responses: number[] = [];
  delayMs = 0;
  hang = false;

  private constructor(
    private readonly server: Server,
    readonly url: string,
  ) {}

  static async start(): Promise<Receiver> {
    const server = createServer();
    await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
    const receiver = new Receiver(server, `http://127.0.0.1:${(server.address() as AddressInfo).port}/consent-events`);
    server.on("request", (req, res) => {
      const chunks: Buffer[] = [];
      req.on("data", (chunk: Buffer) => chunks.push(chunk));
      req.on("end", () => {
        receiver.requests.push({ headers: req.headers, body: Buffer.concat(chunks).toString("utf8") });
        if (receiver.hang) return;
        setTimeout(() => res.writeHead(receiver.responses.shift() ?? 202).end(), receiver.delayMs);
      });
    });
    return receiver;
  }

  close(): Promise<void> {
    this.server.closeAllConnections();
    return new Promise((resolve) => this.server.close(() => resolve()));
  }
}

const SETTINGS: DispatcherSettings = {
  maxAttempts: 5,
  retryBaseSeconds: 30,
  retryMaxSeconds: 3600,
  timeoutSeconds: 5,
  pollIntervalSeconds: 5,
  allowedHosts: [],
  allowPrivateTargets: true,
};

let server: TestServer;
let receiver: Receiver;
let tpp: TestThirdParty;
let customer: Customer;
let clock: Date;

function dispatcher(settings: Partial<DispatcherSettings> = {}, profile: ExchangeProfile = server.profile) {
  return new ConsentNotificationDispatcher({
    db: server.db,
    accessLog: server.accessLog,
    signer: server.notificationSigner,
    profile,
    eventNamespace: `${server.baseUrl}/open-finance/events`,
    settings: { ...SETTINGS, ...settings },
    logger: createLogger("silent"),
    now: () => clock,
  });
}

async function enabledThirdParty(notificationUri?: string): Promise<TestThirdParty> {
  const client = await TestThirdParty.create();
  await client.register(server, notificationUri ? { notification_uri: notificationUri } : {});
  await client.transition(server, "enable");
  return client;
}

async function revokedByConsumer(client: TestThirdParty = tpp) {
  const consent = await grantDirectly(server.consents, customer.id, client.clientId);
  await server.consents.revoke(consent.id, { kind: "consumer", subjectId: customer.id });
  return consent;
}

const notificationsOf = (consentId: string) => server.db.consentNotification.findMany({ where: { consentId }, orderBy: { id: "asc" } });

const advance = (seconds: number) => {
  clock = new Date(clock.getTime() + seconds * 1000);
};

beforeAll(async () => {
  server = await startTestServer();
  receiver = await Receiver.start();
  tpp = await enabledThirdParty(receiver.url);
  customer = (server.dataSource as SimulatedCustomerDataSource).snapshot().customers[4]!;
});

afterAll(async () => {
  await receiver.close();
  await server.close();
});

afterEach(async () => {
  receiver.requests.length = 0;
  receiver.responses = [];
  receiver.delayMs = 0;
  receiver.hang = false;
  await server.db.consentNotification.updateMany({ where: { status: "PENDING" }, data: { status: "FAILED", lastError: "test_cleanup" } });
});

describe("consent notifications", () => {
  it("notifies the third party when the consumer revokes, signed with a key it can verify", async () => {
    clock = new Date(Date.now() + 1000);
    const consent = await revokedByConsumer();
    const [queued] = await notificationsOf(consent.id);
    expect(queued).toMatchObject({ status: "PENDING", consentStatus: "REVOKED", reason: "revoked_by_consumer", attempts: 0 });

    await dispatcher().runOnce();
    expect(receiver.requests).toHaveLength(1);
    const [delivery] = receiver.requests;
    expect(delivery!.headers["content-type"]).toBe("application/secevent+jwt");

    const jwks = (await (await fetch(`${server.baseUrl}/open-finance/notifications/jwks`)).json()) as { keys: Record<string, unknown>[] };
    expectConforms("GET", "/open-finance/notifications/jwks", 200, jwks);
    expect(jwks.keys.every((key) => !("d" in key))).toBe(true);
    const { payload, protectedHeader } = await jwtVerify(delivery!.body, createLocalJWKSet(jwks as never), {
      issuer: server.baseUrl,
      audience: tpp.clientId,
      typ: "secevent+jwt",
      algorithms: ["ES256"],
    });
    expect(protectedHeader.kid).toBe("test-notification-key");
    expect(payload).toMatchObject({
      jti: queued!.id,
      events: {
        [`${server.baseUrl}/open-finance/events/consent-status-changed`]: {
          consent_id: consent.id,
          status: "revoked",
          reason: "revoked_by_consumer",
          occurred_at: queued!.occurredAt.toISOString(),
        },
      },
    });

    const oauthKeys = (await (await fetch(`${server.config.issuer}/jwks`)).json()) as { keys: never[] };
    await expect(jwtVerify(delivery!.body, createLocalJWKSet({ keys: oauthKeys.keys }))).rejects.toThrow();

    const [delivered] = await notificationsOf(consent.id);
    expect(delivered).toMatchObject({ status: "DELIVERED", attempts: 1, lastResponseStatus: 202, lastError: null, deliveredAt: clock });
    const events = await server.accessLog.list({ consentId: consent.id, eventType: "notification.delivered" }, { limit: 5 });
    expect(events).toMatchObject([
      {
        outcome: "ALLOWED",
        thirdPartyId: tpp.thirdPartyId,
        clientId: tpp.clientId,
        subjectId: customer.id,
        details: { notification_id: queued!.id, consent_status: "revoked", attempts: 1, http_status: 202 },
      },
    ]);

    const listed = await server.admin(`/consent-notifications?consent_id=${consent.id}`);
    const body = (await listed.json()) as Record<string, any>;
    expectConforms("GET", "/admin/consent-notifications", 200, body);
    expect(body.data).toMatchObject([{ notification_id: queued!.id, status: "delivered", consent_status: "revoked", attempts: 1 }]);
  });

  it("retries with exponential backoff, always with the same jti, until the receiver accepts", async () => {
    clock = new Date(Date.now() + 1000);
    const worker = dispatcher();
    const consent = await revokedByConsumer();
    receiver.responses = [503, 500, 202];

    await worker.runOnce();
    let [row] = await notificationsOf(consent.id);
    expect(row).toMatchObject({ status: "PENDING", attempts: 1, lastResponseStatus: 503, lastError: "http_503" });
    expect(row!.nextAttemptAt.getTime() - clock.getTime()).toBe(30_000);

    advance(29);
    await worker.runOnce();
    expect(receiver.requests).toHaveLength(1);

    advance(1);
    await worker.runOnce();
    [row] = await notificationsOf(consent.id);
    expect(row).toMatchObject({ status: "PENDING", attempts: 2, lastError: "http_500" });
    expect(row!.nextAttemptAt.getTime() - clock.getTime()).toBe(60_000);

    advance(60);
    await worker.runOnce();
    [row] = await notificationsOf(consent.id);
    expect(row).toMatchObject({ status: "DELIVERED", attempts: 3, lastResponseStatus: 202 });

    advance(3600);
    await worker.runOnce();
    expect(receiver.requests).toHaveLength(3);
    expect(new Set(receiver.requests.map((request) => decodeJwt(request.body).jti))).toEqual(new Set([row!.id]));
    expect([1, 2, 3, 4, 5, 6, 7, 8].map((attempt) => worker.retryDelaySeconds(attempt))).toEqual([30, 60, 120, 240, 480, 960, 1920, 3600]);
  });

  it("gives up after the configured attempts, records it, and an administrator can queue it again", async () => {
    clock = new Date(Date.now() + 1000);
    const worker = dispatcher({ maxAttempts: 2 });
    const consent = await revokedByConsumer();
    receiver.responses = [500, 500];

    await worker.runOnce();
    advance(30);
    await worker.runOnce();
    const [failed] = await notificationsOf(consent.id);
    expect(failed).toMatchObject({ status: "FAILED", attempts: 2, lastError: "http_500" });
    const log = await server.accessLog.list({ consentId: consent.id, eventType: "notification.failed" }, { limit: 5 });
    expect(log).toMatchObject([{ outcome: "DENIED", reason: "http_500", details: { notification_id: failed!.id, attempts: 2 } }]);

    const retried = await server.admin(`/consent-notifications/${failed!.id}/retry`, { method: "POST" });
    expect(retried.status).toBe(200);
    const body = (await retried.json()) as Record<string, any>;
    expectConforms("POST", "/admin/consent-notifications/{id}/retry", 200, body);
    expect(body).toMatchObject({ notification_id: failed!.id, status: "pending", attempts: 0 });
    const requeued = await server.accessLog.list({ consentId: consent.id, eventType: "notification.requeued" }, { limit: 5 });
    expect(requeued).toMatchObject([
      {
        outcome: "ALLOWED",
        reason: "requeued_by_admin",
        thirdPartyId: tpp.thirdPartyId,
        clientId: tpp.clientId,
        subjectId: customer.id,
        details: { notification_id: failed!.id, actor: "admin:officer-1", previous_attempts: 2, previous_error: "http_500" },
      },
    ]);
    expect((await server.accessLog.verify()).intact).toBe(true);

    clock = new Date(Date.now() + 1000);
    await worker.runOnce();
    const [delivered] = await notificationsOf(consent.id);
    expect(delivered).toMatchObject({ status: "DELIVERED", attempts: 1 });
    expect(decodeJwt(receiver.requests.at(-1)!.body).jti).toBe(failed!.id);

    const again = await server.admin(`/consent-notifications/${failed!.id}/retry`, { method: "POST" });
    expect(again.status).toBe(409);
    expect(await server.accessLog.list({ consentId: consent.id, eventType: "notification.requeued" }, { limit: 5 })).toHaveLength(1);
    expect(await again.json()).toMatchObject({ error: "invalid_status_transition", details: { from: "delivered", to: "pending" } });
    const unknown = await server.admin("/consent-notifications/018f0000-0000-7000-8000-000000000000/retry", { method: "POST" });
    expect(unknown.status).toBe(404);
    expect(await unknown.json()).toMatchObject({ error: "notification_not_found" });
  });

  it("counts a receiver that does not answer in time as a failed attempt", async () => {
    clock = new Date(Date.now() + 1000);
    const consent = await revokedByConsumer();
    receiver.hang = true;
    await dispatcher({ timeoutSeconds: 1 }).runOnce();
    const [row] = await notificationsOf(consent.id);
    expect(row).toMatchObject({ status: "PENDING", attempts: 1, lastError: "timeout", lastResponseStatus: null });
  });

  it("attempts a claimed batch at once, so one slow receiver does not outlast the lease of the rest", async () => {
    clock = new Date(Date.now() + 1000);
    const consents = [await revokedByConsumer(), await revokedByConsumer(), await revokedByConsumer()];
    receiver.hang = true;
    const started = performance.now();
    const summary = await dispatcher({ timeoutSeconds: 1 }).runOnce();
    const elapsed = performance.now() - started;
    expect(summary).toMatchObject({ claimed: 3, retrying: 3 });
    expect(elapsed).toBeLessThan(2_000);
    for (const consent of consents) expect((await notificationsOf(consent.id))[0]).toMatchObject({ status: "PENDING", attempts: 1, lastError: "timeout" });
  });

  it("delivers a notification once even when several workers run at the same time", async () => {
    clock = new Date(Date.now() + 1000);
    const consent = await revokedByConsumer();
    receiver.delayMs = 200;
    const summaries = await Promise.all([dispatcher().runOnce(), dispatcher().runOnce(), dispatcher().runOnce()]);
    expect(summaries.reduce((total, summary) => total + summary.delivered, 0)).toBe(1);
    expect(receiver.requests).toHaveLength(1);
    const [row] = await notificationsOf(consent.id);
    expect(row).toMatchObject({ status: "DELIVERED", attempts: 1 });
  });

  it("enqueues at most one notification per status change", async () => {
    const consent = await revokedByConsumer();
    const [row] = await notificationsOf(consent.id);
    const change = await server.db.consentStatusChange.findUniqueOrThrow({ where: { id: row!.statusChangeId } });
    const record = await server.consents.get(consent.id);
    const enqueue = createConsentNotificationOutbox();
    await withTransaction(server.db, (tx) =>
      enqueue(tx, { consent: record, from: "ACTIVE", to: "REVOKED", reason: change.reason!, noticeReason: change.reason!, actor: change.actor, statusChangeId: change.id, occurredAt: change.occurredAt }),
    );
    expect(await notificationsOf(consent.id)).toHaveLength(1);
  });

  it("shapes the notification with the active exchange profile", async () => {
    clock = new Date(Date.now() + 1000);
    const consent = await revokedByConsumer();
    await dispatcher({}, flatProfile).runOnce();
    expect(decodeJwt(receiver.requests[0]!.body) as JWTPayload).toMatchObject({
      aud: tpp.clientId,
      events: { "urn:test:consent": { id: consent.id, state: "REVOKED" } },
    });
  });
});

describe("which terminations are notified", () => {
  it("notifies an administrator revocation, an expiry and a suspension", async () => {
    const byAdmin = await grantDirectly(server.consents, customer.id, tpp.clientId);
    const revoked = await server.admin(`/consents/${byAdmin.id}/revoke`, { body: { reason: "Fraud review requested by the entity" } });
    expect(revoked.status).toBe(200);
    expect(await notificationsOf(byAdmin.id)).toMatchObject([{ consentStatus: "REVOKED", reason: "revoked_by_entity" }]);

    const shortLived = await grantDirectly(server.consents, customer.id, tpp.clientId, { expires_at: new Date(Date.now() + 2 * DAY_MS).toISOString() });
    const later = new ConsentService(server.db, server.accessLog, () => new Date(Date.now() + 3 * DAY_MS), createConsentNotificationOutbox());
    expect(await later.expireDue()).toBeGreaterThanOrEqual(1);
    expect(await notificationsOf(shortLived.id)).toMatchObject([{ consentStatus: "EXPIRED", reason: "validity_ended" }]);

    const suspended = await enabledThirdParty(receiver.url);
    const held = await grantDirectly(server.consents, customer.id, suspended.clientId);
    await suspended.transition(server, "suspend", "Security incident under review");
    expect(await notificationsOf(held.id)).toMatchObject([{ consentStatus: "SUSPENDED", reason: "third_party_suspended" }]);
  });

  it("notifies the reactivation when the third party is enabled again, and delivers it", async () => {
    const paused = await enabledThirdParty(receiver.url);
    const held = await grantDirectly(server.consents, customer.id, paused.clientId);
    await paused.transition(server, "suspend", "Security incident under review");
    await paused.transition(server, "enable", "Incident closed");
    const rows = await notificationsOf(held.id);
    expect(rows).toMatchObject([
      { consentStatus: "SUSPENDED", reason: "third_party_suspended" },
      { consentStatus: "ACTIVE", reason: "third_party_reenabled" },
    ]);

    clock = new Date(Date.now() + 1000);
    await dispatcher().runOnce();
    const events = receiver.requests.map((request) => decodeJwt(request.body)).filter((claims) => claims.aud === paused.clientId);
    expect(events.map((claims) => Object.values(claims.events as Record<string, { status: string }>)[0]!.status)).toEqual(["suspended", "active"]);
    expect(await notificationsOf(held.id)).toMatchObject([{ status: "DELIVERED" }, { status: "DELIVERED" }]);
    const listed = (await (await server.admin(`/consent-notifications?consent_id=${held.id}`)).json()) as Record<string, any>;
    expectConforms("GET", "/admin/consent-notifications", 200, listed);
    expect(listed.data.map((row: Record<string, string>) => row.consent_status)).toEqual(["active", "suspended"]);
  });

  it("tells the third party a catalogued reason and keeps the officer's own words internal", async () => {
    const note = "Customer called the contact centre about a suspicious charge";
    const byAdmin = await grantDirectly(server.consents, customer.id, tpp.clientId);
    expect((await server.admin(`/consents/${byAdmin.id}/revoke`, { body: { reason: note } })).status).toBe(200);
    const suspended = await enabledThirdParty(receiver.url);
    const held = await grantDirectly(server.consents, customer.id, suspended.clientId);
    const suspension = "Internal audit of the third party's controls";
    await suspended.transition(server, "suspend", suspension);

    clock = new Date(Date.now() + 1000);
    await dispatcher().runOnce();
    const delivered = receiver.requests.map((request) => decodeJwt(request.body));
    const notice = (consentId: string) =>
      delivered.map((claims) => Object.values(claims.events as Record<string, Record<string, string>>)[0]!).find((event) => event.consent_id === consentId);
    expect(notice(byAdmin.id)).toMatchObject({ status: "revoked", reason: "revoked_by_entity" });
    expect(notice(held.id)).toMatchObject({ status: "suspended", reason: "third_party_suspended" });
    for (const request of receiver.requests) {
      expect(JSON.stringify(decodeJwt(request.body))).not.toContain(note);
      expect(JSON.stringify(decodeJwt(request.body))).not.toContain(suspension);
    }

    const history = (await (await server.admin(`/consents/${byAdmin.id}`)).json()) as Record<string, any>;
    expect(history.status_history.at(-1)).toMatchObject({ to: "revoked", reason: note });
    const [entry] = await server.accessLog.list({ consentId: byAdmin.id, eventType: "consent.revoked" }, { limit: 5 });
    expect(entry).toMatchObject({ reason: note });
    expect(await server.accessLog.verify()).toMatchObject({ intact: true });
  });

  it("does not notify the third party of its own termination, nor applications without a notification URI", async () => {
    const own = await grantDirectly(server.consents, customer.id, tpp.clientId);
    await server.consents.revoke(own.id, { kind: "third_party", thirdPartyId: tpp.thirdPartyId, clientId: tpp.clientId });
    expect(await notificationsOf(own.id)).toEqual([]);

    const silent = await enabledThirdParty();
    const consent = await revokedByConsumer(silent);
    expect(await notificationsOf(consent.id)).toEqual([]);
  });
});

describe("notification URI registration", () => {
  const registration = (notification_uri: string) => ({
    legal_name: "Fintech de Pruebas S.A.S.",
    tax_id: "900123456-8",
    contact_email: "integraciones@tpp.example",
    application: { client_name: "Comparador", grant_types: ["client_credentials"], jwks_uri: "https://tpp.example/jwks", notification_uri },
  });

  it.each([
    ["https://tpp.example/hooks", true, true],
    ["http://127.0.0.1:9000/hooks", true, false],
    ["http://tpp.example/hooks", false, false],
    ["https://tpp.example/hooks#fragment", false, false],
    ["https://10.1.2.3/hooks", true, false],
    ["https://localhost/hooks", true, false],
    ["https://user:secret@tpp.example/hooks", false, false],
  ])("accepts %s outside production: %s, in production: %s", (uri, outside, production) => {
    expect(registrationInputSchema({ allowedHosts: [], allowPrivateTargets: true }).safeParse(registration(uri)).success).toBe(outside);
    expect(registrationInputSchema({ allowedHosts: [], allowPrivateTargets: false }).safeParse(registration(uri)).success).toBe(production);
  });

  it("returns the notification URI with the application", async () => {
    const response = await server.admin(`/third-parties/${tpp.thirdPartyId}`);
    const body = (await response.json()) as Record<string, any>;
    expectConforms("GET", "/admin/third-parties/{id}", 200, body);
    expect(body.applications[0].notification_uri).toBe(receiver.url);
  });
});
