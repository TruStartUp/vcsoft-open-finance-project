import { ACCESS_EVENTS, type AccessLog } from "../audit/access-log.js";
import { withTransaction, type Database } from "../db.js";
import type { ExchangeProfile } from "../exchange/profile.js";
import type { ConsentNotification } from "../generated/prisma/client.js";
import type { Logger } from "../logger.js";
import { DeliveryTimeoutError, TargetRefusedError, deliver } from "./delivery.js";
import type { NotificationSigner } from "./signer.js";
import { systemResolver, type Resolver } from "./target-policy.js";

export interface DispatcherSettings {
  maxAttempts: number;
  retryBaseSeconds: number;
  retryMaxSeconds: number;
  timeoutSeconds: number;
  pollIntervalSeconds: number;
  allowedHosts: readonly string[];
  allowPrivateTargets: boolean;
}

export interface DispatcherDeps {
  db: Database;
  accessLog: AccessLog;
  signer: NotificationSigner;
  profile: ExchangeProfile;
  eventNamespace: string;
  settings: DispatcherSettings;
  logger: Logger;
  now?: () => Date;
  resolve?: Resolver;
}

export interface DispatchSummary {
  claimed: number;
  delivered: number;
  retrying: number;
  failed: number;
}

type Claimed = ConsentNotification & {
  application: { clientId: string; thirdPartyId: string; notificationUri: string | null };
  consent: { subjectId: string };
};

type AttemptResult = { ok: true; httpStatus: number } | { ok: false; httpStatus: number | null; error: string; permanent?: boolean };

const BATCH = 20;
const LEASE_MARGIN_MS = 30_000;

export class ConsentNotificationDispatcher {
  readonly #now: () => Date;
  #timer: NodeJS.Timeout | undefined;
  #running: Promise<unknown> | undefined;
  #stopped = true;

  constructor(private readonly deps: DispatcherDeps) {
    this.#now = deps.now ?? (() => new Date());
  }

  retryDelaySeconds(attempts: number): number {
    const { retryBaseSeconds, retryMaxSeconds } = this.deps.settings;
    return Math.min(retryBaseSeconds * 2 ** Math.max(0, attempts - 1), retryMaxSeconds);
  }

