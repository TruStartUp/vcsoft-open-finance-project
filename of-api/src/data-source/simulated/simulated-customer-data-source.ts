import { setTimeout as sleep } from "node:timers/promises";
import {
  DataSourceUnavailableError,
  type ConsumerLoan,
  type Customer,
  type CustomerDataSource,
  type DataSourceHealth,
  type DepositAccount,
  type DocumentType,
} from "../customer-data-source.js";
import { generateDataset, type SimulatedDataset, type SimulatedDatasetOptions } from "./generator.js";

export interface SimulatedSourceOptions extends SimulatedDatasetOptions {
  latencyMs?: number;
  timeoutMs?: number;
}

export class SimulatedCustomerDataSource implements CustomerDataSource {
  readonly kind = "simulated";
  readonly #latencyMs: number;
  readonly #timeoutMs: number;
  readonly #customers = new Map<string, Customer>();
  readonly #byDocument = new Map<string, Customer>();
  readonly #loans = new Map<string, ConsumerLoan[]>();
  readonly #accounts = new Map<string, DepositAccount[]>();

  constructor(options: SimulatedSourceOptions) {
    this.#latencyMs = options.latencyMs ?? 0;
    this.#timeoutMs = options.timeoutMs ?? 0;
    const dataset = generateDataset(options);
    for (const customer of dataset.customers) {
      this.#customers.set(customer.id, customer);
      this.#byDocument.set(`${customer.documentType}:${customer.documentNumber}`, customer);
    }
    for (const loan of dataset.loans) this.#push(this.#loans, loan.customerId, loan);
    for (const account of dataset.accounts) this.#push(this.#accounts, account.customerId, account);
  }

  snapshot(): SimulatedDataset {
    return structuredClone({
      customers: [...this.#customers.values()],
      loans: [...this.#loans.values()].flat(),
      accounts: [...this.#accounts.values()].flat(),
    });
  }

  async findCustomer(customerId: string): Promise<Customer | null> {
    await this.#delay();
    return clone(this.#customers.get(customerId));
  }

  async findCustomerByDocument(documentType: DocumentType, documentNumber: string): Promise<Customer | null> {
    await this.#delay();
    return clone(this.#byDocument.get(`${documentType}:${documentNumber}`));
  }

  async listConsumerLoans(customerId: string): Promise<ConsumerLoan[]> {
    await this.#delay();
    return structuredClone(this.#loans.get(customerId) ?? []);
  }

  async findConsumerLoan(customerId: string, loanId: string): Promise<ConsumerLoan | null> {
    await this.#delay();
    return clone(this.#loans.get(customerId)?.find((loan) => loan.id === loanId));
  }

  async listDepositAccounts(customerId: string): Promise<DepositAccount[]> {
    await this.#delay();
    return structuredClone(this.#accounts.get(customerId) ?? []);
  }

  async checkHealth(): Promise<DataSourceHealth> {
    return { ok: true };
  }

  async #delay(): Promise<void> {
    if (this.#latencyMs === 0) return;
    if (this.#timeoutMs > 0 && this.#latencyMs >= this.#timeoutMs) {
      await sleep(this.#timeoutMs);
      throw new DataSourceUnavailableError(`the simulated source did not answer within ${this.#timeoutMs} ms`);
    }
    await sleep(this.#latencyMs);
  }

  #push<T>(map: Map<string, T[]>, key: string, value: T): void {
    const list = map.get(key);
    if (list) list.push(value);
    else map.set(key, [value]);
  }
}

function clone<T>(value: T | undefined): T | null {
  return value === undefined ? null : structuredClone(value);
}
