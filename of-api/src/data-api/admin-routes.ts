import { Router } from "express";
import { z } from "zod";
import type { Database } from "../db.js";
import type { PortabilityRequestStatus } from "../generated/prisma/client.js";

const STATUSES = ["information_delivered", "rejected"] as const;
const uuid = z.uuid({ error: "must be a UUID" });

const filter = z.strictObject({
  consent_id: uuid.optional(),
  third_party_id: uuid.optional(),
  subject_id: z.string().trim().min(1).max(128).optional(),
  status: z.enum(STATUSES, { error: `must be one of: ${STATUSES.join(", ")}` }).optional(),
  before: uuid.optional(),
  limit: z
    .string()
    .regex(/^\d+$/, "must be an integer between 1 and 200")
    .transform(Number)
    .pipe(z.number().int().min(1, "must be an integer between 1 and 200").max(200, "must be an integer between 1 and 200"))
    .default(50),
});

export function createPortabilityAdminRouter(db: Database): Router {
  const router = Router();
  router.get("/portability-requests", async (req, res) => {
    const query = filter.parse(req.query);
    const rows = await db.portabilityRequest.findMany({
      where: {
        ...(query.consent_id ? { consentId: query.consent_id } : {}),
        ...(query.third_party_id ? { thirdPartyId: query.third_party_id } : {}),
        ...(query.subject_id ? { subjectId: query.subject_id } : {}),
        ...(query.status ? { status: query.status.toUpperCase() as PortabilityRequestStatus } : {}),
        ...(query.before ? { id: { lt: query.before } } : {}),
      },
      orderBy: { id: "desc" },
      take: query.limit,
    });
    res.json({
      data: rows.map((row) => ({
        portability_request_id: row.id,
        consent_id: row.consentId,
        third_party_id: row.thirdPartyId,
        subject_id: row.subjectId,
        consumer_loan_id: row.consumerLoanId,
        status: row.status.toLowerCase(),
        reason: row.reason,
        exchange_profile: row.exchangeProfile,
        request_id: row.requestId,
        requested_at: row.requestedAt.toISOString(),
      })),
      next_before: rows.length === query.limit ? rows.at(-1)!.id : null,
    });
  });
  return router;
}
