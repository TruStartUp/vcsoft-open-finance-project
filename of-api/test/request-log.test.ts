import { createServer, type Server } from "node:http";
import type { AddressInfo } from "node:net";
import { Writable } from "node:stream";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { createApplication } from "../src/app.js";
import { loadConfig, type Config } from "../src/config.js";
import { createCustomerDataSource } from "../src/data-source/index.js";
import { createDatabase, type Database } from "../src/db.js";
import { clientDigest, createLogger } from "../src/logger.js";
import { validEnv } from "./helpers/env.js";

const FORWARDED_CLIENT = "203.0.113.77";

let config: Config;
let db: Database;
let http: Server;
let baseUrl: string;
const lines: Record<string, any>[] = [];

beforeAll(async () => {
  config = loadConfig(validEnv({ TRUST_PROXY: "true" }));
  db = createDatabase(config.databaseUrl);
  const destination = new Writable({
    write(chunk, _encoding, done) {
      for (const line of String(chunk).split("\n").filter(Boolean)) lines.push(JSON.parse(line));
      done();
    },
  });
  const { app } = createApplication({ config, db, dataSource: createCustomerDataSource(config.dataSource), logger: createLogger("info", destination) });
  http = createServer(app);
  await new Promise<void>((resolve) => http.listen(0, "127.0.0.1", resolve));
  baseUrl = `http://127.0.0.1:${(http.address() as AddressInfo).port}`;
});

afterAll(async () => {
  http.closeAllConnections();
  await new Promise<void>((resolve) => http.close(() => resolve()));
  await db.$disconnect();
});

async function requestLines(count: number): Promise<Record<string, any>[]> {
  const deadline = Date.now() + 2_000;
  while (lines.filter((line) => line.req).length < count && Date.now() < deadline) await new Promise((resolve) => setTimeout(resolve, 10));
  return lines.filter((line) => line.req);
}

describe("technical request log", () => {
  it("records a keyed digest of the client address, never the address, its port or the forwarding headers", async () => {
    await fetch(`${baseUrl}/health`, { headers: { "x-forwarded-for": FORWARDED_CLIENT, forwarded: `for=${FORWARDED_CLIENT}`, "x-real-ip": FORWARDED_CLIENT } });
    await fetch(`${baseUrl}/nothing-here`);
    const [forwarded, direct] = await requestLines(2);

    expect(forwarded!.req).toMatchObject({
      method: "GET",
      url: "/health",
      client: clientDigest(config.oidc.cookieKeys[0]!, FORWARDED_CLIENT),
      headers: { "x-forwarded-for": "[redacted]", forwarded: "[redacted]", "x-real-ip": "[redacted]" },
    });
    expect(direct!.req.client).toBe(clientDigest(config.oidc.cookieKeys[0]!, "127.0.0.1"));
    expect(direct!.req.client).not.toBe(forwarded!.req.client);
    for (const line of [forwarded!, direct!]) {
      expect(line.req).not.toHaveProperty("remoteAddress");
      expect(line.req).not.toHaveProperty("remotePort");
      expect(line.req.client).toMatch(/^[\w-]{16}$/);
    }
    expect(JSON.stringify(lines)).not.toContain(FORWARDED_CLIENT);
  });
});
