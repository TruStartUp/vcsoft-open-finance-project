import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it } from "vitest";
import { createCustomerDataSource } from "../src/data-source/index.js";
import type { SimulatedCustomerDataSource } from "../src/data-source/simulated/simulated-customer-data-source.js";
import { consentDetail, createFlow } from "./helpers/authorization-flow.js";
import { RecordingDataSource, pickCustomers, type CustomerFixture } from "./helpers/data-api.js";
import { validEnv } from "./helpers/env.js";
import { expectConforms } from "./helpers/openapi.js";
import { startTestServer, type TestServer } from "./helpers/server.js";
import { TestThirdParty, callApi } from "./helpers/third-party.js";
import { loadConfig } from "../src/config.js";

let server: TestServer;
let source: RecordingDataSource;
let simulated: SimulatedCustomerDataSource;
let tpp: TestThirdParty;
let fixture: CustomerFixture;
let other: CustomerFixture;

beforeAll(async () => {
  simulated = createCustomerDataSource(loadConfig(validEnv()).dataSource) as SimulatedCustomerDataSource;
  source = new RecordingDataSource(simulated);
  server = await startTestServer({ dataSource: source });
  tpp = await TestThirdParty.create();
  await tpp.register(server);
  await tpp.transition(server, "enable");
  ({ withBoth: fixture, other } = pickCustomers(simulated));
});

afterAll(async () => {
  await server.close();
});

beforeEach(() => {
  server.events.length = 0;
  source.calls.length = 0;
  source.failing = false;
});

afterEach(() => {
  expect(server.events.filter((entry) => entry.event === "server_error")).toEqual([]);
});

async function grant(datatypes: string[], who: CustomerFixture = fixture) {
  const granted = await createFlow(server, tpp, who.customer).grantConsent(consentDetail({ datatypes }));
  source.calls.length = 0;
  return { accessToken: String(granted.token.access_token), consentId: granted.consentId };
}

const get = (path: string, accessToken: string) => callApi(server, tpp, "GET", path, accessToken);

async function dataAccessEntries(consentId: string) {
  return server.accessLog.list({ consentId, eventType: "data.access" }, { limit: 50 });
}

const money = (value: { amount: string; currency: string }) => ({ amount: value.amount, currency: value.currency });

