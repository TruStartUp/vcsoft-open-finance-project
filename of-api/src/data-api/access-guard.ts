import { ACCESS_EVENTS, type AccessEventType, type AccessLog, type DetailValue } from "../audit/access-log.js";
import type { ConsentRecord, ConsentService } from "../consents/consent-service.js";
import { DataSourceInvalidResponseError, DataSourceUnavailableError } from "../data-source/index.js";
import { AppError } from "../errors.js";
import type { Prisma } from "../generated/prisma/client.js";
import type { DataCategory } from "../oauth/authorization-details.js";
import type { ThirdPartyCaller } from "../oauth/resource-auth.js";

export interface DataRequestContext {
  caller: ThirdPartyCaller;
  requestId: string;
  resource: string;
}

export type DataRequirement =
  | { categories: readonly DataCategory[]; purpose?: string }
  | { anyOf: readonly DataCategory[]; purpose?: string };

export interface AuthorizedAccess {
  consent: ConsentRecord;
  categories: DataCategory[];
}

type Details = Record<string, DetailValue>;

export class DataAccessGuard {
  constructor(
    private readonly consents: ConsentService,
    private readonly accessLog: AccessLog,
  ) {}

  async authorize(ctx: DataRequestContext, need: DataRequirement): Promise<AuthorizedAccess> {
    const requested = "categories" in need ? [...need.categories] : [...need.anyOf];
    let consent: ConsentRecord;
    try {
      consent = await this.consents.assertConsentActive({
        grantId: ctx.caller.grantId ?? undefined,
        clientId: ctx.caller.clientId,
        accountId: ctx.caller.accountId ?? undefined,
      });
    } catch (error) {
      if (error instanceof AppError && error.code === "consent_not_active") {
        const reason = String((error.details as { reason?: unknown } | undefined)?.reason ?? "consent_not_active");
        await this.#append(ctx, null, "DENIED", requested, { reason, consentId: await this.consents.consentIdForGrant(ctx.caller.grantId) });
      }
      throw error;
    }

    if (need.purpose !== undefined && consent.purpose !== need.purpose) {
      await this.deny(ctx, consent, "purpose_not_consented", requested, { required_purpose: need.purpose });
      throw new AppError("purpose_not_consented", `This operation serves the ${need.purpose} purpose, which the consent does not cover`, {
        required: need.purpose,
        consented: consent.purpose,
      });
    }

    const consented = new Set<string>(consent.dataCategories);
    const categories = "categories" in need ? requested : requested.filter((category) => consented.has(category));
    const missing = "categories" in need ? requested.filter((category) => !consented.has(category)) : categories.length === 0 ? requested : [];
    if (categories.length === 0 || missing.length > 0) {
      await this.deny(ctx, consent, "data_category_not_consented", requested, { missing });
      throw new AppError("data_category_not_consented", "The consent does not cover the requested data categories", {
        requested,
        consented: consent.dataCategories,
        missing,
      });
    }
    return { consent, categories };
  }

  async read<T>(ctx: DataRequestContext, access: AuthorizedAccess, fetch: () => Promise<T>): Promise<T> {
    try {
      return await fetch();
    } catch (error) {
      if (error instanceof DataSourceUnavailableError) {
        await this.deny(ctx, access.consent, "data_source_unavailable", access.categories);
      }
      if (error instanceof DataSourceInvalidResponseError) {
        await this.deny(ctx, access.consent, "data_source_invalid_response", access.categories, { operation: error.operation });
      }
      throw error;
    }
  }

  /** Rechecks the consent under the chain lock, so no access is recorded or served after the consent ended. */
  async record(
    ctx: DataRequestContext,
    access: AuthorizedAccess,
    details: Details = {},
    eventType: AccessEventType = ACCESS_EVENTS.dataAccess,
    alsoWrite?: (tx: Prisma.TransactionClient) => Promise<unknown>,
  ) {
    try {
      return await this.#append(ctx, access.consent, "ALLOWED", access.categories, { details, eventType }, async (tx) => {
        const reason = await this.consents.inactiveReason(tx, access.consent.id);
        if (reason) throw new AppError("consent_not_active", "No active consent covers this token", { reason });
        await alsoWrite?.(tx);
      });
    } catch (error) {
      if (error instanceof AppError && error.code === "consent_not_active") {
        const reason = String((error.details as { reason?: unknown }).reason);
        await this.#append(ctx, access.consent, "DENIED", access.categories, { reason, details, eventType });
      }
      throw error;
    }
  }

  deny(
    ctx: DataRequestContext,
    consent: ConsentRecord,
    reason: string,
    categories: readonly string[],
    details: Details = {},
    eventType: AccessEventType = ACCESS_EVENTS.dataAccess,
  ) {
    return this.#append(ctx, consent, "DENIED", categories, { reason, details, eventType });
  }

  #append(
    ctx: DataRequestContext,
    consent: ConsentRecord | null,
    outcome: "ALLOWED" | "DENIED",
    categories: readonly string[],
    extra: { reason?: string; details?: Details; eventType?: AccessEventType; consentId?: string | null },
    whileLocked?: (tx: Prisma.TransactionClient) => Promise<unknown>,
  ) {
    return this.accessLog.append(
      {
        eventType: extra.eventType ?? ACCESS_EVENTS.dataAccess,
        outcome,
        thirdPartyId: ctx.caller.thirdPartyId,
        clientId: ctx.caller.clientId,
        consentId: consent?.id ?? extra.consentId ?? null,
        subjectId: consent?.subjectId ?? ctx.caller.accountId,
        resource: ctx.resource,
        dataCategories: [...categories],
        reason: extra.reason ?? null,
        requestId: ctx.requestId,
        details: { ...(consent ? { purpose: consent.purpose } : {}), ...extra.details },
      },
      whileLocked ? { whileLocked } : {},
    );
  }
}
