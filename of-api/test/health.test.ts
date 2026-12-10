import { createServer } from "node:http";
import { createServer as createTcpServer, type AddressInfo, type Socket } from "node:net";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { createApplication } from "../src/app.js";
import { loadConfig } from "../src/config.js";
import { createCustomerDataSource } from "../src/data-source/index.js";
import { createDatabase } from "../src/db.js";
import { createLogger } from "../src/logger.js";
import { validEnv } from "./helpers/env.js";
import { startTestServer, type TestServer } from "./helpers/server.js";

let server: TestServer;

beforeAll(async () => {
  server = await startTestServer();
});

afterAll(async () => {
  await server.close();
});

describe("health and generic HTTP behaviour", () => {
  it("reports the database and the customer data source", async () => {
    const response = await fetch(`${server.baseUrl}/health`);
    expect(response.status).toBe(200);
    expect(response.headers.get("cache-control")).toBe("no-store");
    expect(await response.json()).toEqual({
      status: "ok",
      checks: { database: "ok", customer_data_source: "ok" },
      data_source: "simulated",
    });
  });

  it("propagates a valid request id and sets security headers", async () => {
    const response = await fetch(`${server.baseUrl}/health`, { headers: { "x-request-id": "req-12345678" } });
    expect(response.headers.get("x-request-id")).toBe("req-12345678");
    expect(response.headers.get("x-content-type-options")).toBe("nosniff");
    expect(response.headers.get("x-powered-by")).toBeNull();
    const generated = await fetch(`${server.baseUrl}/health`, { headers: { "x-request-id": "bad id" } });
    expect(generated.headers.get("x-request-id")).toMatch(/^[0-9a-f-]{36}$/);
  });

  it("answers unknown routes with a stable error code", async () => {
    const response = await fetch(`${server.baseUrl}/nothing-here`);
    expect(response.status).toBe(404);
    expect(await response.json()).toEqual({ error: "route_not_found", error_description: "No route for GET /nothing-here" });
  });

  it("reports 503 when the database is unreachable", async () => {
    const config = loadConfig(validEnv({ DATABASE_URL: "postgresql://nobody:nothing@127.0.0.1:1/unreachable_test" }));
    const db = createDatabase(config.databaseUrl);
    const { app } = createApplication({ config, db, dataSource: createCustomerDataSource(config.dataSource), logger: createLogger("silent") });
    const http = createServer(app);
    await new Promise<void>((resolve) => http.listen(0, "127.0.0.1", resolve));
    try {
      const response = await fetch(`http://127.0.0.1:${(http.address() as AddressInfo).port}/health`);
      expect(response.status).toBe(503);
      expect(await response.json()).toMatchObject({ status: "unavailable", checks: { database: "unavailable", customer_data_source: "ok" } });
    } finally {
      http.closeAllConnections();
      await new Promise<void>((resolve) => http.close(() => resolve()));
      await db.$disconnect();
    }
  });

  it("gives up on a database that accepts the connection but never answers", async () => {
    const sockets: Socket[] = [];
    const silent = createTcpServer((socket) => sockets.push(socket));
    await new Promise<void>((resolve) => silent.listen(0, "127.0.0.1", resolve));
    const db = createDatabase(`postgresql://nobody:nothing@127.0.0.1:${(silent.address() as AddressInfo).port}/silent_test`, { connectTimeoutMs: 300 });
    try {
      const started = performance.now();
      await expect(db.$queryRaw`SELECT 1`).rejects.toThrow();
      expect(performance.now() - started).toBeLessThan(2_000);
      expect(sockets.length).toBeGreaterThan(0);
    } finally {
      await db.$disconnect().catch(() => undefined);
      for (const socket of sockets) socket.destroy();
      await new Promise<void>((resolve) => silent.close(() => resolve()));
    }
  });
});
