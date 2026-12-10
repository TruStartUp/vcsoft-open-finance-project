import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { AccessLog } from "../src/audit/access-log.js";
import { createDatabase, type Database } from "../src/db.js";
import { ACCESS_LOG_KEYRING } from "./helpers/env.js";
import { randomNit } from "./helpers/third-party.js";

let db: Database;

beforeAll(() => {
  db = createDatabase(process.env.DATABASE_URL!);
});

afterAll(async () => {
  await db.$disconnect();
});

describe("append-only audit tables", () => {
  it("accepts new access log entries and rejects updates, deletes and truncation", async () => {
    const accessLog = new AccessLog(db, ACCESS_LOG_KEYRING);
    const entry = await accessLog.append({
      eventType: "data.access",
      outcome: "DENIED",
      clientId: "client",
      reason: "consent_not_active",
      dataCategories: ["consumer_loans"],
    });
    expect(entry.sequence).toBeGreaterThan(0n);
    expect(entry.hash).toMatch(/^[0-9a-f]{64}$/);

    await expect(db.accessLogEntry.update({ where: { sequence: entry.sequence }, data: { outcome: "ALLOWED" } })).rejects.toThrow(
      /append_only_violation: access_log is append-only \(UPDATE rejected\)/,
    );
    await expect(db.accessLogEntry.delete({ where: { sequence: entry.sequence } })).rejects.toThrow(
      /append_only_violation: access_log is append-only \(DELETE rejected\)/,
    );
    await expect(db.$executeRawUnsafe('TRUNCATE "access_log"')).rejects.toThrow(/append_only_violation: access_log is append-only \(TRUNCATE rejected\)/);
    expect(await db.accessLogEntry.findUnique({ where: { sequence: entry.sequence } })).toMatchObject({ outcome: "DENIED" });
  });

  it("keeps the third-party status history immutable", async () => {
    const thirdParty = await db.thirdParty.create({
      data: {
        legalName: "Historial Inmutable S.A.S.",
        taxId: randomNit(),
        contactEmail: "audit@tpp.example",
        statusHistory: { create: { toStatus: "PENDING", actor: "test" } },
      },
      include: { statusHistory: true },
    });
    const [change] = thirdParty.statusHistory;
    await expect(db.thirdPartyStatusChange.update({ where: { id: change!.id }, data: { actor: "someone else" } })).rejects.toThrow(
      /append_only_violation: third_party_status_changes is append-only/,
    );
    await expect(db.thirdPartyStatusChange.delete({ where: { id: change!.id } })).rejects.toThrow(/append_only_violation/);
  });

  it("stores consents with every attribute of the consent model", async () => {
    const thirdParty = await db.thirdParty.create({
      data: { legalName: "Consentimientos S.A.S.", taxId: randomNit(), contactEmail: "consents@tpp.example", status: "ENABLED" },
    });
    const consent = await db.consent.create({
      data: {
        subjectId: "customer-1",
        thirdPartyId: thirdParty.id,
        purpose: "credit_portability_assessment",
        purposeDescription: "Estudiar el traslado de tu crédito de consumo",
        dataCategories: ["consumer_loans"],
        validUntil: new Date("2027-05-01T00:00:00Z"),
        authorizationDetails: [{ type: "customer_data_access", datatypes: ["consumer_loans"] }],
        statusHistory: { create: { toStatus: "REQUESTED", actor: "third_party" } },
      },
    });
    expect(consent.status).toBe("REQUESTED");
    const evidence = await db.consentEvidence.create({
      data: {
        consentId: consent.id,
        capturedAt: new Date(),
        channel: "MODULE_WEB",
        termsVersion: "2026-11",
        presented: { purpose: consent.purposeDescription, categories: consent.dataCategories },
      },
    });
    await expect(db.consentEvidence.update({ where: { consentId: evidence.consentId }, data: { termsVersion: "forged" } })).rejects.toThrow(
      /append_only_violation: consent_evidence is append-only/,
    );
    await expect(db.consent.delete({ where: { id: consent.id } })).rejects.toThrow();
  });
});
