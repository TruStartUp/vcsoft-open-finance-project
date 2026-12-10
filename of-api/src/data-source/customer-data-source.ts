export type DocumentType = "CC" | "CE" | "PA";

export interface Money {
  amount: string;
  currency: "COP";
}

export interface Customer {
  id: string;
  documentType: DocumentType;
  documentNumber: string;
  givenNames: string;
  familyNames: string;
  birthDate: string;
  email: string;
  mobilePhone: string;
  city: string;
  department: string;
  customerSince: string;
}

export type ConsumerLoanProduct = "FREE_INVESTMENT" | "PAYROLL" | "VEHICLE";
export type ConsumerLoanStatus = "CURRENT" | "PAST_DUE" | "PAID_OFF";

export interface ConsumerLoan {
  id: string;
  customerId: string;
  product: ConsumerLoanProduct;
  productName: string;
  maskedNumber: string;
  originalPrincipal: Money;
  outstandingBalance: Money;
  balanceAsOf: string;
  installmentAmount: Money;
  annualEffectiveRate: string;
  rateType: "FIXED";
  termMonths: number;
  installmentsPaid: number;
  remainingInstallments: number;
  disbursementDate: string;
  nextPaymentDate: string | null;
  maturityDate: string;
  status: ConsumerLoanStatus;
  daysPastDue: number;
}

export type DepositAccountType = "SAVINGS" | "CHECKING" | "TERM_DEPOSIT";
export type DepositAccountStatus = "ACTIVE" | "INACTIVE";

export interface DepositAccount {
  id: string;
  customerId: string;
  type: DepositAccountType;
  productName: string;
  maskedNumber: string;
  availableBalance: Money;
  ledgerBalance: Money;
  balanceAsOf: string;
  annualEffectiveRate: string | null;
  openedAt: string;
  maturityDate: string | null;
  status: DepositAccountStatus;
}

export interface DataSourceHealth {
  ok: boolean;
  detail?: string;
}

/**
 * Boundary between the module and the entity's systems of record.
 * Lookups return null and listings return [] for unknown customers; implementations throw
 * DataSourceUnavailableError when the backing system cannot answer.
 */
export interface CustomerDataSource {
  readonly kind: string;
  findCustomer(customerId: string): Promise<Customer | null>;
  findCustomerByDocument(documentType: DocumentType, documentNumber: string): Promise<Customer | null>;
  listConsumerLoans(customerId: string): Promise<ConsumerLoan[]>;
  findConsumerLoan(customerId: string, loanId: string): Promise<ConsumerLoan | null>;
  listDepositAccounts(customerId: string): Promise<DepositAccount[]>;
  checkHealth(): Promise<DataSourceHealth>;
}

export class DataSourceUnavailableError extends Error {
  readonly code = "data_source_unavailable";

  constructor(message: string, options?: { cause?: unknown }) {
    super(message, options);
    this.name = "DataSourceUnavailableError";
  }
}
