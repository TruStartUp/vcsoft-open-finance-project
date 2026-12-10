import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it } from "vitest";
import { createCustomerDataSource } from "../src/data-source/index.js";
import type { SimulatedCustomerDataSource } from "../src/data-source/simulated/simulated-customer-data-source.js";
import { loadConfig } from "../src/config.js";
import { Browser, consentDetail, createFlow } from "./helpers/authorization-flow.js";
import { RecordingDataSource, pickCustomers, type CustomerFixture } from "./helpers/data-api.js";
import { validEnv } from "./helpers/env.js";
import { expectConforms } from "./helpers/openapi.js";
import { startTestServer, type TestServer } from "./helpers/server.js";
import { TestThirdParty, callApi } from "./helpers/third-party.js";

const PORTABILITY = ["consumer_loans", "consumer_loan_portability"];

let server: TestServer;
let tpp: TestThirdParty;
let fixture: CustomerFixture;
let source: RecordingDataSource;

beforeAll(async () => {
  const simulated = createCustomerDataSource(loadConfig(validEnv()).dataSource) as SimulatedCustomerDataSource;
  source = new RecordingDataSource(simulated);
  server = await startTestServer({ dataSource: source });
  tpp = await TestThirdParty.create();
  await tpp.register(server);
  await tpp.transition(server, "enable");
  fixture = pickCustomers(simulated).withPaidOff;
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

async function grant(datatypes: string[] = PORTABILITY, client: TestThirdParty = tpp) {
  const granted = await createFlow(server, client, fixture.customer).grantConsent(consentDetail({ datatypes }));
  return { accessToken: String(granted.token.access_token), consentId: granted.consentId };
}

const request = (accessToken: string, body: unknown, client: TestThirdParty = tpp) =>
  callApi(server, client, "POST", "/open-finance/portability-requests", accessToken, { body });

const activeLoan = () => fixture.loans.find((loan) => loan.status !== "PAID_OFF")!;
const paidOffLoan = () => fixture.loans.find((loan) => loan.status === "PAID_OFF")!;

describe("consumer loan portability", () => {
  it("delivers the loan's information package with a request identifier and records the request", async () => {
    const { accessToken, consentId } = await grant();
    const loan = activeLoan();
    const response = await request(accessToken, { consumer_loan_id: loan.id });

    expect(response.status).toBe(201);
    expectConforms("POST", "/open-finance/portability-requests", 201, response.body);
    const requestId = response.body.data.portability_request_id;
    expect(response.headers.get("location")).toBe(`/open-finance/portability-requests/${requestId}`);
    expect(response.headers.get("exchange-profile")).toBe("base-0.1");
    expect(response.body).toEqual({
      data: {
        portability_request_id: expect.stringMatching(/^[0-9a-f-]{36}$/),
        consumer_loan_id: loan.id,
        status: "information_delivered",
        reason: null,
        requested_at: expect.any(String),
        consumer_loan: {
          consumer_loan_id: loan.id,
          product: loan.product.toLowerCase(),
          product_name: loan.productName,
          masked_number: loan.maskedNumber,
          outstanding_balance: loan.outstandingBalance,
          balance_as_of: loan.balanceAsOf,
          annual_effective_rate: loan.annualEffectiveRate,
          rate_type: "fixed",
          remaining_term_months: loan.remainingInstallments,
          installment_amount: loan.installmentAmount,
          next_payment_date: loan.nextPaymentDate,
          status: loan.status.toLowerCase(),
        },
      },
      meta: { consent_id: consentId, retrieved_at: expect.any(String) },
    });

    const stored = await server.db.portabilityRequest.findUniqueOrThrow({ where: { id: requestId } });
    expect(stored).toMatchObject({
      consentId,
      thirdPartyId: tpp.thirdPartyId,
      subjectId: fixture.customer.id,
      consumerLoanId: loan.id,
      status: "INFORMATION_DELIVERED",
      reason: null,
      exchangeProfile: "base-0.1",
    });
    const [entry] = await server.accessLog.list({ consentId, eventType: "data.access" }, { limit: 5 });
    expect(entry).toMatchObject({
      outcome: "ALLOWED",
      resource: "POST /open-finance/portability-requests",
      dataCategories: ["consumer_loan_portability"],
      subjectId: fixture.customer.id,
      details: { purpose: "credit_portability_assessment", portability_request_id: requestId, consumer_loan_id: loan.id },
    });

    const status = await callApi(server, tpp, "GET", `/open-finance/portability-requests/${requestId}`, accessToken);
    expect(status.status).toBe(200);
    expectConforms("GET", "/open-finance/portability-requests/{id}", 200, status.body);
    expect(status.body.data).toEqual({
      portability_request_id: requestId,
      consumer_loan_id: loan.id,
      status: "information_delivered",
      reason: null,
      requested_at: stored.requestedAt.toISOString(),
    });
    const reads = await server.accessLog.list({ consentId, eventType: "portability.read" }, { limit: 5 });
    expect(reads).toMatchObject([{ outcome: "ALLOWED", details: { portability_request_id: requestId } }]);

    const admin = await server.admin(`/portability-requests?consent_id=${consentId}`);
    expect(admin.status).toBe(200);
    const listed = (await admin.json()) as Record<string, any>;
    expectConforms("GET", "/admin/portability-requests", 200, listed);
    expect(listed.data).toMatchObject([{ portability_request_id: requestId, status: "information_delivered", exchange_profile: "base-0.1" }]);
  });

  it.each([
    ["a paid-off loan", () => paidOffLoan().id, 409, "consumer_loan_not_eligible"],
    ["an unknown loan", () => "loan-that-does-not-exist", 404, "consumer_loan_not_found"],
  ])("records the request as rejected for %s", async (_label, loanId, status, reason) => {
    const { accessToken, consentId } = await grant();
    const id = loanId();
    const response = await request(accessToken, { consumer_loan_id: id });

    expect(response.status).toBe(status);
    expect(response.body).toMatchObject({ error: reason, details: { portability_request_id: expect.any(String) } });
    expectConforms("POST", "/open-finance/portability-requests", status, response.body);
    const stored = await server.db.portabilityRequest.findUniqueOrThrow({ where: { id: response.body.details.portability_request_id } });
    expect(stored).toMatchObject({ consentId, consumerLoanId: id, status: "REJECTED", reason });
    const [entry] = await server.accessLog.list({ consentId, eventType: "data.access" }, { limit: 5 });
    expect(entry).toMatchObject({ outcome: "DENIED", reason, details: { portability_request_id: stored.id } });
  });

  it("stores no request and delivers no package when the consent is revoked while the loan is being read", async () => {
    const { accessToken, consentId } = await grant();
    const gate = source.hold();
    const pending = request(accessToken, { consumer_loan_id: activeLoan().id });
    await gate.reached;
    await server.consents.revoke(consentId, { kind: "admin", actor: "admin:officer-1" }, { reason: "revoked_during_read" });
    gate.release();
    const response = await pending;

    expect(response.status).toBe(403);
    expect(response.body).toMatchObject({ error: "consent_not_active", details: { reason: "consent_revoked" } });
    expect(await server.db.portabilityRequest.count({ where: { consentId } })).toBe(0);
    const entries = await server.accessLog.list({ consentId, eventType: "data.access" }, { limit: 10 });
    expect(entries).toEqual([expect.objectContaining({ outcome: "DENIED", reason: "consent_revoked", dataCategories: ["consumer_loan_portability"] })]);
  });

  it("requires the portability category in the consent", async () => {
    const { accessToken, consentId } = await grant(["consumer_loans"]);
    const response = await request(accessToken, { consumer_loan_id: activeLoan().id });

    expect(response.status).toBe(403);
    expect(response.body).toMatchObject({ error: "data_category_not_consented", details: { missing: ["consumer_loan_portability"] } });
    expect(await server.db.portabilityRequest.count({ where: { consentId } })).toBe(0);
    const [entry] = await server.accessLog.list({ consentId, eventType: "data.access" }, { limit: 5 });
    expect(entry).toMatchObject({ outcome: "DENIED", reason: "data_category_not_consented", dataCategories: ["consumer_loan_portability"] });
  });

  it("requires the portability purpose", async () => {
    const { accessToken, consentId } = await grant();
    await server.db.consent.update({ where: { id: consentId }, data: { purpose: "account_aggregation" } });
    const response = await request(accessToken, { consumer_loan_id: activeLoan().id });

    expect(response.status).toBe(403);
    expect(response.body).toMatchObject({ error: "purpose_not_consented", details: { required: "credit_portability_assessment", consented: "account_aggregation" } });
    const [entry] = await server.accessLog.list({ consentId, eventType: "data.access" }, { limit: 5 });
    expect(entry).toMatchObject({ outcome: "DENIED", reason: "purpose_not_consented" });
  });

  it("validates the request body", async () => {
    const { accessToken } = await grant();
    const response = await request(accessToken, { consumer_loan_id: "", amount: 1 });
    expect(response.status).toBe(400);
    expect(response.body.error).toBe("validation_failed");
  });

  it("hides a request from another third party and records the attempt", async () => {
    const { accessToken } = await grant();
    const created = await request(accessToken, { consumer_loan_id: activeLoan().id });
    const requestId = created.body.data.portability_request_id;

    const rival = await TestThirdParty.create();
    await rival.register(server);
    await rival.transition(server, "enable");
    const theirs = await grant(PORTABILITY, rival);
    const response = await callApi(server, rival, "GET", `/open-finance/portability-requests/${requestId}`, theirs.accessToken);

    expect(response.status).toBe(404);
    expect(response.body.error).toBe("portability_request_not_found");
    const [entry] = await server.accessLog.list({ consentId: theirs.consentId, eventType: "portability.read" }, { limit: 5 });
    expect(entry).toMatchObject({ outcome: "DENIED", reason: "portability_request_not_found", thirdPartyId: rival.thirdPartyId });
  });
});

describe("portability on the consent screen", () => {
  it("shows the portability category in plain Spanish", async () => {
    const flow = createFlow(server, tpp, fixture.customer);
    const { browser, interaction } = await flow.startAuthorization(consentDetail({ datatypes: PORTABILITY }), new Browser(server.baseUrl));
    const consentStep = await flow.login(browser, interaction);
    const html = await (await browser.get(consentStep)).text();
    expect(html).toContain("Solicitud de portabilidad de tu crédito de consumo");
    expect(html).toContain("el saldo a la fecha, la tasa, el plazo restante, la cuota, la próxima fecha de pago y el estado");
  });
});
