import type { LookupAddress } from "node:dns";
import { createServer, type IncomingHttpHeaders, type Server } from "node:http";
import type { AddressInfo } from "node:net";
import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import { ConfigError, loadConfig } from "../src/config.js";
import type { Customer } from "../src/data-source/index.js";
import type { SimulatedCustomerDataSource } from "../src/data-source/simulated/simulated-customer-data-source.js";
import { createLogger } from "../src/logger.js";
import { ConsentNotificationDispatcher } from "../src/notifications/dispatcher.js";
import { checkTargetUrl, hostAllowed, isPublicAddress, type TargetPolicy } from "../src/notifications/target-policy.js";
import { grantDirectly } from "./helpers/consents.js";
import { validEnv } from "./helpers/env.js";
import { startTestServer, type TestServer } from "./helpers/server.js";
import { TestThirdParty } from "./helpers/third-party.js";

const PRODUCTION: TargetPolicy = { allowedHosts: ["*.tpp.test"], allowPrivateTargets: false };
const DEVELOPMENT: TargetPolicy = { allowedHosts: [], allowPrivateTargets: true };

let server: TestServer;
let receiver: Server;
let port: number;
let received: { headers: IncomingHttpHeaders }[];
let tpp: TestThirdParty;
let customer: Customer;
let lookups: string[];

function resolverFor(table: Record<string, string[]>) {
  return async (hostname: string): Promise<LookupAddress[]> => {
    lookups.push(hostname);
    const addresses = table[hostname];
    if (!addresses) throw Object.assign(new Error(`getaddrinfo ENOTFOUND ${hostname}`), { code: "ENOTFOUND" });
    return addresses.map((address) => ({ address, family: address.includes(":") ? 6 : 4 }));
  };
}

async function notificationTo(target: string) {
  await server.db.application.update({ where: { clientId: tpp.clientId }, data: { notificationUri: target } });
  const consent = await grantDirectly(server.consents, customer.id, tpp.clientId);
  await server.consents.revoke(consent.id, { kind: "consumer", subjectId: customer.id });
  return consent.id;
}

async function dispatch(policy: TargetPolicy, table: Record<string, string[]>, consentId: string) {
  const dispatcher = new ConsentNotificationDispatcher({
    db: server.db,
    accessLog: server.accessLog,
    signer: server.notificationSigner,
    profile: server.profile,
    eventNamespace: `${server.baseUrl}/open-finance/events`,
    settings: { maxAttempts: 5, retryBaseSeconds: 30, retryMaxSeconds: 3600, timeoutSeconds: 3, pollIntervalSeconds: 5, ...policy },
    logger: createLogger("silent"),
    resolve: resolverFor(table),
  });
  await dispatcher.runOnce();
  return server.db.consentNotification.findFirstOrThrow({ where: { consentId } });
}

beforeAll(async () => {
  server = await startTestServer();
  received = [];
  receiver = createServer((req, res) => {
    received.push({ headers: req.headers });
    req.resume();
    req.on("end", () => res.writeHead(202).end());
  });
  await new Promise<void>((resolve) => receiver.listen(0, "127.0.0.1", resolve));
  port = (receiver.address() as AddressInfo).port;
  tpp = await TestThirdParty.create();
  await tpp.register(server);
  await tpp.transition(server, "enable");
  customer = (server.dataSource as SimulatedCustomerDataSource).snapshot().customers[7]!;
});

afterAll(async () => {
  receiver.closeAllConnections();
  await new Promise<void>((resolve) => receiver.close(() => resolve()));
  await server.close();
});

beforeEach(async () => {
  received.length = 0;
  lookups = [];
  await server.db.consentNotification.updateMany({ where: { status: "PENDING" }, data: { status: "FAILED", lastError: "test_cleanup" } });
});

