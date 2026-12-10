import { describe, expect, it } from "vitest";
import { loadConfig } from "../src/config.js";
import { DataSourceUnavailableError, createCustomerDataSource } from "../src/data-source/index.js";
import { LOAN_PRODUCTS } from "../src/data-source/simulated/catalog.js";
import {
  addMonths,
  balanceAfter,
  installmentFor,
  isoDate,
  monthlyRateFromAnnualEffective,
  parseDate,
} from "../src/data-source/simulated/generator.js";
import { SimulatedCustomerDataSource } from "../src/data-source/simulated/simulated-customer-data-source.js";
import { validEnv } from "./helpers/env.js";

const options = { seed: "test-seed", customers: 200, referenceDate: "2026-11-01" };

describe("simulated customer data source", () => {
  const source = new SimulatedCustomerDataSource(options);
  const { customers, loans, accounts } = source.snapshot();

  it("is deterministic for a seed and changes with the seed", () => {
    expect(new SimulatedCustomerDataSource(options).snapshot()).toEqual(source.snapshot());
    const other = new SimulatedCustomerDataSource({ ...options, seed: "another-seed" }).snapshot();
    expect(other.customers.map((customer) => customer.id)).not.toEqual(customers.map((customer) => customer.id));
  });

  it("keeps existing customers stable when the population grows", () => {
    const small = new SimulatedCustomerDataSource({ ...options, customers: 10 }).snapshot();
    expect(customers.slice(0, 10)).toEqual(small.customers);
  });

  it("produces realistic Colombian customers with unique documents", () => {
    expect(customers).toHaveLength(200);
    expect(new Set(customers.map((customer) => `${customer.documentType}:${customer.documentNumber}`)).size).toBe(200);
    for (const customer of customers) {
      if (customer.documentType === "CC") expect(customer.documentNumber).toMatch(/^(\d{8}|10[0-3]\d{7})$/);
      else expect(customer.documentNumber).toMatch(/^\d{6}$/);
      expect(customer.mobilePhone).toMatch(/^\+573\d{9}$/);
      expect(customer.email).toMatch(/^[a-z]+\.[a-z]+\d{1,2}@example\.com$/);
      expect(customer.familyNames.split(" ")).toHaveLength(2);
      expect(customer.birthDate <= "2005-11-01").toBe(true);
      expect(customer.customerSince <= "2026-11-01").toBe(true);
    }
    expect(new Set(customers.map((customer) => customer.documentType))).toEqual(new Set(["CC", "CE"]));
  });

  it("produces consumer loans whose figures follow French amortization", () => {
    expect(new Set(loans.map((loan) => loan.status))).toEqual(new Set(["CURRENT", "PAST_DUE", "PAID_OFF"]));
    expect(new Set(loans.map((loan) => loan.product))).toEqual(new Set(["FREE_INVESTMENT", "PAYROLL", "VEHICLE"]));
    for (const loan of loans) {
      const principal = Number(loan.originalPrincipal.amount);
      const rate = Number(loan.annualEffectiveRate);
      const monthly = monthlyRateFromAnnualEffective(rate);
      const installment = Number(loan.installmentAmount.amount);
      const spec = LOAN_PRODUCTS[loan.product];

      expect([loan.originalPrincipal, loan.outstandingBalance, loan.installmentAmount].every((money) => money.currency === "COP")).toBe(true);
      expect(loan.outstandingBalance.amount).toMatch(/^\d+\.00$/);
      expect(principal).toBeGreaterThanOrEqual(spec.principal[0]);
      expect(principal).toBeLessThanOrEqual(spec.principal[1]);
      expect(rate).toBeGreaterThanOrEqual(spec.rate[0]);
      expect(rate).toBeLessThanOrEqual(spec.rate[1]);
      expect(Math.abs(installment - installmentFor(principal, monthly, loan.termMonths))).toBeLessThanOrEqual(0.5);
      expect(loan.installmentsPaid + loan.remainingInstallments).toBe(loan.termMonths);
      expect(loan.maturityDate).toBe(isoDate(addMonths(parseDate(loan.disbursementDate), loan.termMonths)));
      expect(loan.disbursementDate < "2026-11-01").toBe(true);

      if (loan.status === "PAID_OFF") {
        expect(loan.outstandingBalance.amount).toBe("0.00");
        expect(loan.remainingInstallments).toBe(0);
        expect(loan.nextPaymentDate).toBeNull();
      } else {
        const expected = balanceAfter(principal, monthly, installment, loan.installmentsPaid);
        expect(Math.abs(Number(loan.outstandingBalance.amount) - expected)).toBeLessThanOrEqual(0.5);
        expect(Number(loan.outstandingBalance.amount)).toBeLessThanOrEqual(principal);
        expect(loan.nextPaymentDate).toBe(isoDate(addMonths(parseDate(loan.disbursementDate), loan.installmentsPaid + 1)));
      }
      if (loan.status === "PAST_DUE") expect(loan.daysPastDue).toBeGreaterThan(0);
      else expect(loan.daysPastDue).toBe(0);
    }
  });

  it("produces savings, checking and term deposit accounts", () => {
    expect(new Set(accounts.map((account) => account.type))).toEqual(new Set(["SAVINGS", "CHECKING", "TERM_DEPOSIT"]));
    for (const account of accounts) {
      expect(account.maskedNumber).toMatch(/^\*{4}\d{4}$/);
      expect(Number(account.availableBalance.amount)).toBeLessThanOrEqual(Number(account.ledgerBalance.amount));
      if (account.type === "TERM_DEPOSIT") {
        expect(account.availableBalance.amount).toBe("0.00");
        expect(account.maturityDate! > "2026-11-01").toBe(true);
        expect(Number(account.annualEffectiveRate)).toBeGreaterThan(8);
      } else {
        expect(account.maturityDate).toBeNull();
      }
    }
  });

  it("answers lookups through the data source interface", async () => {
    const customer = customers.find((candidate) => loans.some((loan) => loan.customerId === candidate.id))!;
    const customerLoans = await source.listConsumerLoans(customer.id);
    expect(await source.findCustomer(customer.id)).toEqual(customer);
    expect(await source.findCustomerByDocument(customer.documentType, customer.documentNumber)).toEqual(customer);
    expect(customerLoans).toEqual(loans.filter((loan) => loan.customerId === customer.id));
    expect(await source.findConsumerLoan(customer.id, customerLoans[0]!.id)).toEqual(customerLoans[0]);
    expect(await source.listDepositAccounts(customer.id)).toEqual(accounts.filter((account) => account.customerId === customer.id));
    expect(await source.checkHealth()).toEqual({ ok: true });
  });

  it("returns null and empty lists for unknown customers and foreign loans", async () => {
    const [first, second] = customers;
    const foreignLoan = loans.find((loan) => loan.customerId !== first!.id)!;
    expect(await source.findCustomer("unknown")).toBeNull();
    expect(await source.findCustomerByDocument("CC", "0000000000")).toBeNull();
    expect(await source.listConsumerLoans("unknown")).toEqual([]);
    expect(await source.listDepositAccounts("unknown")).toEqual([]);
    expect(await source.findConsumerLoan(first!.id, foreignLoan.id)).toBeNull();
    expect(second).toBeDefined();
  });

  it("hands out copies so callers cannot alter the source", async () => {
    const [customer] = customers;
    const copy = (await source.findCustomer(customer!.id))!;
    copy.givenNames = "Modified";
    expect((await source.findCustomer(customer!.id))!.givenNames).toBe(customer!.givenNames);
  });

  it("answers after the configured latency and fails as unavailable once the latency reaches the timeout", async () => {
    const slow = createCustomerDataSource(loadConfig(validEnv({ SIMULATED_SOURCE_LATENCY_MS: "60" })).dataSource);
    const customer = (slow as SimulatedCustomerDataSource).snapshot().customers[0]!;
    let started = performance.now();
    expect(await slow.findCustomer(customer.id)).toEqual(customer);
    expect(performance.now() - started).toBeGreaterThanOrEqual(55);

    const stalled = createCustomerDataSource(loadConfig(validEnv({ SIMULATED_SOURCE_LATENCY_MS: "500", SIMULATED_SOURCE_TIMEOUT_MS: "50" })).dataSource);
    started = performance.now();
    await expect(stalled.listConsumerLoans(customer.id)).rejects.toBeInstanceOf(DataSourceUnavailableError);
    const elapsed = performance.now() - started;
    expect(elapsed).toBeGreaterThanOrEqual(45);
    expect(elapsed).toBeLessThan(400);
    expect(await stalled.checkHealth()).toEqual({ ok: true });
  });

  it("is selected through CUSTOMER_DATA_SOURCE", async () => {
    const config = loadConfig(validEnv({ SIMULATED_SOURCE_SEED: "test-seed", SIMULATED_SOURCE_CUSTOMERS: "200" }));
    const selected = createCustomerDataSource(config.dataSource);
    expect(selected.kind).toBe("simulated");
    expect(await selected.findCustomer(customers[5]!.id)).toEqual(customers[5]);
  });
});
