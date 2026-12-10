import { ACCESS_EVENTS, type AccessLog } from "../audit/access-log.js";
import { withTransaction, type Database } from "../db.js";
import { AppError } from "../errors.js";
import {
  Prisma,
  type Consent,
  type ConsentChannel,
  type ConsentEvidence,
  type ConsentStatus,
  type ConsentStatusChange,
  type ThirdPartyStatus,
} from "../generated/prisma/client.js";
import { uuidv7 } from "../ids.js";
import type { CustomerDataAccessDetail } from "../oauth/authorization-details.js";
import { CONSENT_TRANSITIONS, effectiveStatus, eventFor, invalidTransition, statusFilter } from "./lifecycle.js";

export type ConsentRecord = Consent & { application: { clientId: string } | null };
export type ConsentDetail = ConsentRecord & { evidence: ConsentEvidence | null; statusHistory: ConsentStatusChange[] };
export type ConsentWithThirdParty = ConsentRecord & { thirdParty: { legalName: string; taxId: string } };

export interface ConsentEvidenceInput {
  channel: ConsentChannel;
  termsVersion: string;
  presented: Record<string, unknown>;
  sessionReference: string;
  userAgent: string | null;
  ipAddress: string | null;
}

export interface ConsentDecisionInput {
  subjectId: string;
  clientId: string;
  detail: CustomerDataAccessDetail;
  requestedAt: Date;
  evidence: ConsentEvidenceInput;
  requestId?: string | undefined;
}

export type ConsentActor =
  | { kind: "consumer"; subjectId: string }
  | { kind: "third_party"; thirdPartyId: string; clientId: string }
  | { kind: "admin"; actor: string };

export interface ConsentListFilter {
  status?: ConsentStatus | undefined;
  thirdPartyId?: string | undefined;
  subjectId?: string | undefined;
  purpose?: string | undefined;
}

export interface TokenLike {
  grantId?: string | undefined;
  clientId?: string | undefined;
  accountId?: string | undefined;
}

export interface ConsentStatusChangeEvent {
  consent: ConsentRecord;
  from: ConsentStatus | null;
  to: ConsentStatus;
  reason: string;
  noticeReason: string;
  actor: string;
  statusChangeId: string;
  occurredAt: Date;
}

export type ConsentStatusListener = (tx: Prisma.TransactionClient, change: ConsentStatusChangeEvent) => Promise<void>;

export interface TransitionOptions {
  actor: string;
  reason: string;
  noticeReason?: string;
  requestId?: string | undefined;
}

type TransitionOutcome = { consent: ConsentRecord; refused?: AppError };

const SYSTEM_EXPIRY = { actor: "system:expiry", reason: "validity_ended" } as const;
const CASCADE_BATCH = 200;
const recordInclude = { application: { select: { clientId: true } } } as const;

export class ConsentService {
  constructor(
    private readonly db: Database,
    private readonly accessLog: AccessLog,
    private readonly now: () => Date = () => new Date(),
    private readonly onStatusChange?: ConsentStatusListener,
  ) {}

  approve(input: ConsentDecisionInput, persistGrant: (consentId: string) => Promise<string>): Promise<ConsentRecord> {
    return this.#decide(input, "ACTIVE", persistGrant);
  }

  reject(input: ConsentDecisionInput): Promise<ConsentRecord> {
    return this.#decide(input, "REJECTED");
  }

  async revoke(consentId: string, by: ConsentActor, options: { reason?: string | undefined; requestId?: string | undefined } = {}) {
    const actor = by.kind === "consumer" ? "consumer" : by.kind === "third_party" ? `third_party:${by.clientId}` : by.actor;
    const noticeReason = by.kind === "consumer" ? "revoked_by_consumer" : by.kind === "third_party" ? "terminated_by_third_party" : "revoked_by_entity";
    const reason = options.reason ?? noticeReason;
    const outcome = await withTransaction(this.db, async (tx) => {
      const consent = await this.#lock(tx, consentId);
      if (!consent || !this.#owns(consent, by)) {
        if (consent && by.kind === "third_party") {
          await this.accessLog.append({
            eventType: ACCESS_EVENTS.consentRevoked,
            outcome: "DENIED",
            thirdPartyId: by.thirdPartyId,
            clientId: by.clientId,
            consentId,
            reason: "consent_not_owned",
            requestId: options.requestId ?? null,
          });
        }
        return null;
      }
      return this.#transition(tx, consent, "REVOKED", { actor, reason, noticeReason, requestId: options.requestId });
    });
    if (!outcome) throw notFound();
    if (outcome.refused) throw outcome.refused;
    return outcome.consent;
  }

