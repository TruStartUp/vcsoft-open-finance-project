import type { ExchangeProfile } from "../../src/exchange/profile.js";

export const flatProfile: ExchangeProfile = {
  name: "flat",
  version: "1.0",
  provisional: true,
  customerProfile: (customer, meta) => ({ consent: meta.consentId, name: `${customer.givenNames} ${customer.familyNames}` }),
  products: (overview, meta) => ({
    consent: meta.consentId,
    categories: overview.categories,
    accounts: overview.depositAccounts?.map((account) => account.id) ?? null,
    loans: overview.consumerLoans?.map((loan) => loan.id) ?? null,
  }),
  depositAccounts: (accounts, meta) => ({ consent: meta.consentId, accounts: accounts.map((account) => ({ id: account.id, balance: Number(account.availableBalance.amount) })) }),
  consumerLoans: (loans, meta) => ({ consent: meta.consentId, loans: loans.map((loan) => loan.id) }),
  consumerLoan: (loan, meta) => ({ consent: meta.consentId, loan: loan.id, balance: Number(loan.outstandingBalance.amount) }),
  portabilityPackage: ({ request, loan }, meta) => ({
    consent: meta.consentId,
    request: request.id,
    loan: loan.id,
    balance: Number(loan.outstandingBalance.amount),
    rate: Number(loan.annualEffectiveRate),
    months: loan.remainingInstallments,
  }),
  portabilityRequest: (request) => ({ request: request.id, state: request.status }),
  consent: (consent) => ({ id: consent.id, state: consent.status }),
  consentStatusEvent: (event) => ({ events: { "urn:test:consent": { id: event.consentId, state: event.status } } }),
};