  async runOnce(limit = BATCH): Promise<DispatchSummary> {
    const claimed = await this.#claim(limit);
    const summary: DispatchSummary = { claimed: claimed.length, delivered: 0, retrying: 0, failed: 0 };
    const byConsent = new Map<string, Claimed[]>();
    for (const notification of claimed) byConsent.set(notification.consentId, [...(byConsent.get(notification.consentId) ?? []), notification]);
    await Promise.all(
      [...byConsent.values()].map(async (inOrder) => {
        for (const notification of inOrder) summary[await this.#settle(notification, await this.#attempt(notification))] += 1;
      }),
    );
    return summary;
  }

  start(): void {
    if (!this.#stopped) return;
    this.#stopped = false;
    const tick = async () => {
      try {
        while (!this.#stopped && (await this.runOnce()).claimed === BATCH);
      } catch (err) {
        this.deps.logger.error({ err }, "could not dispatch consent notifications");
      } finally {
        if (!this.#stopped) this.#timer = setTimeout(schedule, this.deps.settings.pollIntervalSeconds * 1000).unref();
      }
    };
    const schedule = () => {
      this.#running = tick();
    };
    this.#timer = setTimeout(schedule, 0).unref();
  }

  async stop(): Promise<void> {
    this.#stopped = true;
    clearTimeout(this.#timer);
    await this.#running;
  }

  async #claim(limit: number): Promise<Claimed[]> {
    const now = this.#now();
    const leaseUntil = new Date(now.getTime() + this.deps.settings.timeoutSeconds * 1000 + LEASE_MARGIN_MS);
    const rows = await this.deps.db.$queryRaw<{ id: string }[]>`
      UPDATE consent_notifications SET locked_until = ${leaseUntil}
      WHERE id IN (
        SELECT id FROM consent_notifications
        WHERE status = 'PENDING' AND next_attempt_at <= ${now} AND (locked_until IS NULL OR locked_until <= ${now})
        ORDER BY next_attempt_at, id
        LIMIT ${limit}
        FOR UPDATE SKIP LOCKED
      )
      RETURNING id`;
    if (rows.length === 0) return [];
    return this.deps.db.consentNotification.findMany({
      where: { id: { in: rows.map((row) => row.id) } },
      include: {
        application: { select: { clientId: true, thirdPartyId: true, notificationUri: true } },
        consent: { select: { subjectId: true } },
      },
      orderBy: [{ nextAttemptAt: "asc" }, { id: "asc" }],
    });
  }

  async #attempt(notification: Claimed): Promise<AttemptResult> {
    const target = notification.application.notificationUri;
    if (!target) return { ok: false, httpStatus: null, error: "notification_uri_missing", permanent: true };
    try {
      const claims = this.deps.profile.consentStatusEvent(
        {
          notificationId: notification.id,
          consentId: notification.consentId,
          status: notification.consentStatus,
          reason: notification.reason,
          occurredAt: notification.occurredAt,
        },
        { eventNamespace: this.deps.eventNamespace },
      );
      const token = await this.deps.signer.sign(claims, { audience: notification.application.clientId, jti: notification.id });
      const status = await deliver(target, token, {
        policy: this.deps.settings,
        resolve: this.deps.resolve ?? systemResolver,
        timeoutMs: this.deps.settings.timeoutSeconds * 1000,
        headers: { "content-type": "application/secevent+jwt", accept: "application/json" },
      });
      if (status >= 200 && status < 300) return { ok: true, httpStatus: status };
      return { ok: false, httpStatus: status, error: `http_${status}` };
    } catch (err) {
      if (err instanceof TargetRefusedError) return { ok: false, httpStatus: null, error: err.refusal, permanent: true };
      return { ok: false, httpStatus: null, error: err instanceof DeliveryTimeoutError ? "timeout" : "network_error" };
    }
  }

  async #settle(notification: Claimed, result: AttemptResult): Promise<"delivered" | "retrying" | "failed"> {
    const now = this.#now();
    const attempts = notification.attempts + 1;
    const exhausted = !result.ok && (result.permanent === true || attempts >= this.deps.settings.maxAttempts);
    const status = result.ok ? "DELIVERED" : exhausted ? "FAILED" : "PENDING";
    return withTransaction(this.deps.db, async (tx) => {
      const { count } = await tx.consentNotification.updateMany({
        where: { id: notification.id, status: "PENDING", lockedUntil: notification.lockedUntil },
        data: {
          status,
          attempts,
          lockedUntil: null,
          lastAttemptAt: now,
          lastResponseStatus: result.httpStatus,
          lastError: result.ok ? null : result.error,
          ...(result.ok ? { deliveredAt: now } : {}),
          ...(status === "PENDING" ? { nextAttemptAt: new Date(now.getTime() + this.retryDelaySeconds(attempts) * 1000) } : {}),
        },
      });
      if (count !== 1) return "retrying";
      if (status !== "PENDING") {
        await this.deps.accessLog.append({
          eventType: result.ok ? ACCESS_EVENTS.notificationDelivered : ACCESS_EVENTS.notificationFailed,
          outcome: result.ok ? "ALLOWED" : "DENIED",
          thirdPartyId: notification.application.thirdPartyId,
          clientId: notification.application.clientId,
          consentId: notification.consentId,
          subjectId: notification.consent.subjectId,
          reason: result.ok ? null : result.error,
          details: {
            notification_id: notification.id,
            consent_status: notification.consentStatus.toLowerCase(),
            attempts,
            http_status: result.httpStatus,
          },
        });
      }
      return result.ok ? "delivered" : exhausted ? "failed" : "retrying";
    });
  }
}
