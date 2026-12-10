import { presentConsentForThirdParty } from "../consents/presenters.js";
import type { ConsumerLoan, DepositAccount, Money } from "../data-source/index.js";
import type { AccessMeta, ExchangeProfile, PortabilityRequestView } from "./profile.js";

const lower = (value: string) => value.toLowerCase();

const twoDecimals = (value: string) => {
  const [whole, fraction = ""] = value.split(".");
  return `${whole}.${fraction.padEnd(2, "0")}`;
};

const money = (value: Money) => ({ amount: twoDecimals(value.amount), currency: value.currency });

const meta = (access: AccessMeta, extra: Record<string, unknown> = {}) => ({
  consent_id: access.consentId,
  retrieved_at: access.retrievedAt.toISOString(),
  ...extra,
});

function loanSummary(loan: ConsumerLoan) {
  return {
    consumer_loan_id: loan.id,
    product: lower(loan.product),
    product_name: loan.productName,
    masked_number: loan.maskedNumber,
    outstanding_balance: money(loan.outstandingBalance),
    balance_as_of: loan.balanceAsOf,
    status: lower(loan.status),
  };
}

function loanDetail(loan: ConsumerLoan) {
  return {
    ...loanSummary(loan),
    original_principal: money(loan.originalPrincipal),
    installment_amount: money(loan.installmentAmount),
    annual_effective_rate: twoDecimals(loan.annualEffectiveRate),
    rate_type: lower(loan.rateType),
    term_months: loan.termMonths,
    installments_paid: loan.installmentsPaid,
    remaining_installments: loan.remainingInstallments,
    disbursement_date: loan.disbursementDate,
    next_payment_date: loan.nextPaymentDate,
    maturity_date: loan.maturityDate,
    days_past_due: loan.daysPastDue,
  };
}

function account(item: DepositAccount) {
  return {
    deposit_account_id: item.id,
    type: lower(item.type),
    product_name: item.productName,
    masked_number: item.maskedNumber,
    available_balance: money(item.availableBalance),
    ledger_balance: money(item.ledgerBalance),
    balance_as_of: item.balanceAsOf,
    annual_effective_rate: item.annualEffectiveRate === null ? null : twoDecimals(item.annualEffectiveRate),
    opened_at: item.openedAt,
    maturity_date: item.maturityDate,
    status: lower(item.status),
  };
}

function portabilityRequest(request: PortabilityRequestView) {
  return {
    portability_request_id: request.id,
    consumer_loan_id: request.consumerLoanId,
    status: lower(request.status),
    reason: request.reason,
    requested_at: request.requestedAt.toISOString(),
  };
}

export const baseProfile: ExchangeProfile = {
  name: "base",
  version: "0.1",
  provisional: true,

  customerProfile: (customer, access) => ({
    data: {
      given_names: customer.givenNames,
      family_names: customer.familyNames,
      document: { type: customer.documentType, number: customer.documentNumber },
      birth_date: customer.birthDate,
      email: customer.email,
      mobile_phone: customer.mobilePhone,
      city: customer.city,
      department: customer.department,
      customer_since: customer.customerSince,
    },
    meta: meta(access),
  }),

  products: (overview, access) => ({
    data: {
      ...(overview.depositAccounts ? { deposit_accounts: overview.depositAccounts.map(account) } : {}),
      ...(overview.consumerLoans ? { consumer_loans: overview.consumerLoans.map(loanSummary) } : {}),
    },
    meta: meta(access, { data_categories: overview.categories }),
  }),

  depositAccounts: (accounts, access) => ({ data: accounts.map(account), meta: meta(access) }),

  consumerLoans: (loans, access) => ({ data: loans.map(loanSummary), meta: meta(access) }),

  consumerLoan: (loan, access) => ({ data: loanDetail(loan), meta: meta(access) }),

  portabilityPackage: ({ request, loan }, access) => ({
    data: {
      ...portabilityRequest(request),
      consumer_loan: {
        consumer_loan_id: loan.id,
        product: lower(loan.product),
        product_name: loan.productName,
        masked_number: loan.maskedNumber,
        outstanding_balance: money(loan.outstandingBalance),
        balance_as_of: loan.balanceAsOf,
        annual_effective_rate: twoDecimals(loan.annualEffectiveRate),
        rate_type: lower(loan.rateType),
        remaining_term_months: loan.remainingInstallments,
        installment_amount: money(loan.installmentAmount),
        next_payment_date: loan.nextPaymentDate,
        status: lower(loan.status),
      },
    },
    meta: meta(access),
  }),

  portabilityRequest: (request, access) => ({ data: portabilityRequest(request), meta: meta(access) }),

  consent: (consent, now) => presentConsentForThirdParty(consent, now),

  consentStatusEvent: (event, { eventNamespace }) => ({
    events: {
      [`${eventNamespace}/consent-status-changed`]: {
        consent_id: event.consentId,
        status: lower(event.status),
        reason: event.reason,
        occurred_at: event.occurredAt.toISOString(),
      },
    },
  }),
};