describe("notification delivery against server-side request forgery", () => {
  it("resolves the host when delivering and refuses a name that now points to a loopback address", async () => {
    const consentId = await notificationTo(`https://hooks.tpp.test:${port}/consent-events`);
    const row = await dispatch(PRODUCTION, { "hooks.tpp.test": ["127.0.0.1"] }, consentId);
    expect(lookups).toEqual(["hooks.tpp.test"]);
    expect(received).toEqual([]);
    expect(row).toMatchObject({ status: "FAILED", attempts: 1, lastError: "notification_address_not_allowed", lastResponseStatus: null });
    const [entry] = await server.accessLog.list({ consentId, eventType: "notification.failed" }, { limit: 5 });
    expect(entry).toMatchObject({ outcome: "DENIED", reason: "notification_address_not_allowed" });
  });

  it.each([
    ["a private address among public ones", ["93.184.216.34", "10.0.0.8"]],
    ["an IPv4-mapped loopback address", ["::ffff:127.0.0.1"]],
    ["the cloud metadata address", ["169.254.169.254"]],
    ["an IPv6 unique local address", ["fd00::1"]],
  ])("refuses a host that resolves to %s", async (_label, addresses) => {
    const consentId = await notificationTo(`https://hooks.tpp.test:${port}/consent-events`);
    const row = await dispatch(PRODUCTION, { "hooks.tpp.test": addresses }, consentId);
    expect(row).toMatchObject({ status: "FAILED", lastError: "notification_address_not_allowed" });
    expect(received).toEqual([]);
  });

  it("refuses literal private addresses and hosts outside the allowed list without resolving them", async () => {
    const literal = await notificationTo(`https://127.0.0.1:${port}/consent-events`);
    expect(await dispatch(PRODUCTION, {}, literal)).toMatchObject({ status: "FAILED", lastError: "notification_address_not_allowed" });
    const foreign = await notificationTo(`https://hooks.other.test:${port}/consent-events`);
    expect(await dispatch(PRODUCTION, { "hooks.other.test": ["93.184.216.34"] }, foreign)).toMatchObject({
      status: "FAILED",
      lastError: "notification_host_not_allowed",
    });
    expect(lookups).toEqual([]);
    expect(received).toEqual([]);
  });

  it("in development, connects to the address it checked, and plain http only reaches private targets", async () => {
    const local = await notificationTo(`http://webhook-receiver:${port}/consent-events`);
    expect(await dispatch(DEVELOPMENT, { "webhook-receiver": ["127.0.0.1"] }, local)).toMatchObject({ status: "DELIVERED", lastResponseStatus: 202 });
    expect(received).toHaveLength(1);
    expect(received[0]!.headers.host).toBe(`webhook-receiver:${port}`);

    const publicHttp = await notificationTo(`http://webhook-receiver:${port}/consent-events`);
    expect(await dispatch(DEVELOPMENT, { "webhook-receiver": ["93.184.216.34"] }, publicHttp)).toMatchObject({
      status: "FAILED",
      lastError: "notification_scheme_not_allowed",
    });
    expect(received).toHaveLength(1);
  });
});

