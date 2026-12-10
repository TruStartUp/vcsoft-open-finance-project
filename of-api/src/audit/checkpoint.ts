import { SignJWT, createLocalJWKSet, importJWK, jwtVerify, type CryptoKey, type JWK } from "jose";
import type { PrivateJwk } from "../config.js";
import { AppError } from "../errors.js";
import { publicJwk } from "../notifications/signer.js";
import type { AccessLog, ChainAnchor } from "./access-log.js";

export const CHECKPOINT_TYPE = "access-log-checkpoint+jwt";

const SEQUENCE = /^\d{1,18}$/;
const HASH = /^[0-9a-f]{64}$/;

export interface IssuedCheckpoint {
  checkpoint: string;
  sequence: string;
  hash: string;
  issuedAt: Date;
  kid: string;
}

export class AccessLogCheckpoints {
  readonly #signingKey: PrivateJwk;
  readonly #publicKeys: JWK[];
  readonly #verificationKeys: ReturnType<typeof createLocalJWKSet>;
  #key: Promise<CryptoKey | Uint8Array> | undefined;

  constructor(
    private readonly accessLog: AccessLog,
    jwks: { keys: PrivateJwk[] },
    private readonly issuer: string,
  ) {
    this.#signingKey = jwks.keys[0]!;
    this.#publicKeys = jwks.keys.map(publicJwk);
    this.#verificationKeys = createLocalJWKSet({ keys: this.#publicKeys });
  }

  get publicJwks(): { keys: JWK[] } {
    return { keys: this.#publicKeys.map((key) => ({ ...key })) };
  }

  async issue(): Promise<IssuedCheckpoint> {
    const verification = await this.accessLog.verify();
    if (!verification.intact) {
      throw new AppError("access_log_checkpoint_unavailable", "The access log chain is not intact, so no checkpoint is issued", {
        broken_at: verification.brokenAt,
        problem: verification.problem,
      });
    }
    if (!verification.head) {
      throw new AppError("access_log_checkpoint_unavailable", "The access log is empty, so there is nothing to anchor", { problem: "empty" });
    }
    const issuedAt = new Date(Math.floor(Date.now() / 1000) * 1000);
    this.#key ??= importJWK(this.#signingKey as JWK, this.#signingKey.alg);
    const checkpoint = await new SignJWT({ sequence: verification.head.sequence, hash: verification.head.hash })
      .setProtectedHeader({ alg: this.#signingKey.alg, kid: this.#signingKey.kid, typ: CHECKPOINT_TYPE })
      .setIssuer(this.issuer)
      .setIssuedAt(issuedAt)
      .sign(await this.#key);
    return { checkpoint, ...verification.head, issuedAt, kid: this.#signingKey.kid };
  }

  async read(checkpoint: string): Promise<ChainAnchor & { issuedAt: Date }> {
    try {
      const { payload } = await jwtVerify(checkpoint, this.#verificationKeys, {
        issuer: this.issuer,
        typ: CHECKPOINT_TYPE,
        algorithms: ["ES256", "PS256"],
        requiredClaims: ["iat"],
      });
      if (typeof payload.sequence !== "string" || !SEQUENCE.test(payload.sequence) || typeof payload.hash !== "string" || !HASH.test(payload.hash)) {
        throw new Error("checkpoint claims are malformed");
      }
      return { sequence: BigInt(payload.sequence), hash: payload.hash, issuedAt: new Date(payload.iat! * 1000) };
    } catch {
      throw new AppError(
        "access_log_checkpoint_invalid",
        "The checkpoint is malformed, was not signed with a configured checkpoint key, or was issued by another module",
      );
    }
  }
}