describe("product data within the consent", () => {
  it("returns every consented product category, only for the consenting customer, and records the access", async () => {
    const { accessToken, consentId } = await grant(["deposit_accounts", "consumer_loans"]);
    const response = await get("/open-finance/products", accessToken);

    expect(response.status).toBe(200);
    expect(response.headers.get("exchange-profile")).toBe("base-0.1");
    expect(response.headers.get("cache-control")).toBe("no-store");
    expectConforms("GET", "/open-finance/products", 200, response.body);
    expect(response.body.meta).toMatchObject({ consent_id: consentId, data_categories: ["deposit_accounts", "consumer_loans"] });
    expect(response.body.data.deposit_accounts.map((item: any) => item.deposit_account_id)).toEqual(fixture.accounts.map((item) => item.id));
    expect(response.body.data.consumer_loans.map((item: any) => item.consumer_loan_id)).toEqual(fixture.loans.map((item) => item.id));
    expect(response.body.data.consumer_loans[0]).toMatchObject({
      outstanding_balance: money(fixture.loans[0]!.outstandingBalance),
      status: fixture.loans[0]!.status.toLowerCase(),
    });
    expect(source.calls.sort()).toEqual(["listConsumerLoans", "listDepositAccounts"]);

    const [entry] = await dataAccessEntries(consentId);
    expect(entry).toMatchObject({
      outcome: "ALLOWED",
      consentId,
      thirdPartyId: tpp.thirdPartyId,
      clientId: tpp.clientId,
      subjectId: fixture.customer.id,
      resource: "GET /open-finance/products",
      dataCategories: ["deposit_accounts", "consumer_loans"],
      requestId: expect.any(String),
      details: { purpose: "credit_portability_assessment", deposit_accounts: fixture.accounts.length, consumer_loans: fixture.loans.length },
    });
  });

  it("leaves out the product categories the consent does not cover", async () => {
    const { accessToken, consentId } = await grant(["consumer_loans"]);
    const response = await get("/open-finance/products", accessToken);

    expect(response.status).toBe(200);
    expect(Object.keys(response.body.data)).toEqual(["consumer_loans"]);
    expect(response.body.meta.data_categories).toEqual(["consumer_loans"]);
    expect(source.calls).toEqual(["listConsumerLoans"]);
    const [entry] = await dataAccessEntries(consentId);
    expect(entry).toMatchObject({ outcome: "ALLOWED", dataCategories: ["consumer_loans"] });
  });

  it("serves deposit accounts, consumer loans and one loan's conditions from the data source", async () => {
    const { accessToken, consentId } = await grant(["deposit_accounts", "consumer_loans"]);
    const loan = fixture.loans[0]!;
    const account = fixture.accounts[0]!;

    const accounts = await get("/open-finance/products/deposit-accounts", accessToken);
    expect(accounts.status).toBe(200);
    expectConforms("GET", "/open-finance/products/deposit-accounts", 200, accounts.body);
    expect(accounts.body.data[0]).toEqual({
      deposit_account_id: account.id,
      type: account.type.toLowerCase(),
      product_name: account.productName,
      masked_number: account.maskedNumber,
      available_balance: money(account.availableBalance),
      ledger_balance: money(account.ledgerBalance),
      balance_as_of: account.balanceAsOf,
      annual_effective_rate: account.annualEffectiveRate,
      opened_at: account.openedAt,
      maturity_date: account.maturityDate,
      status: account.status.toLowerCase(),
    });

    const loans = await get("/open-finance/products/consumer-loans", accessToken);
    expect(loans.status).toBe(200);
    expectConforms("GET", "/open-finance/products/consumer-loans", 200, loans.body);
    expect(loans.body.data).toHaveLength(fixture.loans.length);

    const detail = await get(`/open-finance/products/consumer-loans/${loan.id}`, accessToken);
    expect(detail.status).toBe(200);
    expectConforms("GET", "/open-finance/products/consumer-loans/{loanId}", 200, detail.body);
    expect(detail.body.data).toMatchObject({
      consumer_loan_id: loan.id,
      annual_effective_rate: loan.annualEffectiveRate,
      term_months: loan.termMonths,
      remaining_installments: loan.remainingInstallments,
      installment_amount: money(loan.installmentAmount),
      next_payment_date: loan.nextPaymentDate,
    });

    expect(source.calls).toEqual(["listDepositAccounts", "listConsumerLoans", "findConsumerLoan"]);
    const entries = await dataAccessEntries(consentId);
    expect(entries.map((entry) => [entry.resource, entry.outcome, entry.dataCategories])).toEqual([
      ["GET /open-finance/products/deposit-accounts", "ALLOWED", ["deposit_accounts"]],
      ["GET /open-finance/products/consumer-loans", "ALLOWED", ["consumer_loans"]],
      ["GET /open-finance/products/consumer-loans/:loanId", "ALLOWED", ["consumer_loans"]],
    ]);
  });

  it("serves the customer profile only with the customer_profile category", async () => {
    const { accessToken } = await grant(["customer_profile"]);
    const response = await get("/open-finance/customer", accessToken);
    expect(response.status).toBe(200);
    expectConforms("GET", "/open-finance/customer", 200, response.body);
    expect(response.body.data).toMatchObject({
      given_names: fixture.customer.givenNames,
      family_names: fixture.customer.familyNames,
      document: { type: fixture.customer.documentType, number: fixture.customer.documentNumber },
    });
  });

  it("does not reveal another customer's loan and records the attempt", async () => {
    const { accessToken, consentId } = await grant(["consumer_loans"]);
    const foreign = other.loans[0]!;
    const response = await get(`/open-finance/products/consumer-loans/${foreign.id}`, accessToken);
    expect(response.status).toBe(404);
    expect(response.body.error).toBe("consumer_loan_not_found");
    expectConforms("GET", "/open-finance/products/consumer-loans/{loanId}", 404, response.body);
    const [entry] = await dataAccessEntries(consentId);
    expect(entry).toMatchObject({ outcome: "DENIED", reason: "consumer_loan_not_found", details: { consumer_loan_id: foreign.id } });
  });

  it("answers 503 when the data source is unavailable and records the failed access", async () => {
    const { accessToken, consentId } = await grant(["deposit_accounts"]);
    source.failing = true;
    const response = await get("/open-finance/products/deposit-accounts", accessToken);
    expect(response.status).toBe(503);
    expect(response.body.error).toBe("data_source_unavailable");
    expect(response.headers.get("retry-after")).toBe("5");
    expectConforms("GET", "/open-finance/products/deposit-accounts", 503, response.body);
    const [entry] = await dataAccessEntries(consentId);
    expect(entry).toMatchObject({ outcome: "DENIED", reason: "data_source_unavailable", dataCategories: ["deposit_accounts"] });
  });
});

