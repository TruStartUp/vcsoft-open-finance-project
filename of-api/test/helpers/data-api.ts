import type {
  ConsumerLoan,
  Customer,
  CustomerDataSource,
  DepositAccount,
  DocumentType,
} from "../../src/data-source/index.js";
import { DataSourceUnavailableError } from "../../src/data-source/index.js";
import type { SimulatedCustomerDataSource } from "../../src/data-source/simulated/simulated-customer-data-source.js";

export class RecordingDataSource implements CustomerDataSource {
  readonly kind: string;
  readonly calls: string[] = [];
  failing = false;
  #gate: { reached: () => void; released: Promise<void> } | undefined;

  constructor(private readonly inner: CustomerDataSource) {
    this.kind = inner.kind;
  }

  findCustomer(customerId: string) {
    return this.#call("findCustomer", () => this.inner.findCustomer(customerId));
  }

  findCustomerByDocument(documentType: DocumentType, documentNumber: string) {
    return this.inner.findCustomerByDocument(documentType, documentNumber);
  }

  listConsumerLoans(customerId: string) {
    return this.#call("listConsumerLoans", () => this.inner.listConsumerLoans(customerId));
  }

  findConsumerLoan(customerId: string, loanId: string) {
    return this.#call("findConsumerLoan", () => this.inner.findConsumerLoan(customerId, loanId));
  }

  listDepositAccounts(customerId: string) {
    return this.#call("listDepositAccounts", () => this.inner.listDepositAccounts(customerId));
  }

  checkHealth() {
    return this.inner.checkHealth();
  }

  /** The next lookup waits until `release` is called; `reached` resolves when it starts waiting. */
  hold(): { reached: Promise<void>; release: () => void } {
    let release!: () => void;
    let reached!: () => void;
    const released = new Promise<void>((resolve) => (release = resolve));
    const started = new Promise<void>((resolve) => (reached = resolve));
    this.#gate = { reached, released };
    return { reached: started, release };
  }

  #call<T>(name: string, work: () => Promise<T>): Promise<T> {
    this.calls.push(name);
    if (this.failing) return Promise.reject(new DataSourceUnavailableError("the core does not answer"));
    const gate = this.#gate;
    if (!gate) return work();
    this.#gate = undefined;
    gate.reached();
    return gate.released.then(work);
  }
}

export interface CustomerFixture {
  customer: Customer;
  accounts: DepositAccount[];
  loans: ConsumerLoan[];
}

export function pickCustomers(source: SimulatedCustomerDataSource) {
  const { customers, loans, accounts } = source.snapshot();
  const fixtures: CustomerFixture[] = customers.map((customer) => ({
    customer,
    accounts: accounts.filter((account) => account.customerId === customer.id),
    loans: loans.filter((loan) => loan.customerId === customer.id),
  }));
  const withBoth = fixtures.find((item) => item.accounts.length > 0 && item.loans.some((loan) => loan.status !== "PAID_OFF"));
  const withPaidOff = fixtures.find((item) => item.loans.some((loan) => loan.status === "PAID_OFF") && item.loans.some((loan) => loan.status !== "PAID_OFF"));
  if (!withBoth || !withPaidOff) throw new Error("the simulated population lacks the customers these tests need");
  const other = fixtures.find((item) => item.customer.id !== withBoth.customer.id && item.loans.length > 0)!;
  return { withBoth, withPaidOff, other };
}
