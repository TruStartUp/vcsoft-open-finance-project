import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { RateLimiter, purgeExpiredRateLimitCounters } from "../src/http/rate-limit.js";
import { expectConforms } from "./helpers/openapi.js";
import { startTestServer, type TestServer } from "./helpers/server.js";
import { TestThirdParty } from "./helpers/third-party.js";

let server: TestServer;

beforeAll(async () => {
  server = await startTestServer({ env: { RATE_LIMIT_REGISTRATION_MAX: "3", RATE_LIMIT_REGISTRATION_WINDOW_SECONDS: "3600" } });
  await server.db.rateLimitCounter.deleteMany();
});

afterAll(async () => {
  await server.close();
});

const register = async (body: unknown) =>
  fetch(`${server.baseUrl}/registry/third-parties`, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify(body) });

describe("self-registration rate limit", () => {
  it("counts every attempt from a client, valid or not, and answers 429 with Retry-After once the window is spent", async () => {
    const tpp = await TestThirdParty.create();
    expect((await register(tpp.registration())).status).toBe(201);
    expect((await register({ legal_name: "x" })).status).toBe(400);
    expect((await register(tpp.registration())).status).toBe(201);

    const before = await server.db.thirdParty.count();
    const blocked = await register(tpp.registration());
    expect(blocked.status).toBe(429);
    const retryAfter = Number(blocked.headers.get("retry-after"));
    expect(retryAfter).toBeGreaterThan(0);
    expect(retryAfter).toBeLessThanOrEqual(3600);
    const body = await blocked.json();
    expectConforms("POST", "/registry/third-parties", 429, body);
    expect(body).toEqual({ error: "rate_limited", error_description: expect.any(String), details: { retry_after_seconds: retryAfter } });
    expect(await server.db.thirdParty.count()).toBe(before);
  });

  it("keeps the counters in PostgreSQL without the client address", async () => {
    const rows = await server.db.rateLimitCounter.findMany();
    expect(rows.length).toBeGreaterThan(0);
    for (const row of rows) {
      expect(row.bucket).toMatch(/^registration:[A-Za-z0-9_-]{43}$/);
      expect(row.bucket).not.toContain("127.0.0.1");
    }
  });
});

describe("rate limiter", () => {
  it("separates clients and routes, opens a new window when the previous one ends, and shares state across instances", async () => {
    let clock = new Date("2026-11-18T10:00:10Z");
    const now = () => clock;
    const rule = { max: 2, windowSeconds: 60 };
    const first = new RateLimiter({ db: server.db, keySecret: "shared-secret-of-every-instance-0123456789", now });
    const second = new RateLimiter({ db: server.db, keySecret: "shared-secret-of-every-instance-0123456789", now });

    expect(await first.hit("registration", "203.0.113.7", rule)).toEqual({ allowed: true, retryAfterSeconds: 50 });
    expect((await second.hit("registration", "203.0.113.7", rule)).allowed).toBe(true);
    expect(await first.hit("registration", "203.0.113.7", rule)).toEqual({ allowed: false, retryAfterSeconds: 50 });
    expect((await first.hit("registration", "203.0.113.8", rule)).allowed).toBe(true);
    expect((await first.hit("consumer-login", "203.0.113.7", rule)).allowed).toBe(true);

    clock = new Date("2026-11-18T10:01:00Z");
    expect(await second.hit("registration", "203.0.113.7", rule)).toEqual({ allowed: true, retryAfterSeconds: 60 });
  });

  it("purges the counters of finished windows", async () => {
    const expired = await server.db.rateLimitCounter.count({ where: { expiresAt: { lt: new Date("2026-11-18T10:02:00Z") } } });
    expect(expired).toBeGreaterThan(0);
    expect(await purgeExpiredRateLimitCounters(server.db, new Date("2026-11-18T10:02:00Z"))).toBe(expired);
    expect(await server.db.rateLimitCounter.count({ where: { expiresAt: { lt: new Date("2026-11-18T10:02:00Z") } } })).toBe(0);
  });
});
