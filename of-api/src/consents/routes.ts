import express, { Router, type RequestHandler } from "express";
import { z } from "zod";
import type { AccessLog, ChainVerification } from "../audit/access-log.js";
import type { AccessLogCheckpoints } from "../audit/checkpoint.js";
import { AppError } from "../errors.js";
import { EXCHANGE_PROFILE_HEADER, profileId, type ExchangeProfile } from "../exchange/profile.js";
import type { ConsentStatus } from "../generated/prisma/client.js";
import type { ThirdPartyCaller } from "../oauth/resource-auth.js";
import type { ConsentService } from "./consent-service.js";
import { CONSENT_STATUSES } from "./lifecycle.js";
import { presentAccessLogEntry, presentConsentDetailForAdmin, presentConsentForAdmin } from "./presenters.js";

const json = express.json({ limit: "10kb" });
const uuid = z.uuid({ error: "must be a UUID" });
const limit = z
  .string()
  .regex(/^\d+$/, "must be an integer between 1 and 200")
  .transform(Number)
  .pipe(z.number().int().min(1, "must be an integer between 1 and 200").max(200, "must be an integer between 1 and 200"))
  .default(50);

const consentFilter = z.strictObject({
  status: z.enum(CONSENT_STATUSES, { error: `must be one of: ${CONSENT_STATUSES.join(", ")}` }).optional(),
  third_party_id: uuid.optional(),
  subject_id: z.string().trim().min(1).max(128).optional(),
  purpose: z.string().trim().regex(/^[a-z][a-z0-9_]{2,63}$/, "must be a purpose code").optional(),
  before: uuid.optional(),
  limit,
});

const accessLogFilter = z.strictObject({
  consent_id: uuid.optional(),
  third_party_id: uuid.optional(),
  subject_id: z.string().trim().min(1).max(128).optional(),
  event_type: z.string().trim().regex(/^[a-z_]+\.[a-z_]+$/, "must be an event type such as consent.revoked").optional(),
  after: z.string().regex(/^\d{1,18}$/, "must be a sequence number").transform(BigInt).optional(),
  limit,
});

const revocationInput = z.strictObject({
  reason: z.string({ error: "is required" }).trim().min(3, "must be 3 to 500 characters").max(500, "must be 3 to 500 characters"),
});

const checkpointInput = z.strictObject({
  checkpoint: z.string({ error: "is required" }).trim().min(1, "is required").max(4096, "must be at most 4096 characters"),
});

function presentVerification(result: ChainVerification, checkpoint?: { sequence: bigint; hash: string; issuedAt: Date }) {
  if (!result.intact) {
    return {
      intact: false,
      checked: result.checked,
      broken_at: result.brokenAt,
      problem: result.problem,
      expected: result.expected ?? null,
      key_id: result.keyId ?? null,
    };
  }
  return {
    intact: true,
    checked: result.checked,
    head: result.head,
    ...(checkpoint
      ? { checkpoint: { sequence: checkpoint.sequence.toString(), hash: checkpoint.hash, issued_at: checkpoint.issuedAt.toISOString() } }
      : {}),
  };
}

const consentId = (value: unknown): string => {
  const result = uuid.safeParse(value);
  if (!result.success) throw new AppError("consent_not_found", "Consent not found");
  return result.data;
};

export function createThirdPartyConsentRouter(
  consents: ConsentService,
  authenticate: RequestHandler,
  profile: ExchangeProfile,
  now: () => Date = () => new Date(),
): Router {
  const router = Router();
  router.use(authenticate);
  const send = (res: express.Response, consent: Parameters<ExchangeProfile["consent"]>[0]) => {
    res.set(EXCHANGE_PROFILE_HEADER, profileId(profile)).json(profile.consent(consent, now()));
  };

  router.get("/:id", async (req, res) => {
    const caller = res.locals.caller as ThirdPartyCaller;
    const consent = await consents.getForThirdParty(consentId(req.params.id), { ...caller, requestId: String(req.id) });
    send(res, consent);
  });

  router.delete("/:id", async (req, res) => {
    const caller = res.locals.caller as ThirdPartyCaller;
    const consent = await consents.revoke(
      consentId(req.params.id),
      { kind: "third_party", thirdPartyId: caller.thirdPartyId, clientId: caller.clientId },
      { requestId: String(req.id) },
    );
    send(res, consent);
  });

  return router;
}

export function createConsentAdminRouter(
  consents: ConsentService,
  accessLog: AccessLog,
  checkpoints: AccessLogCheckpoints,
  now: () => Date = () => new Date(),
): Router {
  const router = Router();

  router.get("/consents", async (req, res) => {
    const query = consentFilter.parse(req.query);
    const page = await consents.list(
      {
        status: query.status?.toUpperCase() as ConsentStatus | undefined,
        thirdPartyId: query.third_party_id,
        subjectId: query.subject_id,
        purpose: query.purpose,
      },
      { before: query.before, limit: query.limit },
    );
    res.json({
      data: page.map((consent) => presentConsentForAdmin(consent, now())),
      next_before: page.length === query.limit ? page.at(-1)!.id : null,
    });
  });

  router.get("/consents/:id", async (req, res) => {
    res.json(presentConsentDetailForAdmin(await consents.get(consentId(req.params.id)), now()));
  });

  router.post("/consents/:id/revoke", json, async (req, res) => {
    const { reason } = revocationInput.parse(req.body ?? {});
    const id = consentId(req.params.id);
    await consents.revoke(id, { kind: "admin", actor: String(res.locals.actor) }, { reason, requestId: String(req.id) });
    res.json(presentConsentDetailForAdmin(await consents.get(id), now()));
  });

  router.get("/access-log", async (req, res) => {
    const query = accessLogFilter.parse(req.query);
    const entries = await accessLog.list(
      { consentId: query.consent_id, thirdPartyId: query.third_party_id, subjectId: query.subject_id, eventType: query.event_type },
      { after: query.after, limit: query.limit },
    );
    res.json({
      data: entries.map(presentAccessLogEntry),
      next_after: entries.length === query.limit ? entries.at(-1)!.sequence.toString() : null,
    });
  });

  router.get("/access-log/verify", async (_req, res) => {
    res.json(presentVerification(await accessLog.verify()));
  });

  router.post("/access-log/verify", json, async (req, res) => {
    const { checkpoint: token } = checkpointInput.parse(req.body ?? {});
    const checkpoint = await checkpoints.read(token);
    res.json(presentVerification(await accessLog.verify({ checkpoint }), checkpoint));
  });

  router.get("/access-log/checkpoint", async (_req, res) => {
    const issued = await checkpoints.issue();
    res.set("Cache-Control", "no-store").json({
      checkpoint: issued.checkpoint,
      sequence: issued.sequence,
      hash: issued.hash,
      issued_at: issued.issuedAt.toISOString(),
      kid: issued.kid,
    });
  });

  router.get("/access-log/checkpoint/jwks", (_req, res) => {
    res.json(checkpoints.publicJwks);
  });

  return router;
}
