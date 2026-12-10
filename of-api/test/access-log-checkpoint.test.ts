import { SignJWT, createLocalJWKSet, decodeProtectedHeader, generateKeyPair, importJWK, jwtVerify, type JWK } from "jose";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { withTransaction } from "../src/db.js";
import type { Prisma } from "../src/generated/prisma/client.js";
import { checkpointJwk, notificationJwk } from "./helpers/env.js";
import { expectConforms } from "./helpers/openapi.js";
import { startTestServer, type TestServer } from "./helpers/server.js";

const ROLLBACK = new Error("rollback");

let server: TestServer;

beforeAll(async () => {
  server = await startTestServer();
  for (let index = 0; index < 4; index += 1) {
    await server.accessLog.append({ eventType: "data.access", outcome: "ALLOWED", subjectId: `checkpoint-${index}` });
  }
});

afterAll(async () => {
  await server.close();
});

async function rolledBack(work: (tx: Prisma.TransactionClient) => Promise<void>): Promise<void> {
  await expect(
    withTransaction(server.db, async (tx) => {
      await work(tx);
      throw ROLLBACK;
    }),
  ).rejects.toBe(ROLLBACK);
}

async function issue(): Promise<{ checkpoint: string; sequence: string; hash: string; issued_at: string; kid: string }> {
  const response = await server.admin("/access-log/checkpoint");
  expect(response.status).toBe(200);
  expect(response.headers.get("cache-control")).toBe("no-store");
  const body = (await response.json()) as Awaited<ReturnType<typeof issue>>;
  expectConforms("GET", "/admin/access-log/checkpoint", 200, body);
  return body;
}

async function verifyAgainst(checkpoint: string) {
  const response = await server.admin("/access-log/verify", { body: { checkpoint } });
  return { status: response.status, body: (await response.json()) as Record<string, any> };
}

async function deleteFrom(tx: Prisma.TransactionClient, sequence: bigint): Promise<void> {
  await tx.$executeRawUnsafe("ALTER TABLE access_log DISABLE TRIGGER access_log_append_only");
  await tx.$executeRaw`DELETE FROM access_log WHERE sequence >= ${sequence}`;
}

