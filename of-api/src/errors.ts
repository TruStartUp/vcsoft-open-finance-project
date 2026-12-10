import type { ErrorRequestHandler, RequestHandler } from "express";
import { ZodError } from "zod";
import { DataSourceUnavailableError } from "./data-source/customer-data-source.js";
import { DataSourceInvalidResponseError } from "./data-source/validated-data-source.js";
import { isDatabaseUnavailable } from "./db.js";
import { ERROR_CODES, type ErrorCode } from "./error-codes.js";

export class AppError extends Error {
  readonly status: number;

  constructor(
    readonly code: ErrorCode,
    message: string,
    readonly details?: unknown,
    readonly headers?: Record<string, string>,
  ) {
    super(message);
    this.name = "AppError";
    this.status = ERROR_CODES[code].status;
  }
}

export interface ErrorBody {
  error: ErrorCode;
  error_description: string;
  details?: unknown;
}

export const DEPENDENCY_RETRY_AFTER_SECONDS = 5;

export interface UnavailableDependency {
  code: "database_unavailable" | "data_source_unavailable";
  description: string;
}

export function unavailableDependency(err: unknown): UnavailableDependency | undefined {
  if (err instanceof DataSourceUnavailableError) {
    return { code: "data_source_unavailable", description: "The customer data source is unavailable; retry later" };
  }
  if (isDatabaseUnavailable(err)) return { code: "database_unavailable", description: "The module's database is unavailable; retry later" };
  return undefined;
}

export function validationDetails(error: ZodError): { path: string; message: string }[] {
  return error.issues.map((issue) => ({ path: issue.path.join("."), message: issue.message }));
}

export const notFoundHandler: RequestHandler = (req) => {
  throw new AppError("route_not_found", `No route for ${req.method} ${req.path}`);
};

export const errorHandler: ErrorRequestHandler = (err, req, res, _next) => {
  const body = toErrorBody(err);
  if (body.status >= 500) {
    req.log?.error({ err }, "unhandled error");
  }
  if (body.headers) {
    res.set(body.headers);
  } else if (body.status === 401) {
    res.set("WWW-Authenticate", 'Bearer realm="admin"');
  }
  res.status(body.status).json(body.payload);
};

export function toErrorBody(err: unknown): { status: number; payload: ErrorBody; headers?: Record<string, string> } {
  if (err instanceof AppError) {
    return {
      status: err.status,
      payload: { error: err.code, error_description: err.message, ...(err.details === undefined ? {} : { details: err.details }) },
      ...(err.headers ? { headers: err.headers } : {}),
    };
  }
  if (err instanceof ZodError) {
    return {
      status: 400,
      payload: { error: "validation_failed", error_description: "The request is invalid", details: validationDetails(err) },
    };
  }
  const unavailable = unavailableDependency(err);
  if (unavailable) {
    return {
      status: 503,
      payload: { error: unavailable.code, error_description: unavailable.description },
      headers: { "Retry-After": String(DEPENDENCY_RETRY_AFTER_SECONDS) },
    };
  }
  if (err instanceof DataSourceInvalidResponseError) {
    return {
      status: 502,
      payload: { error: "data_source_invalid_response", error_description: "The customer data source answered outside the data contract; nothing was delivered" },
    };
  }
  const type = (err as { type?: unknown })?.type;
  if (type === "entity.parse.failed") {
    return { status: 400, payload: { error: "invalid_json", error_description: "The request body is not valid JSON" } };
  }
  if (type === "entity.too.large") {
    return { status: 413, payload: { error: "payload_too_large", error_description: "The request body is too large" } };
  }
  if (type === "encoding.unsupported" || type === "charset.unsupported") {
    return { status: 415, payload: { error: "unsupported_encoding", error_description: "Unsupported request encoding" } };
  }
  return { status: 500, payload: { error: "internal_error", error_description: "Internal server error" } };
}
