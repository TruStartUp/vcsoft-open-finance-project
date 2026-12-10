import { generateKeyPairSync } from "node:crypto";
import { describe, expect, it } from "vitest";
import { ConfigError, loadConfig } from "../src/config.js";
import { ACCESS_LOG_HMAC_KEY, notificationJwk, serverJwk, validEnv } from "./helpers/env.js";

function issuesFor(env: NodeJS.ProcessEnv): string[] {
  try {
    loadConfig(env);
  } catch (error) {
    expect(error).toBeInstanceOf(ConfigError);
    expect((error as ConfigError).code).toBe("config_invalid");
    return (error as ConfigError).issues;
  }
  throw new Error("expected the configuration to be rejected");
}

describe("configuration", () => {
  it("derives the issuer, the API audience and the defaults from a valid environment", () => {
    const config = loadConfig(validEnv({ PUBLIC_BASE_URL: "https://api.example.co/" }));
    expect(config.issuer).toBe("https://api.example.co/oauth");
    expect(config.apiAudience).toBe("https://api.example.co/open-finance");
    expect(config.apiPort).toBe(3070);
    expect(config.oidc.signingAlg).toBe("ES256");
    expect(config.ttl).toEqual({ accessToken: 300, authorizationCode: 60, refreshToken: 86_400, interaction: 600, consumerSession: 900 });
    expect(config.consentTermsVersion).toBe("2026-11");
    expect(config.accessLog.keys.active.id).toBe("k1");
    expect(config.accessLog.keys.active.key).toHaveLength(41);
    expect(config.accessLog.keys.previous).toEqual([]);
    expect(config.accessLog.checkpointJwks.keys).toHaveLength(1);
    expect(config.dataSource).toEqual({ kind: "simulated", seed: "test-seed", customers: 25, referenceDate: "2026-11-01", latencyMs: 0, timeoutMs: 0 });
  });

  it("lists every missing required variable in a single error", () => {
    const issues = issuesFor({});
    expect(issues).toEqual(
      expect.arrayContaining([
        "API_PORT: is required",
        "PUBLIC_BASE_URL: is required",
        "DATABASE_URL: is required",
        "OIDC_JWKS: is required",
        "OIDC_COOKIE_KEYS: is required",
        "ADMIN_TOKEN_SHA256: is required",
        "ACCESS_LOG_HMAC_KEY: is required",
        "CUSTOMER_DATA_SOURCE: is required and must be one of: simulated",
        "NOTIFICATION_JWKS: is required",
        "ACCESS_LOG_CHECKPOINT_JWKS: is required",
      ]),
    );
    expect(issues).toHaveLength(10);
  });

  it("rejects a short access log key and a malformed terms version", () => {
    expect(issuesFor(validEnv({ ACCESS_LOG_HMAC_KEY: "c2hvcnQ", CONSENT_TERMS_VERSION: "v 1" }))).toEqual([
      "ACCESS_LOG_HMAC_KEY: must be at least 32 random bytes encoded as base64url (43 or more characters)",
      "CONSENT_TERMS_VERSION: must be 1 to 32 letters, digits, '.', '_' or '-'",
    ]);
  });

  it("treats empty values as missing", () => {
    expect(issuesFor(validEnv({ DATABASE_URL: "  " }))).toEqual(["DATABASE_URL: is required"]);
  });

  it.each(["abc", "0", "70000", "30.5"])("rejects API_PORT=%s", (value) => {
    expect(issuesFor(validEnv({ API_PORT: value }))).toEqual(["API_PORT: must be an integer between 1 and 65535"]);
  });

  it("rejects URLs with the wrong scheme", () => {
    expect(issuesFor(validEnv({ DATABASE_URL: "mysql://localhost:5462/db", PUBLIC_BASE_URL: "ftp://host" }))).toEqual([
      "PUBLIC_BASE_URL: must be an absolute http(s) URL",
      "DATABASE_URL: must be a postgresql:// connection URL",
    ]);
  });

  it("requires https for the public URL in production", () => {
    expect(issuesFor(validEnv({ NODE_ENV: "production", PUBLIC_BASE_URL: "http://api.example.co" }))).toEqual([
      "PUBLIC_BASE_URL: must use https when NODE_ENV=production",
    ]);
  });

  it("rejects a signing key set that is not JSON", () => {
    expect(issuesFor(validEnv({ OIDC_JWKS: "{not json" }))).toEqual(["OIDC_JWKS: must be a JSON Web Key Set (invalid JSON)"]);
  });

  it("rejects public signing keys, missing kid or alg and mismatched key types", () => {
    const { d: _d, ...publicOnly } = serverJwk;
    const rsa = generateKeyPairSync("rsa", { modulusLength: 2048 }).privateKey.export({ format: "jwk" });
    const issues = issuesFor(
      validEnv({
        OIDC_JWKS: JSON.stringify({
          keys: [publicOnly, { ...serverJwk, kid: undefined }, { ...serverJwk, kid: "no-alg", alg: undefined }, { ...rsa, kid: "rsa", alg: "ES256" }],
        }),
      }),
    );
    expect(issues).toEqual([
      "OIDC_JWKS: key 0 must be a private key (missing \"d\")",
      "OIDC_JWKS: key 1 must have a \"kid\"",
      "OIDC_JWKS: key 2 must declare \"alg\" as ES256 or PS256",
      "OIDC_JWKS: key 3 must be an EC P-256 key for ES256",
    ]);
  });

  it("rejects short cookie keys and a malformed admin token digest", () => {
    expect(issuesFor(validEnv({ OIDC_COOKIE_KEYS: `${"a".repeat(32)},short`, ADMIN_TOKEN_SHA256: "not-a-digest" }))).toEqual([
      "OIDC_COOKIE_KEYS: every comma-separated key must be at least 32 characters",
      "ADMIN_TOKEN_SHA256: must be the hex SHA-256 digest (64 hex characters) of the admin token",
    ]);
  });

  it("rejects an unknown data source and out-of-range token lifetimes", () => {
    expect(issuesFor(validEnv({ CUSTOMER_DATA_SOURCE: "core", ACCESS_TOKEN_TTL_SECONDS: "3600" }))).toEqual([
      "ACCESS_TOKEN_TTL_SECONDS: must be an integer number of seconds between 1 and 600",
      "CUSTOMER_DATA_SOURCE: is required and must be one of: simulated",
    ]);
  });

  it("rejects an invalid simulated source reference date", () => {
    expect(issuesFor(validEnv({ SIMULATED_SOURCE_REFERENCE_DATE: "2026-13-01" }))).toEqual([
      "SIMULATED_SOURCE_REFERENCE_DATE: must be a calendar date (YYYY-MM-DD)",
    ]);
  });

  it("bounds the simulated source latency and timeout", () => {
    expect(issuesFor(validEnv({ SIMULATED_SOURCE_LATENCY_MS: "60001", SIMULATED_SOURCE_TIMEOUT_MS: "-1" }))).toEqual([
      "SIMULATED_SOURCE_LATENCY_MS: must be an integer between 0 and 60000",
      "SIMULATED_SOURCE_TIMEOUT_MS: must be an integer between 0 and 60000",
    ]);
  });

  it("reads the access log keyring: the active key with its id and the previous ones for verification only", () => {
    const older = Buffer.alloc(32, 1).toString("base64url");
    const old = Buffer.alloc(32, 2).toString("base64url");
    const config = loadConfig(
      validEnv({ ACCESS_LOG_HMAC_KEY_ID: "2026-12", ACCESS_LOG_HMAC_PREVIOUS_KEYS: ` k2:${old} , k1:${older} ` }),
    );
    expect(config.accessLog.keys.active).toEqual({ id: "2026-12", key: Buffer.from(ACCESS_LOG_HMAC_KEY, "base64url") });
    expect(config.accessLog.keys.previous).toEqual([
      { id: "k2", key: Buffer.alloc(32, 2) },
      { id: "k1", key: Buffer.alloc(32, 1) },
    ]);
  });

  it("rejects malformed, repeated or reused access log keys", () => {
    const old = Buffer.alloc(32, 2).toString("base64url");
    expect(issuesFor(validEnv({ ACCESS_LOG_HMAC_KEY_ID: "k 2" }))).toEqual(["ACCESS_LOG_HMAC_KEY_ID: must be 1 to 32 letters, digits, '.', '_' or '-'"]);
    expect(issuesFor(validEnv({ ACCESS_LOG_HMAC_PREVIOUS_KEYS: old }))).toEqual([
      "ACCESS_LOG_HMAC_PREVIOUS_KEYS: entry 0 must be <id>:<key>, and the id must be 1 to 32 letters, digits, '.', '_' or '-'",
    ]);
    expect(issuesFor(validEnv({ ACCESS_LOG_HMAC_PREVIOUS_KEYS: "k0:c2hvcnQ" }))).toEqual([
      'ACCESS_LOG_HMAC_PREVIOUS_KEYS: key "k0" must be at least 32 random bytes encoded as base64url (43 or more characters)',
    ]);
    expect(issuesFor(validEnv({ ACCESS_LOG_HMAC_PREVIOUS_KEYS: `k1:${old}` }))).toEqual([
      'ACCESS_LOG_HMAC_PREVIOUS_KEYS: repeats the key id "k1"; every access log key needs its own id',
    ]);
    expect(issuesFor(validEnv({ ACCESS_LOG_HMAC_PREVIOUS_KEYS: `k0:${ACCESS_LOG_HMAC_KEY}` }))).toEqual([
      "ACCESS_LOG_HMAC_PREVIOUS_KEYS: repeats a key; a rotation needs a new ACCESS_LOG_HMAC_KEY",
    ]);
  });

  it("requires checkpoint keys of their own", () => {
    expect(issuesFor(validEnv({ ACCESS_LOG_CHECKPOINT_JWKS: JSON.stringify({ keys: [notificationJwk] }) }))).toEqual([
      "ACCESS_LOG_CHECKPOINT_JWKS: must not reuse a key from OIDC_JWKS or NOTIFICATION_JWKS",
    ]);
    expect(issuesFor(validEnv({ ACCESS_LOG_CHECKPOINT_JWKS: JSON.stringify({ keys: [{ ...serverJwk, kid: "copy" }] }) }))).toEqual([
      "ACCESS_LOG_CHECKPOINT_JWKS: must not reuse a key from OIDC_JWKS or NOTIFICATION_JWKS",
    ]);
  });
});
