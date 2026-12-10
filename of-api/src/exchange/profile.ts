import { ConfigError } from "../config.js";
import type { ConsentRecord } from "../consents/consent-service.js";
import type { ConsumerLoan, Customer, DepositAccount } from "../data-source/index.js";
import type { ConsentStatus, PortabilityRequestStatus } from "../generated/prisma/client.js";
import type { ProductCategory } from "../oauth/authorization-details.js";
import { baseProfile } from "./base-profile.js";

export interface AccessMeta {
  consentId: string;
  retrievedAt: Date;
}

export interface ProductsOverview {
  categories: ProductCategory[];
  depositAccounts?: DepositAccount[];
  consumerLoans?: ConsumerLoan[];
}

export type PortableLoan = Pick<
  ConsumerLoan,
  | "id"
  | "product"
  | "productName"
  | "maskedNumber"
  | "outstandingBalance"
  | "balanceAsOf"
  | "annualEffectiveRate"
  | "rateType"
  | "remainingInstallments"
  | "installmentAmount"
  | "nextPaymentDate"
  | "status"
>;

export interface PortabilityRequestView {
  id: string;
  consentId: string;
  consumerLoanId: string;
  status: PortabilityRequestStatus;
  reason: string | null;
  requestedAt: Date;
}

export interface PortabilityPackage {
  request: PortabilityRequestView;
  loan: PortableLoan;
}

export interface ConsentStatusEvent {
  notificationId: string;
  consentId: string;
  status: ConsentStatus;
  reason: string | null;
  occurredAt: Date;
}

export interface ExchangeProfile {
  readonly name: string;
  readonly version: string;
  readonly provisional: boolean;
  customerProfile(customer: Customer, meta: AccessMeta): unknown;
  products(overview: ProductsOverview, meta: AccessMeta): unknown;
  depositAccounts(accounts: DepositAccount[], meta: AccessMeta): unknown;
  consumerLoans(loans: ConsumerLoan[], meta: AccessMeta): unknown;
  consumerLoan(loan: ConsumerLoan, meta: AccessMeta): unknown;
  portabilityPackage(pkg: PortabilityPackage, meta: AccessMeta): unknown;
  portabilityRequest(request: PortabilityRequestView, meta: AccessMeta): unknown;
  consent(consent: ConsentRecord, now: Date): unknown;
  consentStatusEvent(event: ConsentStatusEvent, context: { eventNamespace: string }): Record<string, unknown>;
}

export const EXCHANGE_PROFILE_HEADER = "Exchange-Profile";

export function profileId(profile: Pick<ExchangeProfile, "name" | "version">): string {
  return `${profile.name}-${profile.version}`;
}

export const BUILT_IN_PROFILES: readonly ExchangeProfile[] = [baseProfile];

export function resolveExchangeProfile(id: string, extra: readonly ExchangeProfile[] = []): ExchangeProfile {
  const available = [...BUILT_IN_PROFILES, ...extra];
  const profile = available.find((candidate) => profileId(candidate) === id);
  if (!profile) {
    throw new ConfigError([`EXCHANGE_PROFILE: unknown profile ${id}; available: ${available.map(profileId).join(", ")}`]);
  }
  return profile;
}