describe("notification target policy", () => {
  it.each([
    ["8.8.8.8", true],
    ["93.184.216.34", true],
    ["2606:4700:4700::1111", true],
    ["10.1.2.3", false],
    ["172.16.0.1", false],
    ["172.31.255.255", false],
    ["192.168.1.1", false],
    ["127.0.0.1", false],
    ["0.0.0.0", false],
    ["100.64.0.1", false],
    ["169.254.169.254", false],
    ["224.0.0.1", false],
    ["::1", false],
    ["::", false],
    ["fe80::1", false],
    ["fc00::1", false],
    ["::ffff:10.0.0.1", false],
    ["::ffff:7f00:1", false],
    ["::ffff:8.8.8.8", true],
    ["not-an-ip", false],
  ])("treats %s as public: %s", (address, expected) => {
    expect(isPublicAddress(address)).toBe(expected);
  });

  it("matches allowed hosts exactly or by subdomain wildcard", () => {
    expect(hostAllowed("anything.example", [])).toBe(true);
    expect(hostAllowed("tpp.example", ["tpp.example"])).toBe(true);
    expect(hostAllowed("hooks.tpp.example", ["tpp.example"])).toBe(false);
    expect(hostAllowed("hooks.tpp.example", ["*.tpp.example"])).toBe(true);
    expect(hostAllowed("tpp.example", ["*.tpp.example"])).toBe(false);
    expect(hostAllowed("eviltpp.example", ["*.tpp.example"])).toBe(false);
  });

  it.each([
    ["https://hooks.tpp.test/events", null, null],
    ["https://hooks.other.test/events", "notification_host_not_allowed", "notification_host_not_allowed"],
    ["https://10.0.0.1/events", null, "notification_address_not_allowed"],
    ["https://[::1]/events", null, "notification_address_not_allowed"],
    ["https://localhost/events", null, "notification_address_not_allowed"],
    ["https://webhook-receiver/events", null, "notification_address_not_allowed"],
    ["http://127.0.0.1:9000/events", null, "notification_scheme_not_allowed"],
    ["http://webhook-receiver:9000/events", null, "notification_scheme_not_allowed"],
    ["http://hooks.tpp.test/events", "notification_scheme_not_allowed", "notification_scheme_not_allowed"],
    ["ftp://hooks.tpp.test/events", "notification_scheme_not_allowed", "notification_scheme_not_allowed"],
    ["https://user:pass@hooks.tpp.test/events", "notification_uri_invalid", "notification_uri_invalid"],
    ["https://hooks.tpp.test/events#x", "notification_uri_invalid", "notification_uri_invalid"],
  ])("checks %s (development: %s, production: %s)", (uri, development, production) => {
    expect(checkTargetUrl(uri, { allowedHosts: ["*.tpp.test"], allowPrivateTargets: true })).toBe(development);
    expect(checkTargetUrl(uri, PRODUCTION)).toBe(production);
  });

  it("is configured per environment and never allows private targets in production", () => {
    const production = { NODE_ENV: "production", PUBLIC_BASE_URL: "https://api.example" };
    expect(loadConfig(validEnv()).notifications).toMatchObject({ allowedHosts: [], allowPrivateTargets: true });
    expect(loadConfig(validEnv(production)).notifications).toMatchObject({ allowPrivateTargets: false });
    expect(loadConfig(validEnv({ NOTIFICATION_ALLOW_PRIVATE_TARGETS: "false" })).notifications.allowPrivateTargets).toBe(false);
    expect(loadConfig(validEnv({ NOTIFICATION_ALLOWED_HOSTS: " Hooks.TPP.example, *.partner.example " })).notifications.allowedHosts).toEqual([
      "hooks.tpp.example",
      "*.partner.example",
    ]);
    expect(() => loadConfig(validEnv({ ...production, NOTIFICATION_ALLOW_PRIVATE_TARGETS: "true" }))).toThrow(ConfigError);
    expect(() => loadConfig(validEnv({ NOTIFICATION_ALLOWED_HOSTS: "https://tpp.example" }))).toThrow(/NOTIFICATION_ALLOWED_HOSTS/);
  });
});

describe("notification URI at registration", () => {
  let strict: TestServer;

  beforeAll(async () => {
    strict = await startTestServer({ env: { NOTIFICATION_ALLOW_PRIVATE_TARGETS: "false", NOTIFICATION_ALLOWED_HOSTS: "tpp.example,*.tpp.example" } });
  });

  afterAll(async () => {
    await strict.close();
  });

  it.each([
    ["https://10.0.0.1/hooks", 400, "must not point to a private, loopback or reserved address"],
    ["https://hooks.other.example/hooks", 400, "host is not in the list of allowed notification hosts"],
    ["http://hooks.tpp.example/hooks", 400, "must use https"],
    ["https://hooks.tpp.example/hooks", 201, null],
  ])("answers %s with %s", async (notification_uri, status, message) => {
    const client = await TestThirdParty.create();
    const response = await fetch(`${strict.baseUrl}/registry/third-parties`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify(client.registration({}, { notification_uri })),
    });
    expect(response.status).toBe(status);
    const body = (await response.json()) as Record<string, any>;
    if (message) expect(body.details).toEqual([{ path: "application.notification_uri", message: expect.stringContaining(message) }]);
  });
});
