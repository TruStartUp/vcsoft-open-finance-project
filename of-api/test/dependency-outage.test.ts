import { createServer as createTcpServer, type AddressInfo, type Socket } from "node:net";
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it } from "vitest";
import { loadConfig } from "../src/config.js";
import { createCustomerDataSource } from "../src/data-source/index.js";
import type { SimulatedCustomerDataSource } from "../src/data-source/simulated/simulated-customer-data-source.js";
import { createDatabase, isDatabaseUnavailable } from "../src/db.js";
import { DEPENDENCY_RETRY_AFTER_SECONDS } from "../src/errors.js";
import { Browser, consentDetail, createFlow } from "./helpers/authorization-flow.js";
import { RecordingDataSource, pickCustomers, type CustomerFixture } from "./helpers/data-api.js";
import { startDatabaseProxy, type DatabaseProxy } from "./helpers/database-proxy.js";
import { validEnv } from "./helpers/env.js";
import { expectConforms } from "./helpers/openapi.js";
import { startTestServer, type TestServer } from "./helpers/server.js";
import { REDIRECT_URI, TestThirdParty, callApi } from "./helpers/third-party.js";

let proxy: DatabaseProxy;
let server: TestServer;
let source: RecordingDataSource;
let tpp: TestThirdParty;
let fixture: CustomerFixture;
let flow: ReturnType<typeof createFlow>;

const DATABASE_DOWN = { error: "database_unavailable", error_description: "The module's database is unavailable; retry later" };
const OAUTH_DATABASE_DOWN = { error: "temporarily_unavailable", error_description: "The module's database is unavailable; retry later" };
const OAUTH_SOURCE_DOWN = { error: "temporarily_unavailable", error_description: "The customer data source is unavailable; retry later" };
const INTERNALS = /prisma|postgres|P10\d\d|ECONN|127\.0\.0\.1|localhost|node_modules/i;

beforeAll(async () => {
  proxy = await startDatabaseProxy(process.env.DATABASE_URL!);
  const simulated = createCustomerDataSource(loadConfig(validEnv()).dataSource) as SimulatedCustomerDataSource;
  source = new RecordingDataSource(simulated);
  server = await startTestServer({ dataSource: source, env: { DATABASE_URL: proxy.url } });
  tpp = await TestThirdParty.create();
  await tpp.register(server);
  await tpp.transition(server, "enable");
  ({ withBoth: fixture } = pickCustomers(simulated));
  flow = createFlow(server, tpp, fixture.customer);
});

afterAll(async () => {
  await proxy.up().catch(() => undefined);
  await server.close();
  await proxy.close();
});

beforeEach(() => {
  source.failing = false;
});

afterEach(async () => {
  source.failing = false;
  await proxy.up().catch(() => undefined);
});

function expectUnavailable(response: { status: number; headers: Headers }) {
  expect(response.status).toBe(503);
  expect(response.headers.get("retry-after")).toBe(String(DEPENDENCY_RETRY_AFTER_SECONDS));
}

async function grantWithRefresh() {
  const granted = await flow.grantConsent(consentDetail({ datatypes: ["customer_profile"] }), { scope: "openid offline_access customer_data", prompt: "consent" });
  expect(granted.token.refresh_token).toEqual(expect.any(String));
  return { consentId: granted.consentId, accessToken: String(granted.token.access_token), refreshToken: String(granted.token.refresh_token) };
}

async function approvedCode() {
  const { browser, interaction, verifier } = await flow.startAuthorization(consentDetail({ datatypes: ["customer_profile"] }));
  const callback = await flow.approve(browser, await flow.login(browser, interaction));
  return { code: callback.searchParams.get("code")!, verifier };
}

