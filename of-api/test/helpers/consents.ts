import { randomUUID } from "node:crypto";
import type { ConsentService } from "../../src/consents/consent-service.js";
import type { CustomerDataAccessDetail } from "../../src/oauth/authorization-details.js";
import { consentDetail } from "./authorization-flow.js";

export function decision(subjectId: string, clientId: string, overrides: Record<string, unknown> = {}) {
  return {
    subjectId,
    clientId,
    detail: consentDetail(overrides) as CustomerDataAccessDetail,
    requestedAt: new Date(),
    evidence: {
      channel: "MODULE_WEB" as const,
      termsVersion: "2026-11",
      presented: { test: true },
      sessionReference: randomUUID(),
      userAgent: null,
      ipAddress: null,
    },
  };
}

export function grantDirectly(service: ConsentService, subjectId: string, clientId: string, overrides: Record<string, unknown> = {}) {
  return service.approve(decision(subjectId, clientId, overrides), async () => `grant-${randomUUID()}`);
}