  revokeForGrant(grantId: string, options: TransitionOptions): Promise<ConsentRecord | null> {
    return withTransaction(this.db, async (tx) => {
      const found = await tx.consent.findUnique({ where: { grantId }, select: { id: true } });
      const consent = found ? await this.#lock(tx, found.id) : null;
      if (!consent) return null;
      const outcome = await this.#transition(tx, consent, "REVOKED", options);
      return outcome.refused ? null : outcome.consent;
    });
  }

  async get(consentId: string): Promise<ConsentDetail> {
    const consent = await this.db.consent.findUnique({
      where: { id: consentId },
      include: { ...recordInclude, evidence: true, statusHistory: { orderBy: [{ occurredAt: "asc" }, { id: "asc" }] } },
    });
    if (!consent) throw notFound();
    return consent;
  }

  async getForThirdParty(consentId: string, caller: { thirdPartyId: string; clientId: string; requestId?: string | undefined }) {
    const consent = await this.db.consent.findUnique({ where: { id: consentId }, include: recordInclude });
    const owned = consent?.thirdPartyId === caller.thirdPartyId;
    await this.accessLog.append({
      eventType: ACCESS_EVENTS.consentRead,
      outcome: owned ? "ALLOWED" : "DENIED",
      thirdPartyId: caller.thirdPartyId,
      clientId: caller.clientId,
      consentId: consent ? consentId : null,
      reason: owned ? null : consent ? "consent_not_owned" : "consent_not_found",
      requestId: caller.requestId ?? null,
      ...(consent ? {} : { details: { requested_consent_id: consentId } }),
    });
    if (!consent || !owned) throw notFound();
    return consent;
  }

  listForSubject(subjectId: string): Promise<ConsentWithThirdParty[]> {
    return this.db.consent.findMany({
      where: { subjectId },
      include: { ...recordInclude, thirdParty: { select: { legalName: true, taxId: true } } },
      orderBy: { id: "desc" },
      take: 200,
    });
  }

  list(filter: ConsentListFilter, page: { before?: string | undefined; limit: number }): Promise<ConsentRecord[]> {
    return this.db.consent.findMany({
      where: {
        AND: [
          filter.status ? statusFilter(filter.status, this.now()) : {},
          filter.thirdPartyId ? { thirdPartyId: filter.thirdPartyId } : {},
          filter.subjectId ? { subjectId: filter.subjectId } : {},
          filter.purpose ? { purpose: filter.purpose } : {},
          page.before ? { id: { lt: page.before } } : {},
        ],
      },
      include: recordInclude,
      orderBy: { id: "desc" },
      take: page.limit,
    });
  }

  async applyThirdPartyStatus(change: { thirdPartyId: string; to: ThirdPartyStatus; actor: string; requestId?: string | undefined }) {
    const plan: Partial<Record<ThirdPartyStatus, { from: ConsentStatus[]; to: ConsentStatus; reason: string }>> = {
      SUSPENDED: { from: ["ACTIVE"], to: "SUSPENDED", reason: "third_party_suspended" },
      ENABLED: { from: ["SUSPENDED"], to: "ACTIVE", reason: "third_party_reenabled" },
      REVOKED: { from: ["ACTIVE", "SUSPENDED"], to: "REVOKED", reason: "third_party_revoked" },
    };
    const step = plan[change.to];
    if (!step) return 0;
    return withTransaction(this.db, async (tx) => {
      let changed = 0;
      let cursor: string | undefined;
      for (;;) {
        const batch = await tx.consent.findMany({
          where: { thirdPartyId: change.thirdPartyId, status: { in: step.from }, ...(cursor ? { id: { gt: cursor } } : {}) },
          select: { id: true },
          orderBy: { id: "asc" },
          take: CASCADE_BATCH,
        });
        for (const { id } of batch) {
          const consent = await this.#lock(tx, id);
          if (!consent || !step.from.includes(consent.status)) continue;
          const expired = effectiveStatus(consent, this.now()) === "EXPIRED";
          const options = expired ? SYSTEM_EXPIRY : { actor: change.actor, reason: step.reason, requestId: change.requestId };
          await this.#apply(tx, consent, expired ? "EXPIRED" : step.to, options);
          changed += 1;
        }
        if (batch.length < CASCADE_BATCH) return changed;
        cursor = batch.at(-1)!.id;
      }
    });
  }

  async expireDue(): Promise<number> {
    let expired = 0;
    for (;;) {
      const due = await this.db.consent.findMany({
        where: { status: { in: ["ACTIVE", "SUSPENDED"] }, validUntil: { lte: this.now() } },
        select: { id: true },
        orderBy: { id: "asc" },
        take: CASCADE_BATCH,
      });
      for (const { id } of due) {
        const done = await withTransaction(this.db, async (tx) => {
          const consent = await this.#lock(tx, id);
          if (!consent || effectiveStatus(consent, this.now()) !== "EXPIRED" || consent.status === "EXPIRED") return false;
          await this.#apply(tx, consent, "EXPIRED", SYSTEM_EXPIRY);
          return true;
        });
        if (done) expired += 1;
      }
      if (due.length < CASCADE_BATCH) return expired;
    }
  }

