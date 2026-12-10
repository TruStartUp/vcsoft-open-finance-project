import { Router } from "express";
import { z } from "zod";
import { ACCESS_EVENTS, type AccessLog } from "../audit/access-log.js";
import { withTransaction, type Database } from "../db.js";
import { AppError } from "../errors.js";
import type { ConsentNotification, NotificationStatus } from "../generated/prisma/client.js";
import type { NotificationSigner } from "./signer.js";

const NOTIFICATION_STATUSES = ["pending", "delivered", "failed"] as const;
const uuid = z.uuid({ error: "must be a UUID" });
const limit = z
  .string()
  .regex(/^\d+$/, "must be an integer between 1 and 200")
  .transform(Number)
  .pipe(z.number().int().min(1, "must be an integer between 1 and 200").max(200, "must be an integer between 1 and 200"))
  .default(50);

const notificationFilter = z.strictObject({
  consent_id: uuid.optional(),
  status: z.enum(NOTIFICATION_STATUSES, { error: `must be one of: ${NOTIFICATION_STATUSES.join(", ")}` }).optional(),
  before: uuid.optional(),
  limit,
});

type NotificationRow = ConsentNotification & { application: { clientId: string; thirdPartyId: string } };

function present(row: NotificationRow) {
  return {
    notification_id: row.id,
    consent_id: row.consentId,
    client_id: row.application.clientId,
    consent_status: row.consentStatus.toLowerCase(),
    reason: row.reason,
    occurred_at: row.occurredAt.toISOString(),
    status: row.status.toLowerCase(),
    attempts: row.attempts,
    next_attempt_at: row.status === "PENDING" ? row.nextAttemptAt.toISOString() : null,
    last_attempt_at: row.lastAttemptAt?.toISOString() ?? null,
    last_response_status: row.lastResponseStatus,
    last_error: row.lastError,
    delivered_at: row.deliveredAt?.toISOString() ?? null,
    created_at: row.createdAt.toISOString(),
  };
}

export function createNotificationKeysRouter(signer: NotificationSigner): Router {
  const router = Router();
  router.get("/jwks", (_req, res) => {
    res.set("Cache-Control", "public, max-age=300").json(signer.publicJwks);
  });
  return router;
}

export function createNotificationAdminRouter(db: Database, accessLog: AccessLog, now: () => Date = () => new Date()): Router {
  const router = Router();
  const include = { application: { select: { clientId: true, thirdPartyId: true } } } as const;

  router.get("/consent-notifications", async (req, res) => {
    const query = notificationFilter.parse(req.query);
    const rows = await db.consentNotification.findMany({
      where: {
        ...(query.consent_id ? { consentId: query.consent_id } : {}),
        ...(query.status ? { status: query.status.toUpperCase() as NotificationStatus } : {}),
        ...(query.before ? { id: { lt: query.before } } : {}),
      },
      include,
      orderBy: { id: "desc" },
      take: query.limit,
    });
    res.json({ data: rows.map(present), next_before: rows.length === query.limit ? rows.at(-1)!.id : null });
  });

  router.post("/consent-notifications/:id/retry", async (req, res) => {
    const parsed = uuid.safeParse(req.params.id);
    const row = parsed.success ? await db.consentNotification.findUnique({ where: { id: parsed.data }, include }) : null;
    if (!row) throw new AppError("notification_not_found", "Consent notification not found");
    const actor = String(res.locals.actor);
    const requeued = await withTransaction(db, async (tx) => {
      const { count } = await tx.consentNotification.updateMany({
        where: { id: row.id, status: "FAILED" },
        data: { status: "PENDING", attempts: 0, nextAttemptAt: now(), lockedUntil: null },
      });
      if (count !== 1) return false;
      const consent = await tx.consent.findUnique({ where: { id: row.consentId }, select: { subjectId: true } });
      await accessLog.append({
        eventType: ACCESS_EVENTS.notificationRequeued,
        outcome: "ALLOWED",
        thirdPartyId: row.application.thirdPartyId,
        clientId: row.application.clientId,
        consentId: row.consentId,
        subjectId: consent?.subjectId ?? null,
        reason: "requeued_by_admin",
        requestId: String(req.id),
        details: {
          notification_id: row.id,
          actor,
          consent_status: row.consentStatus.toLowerCase(),
          previous_attempts: row.attempts,
          previous_error: row.lastError,
        },
      });
      return true;
    });
    if (!requeued) {
      throw new AppError("invalid_status_transition", `A ${row.status.toLowerCase()} notification cannot be retried`, {
        from: row.status.toLowerCase(),
        to: "pending",
        allowed: [],
      });
    }
    res.json(present((await db.consentNotification.findUnique({ where: { id: row.id }, include }))!));
  });

  return router;
}
