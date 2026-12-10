import { SignJWT, importJWK, type CryptoKey, type JWK } from "jose";
import type { PrivateJwk } from "../config.js";

const PRIVATE_MEMBERS = new Set(["d", "p", "q", "dp", "dq", "qi", "oth", "k"]);
export const SECURITY_EVENT_TOKEN_TYPE = "secevent+jwt";

export function publicJwk(key: PrivateJwk): JWK {
  return { ...Object.fromEntries(Object.entries(key).filter(([member]) => !PRIVATE_MEMBERS.has(member))), use: "sig" } as JWK;
}

export class NotificationSigner {
  readonly #signingKey: PrivateJwk;
  readonly #publicKeys: JWK[];
  #key: Promise<CryptoKey | Uint8Array> | undefined;

  constructor(
    jwks: { keys: PrivateJwk[] },
    private readonly issuer: string,
  ) {
    this.#signingKey = jwks.keys[0]!;
    this.#publicKeys = jwks.keys.map(publicJwk);
  }

  get publicJwks(): { keys: JWK[] } {
    return { keys: this.#publicKeys.map((key) => ({ ...key })) };
  }

  async sign(claims: Record<string, unknown>, options: { audience: string; jti: string }): Promise<string> {
    this.#key ??= importJWK(this.#signingKey as JWK, this.#signingKey.alg);
    return new SignJWT(claims)
      .setProtectedHeader({ alg: this.#signingKey.alg, kid: this.#signingKey.kid, typ: SECURITY_EVENT_TOKEN_TYPE })
      .setIssuer(this.issuer)
      .setAudience(options.audience)
      .setIssuedAt()
      .setJti(options.jti)
      .sign(await this.#key);
  }
}
