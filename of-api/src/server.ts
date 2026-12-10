import { existsSync } from "node:fs";
import { createApplication } from "./app.js";
import { ConfigError, loadConfig, type Config } from "./config.js";
import { createCustomerDataSource } from "./data-source/index.js";
import { createDatabase } from "./db.js";
import { purgeExpiredRateLimitCounters } from "./http/rate-limit.js";
import { createLogger } from "./logger.js";
import { purgeExpiredOidcPayloads } from "./oauth/adapter.js";

const PURGE_INTERVAL_MS = 10 * 60 * 1000;

if (existsSync(".env")) process.loadEnvFile(".env");

let config: Config;
try {
  config = loadConfig(process.env);
} catch (error) {
  if (error instanceof ConfigError) {
    process.stderr.write(`${error.code}: ${error.message}\n`);
    process.exit(1);
  }
  throw error;
}

const logger = createLogger(config.logLevel);
const db = createDatabase(config.databaseUrl);
const dataSource = createCustomerDataSource(config.dataSource);
const { app, consents, notifications } = createApplication({ config, db, dataSource, logger });

const server = app.listen(config.apiPort, config.host, (error?: Error) => {
  if (error) {
    logger.fatal({ err: error }, "could not start listening");
    process.exit(1);
  }
  logger.info({ url: config.publicBaseUrl, issuer: config.issuer, dataSource: dataSource.kind, exchangeProfile: config.exchangeProfile }, "of-api listening");
  notifications.start();
});

const purge = setInterval(() => {
  purgeExpiredOidcPayloads(db)
    .then((count) => count > 0 && logger.debug({ count }, "purged expired authorization server records"))
    .catch((err: unknown) => logger.error({ err }, "could not purge expired authorization server records"));
  purgeExpiredRateLimitCounters(db).catch((err: unknown) => logger.error({ err }, "could not purge expired rate limit counters"));
  consents
    .expireDue()
    .then((count) => count > 0 && logger.info({ count }, "recorded the expiry of consents whose validity ended"))
    .catch((err: unknown) => logger.error({ err }, "could not record consent expiries"));
}, PURGE_INTERVAL_MS);
purge.unref();

let stopping = false;
function shutdown(signal: string): void {
  if (stopping) return;
  stopping = true;
  logger.info({ signal }, "shutting down");
  clearInterval(purge);
  server.close(() => {
    notifications
      .stop()
      .then(() => db.$disconnect())
      .finally(() => process.exit(0));
  });
  setTimeout(() => process.exit(1), 10_000).unref();
}

process.on("SIGTERM", () => shutdown("SIGTERM"));
process.on("SIGINT", () => shutdown("SIGINT"));
