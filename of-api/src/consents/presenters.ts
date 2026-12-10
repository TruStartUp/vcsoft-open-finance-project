import type { AccessLogEntry } from "../generated/prisma/client.js";
import type { ConsentDetail, ConsentRecord } from "./consent-service.js";
import { effectiveStatus } from "./lifecycle.js";

export function presentConsentForThirdParty(consent: ConsentRecord, now: Date) {
  const status = effectiveStatus(consent, now);
  const lazilyExpired = status !== consent.status;
  return {
    consent_id: consent.id,
    status: status.toLowerCase(),
    purpose: consent.purpose,
    purpose_description: consent.purposeDescription,
    data_categories: consent.dataCategories,
    valid_from: consent.validFrom?.toISOString() ?? null,
    expires_at: consent.validUntil.toISOString(),
    status_changed_at: (lazilyExpired ? consent.validUntil : consent.statusChangedAt).toISOString(),
    created_at: consent.createdAt.toISOString(),
  };
}

export function presentConsentForAdmin(consent: ConsentRecord, now: Date) {
  return {
    ...presentConsentForThirdParty(consent, now),
    subject_id: consent.subjectId,
    third_party_id: consent.thirdPartyId,
    client_id: consent.application?.clientId ?? null,
  };
}

export function presentConsentDetailForAdmin(consent: ConsentDetail, now: Date) {
  return {
    ...presentConsentForAdmin(consent, now),
    grant_id: consent.grantId,
    authorization_details: consent.authorizationDetails,
    evidence: consent.evidence && {
      captured_at: consent.evidence.capturedAt.toISOString(),
      channel: consent.evidence.channel.toLowerCase(),
      terms_version: consent.evidence.termsVersion,
      presented: consent.evidence.presented,
      user_agent: consent.evidence.userAgent,
      ip_address: consent.evidence.ipAddress,
    },
    status_history: consent.statusHistory.map((change) => ({
      from: change.fromStatus?.toLowerCase() ?? null,
      to: change.toStatus.toLowerCase(),
      reason: change.reason,
      actor: change.actor,
      occurred_at: change.occurredAt.toISOString(),
    })),
  };
}

export function presentAccessLogEntry(entry: AccessLogEntry) {
  return {
    sequence: entry.sequence.toString(),
    id: entry.id,
    occurred_at: entry.occurredAt.toISOString(),
    event_type: entry.eventType,
    outcome: entry.outcome.toLowerCase(),
    third_party_id: entry.thirdPartyId,
    client_id: entry.clientId,
    consent_id: entry.consentId,
    subject_id: entry.subjectId,
    resource: entry.resource,
    data_categories: entry.dataCategories,
    reason: entry.reason,
    request_id: entry.requestId,
    details: entry.details,
    previous_hash: entry.previousHash,
    key_id: entry.keyId,
    hash: entry.hash,
  };
}