describe("with the database down", () => {
  it("answers the third-party API, the administrators and the registry with 503 database_unavailable and Retry-After, and recovers on its own", async () => {
    const { accessToken } = await grantWithRefresh();
    await proxy.down();

    const read = await callApi(server, tpp, "GET", "/open-finance/customer", accessToken);
    expectUnavailable(read);
    expect(read.body).toEqual(DATABASE_DOWN);
    expectConforms("GET", "/open-finance/customer", 503, read.body);

    const admin = await server.admin("/third-parties");
    expectUnavailable(admin);
    const adminBody = await admin.json();
    expect(adminBody).toEqual(DATABASE_DOWN);
    expectConforms("GET", "/admin/third-parties", 503, adminBody);

    const registration = await fetch(`${server.baseUrl}/registry/third-parties`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify((await TestThirdParty.create()).registration()),
    });
    expectUnavailable(registration);
    const registrationText = await registration.text();
    expect(JSON.parse(registrationText)).toEqual(DATABASE_DOWN);
    expect(registrationText).not.toMatch(INTERNALS);

    await proxy.up();
    const after = await callApi(server, tpp, "GET", "/open-finance/customer", accessToken);
    expect(after.status).toBe(200);
  });

  it("shows the consumer a page in Spanish with 503 and Retry-After instead of a misleading error", async () => {
    const { browser, interaction } = await flow.startAuthorization(consentDetail());
    await proxy.down();

    const screen = await browser.get(interaction);
    expectUnavailable(screen);
    const screenHtml = await screen.text();
    expect(screenHtml).toContain("El servicio no está disponible en este momento");
    expect(screenHtml).toContain("database_unavailable");
    expect(screenHtml).not.toContain("interaction_not_found");

    const login = await new Browser(server.baseUrl).post("/consumer/login", { document_type: fixture.customer.documentType, document_number: fixture.customer.documentNumber });
    expectUnavailable(login);
    const loginHtml = await login.text();
    expect(loginHtml).toContain("database_unavailable");
    expect(loginHtml).not.toMatch(INTERNALS);
  });

  it("answers the token and pushed authorization endpoints with 503 temporarily_unavailable, and the refresh token and the code still work once it is back", async () => {
    const { consentId, refreshToken } = await grantWithRefresh();
    const { code, verifier } = await approvedCode();
    await proxy.down();

    const tokenEndpoint = `${server.config.issuer}/token`;
    const requests: Record<string, string>[] = [
      { grant_type: "refresh_token", refresh_token: refreshToken },
      { grant_type: "authorization_code", code, redirect_uri: REDIRECT_URI, code_verifier: verifier },
    ];
    for (const params of requests) {
      const response = await fetch(tokenEndpoint, {
        method: "POST",
        headers: { "content-type": "application/x-www-form-urlencoded", DPoP: await tpp.dpopProof("POST", tokenEndpoint) },
        body: new URLSearchParams({ ...params, ...(await tpp.clientAuth(server)) }),
      });
      expectUnavailable(response);
      expect(response.headers.get("cache-control")).toBe("no-store");
      const text = await response.text();
      expect(JSON.parse(text), params.grant_type).toEqual(OAUTH_DATABASE_DOWN);
      expectConforms("POST", "/oauth/token", 503, JSON.parse(text));
      expect(text).not.toMatch(INTERNALS);
    }

    const par = await flow.pushAuthorizationRequest(tpp, { code_challenge: "x".repeat(43), code_challenge_method: "S256", authorization_details: JSON.stringify([consentDetail()]) });
    expect(par.status).toBe(503);
    expect(par.body).toEqual(OAUTH_DATABASE_DOWN);

    await proxy.up();
    expect((await flow.exchangeCode(code, verifier)).status).toBe(200);
    expect((await flow.refresh(refreshToken)).status).toBe(200);
    expect((await server.consents.get(consentId)).status).toBe("ACTIVE");
  });
});

