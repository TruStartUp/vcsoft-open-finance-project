import type { RequestHandler } from "express";

export type RouteSecurity = { scheme: "dpop"; scope: string } | { scheme: "admin" };

const SECURITY = Symbol.for("of-api.route-security");

export function withSecurity<T extends RequestHandler>(handler: T, security: RouteSecurity): T {
  Object.defineProperty(handler, SECURITY, { value: Object.freeze({ ...security }), enumerable: false });
  return handler;
}

export function securityOf(handler: unknown): RouteSecurity | undefined {
  return typeof handler === "function" ? ((handler as unknown as Record<symbol, RouteSecurity | undefined>)[SECURITY] ?? undefined) : undefined;
}