describe("access log checkpoints", () => {
  it("signs the last sequence and hash of an intact chain, verifiable with the published keys", async () => {
    const head = await server.db.accessLogEntry.findFirstOrThrow({ orderBy: { sequence: "desc" } });
    const issued = await issue();
    expect(issued).toMatchObject({ sequence: head.sequence.toString(), hash: head.hash, kid: checkpointJwk.kid });
    expect(decodeProtectedHeader(issued.checkpoint)).toEqual({ alg: "ES256", kid: checkpointJwk.kid, typ: "access-log-checkpoint+jwt" });

    const jwksResponse = await server.admin("/access-log/checkpoint/jwks");
    const jwks = (await jwksResponse.json()) as { keys: JWK[] };
    expectConforms("GET", "/admin/access-log/checkpoint/jwks", 200, jwks);
    expect(jwks.keys.map((key) => key.d)).toEqual([undefined]);
    const { payload } = await jwtVerify(issued.checkpoint, createLocalJWKSet(jwks), { issuer: server.config.publicBaseUrl, typ: "access-log-checkpoint+jwt" });
    expect(payload).toMatchObject({ sequence: issued.sequence, hash: issued.hash, iat: Date.parse(issued.issued_at) / 1000 });

    expect((await fetch(`${server.baseUrl}/admin/access-log/checkpoint`)).status).toBe(401);
    expect((await fetch(`${server.baseUrl}/admin/access-log/checkpoint/jwks`)).status).toBe(401);
  });

  it("accepts the chain when it still reaches the checkpoint with the same hash, also after it grew", async () => {
    const issued = await issue();
    await server.accessLog.append({ eventType: "data.access", outcome: "DENIED", reason: "after-checkpoint" });
    const { status, body } = await verifyAgainst(issued.checkpoint);
    expect(status).toBe(200);
    expect(body).toMatchObject({
      intact: true,
      head: { sequence: (BigInt(issued.sequence) + 1n).toString() },
      checkpoint: { sequence: issued.sequence, hash: issued.hash, issued_at: issued.issued_at },
    });
    expectConforms("POST", "/admin/access-log/verify", 200, body);
  });

  it("detects that the last entries were deleted, which the chain alone cannot see", async () => {
    const issued = await issue();
    const checkpoint = await server.checkpoints.read(issued.checkpoint);
    await rolledBack(async (tx) => {
      await deleteFrom(tx, checkpoint.sequence - 1n);
      expect(await server.accessLog.verify()).toMatchObject({ intact: true, head: { sequence: (checkpoint.sequence - 2n).toString() } });
      expect(await server.accessLog.verify({ checkpoint })).toEqual({
        intact: false,
        checked: Number(checkpoint.sequence - 2n),
        brokenAt: (checkpoint.sequence - 1n).toString(),
        problem: "truncated_before_checkpoint",
        expected: checkpoint.sequence.toString(),
      });
    });
    expect(await server.accessLog.verify({ checkpoint })).toMatchObject({ intact: true });
  });

  it("detects a tail rewritten with the key after the checkpoint was taken", async () => {
    const issued = await issue();
    const checkpoint = await server.checkpoints.read(issued.checkpoint);
    await rolledBack(async (tx) => {
      await deleteFrom(tx, checkpoint.sequence);
      const forged = await server.accessLog.append({ eventType: "data.access", outcome: "ALLOWED", reason: "rewritten" });
      expect(forged.sequence).toBe(checkpoint.sequence);
      expect(await server.accessLog.verify()).toMatchObject({ intact: true });
      expect(await server.accessLog.verify({ checkpoint })).toMatchObject({
        intact: false,
        brokenAt: checkpoint.sequence.toString(),
        problem: "checkpoint_hash_mismatch",
        expected: checkpoint.hash,
      });
    });
  });

  it("answers the failure on the route with a clear reason", async () => {
    const body = { intact: false, checked: 10, broken_at: "11", problem: "truncated_before_checkpoint", expected: "14", key_id: null };
    expectConforms("POST", "/admin/access-log/verify", 200, body);
  });

  it("refuses checkpoints that this module did not sign", async () => {
    const head = await server.db.accessLogEntry.findFirstOrThrow({ orderBy: { sequence: "desc" } });
    const claims = { sequence: head.sequence.toString(), hash: head.hash };
    const stranger = await generateKeyPair("ES256");
    const signedBy = async (key: Parameters<SignJWT["sign"]>[0], kid: string, typ = "access-log-checkpoint+jwt", issuer = server.config.publicBaseUrl) =>
      new SignJWT(claims).setProtectedHeader({ alg: "ES256", kid, typ }).setIssuer(issuer).setIssuedAt().sign(key);
    const ownKey = await importJWK(checkpointJwk, "ES256");
    const candidates = [
      await signedBy(stranger.privateKey, checkpointJwk.kid),
      await signedBy(await importJWK(notificationJwk, "ES256"), notificationJwk.kid),
      await signedBy(ownKey, checkpointJwk.kid, "secevent+jwt"),
      await signedBy(ownKey, checkpointJwk.kid, "access-log-checkpoint+jwt", "https://elsewhere.example"),
      await new SignJWT({ sequence: "x", hash: head.hash }).setProtectedHeader({ alg: "ES256", kid: checkpointJwk.kid, typ: "access-log-checkpoint+jwt" }).setIssuer(server.config.publicBaseUrl).setIssuedAt().sign(ownKey),
      "not-a-checkpoint",
    ];
    for (const checkpoint of candidates) {
      const { status, body } = await verifyAgainst(checkpoint);
      expect(status).toBe(400);
      expect(body).toMatchObject({ error: "access_log_checkpoint_invalid" });
    }
    expect((await verifyAgainst(await signedBy(ownKey, checkpointJwk.kid))).body).toMatchObject({ intact: true });

    const missing = await server.admin("/access-log/verify", { body: {} });
    expect(missing.status).toBe(400);
    expect(await missing.json()).toMatchObject({ error: "validation_failed" });
  });

  it("issues no checkpoint for a chain that is not intact", async () => {
    const head = await server.db.accessLogEntry.findFirstOrThrow({ orderBy: { sequence: "desc" } });
    await rolledBack(async (tx) => {
      await tx.$executeRawUnsafe("ALTER TABLE access_log DISABLE TRIGGER access_log_append_only");
      await tx.$executeRaw`UPDATE access_log SET reason = 'tampered' WHERE sequence = ${head.sequence - 1n}`;
      await expect(server.checkpoints.issue()).rejects.toMatchObject({
        status: 409,
        code: "access_log_checkpoint_unavailable",
        details: { broken_at: (head.sequence - 1n).toString(), problem: "hash_mismatch" },
      });
    });
  });
});
