import { randomBytes } from "node:crypto";
import { readFileSync, readdirSync } from "node:fs";
import { join } from "node:path";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { AccessLog } from "../src/audit/access-log.js";
import { DEFAULT_ACCESS_LOG_KEY_ID } from "../src/config.js";
import { withTransaction } from "../src/db.js";
import type { Prisma } from "../src/generated/prisma/client.js";
import { presentAccessLogEntry } from "../src/consents/presenters.js";
import { ACCESS_LOG_HMAC_KEY, ACCESS_LOG_KEYRING } from "./helpers/env.js";
import { expectConforms } from "./helpers/openapi.js";
import { startTestServer, type TestServer } from "./helpers/server.js";

const NEW_KEY = randomBytes(32).toString("base64url");
const ROLLBACK = new Error("rollback");

let server: TestServer;
let rotated: TestServer;

beforeAll(async () => {
  server = await startTestServer();
  rotated = await startTestServer({
    env: { ACCESS_LOG_HMAC_KEY: NEW_KEY, ACCESS_LOG_HMAC_KEY_ID: "k2", ACCESS_LOG_HMAC_PREVIOUS_KEYS: `k1:${ACCESS_LOG_HMAC_KEY}` },
  });
  for (let index = 0; index < 3; index += 1) {
    await server.accessLog.append({ eventType: "data.access", outcome: "ALLOWED", subjectId: `before-rotation-${index}` });
  }
});

afterAll(async () => {
  await rotated.close();
  await server.close();
});

async function rolledBack(work: (tx: Prisma.TransactionClient) => Promise<void>): Promise<void> {
  await expect(
    withTransaction(rotated.db, async (tx) => {
      await work(tx);
      throw ROLLBACK;
    }),
  ).rejects.toBe(ROLLBACK);
}

async function rotateMidChain(): Promise<{ lastOld: bigint; firstNew: bigint }> {
  const lastOld = (await server.accessLog.append({ eventType: "data.access", outcome: "ALLOWED", reason: "sealed-with-k1" })).sequence;
  const first = await rotated.accessLog.append({ eventType: "data.access", outcome: "DENIED", reason: "sealed-with-k2" });
  await rotated.accessLog.append({ eventType: "data.access", outcome: "ALLOWED", reason: "sealed-with-k2" });
  return { lastOld, firstNew: first.sequence };
}

async function tamper(tx: Prisma.TransactionClient, sequence: bigint): Promise<void> {
  await tx.$executeRawUnsafe("ALTER TABLE access_log DISABLE TRIGGER access_log_append_only");
  await tx.$executeRaw`UPDATE access_log SET outcome = 'ALLOWED', reason = 'tampered' WHERE sequence = ${sequence}`;
}

describe("access log key rotation", () => {
  it("stores the id of the key that sealed each entry", async () => {
    const entry = await server.accessLog.append({ eventType: "data.access", outcome: "ALLOWED" });
    expect(entry.keyId).toBe("k1");
    const presented = presentAccessLogEntry(entry);
    expect(presented.key_id).toBe("k1");
    const page = (await (await server.admin(`/access-log?after=${entry.sequence - 1n}&limit=1`)).json()) as { data: Record<string, unknown>[] };
    expect(page.data[0]).toMatchObject({ sequence: entry.sequence.toString(), key_id: "k1" });
    expectConforms("GET", "/admin/access-log", 200, page);
  });

  it("verifies a chain rotated midway with the key of each entry", async () => {
    await rolledBack(async (tx) => {
      const { lastOld, firstNew } = await rotateMidChain();
      const rows = await tx.accessLogEntry.findMany({ where: { sequence: { gte: lastOld } }, orderBy: { sequence: "asc" } });
      expect(rows.map((row) => row.keyId)).toEqual(["k1", "k2", "k2"]);
      expect(firstNew).toBe(lastOld + 1n);
      const total = await tx.accessLogEntry.count();
      expect(await rotated.accessLog.verify({ pageSize: 2 })).toEqual({
        intact: true,
        checked: total,
        head: { sequence: rows.at(-1)!.sequence.toString(), hash: rows.at(-1)!.hash },
      });
    });
    expect(await server.accessLog.verify()).toMatchObject({ intact: true });
  });

  it("detects an altered entry sealed before the rotation", async () => {
    await rolledBack(async (tx) => {
      const { lastOld } = await rotateMidChain();
      await tamper(tx, lastOld);
      expect(await rotated.accessLog.verify()).toMatchObject({ intact: false, brokenAt: lastOld.toString(), problem: "hash_mismatch", keyId: "k1" });
    });
  });

  it("detects an altered entry sealed after the rotation", async () => {
    await rolledBack(async (tx) => {
      const { firstNew } = await rotateMidChain();
      await tamper(tx, firstNew + 1n);
      expect(await rotated.accessLog.verify()).toMatchObject({
        intact: false,
        brokenAt: (firstNew + 1n).toString(),
        problem: "hash_mismatch",
        keyId: "k2",
      });
    });
  });

  it("detects an entry relabelled with another configured key", async () => {
    await rolledBack(async (tx) => {
      const { firstNew } = await rotateMidChain();
      await tx.$executeRawUnsafe("ALTER TABLE access_log DISABLE TRIGGER access_log_append_only");
      await tx.$executeRaw`UPDATE access_log SET key_id = 'k1' WHERE sequence = ${firstNew}`;
      expect(await rotated.accessLog.verify()).toMatchObject({ intact: false, brokenAt: firstNew.toString(), problem: "hash_mismatch", keyId: "k1" });
    });
  });

  it("reports an entry whose key is no longer configured as such, not as an alteration", async () => {
    await rolledBack(async () => {
      const { firstNew } = await rotateMidChain();
      expect(await server.accessLog.verify()).toEqual({
        intact: false,
        checked: Number(firstNew - 1n),
        brokenAt: firstNew.toString(),
        problem: "unknown_key",
        keyId: "k2",
      });
      const withoutOldKey = new AccessLog(rotated.db, { active: { id: "k2", key: Buffer.from(NEW_KEY, "base64url") }, previous: [] });
      expect(await withoutOldKey.verify()).toMatchObject({ intact: false, checked: 0, brokenAt: "1", problem: "unknown_key", keyId: "k1" });
    });
  });

  it("answers the verification route with the key of a failing entry", async () => {
    const response = await rotated.admin("/access-log/verify");
    const body = (await response.json()) as Record<string, unknown>;
    expect(body).toMatchObject({ intact: true });
    expectConforms("GET", "/admin/access-log/verify", 200, body);
    const unknown = { intact: false, checked: 3, broken_at: "4", problem: "unknown_key", expected: null, key_id: "k0" };
    expectConforms("GET", "/admin/access-log/verify", 200, unknown);
  });

  it("labels the entries that existed before key ids with the default id of the active key", () => {
    const root = join(import.meta.dirname, "..", "prisma", "migrations");
    const [migration] = readdirSync(root).filter((name) => name.endsWith("_access_log_key_id"));
    const sql = readFileSync(join(root, migration!, "migration.sql"), "utf8");
    expect(sql).toMatch(new RegExp(`ADD COLUMN "key_id" TEXT NOT NULL DEFAULT '${DEFAULT_ACCESS_LOG_KEY_ID}'`));
    expect(sql).toMatch(/ALTER COLUMN "key_id" DROP DEFAULT/);
    expect(ACCESS_LOG_KEYRING.active.id).toBe(DEFAULT_ACCESS_LOG_KEY_ID);
    expect(server.config.accessLog.keys.active.id).toBe(DEFAULT_ACCESS_LOG_KEY_ID);
  });
});
