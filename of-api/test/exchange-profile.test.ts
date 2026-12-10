import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { createApplication } from "../src/app.js";
import { ConfigError, loadConfig } from "../src/config.js";
import { createCustomerDataSource } from "../src/data-source/index.js";
import type { SimulatedCustomerDataSource } from "../src/data-source/simulated/simulated-customer-data-source.js";
import { createDatabase } from "../src/db.js";
import { createLogger } from "../src/logger.js";
import { consentDetail, createFlow } from "./helpers/authorization-flow.js";
import { pickCustomers, type CustomerFixture } from "./helpers/data-api.js";
import { validEnv } from "./helpers/env.js";
import { flatProfile } from "./helpers/flat-profile.js";
import { startTestServer, type TestServer } from "./helpers/server.js";
import { TestThirdParty, callApi } from "./helpers/third-party.js";


let base: TestServer;
let flat: TestServer;
let fixture: CustomerFixture;

beforeAll(async () => {
  base = await startTestServer();
  flat = await startTestServer({ env: { EXCHANGE_PROFILE: "flat-1.0" }, exchangeProfiles: [flatProfile] });
  fixture = pickCustomers(base.dataSource as SimulatedCustomerDataSource).withPaidOff;
});

afterAll(async () => {
  await base.close();
  await flat.close();
});

async function scenario(server: TestServer) {
  const tpp = await TestThirdParty.create();
  await tpp.register(server);
  await tpp.transition(server, "enable");
  const flow = createFlow(server, tpp, fixture.customer);
  const portability = await flow.grantConsent(consentDetail({ datatypes: ["consumer_loans", "consumer_loan_portability"] }));
  const token = String(portability.token.access_token);
  const loan = fixture.loans.find((item) => item.status !== "PAID_OFF")!;

  const products = await callApi(server, tpp, "GET", "/open-finance/products", token);
  const detail = await callApi(server, tpp, "GET", `/open-finance/products/consumer-loans/${loan.id}`, token);
  const refused = await callApi(server, tpp, "GET", "/open-finance/products/deposit-accounts", token);
  const portable = await callApi(server, tpp, "POST", "/open-finance/portability-requests", token, { body: { consumer_loan_id: loan.id } });
  const consent = await callApi(server, tpp, "GET", `/open-finance/consents/${portability.consentId}`, (await flow.clientCredentials()).body.access_token);
  const entries = await server.accessLog.list({ consentId: portability.consentId, eventType: "data.access" }, { limit: 10 });
  return { consentId: portability.consentId, loan, products, detail, refused, portable, consent, entries };
}

describe("exchange profile selected by configuration", () => {
  it("changes only the representation: data, refusals and the access log stay the same", async () => {
    const withBase = await scenario(base);
    const withFlat = await scenario(flat);
    const { loan } = withFlat;

    expect(withBase.products.headers.get("exchange-profile")).toBe("base-0.1");
    expect(withFlat.products.headers.get("exchange-profile")).toBe("flat-1.0");
    expect(withFlat.products.status).toBe(200);
    expect(withFlat.products.body).toEqual({
      consent: withFlat.consentId,
      categories: ["consumer_loans"],
      accounts: null,
      loans: fixture.loans.map((item) => item.id),
    });
    expect(withBase.products.body.data.consumer_loans.map((item: any) => item.consumer_loan_id)).toEqual(withFlat.products.body.loans);

    expect(withFlat.detail.body).toEqual({ consent: withFlat.consentId, loan: loan.id, balance: Number(loan.outstandingBalance.amount) });
    expect(Number(withBase.detail.body.data.outstanding_balance.amount)).toBe(withFlat.detail.body.balance);

    expect(withFlat.portable.status).toBe(201);
    expect(withFlat.portable.body).toEqual({
      consent: withFlat.consentId,
      request: expect.any(String),
      loan: loan.id,
      balance: Number(loan.outstandingBalance.amount),
      rate: Number(loan.annualEffectiveRate),
      months: loan.remainingInstallments,
    });
    expect(withBase.portable.body.data.consumer_loan.remaining_term_months).toBe(withFlat.portable.body.months);
    const stored = await flat.db.portabilityRequest.findUniqueOrThrow({ where: { id: withFlat.portable.body.request } });
    expect(stored.exchangeProfile).toBe("flat-1.0");

    expect(withFlat.consent.body).toEqual({ id: withFlat.consentId, state: "ACTIVE" });
    expect(withFlat.consent.headers.get("exchange-profile")).toBe("flat-1.0");

    for (const run of [withBase, withFlat]) {
      expect(run.refused.status).toBe(403);
      expect(run.refused.body).toMatchObject({ error: "data_category_not_consented", details: { missing: ["deposit_accounts"] } });
    }
    const audit = (run: typeof withBase) =>
      run.entries.map((entry) => ({ outcome: entry.outcome, resource: entry.resource, categories: entry.dataCategories, reason: entry.reason }));
    expect(audit(withFlat)).toEqual(audit(withBase));
    expect(audit(withFlat)).toHaveLength(4);
  });

  it("refuses to start with an unknown profile", () => {
    const config = loadConfig(validEnv({ EXCHANGE_PROFILE: "official-9.9" }));
    const start = () =>
      createApplication({
        config,
        db: createDatabase(config.databaseUrl),
        dataSource: createCustomerDataSource(config.dataSource),
        logger: createLogger("silent"),
      });
    expect(start).toThrow(ConfigError);
    expect(start).toThrow(/EXCHANGE_PROFILE: unknown profile official-9\.9; available: base-0\.1/);
  });
});
