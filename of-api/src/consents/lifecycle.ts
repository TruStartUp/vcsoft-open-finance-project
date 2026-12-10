import { ACCESS_EVENTS, type AccessEventType } from "../audit/access-log.js";
import { AppError } from "../errors.js";
import type { ConsentStatus, Prisma } from "../generated/prisma/client.js";

export const CONSENT_TRANSITIONS: Record<ConsentStatus, readonly ConsentStatus[]> = {
  REQUESTED: ["ACTIVE", "REJECTED"],
  ACTIVE: ["REVOKED", "EXPIRED", "SUSPENDED"],
  SUSPENDED: ["ACTIVE", "REVOKED", "EXPIRED"],
  REJECTED: [],
  REVOKED: [],
  EXPIRED: [],
};

export const CONSENT_STATUSES = ["requested", "active", "rejected", "revoked", "expired", "suspended"] as const;

export function effectiveStatus(consent: { status: ConsentStatus; validUntil: Date }, now: Date): ConsentStatus {
  if ((consent.status === "ACTIVE" || consent.status === "SUSPENDED") && consent.validUntil.getTime() <= now.getTime()) {
    return "EXPIRED";
  }
  return consent.status;
}

export function invalidTransition(from: ConsentStatus, to: ConsentStatus): AppError {
  return new AppError("invalid_status_transition", `A ${from.toLowerCase()} consent cannot become ${to.toLowerCase()}`, {
    from: from.toLowerCase(),
    to: to.toLowerCase(),
    allowed: CONSENT_TRANSITIONS[from].map((status) => status.toLowerCase()),
  });
}

export function eventFor(from: ConsentStatus | null, to: ConsentStatus): AccessEventType {
  switch (to) {
    case "REQUESTED":
      return ACCESS_EVENTS.consentRequested;
    case "ACTIVE":
      return from === "SUSPENDED" ? ACCESS_EVENTS.consentReactivated : ACCESS_EVENTS.consentGranted;
    case "REJECTED":
      return ACCESS_EVENTS.consentRejected;
    case "REVOKED":
      return ACCESS_EVENTS.consentRevoked;
    case "EXPIRED":
      return ACCESS_EVENTS.consentExpired;
    case "SUSPENDED":
      return ACCESS_EVENTS.consentSuspended;
  }
}

export function statusFilter(status: ConsentStatus, now: Date): Prisma.ConsentWhereInput {
  switch (status) {
    case "ACTIVE":
    case "SUSPENDED":
      return { status, validUntil: { gt: now } };
    case "EXPIRED":
      return { OR: [{ status: "EXPIRED" }, { status: { in: ["ACTIVE", "SUSPENDED"] }, validUntil: { lte: now } }] };
    default:
      return { status };
  }
}
