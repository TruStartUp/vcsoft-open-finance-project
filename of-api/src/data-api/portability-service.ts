import { z } from "zod";
import { ACCESS_EVENTS } from "../audit/access-log.js";
import type { CustomerDataSource } from "../data-source/index.js";
import { withTransaction, type Database } from "../db.js";
import { AppError } from "../errors.js";
import type { PortabilityPackage, PortabilityRequestView, PortableLoan } from "../exchange/profile.js";
import type { PortabilityRequest, Prisma } from "../generated/prisma/client.js";
import { uuidv7 } from "../ids.js";
import { PORTABILITY_CATEGORY, PORTABILITY_PURPOSE } from "../oauth/authorization-details.js";
import type { DataAccessGuard, DataRequestContext } from "./access-guard.js";

const REQUIREMENT = { categories: [PORTABILITY_CATEGORY], purpose: PORTABILITY_PURPOSE } as const;

export class PortabilityService {
  constructor(
    private readonly db: Database,
    private readonly guard: DataAccessGuard,
    private readonly dataSource: CustomerDataSource,
    private readonly exchangeProfile: string,
    private readonly now: () => Date = () => new Date(),
  ) {}

  async request(ctx: DataRequestContext, consumerLoanId: string) {
    const access = await this.guard.authorize(ctx, REQUIREMENT);
    const { consent } = access;
    const loan = await this.guard.read(ctx, access, () => this.dataSource.findConsumerLoan(consent.subjectId, consumerLoanId));
    const reason = !loan ? "consumer_loan_not_found" : loan.status === "PAID_OFF" ? "consumer_loan_not_eligible" : null;
    const request: PortabilityRequestView = {
      id: uuidv7(),
      consentId: consent.id,
      consumerLoanId,
      status: reason ? "REJECTED" : "INFORMATION_DELIVERED",
      reason,
      requestedAt: this.now(),
    };
    const details = { portability_request_id: request.id, consumer_loan_id: consumerLoanId };
    const store = (tx: Prisma.TransactionClient) =>
      tx.portabilityRequest.create({
        data: {
          ...request,
          thirdPartyId: consent.thirdPartyId,
          subjectId: consent.subjectId,
          exchangeProfile: this.exchangeProfile,
          requestId: ctx.requestId,
        },
      });
    if (reason) {
      await withTransaction(this.db, async (tx) => {
        await store(tx);
        await this.guard.deny(ctx, consent, reason, access.categories, details);
      });
    } else {
      await this.guard.record(ctx, access, details, undefined, store);
    }
    if (!loan) {
      throw new AppError("consumer_loan_not_found", "The consumer has no consumer loan with this identifier", { portability_request_id: request.id });
    }
    if (reason) {
      throw new AppError("consumer_loan_not_eligible", "A paid-off loan has no balance to assess for portability", {
        portability_request_id: request.id,
        loan_status: loan.status.toLowerCase(),
      });
    }
    const pkg: PortabilityPackage = { request, loan: portable(loan) };
    return { consent, package: pkg };
  }

  async get(ctx: DataRequestContext, id: string) {
    const access = await this.guard.authorize(ctx, REQUIREMENT);
    const row = z.uuid().safeParse(id).success ? await this.db.portabilityRequest.findUnique({ where: { id } }) : null;
    const owned = row !== null && row.thirdPartyId === access.consent.thirdPartyId && row.subjectId === access.consent.subjectId;
    const details = { portability_request_id: id };
    if (!owned) {
      await this.guard.deny(ctx, access.consent, "portability_request_not_found", access.categories, details, ACCESS_EVENTS.portabilityRead);
      throw new AppError("portability_request_not_found", "Portability request not found");
    }
    await this.guard.record(ctx, access, details, ACCESS_EVENTS.portabilityRead);
    return { consent: access.consent, request: view(row) };
  }
}

function view(row: PortabilityRequest): PortabilityRequestView {
  return {
    id: row.id,
    consentId: row.consentId,
    consumerLoanId: row.consumerLoanId,
    status: row.status,
    reason: row.reason,
    requestedAt: row.requestedAt,
  };
}

function portable(loan: PortableLoan): PortableLoan {
  return {
    id: loan.id,
    product: loan.product,
    productName: loan.productName,
    maskedNumber: loan.maskedNumber,
    outstandingBalance: loan.outstandingBalance,
    balanceAsOf: loan.balanceAsOf,
    annualEffectiveRate: loan.annualEffectiveRate,
    rateType: loan.rateType,
    remainingInstallments: loan.remainingInstallments,
    installmentAmount: loan.installmentAmount,
    nextPaymentDate: loan.nextPaymentDate,
    status: loan.status,
  };
}
