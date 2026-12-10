import { AsyncLocalStorage } from "node:async_hooks";
import { PrismaPg } from "@prisma/adapter-pg";
import { Prisma, PrismaClient } from "./generated/prisma/client.js";

export type Database = PrismaClient;
export type DbClient = Database | Prisma.TransactionClient;

const transactionScope = new AsyncLocalStorage<Prisma.TransactionClient>();

export const DATABASE_CONNECT_TIMEOUT_MS = 5_000;

/** A connection that cannot be opened in time fails the request instead of holding it until the database comes back. */
export function createDatabase(databaseUrl: string, options: { connectTimeoutMs?: number } = {}): Database {
  const connectionTimeoutMillis = options.connectTimeoutMs ?? DATABASE_CONNECT_TIMEOUT_MS;
  return new PrismaClient({ adapter: new PrismaPg({ connectionString: databaseUrl, connectionTimeoutMillis }) });
}

export function currentClient(db: Database): DbClient {
  return transactionScope.getStore() ?? db;
}

export function withTransaction<T>(db: Database, work: (tx: Prisma.TransactionClient) => Promise<T>): Promise<T> {
  const active = transactionScope.getStore();
  if (active) return work(active);
  return db.$transaction((tx) => transactionScope.run(tx, () => work(tx)), { timeout: 15_000 });
}

const UNREACHABLE_CODES = new Set(["P1001", "P1002", "P1008", "P1017", "P2024", "P2037", "ECONNREFUSED", "ECONNRESET", "ETIMEDOUT", "ENOTFOUND", "EPIPE"]);
const UNREACHABLE_ADAPTER_KINDS = new Set(["DatabaseNotReachable", "ConnectionClosed", "SocketTimeout", "TooManyConnections"]);
const UNREACHABLE_SQLSTATE = /^(08|57P0[123]$|53300$)/;
const POOL_CONNECT_FAILURE = /^(Connection terminated|timeout exceeded when trying to connect)/;
const BROKEN_CLIENT = /^Client (has encountered a connection error|was closed) and is not queryable$/;

/** True when the error means the database cannot be reached or stopped answering, as opposed to a failed query. */
export function isDatabaseUnavailable(error: unknown, depth = 0): boolean {
  if (!error || typeof error !== "object" || depth > 4) return false;
  if (error instanceof Prisma.PrismaClientInitializationError) return true;
  const { code, kind, message, meta, cause } = error as { code?: unknown; kind?: unknown; message?: unknown; meta?: { driverAdapterError?: unknown }; cause?: unknown };
  if (typeof code === "string" && UNREACHABLE_CODES.has(code)) return true;
  if (typeof kind === "string" && UNREACHABLE_ADAPTER_KINDS.has(kind)) return true;
  if (kind === "postgres" && typeof code === "string" && UNREACHABLE_SQLSTATE.test(code)) return true;
  if (typeof message === "string" && (POOL_CONNECT_FAILURE.test(message) || BROKEN_CLIENT.test(message))) return true;
  return isDatabaseUnavailable(meta?.driverAdapterError, depth + 1) || isDatabaseUnavailable(cause, depth + 1);
}
