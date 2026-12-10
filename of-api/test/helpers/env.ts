import { createHash, randomBytes } from "node:crypto";
import { exportJWK, generateKeyPair } from "jose";

const { privateKey } = await generateKeyPair("ES256", { extractable: true });
const notificationKey = await generateKeyPair("ES256", { extractable: true });
const checkpointKey = await generateKeyPair("ES256", { extractable: true });

export const serverJwk = { ...(await exportJWK(privateKey)), kid: "test-signing-key", alg: "ES256", use: "sig" };
export const notificationJwk = { ...(await exportJWK(notificationKey.privateKey)), kid: "test-notification-key", alg: "ES256", use: "sig" };
export const checkpointJwk = { ...(await exportJWK(checkpointKey.privateKey)), kid: "test-checkpoint-key", alg: "ES256", use: "sig" };
export const ADMIN_TOKEN = randomBytes(32).toString("base64url");
export const ADMIN_TOKEN_SHA256 = createHash("sha256").update(ADMIN_TOKEN).digest("hex");
export const ACCESS_LOG_HMAC_KEY = Buffer.from("access-log-key-shared-by-every-test-file!").toString("base64url");
export const ACCESS_LOG_KEYRING = { active: { id: "k1", key: Buffer.from(ACCESS_LOG_HMAC_KEY, "base64url") }, previous: [] };

export function validEnv(overrides: Record<string, string | undefined> = {}): NodeJS.ProcessEnv {
  return {
    NODE_ENV: "test",
    LOG_LEVEL: "silent",
    API_PORT: "3070",
    HOST: "127.0.0.1",
    PUBLIC_BASE_URL: "http://127.0.0.1:3070",
    DATABASE_URL: process.env.DATABASE_URL,
    OIDC_JWKS: JSON.stringify({ keys: [serverJwk] }),
    OIDC_COOKIE_KEYS: `${randomBytes(32).toString("base64url")},${randomBytes(32).toString("base64url")}`,
    ADMIN_TOKEN_SHA256,
    ACCESS_LOG_HMAC_KEY,
    NOTIFICATION_JWKS: JSON.stringify({ keys: [notificationJwk] }),
    ACCESS_LOG_CHECKPOINT_JWKS: JSON.stringify({ keys: [checkpointJwk] }),
    CUSTOMER_DATA_SOURCE: "simulated",
    SIMULATED_SOURCE_SEED: "test-seed",
    SIMULATED_SOURCE_CUSTOMERS: "25",
    SIMULATED_SOURCE_REFERENCE_DATE: "2026-11-01",
    RATE_LIMIT_REGISTRATION_MAX: "100000",
    RATE_LIMIT_CONSUMER_LOGIN_MAX: "100000",
    ...overrides,
  };
}
