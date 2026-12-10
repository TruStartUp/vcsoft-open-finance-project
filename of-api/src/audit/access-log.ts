import { createHmac, timingSafeEqual } from "node:crypto";
import type { AccessLogKeyring } from "../config.js";
import { currentClient, withTransaction, type Database, type DbClient } from "../db.js";
import type { AccessLogEntry, AccessOutcome, Prisma } from "../generated/prisma/client.js";
import { uuidv7 } from "../ids.js";

export const ACCESS_EVENTS = {
  consentRequested: "consent.requested",
  consentGranted: "consent.granted",
  consentRejected: "consent.rejected",
  consentRevoked: "consent.revoked",
  consentExpired: "consent.expired",
  consentSuspended: "consent.suspended",
  consentReactivated: "consent.reactivated",
  consentRead: "consent.read",
  tokenIssued: "token.issued",
  tokenDenied: "token.denied",
  dataAccess: "data.access",
  portabilityRead: "portability.read",
  notificationDelivered: "notification.delivered",
  notificationFailed: "notification.failed",
  notificationRequeued: "notification.requeued",
  applicationRegistered: "application.registered",
  applicationUpdated: "application.updated",
  thirdPartyRegistered: "third_party.registered",
  thirdPartyEnabled: "third_party.enabled",
  thirdPartySuspended: "third_party.suspended",
  thirdPartyReenabled: "third_party.reenabled",
  thirdPartyRevoked: "third_party.revoked",
} as const;

export type AccessEventType = (typeof ACCESS_EVENTS)[keyof typeof ACCESS_EVENTS];

type JsonScalar = string | number | boolean | null;
export type DetailValue = JsonScalar | JsonScalar[];

export interface AccessEvent {
  eventType: AccessEventType;
  outcome: AccessOutcome;
  thirdPartyId?: string | null;
  clientId?: string | null;
  consentId?: string | null;
  subjectId?: string | null;
  resource?: string | null;
  dataCategories?: string[];
  reason?: string | null;
  requestId?: string | null;
  details?: Record<string, DetailValue>;
}

export interface ChainAnchor {
  sequence: bigint;
  hash: string;
}

export type ChainProblem =
  | "sequence_gap"
  | "previous_hash_mismatch"
  | "hash_mismatch"
  | "unknown_key"
  | "checkpoint_hash_mismatch"
  | "truncated_before_checkpoint";

export type ChainVerification =
  | { intact: true; checked: number; head: { sequence: string; hash: string } | null }
  | {
      intact: false;
      checked: number;
      brokenAt: string;
      problem: ChainProblem;
      expected?: string;
      keyId?: string;
    };

export interface AccessLogFilter {
  consentId?: string;
  thirdPartyId?: string;
  subjectId?: string;
  eventType?: string;
}

const CHAIN_LOCK_KEY = 7_070_001n;
const FORMAT_VERSION = "v1";

export class AccessLog {
  readonly #active: { id: string; key: Buffer };
  readonly #keys: Map<string, Buffer>;

  constructor(
    private readonly db: Database,
    keyring: AccessLogKeyring,
  ) {
    this.#active = keyring.active;
    this.#keys = new Map([keyring.active, ...keyring.previous].map(({ id, key }) => [id, key]));
  }

  /** `whileLocked` runs inside the append's transaction once the chain lock is held; throwing from it appends nothing. */
  append(event: AccessEvent, options: { whileLocked?: (tx: Prisma.TransactionClient) => Promise<unknown> } = {}): Promise<AccessLogEntry> {
    return withTransaction(this.db, async (tx) => {
      await tx.$executeRaw`SELECT pg_advisory_xact_lock(${CHAIN_LOCK_KEY})`;
      await options.whileLocked?.(tx);
      const last = await tx.accessLogEntry.findFirst({ orderBy: { sequence: "desc" }, select: { sequence: true, hash: true } });
      const row = {
        sequence: (last?.sequence ?? 0n) + 1n,
        id: uuidv7(),
        occurredAt: new Date(),
        eventType: event.eventType,
        outcome: event.outcome,
        thirdPartyId: event.thirdPartyId ?? null,
        clientId: event.clientId ?? null,
        consentId: event.consentId ?? null,
        subjectId: event.subjectId ?? null,
        resource: event.resource ?? null,
        dataCategories: event.dataCategories ?? [],
        reason: event.reason ?? null,
        requestId: event.requestId ?? null,
        details: event.details ?? null,
        previousHash: last?.hash ?? null,
      };
      return tx.accessLogEntry.create({
        data: {
          ...row,
          details: (row.details ?? undefined) as Prisma.InputJsonValue | undefined,
          keyId: this.#active.id,
          hash: this.#digest(row, this.#active.key),
        },
      });
    });
  }