describe("consent ending while the data source answers", () => {
  it.each([
    ["revoked", (consentId: string) => server.consents.revoke(consentId, { kind: "admin", actor: "admin:officer-1" }, { reason: "revoked_during_read" }), "consent_revoked"],
    ["suspended", () => tpp.transition(server, "suspend"), "consent_suspended"],
  ])("serves nothing and records the refusal after the consent is %s mid-read", async (_label, end, reason) => {
    const { accessToken, consentId } = await grant(["deposit_accounts"]);
    const gate = source.hold();
    const pending = get("/open-finance/products/deposit-accounts", accessToken);
    await gate.reached;
    await end(consentId);
    gate.release();
    const response = await pending;
    if (reason === "consent_suspended") await tpp.transition(server, "enable");

    expect(response.status).toBe(403);
    expect(response.body).toMatchObject({ error: "consent_not_active", details: { reason } });
    expect(JSON.stringify(response.body)).not.toContain("deposit_account_id");
    const entries = await server.accessLog.list({ consentId }, { limit: 50 });
    const ended = entries.find((entry) => entry.reason === "revoked_during_read" || entry.reason === "third_party_suspended")!;
    const accesses = entries.filter((entry) => entry.eventType === "data.access");
    expect(accesses).toHaveLength(1);
    expect(accesses[0]).toMatchObject({ outcome: "DENIED", reason, dataCategories: ["deposit_accounts"] });
    expect(accesses[0]!.sequence).toBeGreaterThan(ended.sequence);
    expect(await server.accessLog.verify()).toMatchObject({ intact: true });
  });
});

describe("requests outside the consent", () => {
  it.each([
    ["/open-finance/products/deposit-accounts", ["deposit_accounts"]],
    ["/open-finance/customer", ["customer_profile"]],
    ["/open-finance/products?categories=consumer_loans,deposit_accounts", ["consumer_loans", "deposit_accounts"]],
  ])("refuses %s with data_category_not_consented and records it", async (path, requested) => {
    const { accessToken, consentId } = await grant(["consumer_loans"]);
    const response = await get(path, accessToken);

    expect(response.status).toBe(403);
    expectConforms("GET", path.split("?")[0]!, 403, response.body);
    expect(response.body).toMatchObject({
      error: "data_category_not_consented",
      details: { requested, consented: ["consumer_loans"], missing: requested.filter((item) => item !== "consumer_loans") },
    });
    expect(source.calls).toEqual([]);
    const [entry] = await dataAccessEntries(consentId);
    expect(entry).toMatchObject({ outcome: "DENIED", reason: "data_category_not_consented", consentId, dataCategories: requested });
  });

  it("refuses the product overview when the consent covers no product category", async () => {
    const { accessToken, consentId } = await grant(["customer_profile"]);
    const response = await get("/open-finance/products", accessToken);
    expect(response.status).toBe(403);
    expect(response.body).toMatchObject({ error: "data_category_not_consented", details: { missing: ["deposit_accounts", "consumer_loans"] } });
    const [entry] = await dataAccessEntries(consentId);
    expect(entry).toMatchObject({ outcome: "DENIED", reason: "data_category_not_consented" });
  });

  it("rejects an unknown product category before touching the data", async () => {
    const { accessToken } = await grant(["consumer_loans"]);
    const response = await get("/open-finance/products?categories=tax_returns", accessToken);
    expect(response.status).toBe(400);
    expect(response.body.error).toBe("validation_failed");
    expect(source.calls).toEqual([]);
  });
});

