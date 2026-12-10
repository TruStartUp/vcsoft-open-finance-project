import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { loadConfig } from "../src/config.js";
import {
  DataSourceInvalidResponseError,
  ValidatedCustomerDataSource,
  createCustomerDataSource,
  type ConsumerLoan,
  type Customer,
  type CustomerDataSource,
  type DepositAccount,
} from "../src/data-source/index.js";
import { SimulatedCustomerDataSource } from "../src/data-source/simulated/simulated-customer-data-source.js";
import { baseProfile } from "../src/exchange/base-profile.js";
import { consentDetail, createFlow } from "./helpers/authorization-flow.js";
import { pickCustomers } from "./helpers/data-api.js";
import { validEnv } from "./helpers/env.js";
import { expectConforms } from "./helpers/openapi.js";
import { startTestServer, type TestServer } from "./helpers/server.js";
import { TestThirdParty, callApi } from "./helpers/third-party.js";

type Patch = (record: Record<string, any>) => void;

/** Answers like the simulated source, except that the patch spoils every record it returns. */
class FaultySource implements CustomerDataSource {
  readonly kind = "simulated";
  patch: { customer?: Patch; account?: Patch; loan?: Patch } = {};

  constructor(private readonly inner: SimulatedCustomerDataSource) {}

  #spoil<T>(record: T, patch?: Patch): T {
    if (record && patch) patch(record as Record<string, any>);
    return record;
  }

  async findCustomer(id: string) {
    return this.#spoil(await this.inner.findCustomer(id), this.patch.customer);
  }

  async findCustomerByDocument(type: Customer["documentType"], number: string) {
    return this.#spoil(await this.inner.findCustomerByDocument(type, number), this.patch.customer);
  }

  async listConsumerLoans(id: string) {
    return (await this.inner.listConsumerLoans(id)).map((loan) => this.#spoil(loan, this.patch.loan));
  }

  async findConsumerLoan(id: string, loanId: string) {
    return this.#spoil(await this.inner.findConsumerLoan(id, loanId), this.patch.loan);
  }

  async listDepositAccounts(id: string) {
    return (await this.inner.listDepositAccounts(id)).map((account) => this.#spoil(account, this.patch.account));
  }

  checkHealth() {
    return this.inner.checkHealth();
  }
}

const simulated = createCustomerDataSource(loadConfig(validEnv()).dataSource) as SimulatedCustomerDataSource;
const { withBoth } = pickCustomers(simulated);
const faulty = new FaultySource(simulated);
const validated = new ValidatedCustomerDataSource(faulty);

async function rejection(work: () => Promise<unknown>): Promise<DataSourceInvalidResponseError> {
  const error = await work().then(
    () => undefined,
    (err: unknown) => err,
  );
  expect(error).toBeInstanceOf(DataSourceInvalidResponseError);
  return error as DataSourceInvalidResponseError;
}

describe("validation at the data source boundary", () => {
  it("lets every record of a large simulated population through unchanged", async () => {
    const large = new SimulatedCustomerDataSource({ seed: "boundary", customers: 2000, referenceDate: "2026-11-01" });
    const checked = new ValidatedCustomerDataSource(large);
    const { customers, loans, accounts } = large.snapshot();
    let records = 0;
    for (const customer of customers) {
      expect(await checked.findCustomer(customer.id)).toEqual(customer);
      expect(await checked.findCustomerByDocument(customer.documentType, customer.documentNumber)).toEqual(customer);
      expect(await checked.listConsumerLoans(customer.id)).toEqual(loans.filter((loan) => loan.customerId === customer.id));
      expect(await checked.listDepositAccounts(customer.id)).toEqual(accounts.filter((account) => account.customerId === customer.id));
      records += 1;
    }
    expect(records).toBe(2000);
    expect(await checked.findCustomer("unknown")).toBeNull();
    expect(await checked.listConsumerLoans("unknown")).toEqual([]);
    expect(await checked.checkHealth()).toEqual({ ok: true });
    expect(checked.kind).toBe("simulated");
  });

  const customerCases: [string, Patch, string][] = [
    ["a missing required field", (c) => delete c.email, "email"],
    ["an impossible date", (c) => (c.birthDate = "1990-13-01"), "birthDate"],
    ["a date that is not ISO 8601", (c) => (c.customerSince = "01/02/2020"), "customerSince"],
    ["a document type outside the enum", (c) => (c.documentType = "NIT"), "documentType"],
    ["a document number in lower case", (c) => (c.documentNumber = "ab12345"), "documentNumber"],
    ["a malformed email", (c) => (c.email = "not-an-email"), "email"],
    ["a phone without the international prefix", (c) => (c.mobilePhone = "3001234567"), "mobilePhone"],
    ["a field the contract does not define", (c) => (c.monthlyIncome = "9000000.00"), ""],
    ["a number where text is expected", (c) => (c.city = 11001), "city"],
    ["another customer's record", (c) => (c.id = "someone-else"), "id"],
  ];

  it.each(customerCases)("refuses a customer with %s", async (_label, patch, path) => {
    faulty.patch = { customer: patch };
    const error = await rejection(() => validated.findCustomer(withBoth.customer.id));
    expect(error.operation).toBe("findCustomer");
    expect(error.issues.map((issue) => issue.path)).toContain(path);
  });

  const accountCases: [string, Patch, string][] = [
    ["an amount with a decimal comma", (a) => (a.availableBalance.amount = "1.250.000,00"), "0.availableBalance.amount"],
    ["an amount as a number", (a) => (a.ledgerBalance.amount = 1250000), "0.ledgerBalance.amount"],
    ["another currency", (a) => (a.ledgerBalance.currency = "USD"), "0.ledgerBalance.currency"],
    ["an account type outside the enum", (a) => (a.type = "LOAN"), "0.type"],
    ["a status outside the enum", (a) => (a.status = "CLOSED"), "0.status"],
    ["the full account number", (a) => (a.maskedNumber = "4012888888881881"), "0.maskedNumber"],
    ["an omitted nullable field", (a) => delete a.maturityDate, "0.maturityDate"],
    ["an empty date", (a) => (a.balanceAsOf = ""), "0.balanceAsOf"],
    ["a rate that is not a percentage", (a) => (a.annualEffectiveRate = "abc"), "0.annualEffectiveRate"],
    ["a rate with more than two decimals", (a) => (a.annualEffectiveRate = "18.1234"), "0.annualEffectiveRate"],
    ["an amount with three decimals", (a) => (a.availableBalance.amount = "1000.125"), "0.availableBalance.amount"],
    ["an amount with leading zeros", (a) => (a.ledgerBalance.amount = "01000.00"), "0.ledgerBalance.amount"],
    ["an amount with a plus sign", (a) => (a.ledgerBalance.amount = "+1000.00"), "0.ledgerBalance.amount"],
    ["another customer's account", (a) => (a.customerId = "someone-else"), "0.customerId"],
  ];

  it.each(accountCases)("refuses a deposit account with %s", async (_label, patch, path) => {
    faulty.patch = { account: patch };
    const error = await rejection(() => validated.listDepositAccounts(withBoth.customer.id));
    expect(error.issues.map((issue) => issue.path)).toContain(path);
  });

  const loanCases: [string, Patch, string][] = [
    ["a fractional term", (l) => (l.termMonths = 12.5), "termMonths"],
    ["a negative count of paid installments", (l) => (l.installmentsPaid = -1), "installmentsPaid"],
    ["a rate type other than FIXED", (l) => (l.rateType = "VARIABLE"), "rateType"],
    ["an impossible next payment date", (l) => (l.nextPaymentDate = "2026-02-30"), "nextPaymentDate"],
    ["days past due as text", (l) => (l.daysPastDue = "3"), "daysPastDue"],
    ["a product outside the enum", (l) => (l.product = "MORTGAGE"), "product"],
    ["a missing status", (l) => delete l.status, "status"],
    ["a missing money object", (l) => delete l.installmentAmount, "installmentAmount"],
    ["a negative outstanding balance", (l) => (l.outstandingBalance.amount = "-1.00"), "outstandingBalance.amount"],
    ["a rate with a decimal comma", (l) => (l.annualEffectiveRate = "18,50"), "annualEffectiveRate"],
    ["a different loan than the one asked for", (l) => (l.id = "another-loan"), "id"],
  ];

  it.each(loanCases)("refuses a consumer loan with %s", async (_label, patch, path) => {
    faulty.patch = { loan: patch };
    const loan = withBoth.loans[0]!;
    const error = await rejection(() => validated.findConsumerLoan(withBoth.customer.id, loan.id));
    expect(error.operation).toBe("findConsumerLoan");
    expect(error.issues.map((issue) => issue.path)).toContain(path);
  });

  it("accepts amounts and rates with up to two decimals, and a negative balance only on a deposit account", async () => {
    faulty.patch = {
      account: (a) => ((a.availableBalance.amount = "-35000.5"), (a.ledgerBalance.amount = "0"), (a.annualEffectiveRate = "18")),
      loan: (l) => ((l.outstandingBalance.amount = "1000"), (l.installmentAmount.amount = "250.5"), (l.annualEffectiveRate = "18.5")),
    };
    const [account] = await validated.listDepositAccounts(withBoth.customer.id);
    const [loan] = await validated.listConsumerLoans(withBoth.customer.id);
    faulty.patch = {};
    expect(account).toMatchObject({ availableBalance: { amount: "-35000.5" }, ledgerBalance: { amount: "0" }, annualEffectiveRate: "18" });
    expect(loan).toMatchObject({ outstandingBalance: { amount: "1000" }, installmentAmount: { amount: "250.5" }, annualEffectiveRate: "18.5" });
  });

  it("describes a refusal by field and rule only, never with the values it received", async () => {
    faulty.patch = { customer: (c) => ((c.email = "secreto en persona.co"), (c.documentType = "NIT")) };
    const error = await rejection(() => validated.findCustomer(withBoth.customer.id));
    const logged = JSON.stringify({ ...error, message: error.message });
    for (const value of ["secreto en persona.co", "NIT", withBoth.customer.documentNumber, withBoth.customer.givenNames, withBoth.customer.id]) {
      expect(logged).not.toContain(value);
    }
    expect(error.issues).toEqual(expect.arrayContaining([{ path: "email", code: "invalid_format" }]));
  });
});

describe("an invalid answer through the API", () => {
  let server: TestServer;
  let tpp: TestThirdParty;
  let accessToken: string;
  let consentId: string;

  beforeAll(async () => {
    server = await startTestServer({ dataSource: faulty });
    tpp = await TestThirdParty.create();
    await tpp.register(server);
    await tpp.transition(server, "enable");
    faulty.patch = {};
    const granted = await createFlow(server, tpp, withBoth.customer).grantConsent(consentDetail({ datatypes: ["customer_profile", "deposit_accounts", "consumer_loans"] }));
    accessToken = String(granted.token.access_token);
    consentId = granted.consentId;
  });

  afterAll(async () => {
    faulty.patch = {};
    await server.close();
  });

  it.each([
    ["/open-finance/products/deposit-accounts", { account: ((a) => (a.maskedNumber = "4012888888881881")) as Patch }, "listDepositAccounts", "4012888888881881"],
    ["/open-finance/customer", { customer: ((c) => (c.birthDate = "31/12/1980")) as Patch }, "findCustomer", "31/12/1980"],
    ["/open-finance/products", { loan: ((l) => (l.outstandingBalance = { amount: "-5", currency: "COP" })) as Patch }, "listConsumerLoans", "\"-5\""],
  ])("GET %s answers 502 data_source_invalid_response, delivers nothing and records the refusal", async (path, patch, operation, leaked) => {
    faulty.patch = patch;
    const response = await callApi(server, tpp, "GET", path, accessToken);
    faulty.patch = {};

    expect(response.status).toBe(502);
    expect(response.body).toEqual({ error: "data_source_invalid_response", error_description: expect.any(String) });
    expectConforms("GET", path.split("?")[0]!, 502, response.body);
    expect(JSON.stringify(response.body)).not.toContain(leaked);
    const [entry] = (await server.accessLog.list({ consentId, eventType: "data.access" }, { limit: 200 })).slice(-1);
    expect(entry).toMatchObject({ outcome: "DENIED", reason: "data_source_invalid_response", details: { operation } });
    expect(JSON.stringify(entry, (_key, value) => (typeof value === "bigint" ? value.toString() : value))).not.toContain(leaked);
    expect(await server.accessLog.verify()).toMatchObject({ intact: true });
  });

  it("serves the same consent again once the source answers within the contract", async () => {
    const response = await callApi(server, tpp, "GET", "/open-finance/products/deposit-accounts", accessToken);
    expect(response.status).toBe(200);
    expect(response.body.data.map((item: Record<string, unknown>) => item.deposit_account_id)).toEqual(withBoth.accounts.map((account: DepositAccount) => account.id));
  });

  it("refuses an invalid loan in a portability-style lookup by its own identifier", async () => {
    faulty.patch = { loan: (l) => (l.rateType = "VARIABLE") };
    const loan: ConsumerLoan = withBoth.loans[0]!;
    const response = await callApi(server, tpp, "GET", `/open-finance/products/consumer-loans/${loan.id}`, accessToken);
    faulty.patch = {};
    expect(response.status).toBe(502);
    expect(response.body.error).toBe("data_source_invalid_response");
  });
});

describe("amounts and rates delivered to the third party", () => {
  const access = { consentId: "0190f7a0-0000-7000-8000-000000000000", retrievedAt: new Date("2026-11-30T12:00:00Z") };
  const coarse = <T extends DepositAccount | ConsumerLoan>(record: T, patch: Patch): T => {
    const copy = structuredClone(record);
    patch(copy as Record<string, any>);
    return copy;
  };
  const account = coarse(withBoth.accounts[0]!, (a) => {
    a.availableBalance.amount = "-35000.5";
    a.ledgerBalance.amount = "1000";
    a.annualEffectiveRate = "18.5";
  });
  const unrated = coarse(withBoth.accounts[0]!, (a) => {
    a.availableBalance.amount = "0";
    a.ledgerBalance.amount = "0.5";
    a.annualEffectiveRate = null;
  });
  const loan = coarse(withBoth.loans.find((item) => item.status !== "PAID_OFF")!, (l) => {
    l.originalPrincipal.amount = "1000";
    l.outstandingBalance.amount = "999999999999999.9";
    l.installmentAmount.amount = "250.25";
    l.annualEffectiveRate = "18";
  });

  it("formats every amount and rate with exactly two decimals, as the OpenAPI document promises", async () => {
    const accounts = baseProfile.depositAccounts([account, unrated], access) as Record<string, any>;
    expectConforms("GET", "/open-finance/products/deposit-accounts", 200, accounts);
    expect(accounts.data[0]).toMatchObject({ available_balance: { amount: "-35000.50", currency: "COP" }, ledger_balance: { amount: "1000.00" }, annual_effective_rate: "18.50" });
    expect(accounts.data[1]).toMatchObject({ available_balance: { amount: "0.00" }, ledger_balance: { amount: "0.50" }, annual_effective_rate: null });

    const detail = baseProfile.consumerLoan(loan, access) as Record<string, any>;
    expectConforms("GET", "/open-finance/products/consumer-loans/{loanId}", 200, detail);
    expect(detail.data).toMatchObject({
      original_principal: { amount: "1000.00" },
      outstanding_balance: { amount: "999999999999999.90" },
      installment_amount: { amount: "250.25" },
      annual_effective_rate: "18.00",
    });

    expectConforms("GET", "/open-finance/products/consumer-loans", 200, baseProfile.consumerLoans([loan], access));
    const overview = baseProfile.products({ categories: ["deposit_accounts", "consumer_loans"], depositAccounts: [account, unrated], consumerLoans: [loan] }, access);
    expectConforms("GET", "/open-finance/products", 200, overview);

    const request = { id: "0190f7a0-0000-7000-8000-000000000001", consentId: access.consentId, consumerLoanId: loan.id, status: "INFORMATION_DELIVERED" as const, reason: null, requestedAt: access.retrievedAt };
    const portable = baseProfile.portabilityPackage({ request, loan }, access) as Record<string, any>;
    expectConforms("POST", "/open-finance/portability-requests", 201, portable);
    expect(portable.data.consumer_loan).toMatchObject({ outstanding_balance: { amount: "999999999999999.90" }, installment_amount: { amount: "250.25" }, annual_effective_rate: "18.00" });
  });

  it("serves the coarsest formats the boundary admits as the OpenAPI document promises", async () => {
    const server = await startTestServer({ dataSource: faulty });
    try {
      const tpp = await TestThirdParty.create();
      await tpp.register(server);
      await tpp.transition(server, "enable");
      faulty.patch = {};
      const granted = await createFlow(server, tpp, withBoth.customer).grantConsent(consentDetail({ datatypes: ["deposit_accounts", "consumer_loans"] }));
      const token = String(granted.token.access_token);
      faulty.patch = {
        account: (a) => ((a.availableBalance.amount = "-35000.5"), (a.ledgerBalance.amount = "1000"), (a.annualEffectiveRate = a.annualEffectiveRate && "18.5")),
        loan: (l) => ((l.outstandingBalance.amount = "1000"), (l.installmentAmount.amount = "250.5"), (l.annualEffectiveRate = "18")),
      };
      const products = await callApi(server, tpp, "GET", "/open-finance/products", token);
      faulty.patch = {};
      expect(products.status).toBe(200);
      expectConforms("GET", "/open-finance/products", 200, products.body);
      expect(products.body.data.deposit_accounts[0]).toMatchObject({ available_balance: { amount: "-35000.50" }, ledger_balance: { amount: "1000.00" } });
      expect(products.body.data.consumer_loans[0]).toMatchObject({ outstanding_balance: { amount: "1000.00" } });
    } finally {
      faulty.patch = {};
      await server.close();
    }
  });
});