describe("with the customer data source down", () => {
  it("answers a refresh with 503 temporarily_unavailable naming the source, and the same refresh token works once it is back", async () => {
    const { consentId, refreshToken } = await grantWithRefresh();
    source.failing = true;

    const refused = await flow.refresh(refreshToken);
    expect(refused.status).toBe(503);
    expect(refused.body).toEqual(OAUTH_SOURCE_DOWN);
    expect(source.calls).toContain("findCustomer");

    source.failing = false;
    const refreshed = await flow.refresh(refreshToken);
    expect(refreshed.status).toBe(200);
    expect((await server.consents.get(consentId)).status).toBe("ACTIVE");
  });

  it("exchanges an authorization code without the source, so an outage never turns the retry of a spent code into a replay", async () => {
    const { code, verifier } = await approvedCode();
    source.calls.length = 0;
    source.failing = true;

    const exchanged = await flow.exchangeCode(code, verifier);
    expect(exchanged.status).toBe(200);
    expect(source.calls).not.toContain("findCustomer");
    expect((await server.consents.get(String(exchanged.body.authorization_details[0].consent_id))).status).toBe("ACTIVE");
  });

  it("answers product data with 503 data_source_unavailable and Retry-After", async () => {
    const { accessToken } = await grantWithRefresh();
    source.failing = true;
    const read = await callApi(server, tpp, "GET", "/open-finance/customer", accessToken);
    expectUnavailable(read);
    expect(read.body).toEqual({ error: "data_source_unavailable", error_description: "The customer data source is unavailable; retry later" });
  });
});

describe("telling an unreachable database apart from a failed query", () => {
  it("classifies refused, closed and silent connections and a server shutting down as unavailable, and a failed query as not", async () => {
    const failure = (work: Promise<unknown>) => work.then(() => expect.unreachable("the query should fail"), (error: unknown) => error);

    expect(isDatabaseUnavailable(await failure(server.db.$queryRaw`SELECT 1/0`))).toBe(false);
    expect(isDatabaseUnavailable(await failure(server.db.thirdParty.create({ data: { legalName: "x", taxId: "x", contactEmail: "x", id: "not-a-uuid" } })))).toBe(false);
    expect(isDatabaseUnavailable(new Error("boom"))).toBe(false);
    expect(isDatabaseUnavailable({ kind: "postgres", code: "57P01" })).toBe(true);
    expect(isDatabaseUnavailable({ kind: "postgres", code: "23505" })).toBe(false);

    await proxy.down();
    expect(isDatabaseUnavailable(await failure(server.db.$queryRaw`SELECT 1`))).toBe(true);
    expect(isDatabaseUnavailable(await failure(server.db.thirdParty.count()))).toBe(true);
    await proxy.up();

    const sockets: Socket[] = [];
    const silent = createTcpServer((socket) => sockets.push(socket));
    await new Promise<void>((resolve) => silent.listen(0, "127.0.0.1", resolve));
    const db = createDatabase(`postgresql://nobody:nothing@127.0.0.1:${(silent.address() as AddressInfo).port}/silent_test`, { connectTimeoutMs: 300 });
    try {
      expect(isDatabaseUnavailable(await failure(db.thirdParty.count()))).toBe(true);
    } finally {
      await db.$disconnect().catch(() => undefined);
      for (const socket of sockets) socket.destroy();
      await new Promise<void>((resolve) => silent.close(() => resolve()));
    }
  });

  it("classifies a connection cut in the middle of a transaction as unavailable", async () => {
    const db = createDatabase(proxy.url);
    try {
      const error = await db
        .$transaction(async (tx) => {
          await tx.$queryRaw`SELECT 1`;
          await proxy.down();
          await new Promise((resolve) => setTimeout(resolve, 20));
          await tx.$executeRaw`SELECT 1`;
        })
        .then(() => expect.unreachable("the transaction should fail"), (failure: unknown) => failure);
      expect(isDatabaseUnavailable(error)).toBe(true);
    } finally {
      await proxy.up();
      await db.$disconnect().catch(() => undefined);
    }
    expect(isDatabaseUnavailable(new Error("Client was closed and is not queryable"))).toBe(true);
    expect(isDatabaseUnavailable(new Error("Client has encountered a connection error and is not queryable: details"))).toBe(false);
  });
});
