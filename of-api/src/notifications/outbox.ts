import type { ConsentStatusListener } from "../consents/consent-service.js";
import type { ConsentStatus } from "../generated/prisma/client.js";
import { uuidv7 } from "../ids.js";

export const NOTIFIED_STATUSES: readonly ConsentStatus[] = ["REVOKED", "EXPIRED", "SUSPENDED"];

export function isNotifiedChange(change: { from: ConsentStatus | null; to: ConsentStatus }): boolean {
  return NOTIFIED_STATUSES.includes(change.to) || (change.from === "SUSPENDED" && change.to === "ACTIVE");
}

export function isThirdPartyActor(actor: string): boolean {
  return actor.startsWith("third_party:");
}

export function createConsentNotificationOutbox(now: () => Date = () => new Date()): ConsentStatusListener {
  return async (tx, change) => {
    if (!isNotifiedChange(change) || isThirdPartyActor(change.actor) || !change.consent.applicationId) return;
    const application = await tx.application.findUnique({ where: { id: change.consent.applicationId }, select: { notificationUri: true } });
    if (!application?.notificationUri) return;
    await tx.consentNotification.createMany({
      data: [
        {
          id: uuidv7(),
          consentId: change.consent.id,
          statusChangeId: change.statusChangeId,
          applicationId: change.consent.applicationId,
          consentStatus: change.to,
          reason: change.noticeReason,
          occurredAt: change.occurredAt,
          nextAttemptAt: now(),
        },
      ],
      skipDuplicates: true,
    });
  };
}
