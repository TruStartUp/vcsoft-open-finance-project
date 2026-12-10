import { createHash, randomInt, randomUUID } from "node:crypto";
import { SignJWT, calculateJwkThumbprint, exportJWK, generateKeyPair, type CryptoKey, type JWK } from "jose";
import { nitCheckDigit } from "../../src/registry/schemas.js";
import type { TestServer } from "./server.js";

export const REDIRECT_URI = "https://tpp.example/callback";

export function randomNit(): string {
  const base = `9${String(randomInt(0, 100_000_000)).padStart(8, "0")}`;
  return `${base}-${nitCheckDigit(base)}`;
}

export class TestThirdParty {
  clientId = "";
  thirdPartyId = "";

  private constructor(
    readonly signingKey: CryptoKey,
    readonly publicJwk: JWK,
    readonly dpopKey: CryptoKey,
    readonly dpopPublicJwk: JWK,
    readonly dpopThumbprint: string,
  ) {}

  static async create(): Promise<TestThirdParty> {
    const signing = await generateKeyPair("ES256", { extractable: true });
    const dpop = await generateKeyPair("ES256", { extractable: true });
    const publicJwk = { ...(await exportJWK(signing.publicKey)), kid: randomUUID(), alg: "ES256", use: "sig" };
    const dpopPublicJwk = await exportJWK(dpop.publicKey);
    return new TestThirdParty(signing.privateKey, publicJwk, dpop.privateKey, dpopPublicJwk, await calculateJwkThumbprint(dpopPublicJwk));
  }

  registration(overrides: Record<string, unknown> = {}, application: Record<string, unknown> = {}) {
    return {
      legal_name: "Fintech de Pruebas S.A.S.",
      tax_id: randomNit(),
      contact_email: "integraciones@tpp.example",
      application: {
        client_name: "Comparador de Créditos",
        redirect_uris: [REDIRECT_URI],
        grant_types: ["authorization_code", "refresh_token", "client_credentials"],
        jwks: { keys: [this.publicJwk] },
        ...application,
      },
      ...overrides,
    };
  }

  async register(server: TestServer, application: Record<string, unknown> = {}): Promise<Record<string, any>> {
    const response = await fetch(`${server.baseUrl}/registry/third-parties`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify(this.registration({}, application)),
    });
    const body = (await response.json()) as Record<string, any>;
    if (response.status !== 201) throw new Error(`registration failed: ${JSON.stringify(body)}`);
    this.thirdPartyId = body.id;
    this.clientId = body.applications[0].client_id;
    return body;
  }

  async transition(server: TestServer, action: "enable" | "suspend" | "revoke", reason = "Decision recorded in the test suite") {
    const response = await server.admin(`/third-parties/${this.thirdPartyId}/${action}`, { body: { reason } });
    if (response.status !== 200) throw new Error(`${action} failed: ${await response.text()}`);
    return (await response.json()) as Record<string, any>;
  }

  clientAssertion(audience: string, overrides: { kid?: string; key?: CryptoKey } = {}): Promise<string> {
    return new SignJWT({})
      .setProtectedHeader({ alg: "ES256", kid: overrides.kid ?? String(this.publicJwk.kid) })
      .setIssuer(this.clientId)
      .setSubject(this.clientId)
      .setAudience(audience)
      .setIssuedAt()
      .setNotBefore("0s")
      .setExpirationTime("60s")
      .setJti(randomUUID())
      .sign(overrides.key ?? this.signingKey);
  }

  dpopProof(method: string, url: string, accessToken?: string, overrides: Record<string, unknown> = {}): Promise<string> {
    const ath = accessToken ? createHash("sha256").update(accessToken).digest("base64url") : undefined;
    return new SignJWT({ htm: method, htu: url, ...(ath ? { ath } : {}), ...overrides })
      .setProtectedHeader({ alg: "ES256", typ: "dpop+jwt", jwk: this.dpopPublicJwk })
      .setIssuedAt(typeof overrides.iat === "number" ? overrides.iat : undefined)
      .setJti(randomUUID())
      .sign(this.dpopKey);
  }

  async clientAuth(server: TestServer, audience = server.config.issuer): Promise<Record<string, string>> {
    return {
      client_id: this.clientId,
      client_assertion_type: "urn:ietf:params:oauth:client-assertion-type:jwt-bearer",
      client_assertion: await this.clientAssertion(audience),
    };
  }
}

export async function callApi(
  server: TestServer,
  client: TestThirdParty,
  method: string,
  path: string,
  accessToken: string,
  options: { proof?: string; scheme?: string; body?: unknown } = {},
) {
  const url = `${server.baseUrl}${path}`;
  const response = await fetch(url, {
    method,
    headers: {
      authorization: `${options.scheme ?? "DPoP"} ${accessToken}`,
      dpop: options.proof ?? (await client.dpopProof(method, url.split("?")[0]!, accessToken)),
      ...(options.body === undefined ? {} : { "content-type": "application/json" }),
    },
    ...(options.body === undefined ? {} : { body: JSON.stringify(options.body) }),
  });
  const text = await response.text();
  return { status: response.status, headers: response.headers, body: (text ? JSON.parse(text) : {}) as Record<string, any> };
}

export async function postForm(url: string, params: Record<string, string>, headers: Record<string, string> = {}) {
  const response = await fetch(url, {
    method: "POST",
    headers: { "content-type": "application/x-www-form-urlencoded", ...headers },
    body: new URLSearchParams(params),
    redirect: "manual",
  });
  const text = await response.text();
  let body: Record<string, any> = {};
  try {
    body = JSON.parse(text);
  } catch {
    body = { text };
  }
  return { status: response.status, headers: response.headers, body };
}
