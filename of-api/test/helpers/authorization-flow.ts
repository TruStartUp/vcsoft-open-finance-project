import { createHash, randomBytes } from "node:crypto";
import { expect } from "vitest";
import type { Customer } from "../../src/data-source/index.js";
import { CookieJar } from "./cookie-jar.js";
import type { TestServer } from "./server.js";
import { REDIRECT_URI, TestThirdParty, postForm } from "./third-party.js";

export const DAY_MS = 86_400_000;

export function consentDetail(overrides: Record<string, unknown> = {}) {
  return {
    type: "customer_data_access",
    actions: ["read"],
    datatypes: ["customer_profile", "consumer_loans"],
    purpose: "credit_portability_assessment",
    purpose_description: "Estudiar el traslado de tu crédito de consumo",
    expires_at: new Date(Date.now() + 90 * DAY_MS).toISOString(),
    ...overrides,
  };
}

export function pkce() {
  const verifier = randomBytes(32).toString("base64url");
  return { verifier, challenge: createHash("sha256").update(verifier).digest("base64url") };
}

export function location(response: Response): string {
  expect([302, 303]).toContain(response.status);
  return response.headers.get("location")!;
}

export function csrfToken(html: string): string {
  const match = /name="csrf_token" value="([^"]+)"/.exec(html);
  if (!match) throw new Error("the page has no anti-forgery token");
  return match[1]!;
}

export class Browser {
  readonly jar = new CookieJar();

  constructor(private readonly baseUrl: string) {}

  async get(url: string, headers: Record<string, string> = {}): Promise<Response> {
    const response = await fetch(new URL(url, this.baseUrl), { headers: { cookie: this.jar.header(), ...headers }, redirect: "manual" });
    this.jar.store(response);
    return response;
  }

  async post(url: string, form: Record<string, string> = {}, headers: Record<string, string> = {}): Promise<Response> {
    const response = await fetch(new URL(url, this.baseUrl), {
      method: "POST",
      headers: { cookie: this.jar.header(), "content-type": "application/x-www-form-urlencoded", ...headers },
      body: new URLSearchParams(form),
      redirect: "manual",
    });
    this.jar.store(response);
    return response;
  }

  async submit(pageUrl: string, action: string, form: Record<string, string> = {}, headers: Record<string, string> = {}): Promise<Response> {
    const page = await this.get(pageUrl);
    return this.post(action, { ...form, csrf_token: csrfToken(await page.text()) }, headers);
  }
}

export function createFlow(server: TestServer, tpp: TestThirdParty, customer: Customer) {
  const tokenEndpoint = `${server.config.issuer}/token`;

  const flow = {
    async pushAuthorizationRequest(client: TestThirdParty, params: Record<string, string>, dpopKeyOwner: TestThirdParty = client) {
      const endpoint = `${server.config.issuer}/request`;
      return postForm(
        endpoint,
        {
          response_type: "code",
          redirect_uri: REDIRECT_URI,
          scope: "openid customer_data",
          state: randomBytes(8).toString("hex"),
          ...(await client.clientAuth(server)),
          ...params,
        },
        { DPoP: await dpopKeyOwner.dpopProof("POST", endpoint) },
      );
    },

    async startAuthorization(detail: Record<string, unknown> = consentDetail(), browser = new Browser(server.baseUrl), params: Record<string, string> = {}) {
      const { verifier, challenge } = pkce();
      const par = await flow.pushAuthorizationRequest(tpp, {
        code_challenge: challenge,
        code_challenge_method: "S256",
        authorization_details: JSON.stringify([detail]),
        ...params,
      });
      expect(par.status).toBe(201);
      const authorize = await browser.get(
        `${server.config.issuer}/auth?${new URLSearchParams({ client_id: tpp.clientId, request_uri: par.body.request_uri })}`,
      );
      const interaction = location(authorize);
      expect(interaction).toMatch(/^\/interaction\/[\w-]+$/);
      return { browser, interaction, verifier };
    },

    async login(browser: Browser, interaction: string, who: Customer = customer): Promise<string> {
      const response = await browser.submit(interaction, `${interaction}/login`, {
        document_type: who.documentType,
        document_number: who.documentNumber,
      });
      const consent = location(await browser.get(location(response)));
      expect(consent).toMatch(/^\/interaction\/[\w-]+$/);
      return consent;
    },

    async approve(browser: Browser, interaction: string, headers: Record<string, string> = {}): Promise<URL> {
      const resume = location(await browser.submit(interaction, `${interaction}/confirm`, {}, headers));
      return new URL(location(await browser.get(resume)));
    },

    async reject(browser: Browser, interaction: string): Promise<URL> {
      const resume = location(await browser.submit(interaction, `${interaction}/abort`));
      return new URL(location(await browser.get(resume)));
    },

    async exchangeCode(code: string, verifier: string, client: TestThirdParty = tpp) {
      return postForm(
        tokenEndpoint,
        { grant_type: "authorization_code", code, redirect_uri: REDIRECT_URI, code_verifier: verifier, ...(await tpp.clientAuth(server)) },
        { DPoP: await client.dpopProof("POST", tokenEndpoint) },
      );
    },

    async refresh(refreshToken: string) {
      return postForm(
        tokenEndpoint,
        { grant_type: "refresh_token", refresh_token: refreshToken, ...(await tpp.clientAuth(server)) },
        { DPoP: await tpp.dpopProof("POST", tokenEndpoint) },
      );
    },

    async clientCredentials(scope = "consents") {
      return postForm(
        tokenEndpoint,
        { grant_type: "client_credentials", scope, ...(await tpp.clientAuth(server)) },
        { DPoP: await tpp.dpopProof("POST", tokenEndpoint) },
      );
    },

    async introspect(token: string) {
      return postForm(`${server.config.issuer}/token/introspection`, { token, ...(await tpp.clientAuth(server)) });
    },

    async grantConsent(detail: Record<string, unknown> = consentDetail(), params: Record<string, string> = {}) {
      const { browser, interaction, verifier } = await flow.startAuthorization(detail, new Browser(server.baseUrl), params);
      const callback = await flow.approve(browser, await flow.login(browser, interaction));
      const token = await flow.exchangeCode(callback.searchParams.get("code")!, verifier);
      expect(token.status).toBe(200);
      const consentId = String(token.body.authorization_details[0].consent_id);
      return { token: token.body, consentId, browser };
    },
  };
  return flow;
}

export async function panelLogin(server: TestServer, who: Customer): Promise<Browser> {
  const browser = new Browser(server.baseUrl);
  const response = await browser.submit("/consumer/login", "/consumer/login", { document_type: who.documentType, document_number: who.documentNumber });
  expect(location(response)).toBe("/consumer/authorizations");
  return browser;
}