  async assertConsentActive(token: TokenLike | undefined | null): Promise<ConsentRecord> {
    const result = await this.checkToken(token);
    if (!result.active) {
      throw new AppError("consent_not_active", "No active consent covers this token", { reason: result.reason });
    }
    return result.consent;
  }

  async checkToken(token: TokenLike | undefined | null): Promise<{ active: true; consent: ConsentRecord } | { active: false; reason: string }> {
    if (!token) return { active: false, reason: "token_not_active" };
    if (!token.grantId) return { active: false, reason: "token_without_consent" };
    const consent = await this.db.consent.findUnique({ where: { grantId: token.grantId }, include: recordInclude });
    if (!consent) return { active: false, reason: "consent_not_found" };
    if (consent.application?.clientId !== token.clientId || consent.subjectId !== token.accountId) {
      return { active: false, reason: "consent_mismatch" };
    }
    const status = effectiveStatus(consent, this.now());
    if (status !== "ACTIVE") return { active: false, reason: `consent_${status.toLowerCase()}` };
    return { active: true, consent };
  }

  /** Status check for a write that must not happen once the consent stopped being active; reads what is committed now. */
  async inactiveReason(tx: Prisma.TransactionClient, consentId: string): Promise<string | null> {
    const consent = await tx.consent.findUnique({ where: { id: consentId }, select: { status: true, validUntil: true } });
    if (!consent) return "consent_not_found";
    const status = effectiveStatus(consent, this.now());
    return status === "ACTIVE" ? null : `consent_${status.toLowerCase()}`;
  }

  async consentIdForGrant(grantId: string | null | undefined): Promise<string | null> {
    if (!grantId) return null;
    const consent = await this.db.consent.findUnique({ where: { grantId }, select: { id: true } });
    return consent?.id ?? null;
  }

  async requester(clientId: string) {
    const application = await this.db.application.findUnique({
      where: { clientId },
      select: { name: true, thirdParty: { select: { legalName: true, taxId: true } } },
    });
    if (!application) throw new AppError("application_not_found", "The requesting application is not registered");
    return application;
  }

  async thirdPartyIdFor(clientId: string): Promise<string | null> {
    const application = await this.db.application.findUnique({ where: { clientId }, select: { thirdPartyId: true } });
    return application?.thirdPartyId ?? null;
  }

