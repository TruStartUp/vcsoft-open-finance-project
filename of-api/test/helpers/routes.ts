import type { Express } from "express";
import { securityOf, type RouteSecurity } from "../../src/http/route-security.js";

export interface RegisteredRoute {
  method: string;
  path: string;
  security: RouteSecurity[];
}

interface Layer {
  rawPath?: unknown;
  handle?: { stack?: Layer[] } & ((...args: unknown[]) => unknown);
  route?: { path: string; methods: Record<string, boolean>; stack: Layer[] };
}

const join = (prefix: string, path: string) => (path === "/" ? prefix || "/" : `${prefix}${path}`);
const toTemplate = (path: string) => path.replace(/:(\w+)/g, "{$1}");

export function listRoutes(app: Express): { routes: RegisteredRoute[]; foreignMounts: string[] } {
  const routes: RegisteredRoute[] = [];
  const foreignMounts: string[] = [];
  const walk = (stack: Layer[], prefix: string, inherited: RouteSecurity[]) => {
    const active = [...inherited];
    for (const layer of stack) {
      const path = typeof layer.rawPath === "string" ? layer.rawPath : "/";
      if (layer.route) {
        const security = [...active, ...layer.route.stack.map((inner) => securityOf(inner.handle)).filter((item) => item !== undefined)];
        for (const method of Object.keys(layer.route.methods)) {
          routes.push({ method: method.toUpperCase(), path: toTemplate(join(prefix, layer.route.path)), security });
        }
      } else if (Array.isArray(layer.handle?.stack)) {
        walk(layer.handle.stack, join(prefix, path), active);
      } else {
        const security = securityOf(layer.handle);
        if (security) active.push(security);
        else if (path !== "/") foreignMounts.push(join(prefix, path));
      }
    }
  };
  walk((app as unknown as { router: { stack: Layer[] } }).router.stack, "", []);
  return { routes, foreignMounts };
}
