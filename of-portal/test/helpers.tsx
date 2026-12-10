import { render } from "@testing-library/react";
import { vi } from "vitest";
import { App } from "../src/App";

export const API = "http://api.test";

export interface RecordedCall {
  method: string;
  path: string;
  query: URLSearchParams;
  headers: Headers;
  body: unknown;
}

type Reply = { status?: number; body?: unknown; headers?: Record<string, string> };
type Handler = (call: RecordedCall) => Reply | Promise<Reply>;

export function mockApi(routes: Record<string, Handler | Reply>) {
  const calls: RecordedCall[] = [];
  const fetchMock = vi.fn(async (input: RequestInfo | URL, init: RequestInit = {}) => {
    const url = new URL(String(input));
    const method = (init.method ?? "GET").toUpperCase();
    const call: RecordedCall = {
      method,
      path: url.pathname,
      query: url.searchParams,
      headers: new Headers(init.headers),
      body: typeof init.body === "string" ? JSON.parse(init.body) : undefined,
    };
    calls.push(call);
    const route = routes[`${method} ${url.pathname}`];
    const reply: Reply = route === undefined ? { status: 404, body: { error: "route_not_found", error_description: "No route" } } : typeof route === "function" ? await route(call) : route;
    return new Response(reply.body === undefined ? null : JSON.stringify(reply.body), {
      status: reply.status ?? 200,
      headers: { "content-type": "application/json", ...reply.headers },
    });
  });
  vi.stubGlobal("fetch", fetchMock);
  return { calls, fetchMock };
}

export function renderApp(path: string) {
  window.history.replaceState(null, "", path);
  return render(<App config={{ apiBaseUrl: API }} />);
}

export const ADMIN_TOKEN = "admin-token-for-tests-0123456789";

export function thirdParty(overrides: Record<string, unknown> = {}) {
  return {
    id: "0196f000-0000-7000-8000-000000000001",
    legal_name: "Fintech Pendiente S.A.S.",
    tax_id: "900123456-8",
    contact_email: "contacto@fintech.example",
    status: "pending",
    status_reason: null,
    status_changed_at: "2026-11-17T10:00:00.000Z",
    created_at: "2026-11-17T10:00:00.000Z",
    applications: [
      {
        client_id: "client-abc",
        client_name: "Comparador",
        status: "active",
        grant_types: ["authorization_code", "refresh_token", "client_credentials"],
        redirect_uris: ["https://fintech.example/callback"],
        scope: "openid offline_access customer_data consents applications",
        token_endpoint_auth_method: "private_key_jwt",
        jwks_uri: null,
        jwks: { keys: [{ kty: "EC" }] },
        notification_uri: "https://fintech.example/events",
        created_at: "2026-11-17T10:00:00.000Z",
      },
    ],
    status_history: [{ from: null, to: "pending", reason: null, actor: "third_party:registration", occurred_at: "2026-11-17T10:00:00.000Z" }],
    ...overrides,
  };
}