  async verify(options: { client?: DbClient; pageSize?: number; checkpoint?: ChainAnchor } = {}): Promise<ChainVerification> {
    const client = options.client ?? currentClient(this.db);
    const checkpoint = options.checkpoint;
    const pageSize = options.pageSize ?? 500;
    let previous: { sequence: bigint; hash: string } | null = null;
    let checked = 0;
    for (;;) {
      const page: AccessLogEntry[] = await client.accessLogEntry.findMany({
        where: previous ? { sequence: { gt: previous.sequence } } : {},
        orderBy: { sequence: "asc" },
        take: pageSize,
      });
      for (const entry of page) {
        const expectedSequence: bigint = (previous?.sequence ?? 0n) + 1n;
        if (entry.sequence !== expectedSequence) {
          return { intact: false, checked, brokenAt: entry.sequence.toString(), problem: "sequence_gap", expected: expectedSequence.toString() };
        }
        if (entry.previousHash !== (previous?.hash ?? null)) {
          return { intact: false, checked, brokenAt: entry.sequence.toString(), problem: "previous_hash_mismatch" };
        }
        const key = this.#keys.get(entry.keyId);
        if (!key) {
          return { intact: false, checked, brokenAt: entry.sequence.toString(), problem: "unknown_key", keyId: entry.keyId };
        }
        if (!this.#matches(entry, key)) {
          return { intact: false, checked, brokenAt: entry.sequence.toString(), problem: "hash_mismatch", keyId: entry.keyId };
        }
        if (checkpoint && entry.sequence === checkpoint.sequence && entry.hash !== checkpoint.hash) {
          return { intact: false, checked, brokenAt: entry.sequence.toString(), problem: "checkpoint_hash_mismatch", expected: checkpoint.hash };
        }
        previous = { sequence: entry.sequence, hash: entry.hash };
        checked += 1;
      }
      if (page.length < pageSize) break;
    }
    const reached = previous?.sequence ?? 0n;
    if (checkpoint && reached < checkpoint.sequence) {
      return {
        intact: false,
        checked,
        brokenAt: (reached + 1n).toString(),
        problem: "truncated_before_checkpoint",
        expected: checkpoint.sequence.toString(),
      };
    }
    return { intact: true, checked, head: previous ? { sequence: previous.sequence.toString(), hash: previous.hash } : null };
  }

  async list(filter: AccessLogFilter, page: { after?: bigint; limit: number }): Promise<AccessLogEntry[]> {
    return this.db.accessLogEntry.findMany({
      where: {
        ...(filter.consentId ? { consentId: filter.consentId } : {}),
        ...(filter.thirdPartyId ? { thirdPartyId: filter.thirdPartyId } : {}),
        ...(filter.subjectId ? { subjectId: filter.subjectId } : {}),
        ...(filter.eventType ? { eventType: filter.eventType } : {}),
        ...(page.after !== undefined ? { sequence: { gt: page.after } } : {}),
      },
      orderBy: { sequence: "asc" },
      take: page.limit,
    });
  }

  #matches(entry: AccessLogEntry, key: Buffer): boolean {
    const expected = Buffer.from(this.#digest(entry, key), "hex");
    const stored = Buffer.from(entry.hash, "hex");
    return stored.length === expected.length && timingSafeEqual(stored, expected);
  }

  #digest(entry: Omit<AccessLogEntry, "hash" | "details" | "keyId"> & { details: unknown }, key: Buffer): string {
    const material = JSON.stringify([
      FORMAT_VERSION,
      entry.sequence.toString(),
      entry.id,
      entry.occurredAt.toISOString(),
      entry.eventType,
      entry.outcome,
      entry.thirdPartyId,
      entry.clientId,
      entry.consentId,
      entry.subjectId,
      entry.resource,
      entry.dataCategories,
      entry.reason,
      entry.requestId,
      canonical(entry.details ?? null),
      entry.previousHash,
    ]);
    return createHmac("sha256", key).update(material).digest("hex");
  }
}

function canonical(value: unknown): unknown {
  if (Array.isArray(value)) return value.map(canonical);
  if (value && typeof value === "object") {
    return Object.fromEntries(
      Object.keys(value)
        .sort()
        .map((key) => [key, canonical((value as Record<string, unknown>)[key])]),
    );
  }
  return value;
}