describe("consent state", () => {
  it("refuses a token without a consumer consent", async () => {
    const credentials = await createFlow(server, tpp, fixture.customer).clientCredentials();
    expect(credentials.status).toBe(200);
    const response = await get("/open-finance/products", credentials.body.access_token);
    expect(response.status).toBe(403);
    expect(response.body.error).toBe("insufficient_scope");
    expect(response.headers.get("www-authenticate")).toContain('scope="customer_data"');
  });

  it("refuses a request without a token", async () => {
    const response = await fetch(`${server.baseUrl}/open-finance/products`);
    expect(response.status).toBe(401);
    expect(((await response.json()) as Record<string, unknown>).error).toBe("invalid_token");
  });

  it("stops serving as soon as the consumer's consent is revoked", async () => {
    const { accessToken, consentId } = await grant(["deposit_accounts"]);
    expect((await get("/open-finance/products/deposit-accounts", accessToken)).status).toBe(200);
    const revoked = await server.admin(`/consents/${consentId}/revoke`, { body: { reason: "Requested by the consumer at a branch" } });
    expect(revoked.status).toBe(200);

    const response = await get("/open-finance/products/deposit-accounts", accessToken);
    expect(response.status).toBe(401);
    expect(response.body.error).toBe("invalid_token");
    expect(source.calls).toEqual(["listDepositAccounts"]);
  });

  it.each([
    ["revoked", "status = 'REVOKED'", "consent_revoked"],
    ["suspended", "status = 'SUSPENDED'", "consent_suspended"],
    ["expired", "valid_until = now() - interval '1 second'", "consent_expired"],
  ])("refuses a still-valid token whose consent is %s and records the refusal", async (_label, change, reason) => {
    const { accessToken, consentId } = await grant(["deposit_accounts"]);
    await server.db.$executeRawUnsafe(`UPDATE consents SET ${change} WHERE id = $1::uuid`, consentId);

    const response = await get("/open-finance/products/deposit-accounts", accessToken);
    expect(response.status).toBe(403);
    expect(response.body).toEqual({ error: "consent_not_active", error_description: expect.any(String), details: { reason } });
    expectConforms("GET", "/open-finance/products/deposit-accounts", 403, response.body);
    expect(source.calls).toEqual([]);
    const [entry] = await dataAccessEntries(consentId);
    expect(entry).toMatchObject({ outcome: "DENIED", reason, consentId, thirdPartyId: tpp.thirdPartyId, dataCategories: ["deposit_accounts"] });
  });
});

describe("DPoP on the data API", () => {
  let accessToken: string;
  let consentId: string;
  const path = "/open-finance/products/consumer-loans";

  beforeAll(async () => {
    ({ accessToken, consentId } = await grant(["consumer_loans"]));
  });

  it("rejects the bearer scheme", async () => {
    const response = await callApi(server, tpp, "GET", path, accessToken, { scheme: "Bearer" });
    expect(response.status).toBe(401);
    expect(response.body.error).toBe("invalid_token");
  });

  it("rejects a missing proof", async () => {
    const response = await fetch(`${server.baseUrl}${path}`, { headers: { authorization: `DPoP ${accessToken}` } });
    expect(response.status).toBe(401);
    expect(((await response.json()) as Record<string, unknown>).error).toBe("invalid_dpop_proof");
  });

  it("rejects a proof signed with another key", async () => {
    const stranger = await TestThirdParty.create();
    const proof = await stranger.dpopProof("GET", `${server.baseUrl}${path}`, accessToken);
    const response = await callApi(server, tpp, "GET", path, accessToken, { proof });
    expect(response.status).toBe(401);
    expect(response.body).toMatchObject({ error: "invalid_token", error_description: "The access token is not bound to this DPoP key" });
  });

  it("rejects a proof for another URL", async () => {
    const proof = await tpp.dpopProof("GET", `${server.baseUrl}/open-finance/products/deposit-accounts`, accessToken);
    const response = await callApi(server, tpp, "GET", path, accessToken, { proof });
    expect(response.status).toBe(401);
    expect(response.body).toMatchObject({ error: "invalid_dpop_proof", error_description: "DPoP proof htu mismatch" });
  });

  it("rejects a replayed proof", async () => {
    const proof = await tpp.dpopProof("GET", `${server.baseUrl}${path}`, accessToken);
    expect((await callApi(server, tpp, "GET", path, accessToken, { proof })).status).toBe(200);
    const replay = await callApi(server, tpp, "GET", path, accessToken, { proof });
    expect(replay.status).toBe(401);
    expect(replay.body).toMatchObject({ error: "invalid_dpop_proof", error_description: "DPoP proof was already used" });
  });

  it("records only the authenticated access, and the chain stays intact", async () => {
    const entries = await dataAccessEntries(consentId);
    expect(entries.map((entry) => entry.outcome)).toEqual(["ALLOWED"]);
    expect(await server.accessLog.verify()).toMatchObject({ intact: true });
  });
});