  async #decide(input: ConsentDecisionInput, decision: "ACTIVE" | "REJECTED", persistGrant?: (consentId: string) => Promise<string>) {
    const now = this.now();
    const validUntil = new Date(input.detail.expires_at);
    if (decision === "ACTIVE" && validUntil.getTime() <= now.getTime()) {
      throw new AppError("consent_request_expired", "The requested validity has already ended");
    }
    try {
      return await withTransaction(this.db, async (tx) => {
        const application = await tx.application.findUnique({
          where: { clientId: input.clientId },
          select: { id: true, status: true, thirdParty: { select: { id: true, status: true } } },
        });
        if (!application) throw new AppError("application_not_found", "The requesting application is not registered");
        if (decision === "ACTIVE" && (application.thirdParty.status !== "ENABLED" || application.status !== "ACTIVE")) {
          throw new AppError("third_party_not_enabled", "The requesting third party is not enabled");
        }
        const id = uuidv7();
        const grantId = persistGrant ? await persistGrant(id) : null;
        const created = await tx.consent.create({
          data: {
            id,
            subjectId: input.subjectId,
            thirdPartyId: application.thirdParty.id,
            applicationId: application.id,
            purpose: input.detail.purpose,
            purposeDescription: input.detail.purpose_description,
            dataCategories: input.detail.datatypes,
            validUntil,
            status: "REQUESTED",
            statusChangedAt: input.requestedAt,
            authorizationDetails: input.detail as unknown as Prisma.InputJsonValue,
            grantId,
            evidence: {
              create: {
                capturedAt: now,
                channel: input.evidence.channel,
                termsVersion: input.evidence.termsVersion,
                presented: input.evidence.presented as Prisma.InputJsonValue,
                sessionReference: input.evidence.sessionReference,
                userAgent: input.evidence.userAgent,
                ipAddress: input.evidence.ipAddress,
              },
            },
          },
          include: recordInclude,
        });
        await this.#record(tx, created, null, "REQUESTED", {
          actor: `third_party:${input.clientId}`,
          reason: "authorization_request",
          requestId: input.requestId,
          at: input.requestedAt,
        });
        const options = { actor: "consumer", reason: decision === "ACTIVE" ? "authorized_by_consumer" : "rejected_by_consumer", requestId: input.requestId };
        return this.#apply(tx, created, decision, options, now);
      });
    } catch (error) {
      if (error instanceof Prisma.PrismaClientKnownRequestError && error.code === "P2002") {
        throw new AppError("authorization_already_decided", "This authorization request was already decided");
      }
      throw error;
    }
  }

  async #transition(tx: Prisma.TransactionClient, consent: ConsentRecord, to: ConsentStatus, options: TransitionOptions): Promise<TransitionOutcome> {
    const now = this.now();
    let current = consent;
    if (effectiveStatus(consent, now) === "EXPIRED" && consent.status !== "EXPIRED") {
      current = await this.#apply(tx, consent, "EXPIRED", { ...SYSTEM_EXPIRY, requestId: options.requestId }, now);
      if (to === "EXPIRED") return { consent: current };
    }
    if (!CONSENT_TRANSITIONS[current.status].includes(to)) {
      return { consent: current, refused: invalidTransition(current.status, to) };
    }
    return { consent: await this.#apply(tx, current, to, options, now) };
  }

  async #apply(tx: Prisma.TransactionClient, consent: ConsentRecord, to: ConsentStatus, options: TransitionOptions, now = this.now()) {
    const from = consent.status;
    if (!CONSENT_TRANSITIONS[from].includes(to)) throw invalidTransition(from, to);
    if (to === "ACTIVE" && consent.validUntil.getTime() <= now.getTime()) throw invalidTransition("EXPIRED", to);
    const validFrom = to === "ACTIVE" && !consent.validFrom ? now : consent.validFrom;
    const { count } = await tx.consent.updateMany({ where: { id: consent.id, status: from }, data: { status: to, statusChangedAt: now, validFrom } });
    if (count !== 1) throw new AppError("status_change_conflict", "The consent status changed concurrently; retry");
    const updated = { ...consent, status: to, statusChangedAt: now, validFrom };
    const statusChangeId = await this.#record(tx, updated, from, to, { ...options, at: now });
    await this.#invalidateTokens(tx, consent.grantId, to);
    const noticeReason = options.noticeReason ?? options.reason;
    await this.onStatusChange?.(tx, { consent: updated, from, to, reason: options.reason, noticeReason, actor: options.actor, statusChangeId, occurredAt: now });
    return updated;
  }

  async #record(
    tx: Prisma.TransactionClient,
    consent: ConsentRecord,
    from: ConsentStatus | null,
    to: ConsentStatus,
    options: TransitionOptions & { at: Date },
  ): Promise<string> {
    const change = await tx.consentStatusChange.create({
      data: { consentId: consent.id, fromStatus: from, toStatus: to, reason: options.reason, actor: options.actor, occurredAt: options.at },
      select: { id: true },
    });
    await this.accessLog.append({
      eventType: eventFor(from, to),
      outcome: "ALLOWED",
      thirdPartyId: consent.thirdPartyId,
      clientId: consent.application?.clientId ?? null,
      consentId: consent.id,
      subjectId: consent.subjectId,
      dataCategories: consent.dataCategories,
      reason: options.reason,
      requestId: options.requestId ?? null,
      details: { from: from?.toLowerCase() ?? null, to: to.toLowerCase(), actor: options.actor },
    });
    return change.id;
  }

  async #invalidateTokens(tx: Prisma.TransactionClient, grantId: string | null, to: ConsentStatus) {
    if (!grantId || to === "ACTIVE") return;
    if (to === "SUSPENDED") {
      await tx.oidcPayload.deleteMany({ where: { grantId, type: { in: ["AccessToken", "AuthorizationCode"] } } });
      return;
    }
    await tx.oidcPayload.deleteMany({ where: { OR: [{ grantId }, { type: "Grant", id: grantId }] } });
  }

  async #lock(tx: Prisma.TransactionClient, consentId: string): Promise<ConsentRecord | null> {
    await tx.$queryRaw`SELECT id FROM consents WHERE id = ${consentId}::uuid FOR UPDATE`;
    return tx.consent.findUnique({ where: { id: consentId }, include: recordInclude });
  }

  #owns(consent: ConsentRecord, by: ConsentActor): boolean {
    if (by.kind === "consumer") return consent.subjectId === by.subjectId;
    if (by.kind === "third_party") return consent.thirdPartyId === by.thirdPartyId;
    return true;
  }
}

function notFound(): AppError {
  return new AppError("consent_not_found", "Consent not found");
}
