import { createHash, randomBytes, randomInt, randomUUID } from "node:crypto";
import { SignJWT, calculateJwkThumbprint, exportJWK, generateKeyPair, importJWK, type CryptoKey, type JWK } from "jose";

export interface KeyMaterial {
  signing: JWK;
  dpop: JWK;
}

export interface Discovery {
  issuer: string;
  pushed_authorization_request_endpoint: string;
  authorization_endpoint: string;
  token_endpoint: string;
  introspection_endpoint: string;
  [key: string]: unknown;
}

export interface JsonResponse {
  status: number;
  headers: Headers;
  body: Record<string, any>;
}

const PRIVATE_MEMBERS = new Set(["d", "p", "q", "dp", "dq", "qi", "oth", "k"]);

export function publicPart(jwk: JWK): JWK {
  return Object.fromEntries(Object.entries(jwk).filter(([member]) => !PRIVATE_MEMBERS.has(member))) as JWK;
}

const NIT_WEIGHTS = [3, 7, 13, 17, 19, 23, 29, 37, 41, 43, 47, 53, 59, 67, 71];

export function randomNit(): string {
  const base = `9${String(randomInt(0, 100_000_000)).padStart(8, "0")}`;
  const sum = [...base].reverse().reduce((total, digit, index) => total + Number(digit) * NIT_WEIGHTS[index]!, 0);
  const remainder = sum % 11;
  return `${base}-${remainder > 1 ? 11 - remainder : remainder}`;
}

/** Client authentication with PS256, DPoP proofs with a separate ES256 key, as the third party would generate them. */
export async function generateKeyMaterial(): Promise<KeyMaterial> {
  const signing = await generateKeyPair("PS256", { extractable: true, modulusLength: 2048 });
  const dpop = await generateKeyPair("ES256", { extractable: true });
  return {
    signing: { ...(await exportJWK(signing.privateKey)), kid: randomUUID(), alg: "PS256", use: "sig" },
    dpop: { ...(await exportJWK(dpop.privateKey)), alg: "ES256" },
  };
}

export function pkce() {
  const verifier = randomBytes(32).toString("base64url");
  return { verifier, challenge: createHash("sha256").update(verifier).digest("base64url") };
}

async function parse(response: Response): Promise<JsonResponse> {
  const text = await response.text();
  let body: Record<string, any> = {};
  try {
    body = text ? JSON.parse(text) : {};
  } catch {
    body = { text };
  }
  return { status: response.status, headers: response.headers, body };
}

export class ThirdPartyClient {
  #signingKey?: CryptoKey | Uint8Array;
  #dpopKey?: CryptoKey | Uint8Array;

  constructor(
    readonly apiUrl: string,
    readonly discovery: Discovery,
    readonly clientId: string,
    private readonly keys: KeyMaterial,
  ) {}

  static async discover(apiUrl: string): Promise<Discovery> {
    const response = await fetch(`${apiUrl}/oauth/.well-known/openid-configuration`);
    if (!response.ok) throw new Error(`discovery failed with ${response.status}`);
    return (await response.json()) as Discovery;
  }

  get dpopPublicJwk(): JWK {
    const { kty, crv, x, y } = this.keys.dpop;
    return { kty, crv, x, y } as JWK;
  }

  dpopThumbprint(): Promise<string> {
    return calculateJwkThumbprint(this.dpopPublicJwk);
  }

  async clientAssertion(): Promise<string> {
    this.#signingKey ??= await importJWK(this.keys.signing, "PS256");
    return new SignJWT({})
      .setProtectedHeader({ alg: "PS256", kid: String(this.keys.signing.kid) })
      .setIssuer(this.clientId)
      .setSubject(this.clientId)
      .setAudience(this.discovery.issuer)
      .setIssuedAt()
      .setNotBefore("0s")
      .setExpirationTime("60s")
      .setJti(randomUUID())
      .sign(this.#signingKey);
  }

  async dpopProof(method: string, url: string, accessToken?: string): Promise<string> {
    this.#dpopKey ??= await importJWK(this.keys.dpop, "ES256");
    const htu = new URL(url);
    htu.search = "";
    const ath = accessToken ? createHash("sha256").update(accessToken).digest("base64url") : undefined;
    return new SignJWT({ htm: method, htu: htu.href, ...(ath ? { ath } : {}) })
      .setProtectedHeader({ alg: "ES256", typ: "dpop+jwt", jwk: this.dpopPublicJwk })
      .setIssuedAt()
      .setJti(randomUUID())
      .sign(this.#dpopKey);
  }

  async clientAuth(): Promise<Record<string, string>> {
    return {
      client_id: this.clientId,
      client_assertion_type: "urn:ietf:params:oauth:client-assertion-type:jwt-bearer",
      client_assertion: await this.clientAssertion(),
    };
  }

  async postForm(url: string, params: Record<string, string>, options: { dpop?: boolean } = {}): Promise<JsonResponse> {
    const headers: Record<string, string> = { "content-type": "application/x-www-form-urlencoded" };
    if (options.dpop !== false) headers.dpop = await this.dpopProof("POST", url);
    const body = new URLSearchParams({ ...(await this.clientAuth()), ...params });
    return parse(await fetch(url, { method: "POST", headers, body, redirect: "manual" }));
  }

  pushAuthorizationRequest(params: Record<string, string>): Promise<JsonResponse> {
    return this.postForm(this.discovery.pushed_authorization_request_endpoint, { response_type: "code", ...params });
  }

  authorizationUrl(requestUri: string): string {
    return `${this.discovery.authorization_endpoint}?${new URLSearchParams({ client_id: this.clientId, request_uri: requestUri })}`;
  }

  exchangeCode(code: string, verifier: string, redirectUri: string): Promise<JsonResponse> {
    return this.postForm(this.discovery.token_endpoint, { grant_type: "authorization_code", code, redirect_uri: redirectUri, code_verifier: verifier });
  }

  refresh(refreshToken: string): Promise<JsonResponse> {
    return this.postForm(this.discovery.token_endpoint, { grant_type: "refresh_token", refresh_token: refreshToken });
  }

  clientCredentials(scope: string): Promise<JsonResponse> {
    return this.postForm(this.discovery.token_endpoint, { grant_type: "client_credentials", scope });
  }

  introspect(token: string): Promise<JsonResponse> {
    return this.postForm(this.discovery.introspection_endpoint, { token }, { dpop: false });
  }

  async api(method: string, path: string, accessToken: string, options: { body?: unknown; proof?: string } = {}): Promise<JsonResponse & { proof: string }> {
    const url = `${this.apiUrl}${path}`;
    const proof = options.proof ?? (await this.dpopProof(method, url, accessToken));
    const headers: Record<string, string> = { authorization: `DPoP ${accessToken}`, dpop: proof };
    if (options.body !== undefined) headers["content-type"] = "application/json";
    const response = await fetch(url, { method, headers, ...(options.body === undefined ? {} : { body: JSON.stringify(options.body) }) });
    return { ...(await parse(response)), proof };
  }
}
