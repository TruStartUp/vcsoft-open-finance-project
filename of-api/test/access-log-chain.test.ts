import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { AccessLog } from "../src/audit/access-log.js";
import type { Prisma } from "../src/generated/prisma/client.js";
import { ACCESS_LOG_KEYRING } from "./helpers/env.js";
import { startTestServer, type TestServer } from "./helpers/server.js";

let server: TestServer;

beforeAll(async () => {
  server = await startTestServer();
  for (let index = 0; index < 5; index += 1) {
    await server.accessLog.append({ eventType: "data.access", outcome: "ALLOWED", subjectId: `subject-${index}`, dataCategories: ["consumer_loans"] });
  }
});

afterAll(async () => {
  await server.close();
});

const ROLLBACK = new Error("rollback");

async function inRolledBackTransaction(work: (tx: Prisma.TransactionClient) => Promise<void>): Promise<void> {
  await expect(
    server.db.$transaction(async (tx) => {
      await work(tx);
      throw ROLLBACK;
    }),
  ).rejects.toBe(ROLLBACK);
}

async function middleEntry() {
  const head = await server.db.accessLogEntry.findFirstOrThrow({ orderBy: { sequence: "desc" } });
  return server.db.accessLogEntry.findUniqueOrThrow({ where: { sequence: head.sequence - 2n } });
}

describe("chained access log", () => {
  it("links every entry to the previous one with contiguous sequence numbers", async () => {
    const entries = await server.db.accessLogEntry.findMany({ orderBy: { sequence: "asc" } });
    expect(entries.length).toBeGreaterThanOrEqual(5);
    entries.forEach((entry, index) => {
      expect(entry.sequence).toBe(BigInt(index + 1));
      expect(entry.previousHash).toBe(index === 0 ? null : entries[index - 1]!.hash);
      expect(entry.hash).toMatch(/^[0-9a-f]{64}$/);
    });
    expect(await server.accessLog.verify({ pageSize: 2 })).toEqual({
      intact: true,
      checked: entries.length,
      head: { sequence: entries.at(-1)!.sequence.toString(), hash: entries.at(-1)!.hash },
    });
  });

  it("depends on the key, so the chain cannot be recomputed without it", async () => {
    const withOtherKey = new AccessLog(server.db, { active: { id: "k1", key: Buffer.from("a-different-key-that-an-attacker-might-try") }, previous: [] });
    expect(await withOtherKey.verify()).toMatchObject({ intact: false, brokenAt: "1", problem: "hash_mismatch" });
    const withSameKey = new AccessLog(server.db, ACCESS_LOG_KEYRING);
    expect(await withSameKey.verify()).toMatchObject({ intact: true });
  });

  it("serializes concurrent writers", async () => {
    const before = await server.db.accessLogEntry.count();
    await Promise.all(
      Array.from({ length: 40 }, (_, index) =>
        server.accessLog.append({ eventType: "data.access", outcome: index % 2 === 0 ? "ALLOWED" : "DENIED", reason: `concurrent-${index}` }),
      ),
    );
    expect(await server.db.accessLogEntry.count()).toBe(before + 40);
    expect(await server.accessLog.verify({ pageSize: 7 })).toMatchObject({ intact: true, checked: before + 40 });
  });

  it("rejects entries without a hash", async () => {
    await expect(
      server.db.$executeRawUnsafe(
        `INSERT INTO access_log (sequence, id, event_type, outcome, data_categories, key_id) VALUES (999999, gen_random_uuid(), 'data.access', 'ALLOWED', '{}', 'k1')`,
      ),
    ).rejects.toThrow(/hash/);
  });

  it("detects an entry altered by a superuser that bypasses the append-only trigger", async () => {
    const target = await middleEntry();
    await inRolledBackTransaction(async (tx) => {
      await tx.$executeRawUnsafe("SET LOCAL session_replication_role = replica");
      await tx.$executeRaw`UPDATE access_log SET outcome = 'ALLOWED', reason = 'tampered' WHERE sequence = ${target.sequence}`;
      expect(await server.accessLog.verify({ client: tx, pageSize: 4 })).toMatchObject({
        intact: false,
        brokenAt: target.sequence.toString(),
        problem: "hash_mismatch",
      });
    });
    expect(await server.accessLog.verify()).toMatchObject({ intact: true });
  });

  it("detects a deleted entry and a forged replacement when the trigger is disabled", async () => {
    const target = await middleEntry();
    await inRolledBackTransaction(async (tx) => {
      await tx.$executeRawUnsafe("ALTER TABLE access_log DISABLE TRIGGER access_log_append_only");
      await tx.$executeRaw`DELETE FROM access_log WHERE sequence = ${target.sequence}`;
      expect(await server.accessLog.verify({ client: tx })).toMatchObject({
        intact: false,
        brokenAt: (target.sequence + 1n).toString(),
        problem: "sequence_gap",
        expected: target.sequence.toString(),
      });

      await tx.$executeRaw`INSERT INTO access_log (sequence, id, occurred_at, event_type, outcome, data_categories, previous_hash, key_id, hash)
        VALUES (${target.sequence}, gen_random_uuid(), now(), 'data.access', 'ALLOWED', '{}', ${target.previousHash}, 'k1', ${"f".repeat(64)})`;
      expect(await server.accessLog.verify({ client: tx })).toMatchObject({
        intact: false,
        brokenAt: target.sequence.toString(),
        problem: "hash_mismatch",
      });

      await tx.$executeRaw`UPDATE access_log SET previous_hash = ${"0".repeat(64)} WHERE sequence = ${target.sequence}`;
      expect(await server.accessLog.verify({ client: tx })).toMatchObject({
        intact: false,
        brokenAt: target.sequence.toString(),
        problem: "previous_hash_mismatch",
      });
    });
    expect(await server.accessLog.verify()).toMatchObject({ intact: true });
  });

  it("reports the integrity of the chain on the administration route", async () => {
    const response = await server.admin("/access-log/verify");
    expect(response.status).toBe(200);
    const body = (await response.json()) as Record<string, any>;
    expect(body).toMatchObject({ intact: true, checked: expect.any(Number), head: { sequence: expect.any(String), hash: expect.any(String) } });
    expect((await fetch(`${server.baseUrl}/admin/access-log/verify`)).status).toBe(401);
  });

  it("pages through the log on the administration route", async () => {
    const first = (await (await server.admin("/access-log?event_type=data.access&limit=3")).json()) as Record<string, any>;
    expect(first.data).toHaveLength(3);
    const second = (await (await server.admin(`/access-log?event_type=data.access&limit=3&after=${first.next_after}`)).json()) as Record<string, any>;
    expect(BigInt(second.data[0].sequence)).toBeGreaterThan(BigInt(first.next_after));
    expect(second.data[0].previous_hash).toBeDefined();
  });
});
