import { createServer } from "node:http";
import type { AddressInfo } from "node:net";
import { createApplication, type Application } from "../../src/app.js";
import { loadConfig, type Config } from "../../src/config.js";
import { createCustomerDataSource, type CustomerDataSource } from "../../src/data-source/index.js";
import { createDatabase, type Database } from "../../src/db.js";
import type { ExchangeProfile } from "../../src/exchange/profile.js";
import { createLogger } from "../../src/logger.js";
import { PROVIDER_ERROR_EVENTS } from "../../src/oauth/provider.js";
import { ADMIN_TOKEN, validEnv } from "./env.js";

export interface ProviderErrorEvent {
  event: string;
  error: string | undefined;
  detail: string | undefined;
}

export interface TestServer extends Omit<Application, "app"> {
  baseUrl: string;
  config: Config;
  db: Database;
  dataSource: CustomerDataSource;
  events: ProviderErrorEvent[];
  admin(path: string, init?: { method?: string; body?: unknown; headers?: Record<string, string> }): Promise<Response>;
  close(): Promise<void>;
}

export interface TestServerOptions {
  env?: Record<string, string | undefined>;
  exchangeProfiles?: readonly ExchangeProfile[];
  dataSource?: CustomerDataSource;
}

export async function startTestServer(options: TestServerOptions = {}): Promise<TestServer> {
  const server = createServer();
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  const { port } = server.address() as AddressInfo;
  const baseUrl = `http://127.0.0.1:${port}`;
  const config = loadConfig(validEnv({ API_PORT: String(port), PUBLIC_BASE_URL: baseUrl, ...options.env }));
  const db = createDatabase(config.databaseUrl);
  const dataSource = options.dataSource ?? createCustomerDataSource(config.dataSource);
  const { app, ...application } = createApplication({
    config,
    db,
    dataSource,
    logger: createLogger("silent"),
    ...(options.exchangeProfiles ? { exchangeProfiles: options.exchangeProfiles } : {}),
  });
  const { provider } = application;
  server.on("request", app);

  const events: ProviderErrorEvent[] = [];
  for (const event of PROVIDER_ERROR_EVENTS) {
    provider.on(event as "server_error", (_ctx, err: Error & { error?: string; error_detail?: string }) => {
      events.push({ event, error: err.error, detail: err.error_detail });
    });
  }

  return {
    baseUrl,
    config,
    db,
    dataSource,
    ...application,
    events,
    admin(path, init = {}) {
      return fetch(`${baseUrl}/admin${path}`, {
        method: init.method ?? (init.body === undefined ? "GET" : "POST"),
        headers: {
          authorization: `Bearer ${ADMIN_TOKEN}`,
          "x-admin-actor": "officer-1",
          ...(init.body === undefined ? {} : { "content-type": "application/json" }),
          ...init.headers,
        },
        ...(init.body === undefined ? {} : { body: JSON.stringify(init.body) }),
      });
    },
    async close() {
      await application.notifications.stop();
      server.closeAllConnections();
      await new Promise<void>((resolve) => server.close(() => resolve()));
      await db.$disconnect();
    },
  };
}
