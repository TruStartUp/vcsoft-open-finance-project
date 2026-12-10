import { z } from "zod";
import type { ConsumerLoan, Customer, CustomerDataSource, DataSourceHealth, DepositAccount, DocumentType } from "./customer-data-source.js";

const text = (max = 200) => z.string().trim().min(1).max(max);
const identifier = text(128);
const isoDate = z.iso.date();
const money = z.strictObject({ amount: z.string().regex(/^(0|[1-9]\d{0,14})(\.\d{1,2})?$/), currency: z.literal("COP") });
const balance = z.strictObject({ amount: z.string().regex(/^-?(0|[1-9]\d{0,14})(\.\d{1,2})?$/), currency: z.literal("COP") });
const rate = z.string().regex(/^(0|[1-9]\d{0,2})(\.\d{1,2})?$/);
const masked = z.string().regex(/^[^\d]{2,}\d{4}$/);
const count = z.number().int().min(0).max(1200);

const customer = z.strictObject({
  id: identifier,
  documentType: z.enum(["CC", "CE", "PA"]),
  documentNumber: z.string().regex(/^[A-Z0-9]{5,12}$/),
  givenNames: text(),
  familyNames: text(),
  birthDate: isoDate,
  email: z.email(),
  mobilePhone: z.string().regex(/^\+\d{8,15}$/),
  city: text(),
  department: text(),
  customerSince: isoDate,
});

const depositAccount = z.strictObject({
  id: identifier,
  customerId: identifier,
  type: z.enum(["SAVINGS", "CHECKING", "TERM_DEPOSIT"]),
  productName: text(),
  maskedNumber: masked,
  availableBalance: balance,
  ledgerBalance: balance,
  balanceAsOf: isoDate,
  annualEffectiveRate: rate.nullable(),
  openedAt: isoDate,
  maturityDate: isoDate.nullable(),
  status: z.enum(["ACTIVE", "INACTIVE"]),
});

const consumerLoan = z.strictObject({
  id: identifier,
  customerId: identifier,
  product: z.enum(["FREE_INVESTMENT", "PAYROLL", "VEHICLE"]),
  productName: text(),
  maskedNumber: masked,
  originalPrincipal: money,
  outstandingBalance: money,
  balanceAsOf: isoDate,
  installmentAmount: money,
  annualEffectiveRate: rate,
  rateType: z.literal("FIXED"),
  termMonths: count.min(1),
  installmentsPaid: count,
  remainingInstallments: count,
  disbursementDate: isoDate,
  nextPaymentDate: isoDate.nullable(),
  maturityDate: isoDate,
  status: z.enum(["CURRENT", "PAST_DUE", "PAID_OFF"]),
  daysPastDue: z.number().int().min(0).max(36_500),
});

const health = z.strictObject({ ok: z.boolean(), detail: z.string().max(500).optional() });

export interface ResponseIssue {
  path: string;
  code: string;
}

/** Thrown when an implementation answers outside the data contract; it names fields and rule codes, never values. */
export class DataSourceInvalidResponseError extends Error {
  readonly code = "data_source_invalid_response";

  constructor(
    readonly operation: string,
    readonly issues: ResponseIssue[],
  ) {
    super(`The customer data source returned a response to ${operation} outside the data contract`);
    this.name = "DataSourceInvalidResponseError";
  }
}

function check<T>(operation: string, schema: z.ZodType<T>, value: unknown, owner?: { field: "id" | "customerId"; expected: string }): T {
  const parsed = schema.safeParse(value);
  const issues: ResponseIssue[] = parsed.success ? [] : parsed.error.issues.slice(0, 20).map((issue) => ({ path: issue.path.join("."), code: issue.code }));
  if (parsed.success && owner) {
    const records = (Array.isArray(parsed.data) ? parsed.data : [parsed.data]) as Record<string, unknown>[];
    records.forEach((record, index) => {
      if (record && record[owner.field] !== owner.expected) issues.push({ path: Array.isArray(parsed.data) ? `${index}.${owner.field}` : owner.field, code: "not_the_requested_customer" });
    });
  }
  if (issues.length > 0) throw new DataSourceInvalidResponseError(operation, issues);
  return parsed.data as T;
}

/**
 * The single boundary between the configured implementation and the module: every answer is checked
 * against the data contract before anything uses it, and only checked copies go further.
 */
export class ValidatedCustomerDataSource implements CustomerDataSource {
  constructor(private readonly inner: CustomerDataSource) {}

  get kind(): string {
    return this.inner.kind;
  }

  async findCustomer(customerId: string): Promise<Customer | null> {
    return check("findCustomer", customer.nullable(), await this.inner.findCustomer(customerId), { field: "id", expected: customerId });
  }

  async findCustomerByDocument(documentType: DocumentType, documentNumber: string): Promise<Customer | null> {
    const found = check("findCustomerByDocument", customer.nullable(), await this.inner.findCustomerByDocument(documentType, documentNumber));
    if (found && (found.documentType !== documentType || found.documentNumber !== documentNumber)) {
      throw new DataSourceInvalidResponseError("findCustomerByDocument", [{ path: "documentNumber", code: "not_the_requested_customer" }]);
    }
    return found;
  }

  async listConsumerLoans(customerId: string): Promise<ConsumerLoan[]> {
    return check("listConsumerLoans", z.array(consumerLoan).max(1000), await this.inner.listConsumerLoans(customerId), { field: "customerId", expected: customerId });
  }

  async findConsumerLoan(customerId: string, loanId: string): Promise<ConsumerLoan | null> {
    const loan = check("findConsumerLoan", consumerLoan.nullable(), await this.inner.findConsumerLoan(customerId, loanId), { field: "customerId", expected: customerId });
    if (loan && loan.id !== loanId) throw new DataSourceInvalidResponseError("findConsumerLoan", [{ path: "id", code: "not_the_requested_record" }]);
    return loan;
  }

  async listDepositAccounts(customerId: string): Promise<DepositAccount[]> {
    return check("listDepositAccounts", z.array(depositAccount).max(1000), await this.inner.listDepositAccounts(customerId), { field: "customerId", expected: customerId });
  }

  async checkHealth(): Promise<DataSourceHealth> {
    return check("checkHealth", health, await this.inner.checkHealth()) as DataSourceHealth;
  }
}
