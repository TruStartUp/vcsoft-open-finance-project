import { createPrivateKey } from "node:crypto";
import { z } from "zod";

export type SigningAlg = "ES256" | "PS256";

export interface PrivateJwk {
  kid: string;
  alg: SigningAlg;
  kty: string;
  [member: string]: unknown;
}

export type DataSourceConfig = {
  kind: "simulated";
  seed: string;
  customers: number;
  referenceDate: string;
  latencyMs: number;
  timeoutMs: number;
};

export interface Config {
  nodeEnv: "development" | "test" | "production";
  logLevel: string;
  apiPort: number;
  host: string;
  publicBaseUrl: string;
  issuer: string;
  apiAudience: string;
  trustProxy: boolean;
  databaseUrl: string;
  oidc: {
    jwks: { keys: PrivateJwk[] };
    signingAlg: SigningAlg;
    cookieKeys: string[];
  };
  adminTokenSha256: string;
  accessLog: {
    keys: AccessLogKeyring;
    checkpointJwks: { keys: PrivateJwk[] };
  };
  consentTermsVersion: string;
  ttl: {
    accessToken: number;
    authorizationCode: number;
    refreshToken: number;
    interaction: number;
    consumerSession: number;
  };
  consentMaxValidityDays: number;
  dataSource: DataSourceConfig;
  exchangeProfile: string;
  notifications: {
    jwks: { keys: PrivateJwk[] };
    maxAttempts: number;
    retryBaseSeconds: number;
    retryMaxSeconds: number;
    timeoutSeconds: number;
    pollIntervalSeconds: number;
    allowedHosts: string[];
    allowPrivateTargets: boolean;
  };
  rateLimits: {
    registration: RateLimitRule;
    consumerLogin: RateLimitRule;
  };
  corsAllowedOrigins: string[];
}

export interface AccessLogKey {
  id: string;
  key: Buffer;
}

export interface AccessLogKeyring {
  active: AccessLogKey;
  previous: AccessLogKey[];
}

export const DEFAULT_ACCESS_LOG_KEY_ID = "k1";

export interface RateLimitRule {
  max: number;
  windowSeconds: number;
}

export class ConfigError extends Error {
  readonly code = "config_invalid";

  constructor(readonly issues: string[]) {
    super(`Invalid configuration:\n${issues.map((issue) => `  - ${issue}`).join("\n")}`);
    this.name = "ConfigError";
  }
}

const required = (message = "is required") => z.string({ error: message }).trim().min(1, message);

const integer = (min: number, max: number, message: string) =>
  z
    .string()
    .regex(/^\d+$/, message)
    .transform(Number)
    .pipe(z.number().int(message).min(min, message).max(max, message));

const port = required().pipe(integer(1, 65535, "must be an integer between 1 and 65535"));

const bounded = (fallback: number, min: number, max: number) =>
  z.string().default(String(fallback)).pipe(integer(min, max, `must be an integer between ${min} and ${max}`));

const seconds = (fallback: number, max: number) =>
  z.string().default(String(fallback)).pipe(integer(1, max, `must be an integer number of seconds between 1 and ${max}`));

const booleanFlag = (fallback: boolean) =>
  z
    .enum(["true", "false"], { error: "must be true or false" })
    .default(fallback ? "true" : "false")
    .transform((value) => value === "true");

const httpUrl = required().pipe(
  z.url({ protocol: /^https?$/, error: "must be an absolute http(s) URL" }).transform((value) => value.replace(/\/+$/, "")),
);

const HOST_PATTERN = /^(\*\.)?([a-z0-9]([a-z0-9-]{0,61}[a-z0-9])?\.)+[a-z]{2,63}$/;

const hostList = z
  .string()
  .default("")
  .transform((value, ctx) => {
    const hosts = [...new Set(value.split(",").map((host) => host.trim().toLowerCase()).filter(Boolean))];
    for (const host of hosts) {
      if (!HOST_PATTERN.test(host)) ctx.addIssue({ code: "custom", message: `"${host}" must be a domain name, optionally starting with "*."` });
    }
    return hosts;
  });

const originList = z
  .string()
  .default("")
  .transform((value, ctx) => {
    const origins = [...new Set(value.split(",").map((origin) => origin.trim()).filter(Boolean))];
    for (const origin of origins) {
      const url = URL.parse(origin);
      if (!url || !/^https?:$/.test(url.protocol) || url.origin !== origin) {
        ctx.addIssue({ code: "custom", message: `"${origin}" must be an origin such as https://portal.example (scheme, host and port only)` });
      }
    }
    return origins;
  });

const postgresUrl = required().pipe(
  z.url({ protocol: /^postgres(ql)?$/, error: "must be a postgresql:// connection URL" }),
);

const KEY_ID_PATTERN = /^[A-Za-z0-9._-]{1,32}$/;
const KEY_ID_MESSAGE = "must be 1 to 32 letters, digits, '.', '_' or '-'";
const HMAC_KEY_PATTERN = /^[A-Za-z0-9_-]{43,}$/;
const HMAC_KEY_MESSAGE = "must be at least 32 random bytes encoded as base64url (43 or more characters)";

const previousHmacKeys = z
  .string()
  .default("")
  .transform((value, ctx) => {
    const entries = value.split(",").map((entry) => entry.trim()).filter(Boolean);
    return entries.flatMap((entry, index): AccessLogKey[] => {
      const separator = entry.indexOf(":");
      const id = separator === -1 ? "" : entry.slice(0, separator);
      const key = separator === -1 ? entry : entry.slice(separator + 1);
      if (!KEY_ID_PATTERN.test(id)) {
        ctx.addIssue({ code: "custom", message: `entry ${index} must be <id>:<key>, and the id ${KEY_ID_MESSAGE}` });
        return [];
      }
      if (!HMAC_KEY_PATTERN.test(key)) {
        ctx.addIssue({ code: "custom", message: `key "${id}" ${HMAC_KEY_MESSAGE}` });
        return [];
      }
      return [{ id, key: Buffer.from(key, "base64url") }];
    });
  });

const PRIVATE_RSA_MIN_BITS = 2048;

function parseJwks(raw: string, ctx: z.RefinementCtx): { keys: PrivateJwk[] } | typeof z.NEVER {
  let parsed: unknown;
  try {
    parsed = JSON.parse(raw);
  } catch {
    ctx.addIssue({ code: "custom", message: "must be a JSON Web Key Set (invalid JSON)" });
    return z.NEVER;
  }
  const keys = (parsed as { keys?: unknown })?.keys;
  if (!Array.isArray(keys) || keys.length === 0) {
    ctx.addIssue({ code: "custom", message: 'must be a JSON Web Key Set with a non-empty "keys" array' });
    return z.NEVER;
  }
  const kids = new Set<string>();
  keys.forEach((key: Record<string, unknown>, index) => {
    const at = `key ${index}`;
    if (typeof key.kid !== "string" || key.kid.length === 0) {
      ctx.addIssue({ code: "custom", message: `${at} must have a "kid"` });
    } else if (kids.has(key.kid)) {
      ctx.addIssue({ code: "custom", message: `${at} repeats kid "${key.kid}"` });
    } else {
      kids.add(key.kid);
    }
    if (key.alg !== "ES256" && key.alg !== "PS256") {
      ctx.addIssue({ code: "custom", message: `${at} must declare "alg" as ES256 or PS256` });
      return;
    }
    if (typeof key.d !== "string") {
      ctx.addIssue({ code: "custom", message: `${at} must be a private key (missing "d")` });
      return;
    }
    try {
      const keyObject = createPrivateKey({ key: key as never, format: "jwk" });
      const details = keyObject.asymmetricKeyDetails;
      if (key.alg === "ES256" && (keyObject.asymmetricKeyType !== "ec" || details?.namedCurve !== "prime256v1")) {
        ctx.addIssue({ code: "custom", message: `${at} must be an EC P-256 key for ES256` });
      }
      if (
        key.alg === "PS256" &&
        (keyObject.asymmetricKeyType !== "rsa" || (details?.modulusLength ?? 0) < PRIVATE_RSA_MIN_BITS)
      ) {
        ctx.addIssue({ code: "custom", message: `${at} must be an RSA key of at least ${PRIVATE_RSA_MIN_BITS} bits for PS256` });
      }
    } catch {
      ctx.addIssue({ code: "custom", message: `${at} is not a valid private JWK` });
    }
  });
  return { keys: keys as PrivateJwk[] };
}

function publicMaterial(key: PrivateJwk): string {
  return JSON.stringify([key.kty, key.crv ?? null, key.x ?? null, key.y ?? null, key.n ?? null]);
}

const envSchema = z
  .object({
    NODE_ENV: z.enum(["development", "test", "production"], { error: "must be development, test or production" }).default("development"),
    LOG_LEVEL: z
      .enum(["fatal", "error", "warn", "info", "debug", "trace", "silent"], {
        error: "must be fatal, error, warn, info, debug, trace or silent",
      })
      .default("info"),
    API_PORT: port,
    HOST: z.string().trim().min(1).default("127.0.0.1"),
    PUBLIC_BASE_URL: httpUrl,
    TRUST_PROXY: booleanFlag(false),
    DATABASE_URL: postgresUrl,
    OIDC_JWKS: required().transform(parseJwks),
    OIDC_COOKIE_KEYS: required().transform((value, ctx) => {
      const keys = value.split(",").map((key) => key.trim());
      if (keys.some((key) => key.length < 32)) {
        ctx.addIssue({ code: "custom", message: "every comma-separated key must be at least 32 characters" });
        return z.NEVER;
      }
      return keys;
    }),
    ADMIN_TOKEN_SHA256: required().pipe(
      z
        .string()
        .regex(/^[0-9a-fA-F]{64}$/, "must be the hex SHA-256 digest (64 hex characters) of the admin token")
        .transform((value) => value.toLowerCase()),
    ),
    ACCESS_LOG_HMAC_KEY: required().pipe(
      z
        .string()
        .regex(HMAC_KEY_PATTERN, HMAC_KEY_MESSAGE)
        .transform((value) => Buffer.from(value, "base64url")),
    ),
    ACCESS_LOG_HMAC_KEY_ID: z.string().trim().default(DEFAULT_ACCESS_LOG_KEY_ID).pipe(z.string().regex(KEY_ID_PATTERN, KEY_ID_MESSAGE)),
    ACCESS_LOG_HMAC_PREVIOUS_KEYS: previousHmacKeys,
    ACCESS_LOG_CHECKPOINT_JWKS: required().transform(parseJwks),
    CONSENT_TERMS_VERSION: z
      .string()
      .trim()
      .default("2026-11")
      .pipe(z.string().regex(/^[A-Za-z0-9._-]{1,32}$/, "must be 1 to 32 letters, digits, '.', '_' or '-'")),
    ACCESS_TOKEN_TTL_SECONDS: seconds(300, 600),
    AUTHORIZATION_CODE_TTL_SECONDS: seconds(60, 60),
    REFRESH_TOKEN_TTL_SECONDS: seconds(86_400, 31_536_000),
    INTERACTION_TTL_SECONDS: seconds(600, 3_600),
    CONSUMER_SESSION_TTL_SECONDS: seconds(900, 3_600),
    CONSENT_MAX_VALIDITY_DAYS: z.string().default("365").pipe(integer(1, 3650, "must be an integer between 1 and 3650")),
    CUSTOMER_DATA_SOURCE: z.enum(["simulated"], { error: "is required and must be one of: simulated" }),
    SIMULATED_SOURCE_SEED: z.string().trim().min(1).default("open-finance-demo"),
    SIMULATED_SOURCE_CUSTOMERS: z.string().default("40").pipe(integer(1, 10_000, "must be an integer between 1 and 10000")),
    SIMULATED_SOURCE_REFERENCE_DATE: z
      .string()
      .default("2026-11-01")
      .pipe(z.iso.date({ error: "must be a calendar date (YYYY-MM-DD)" })),
    SIMULATED_SOURCE_LATENCY_MS: bounded(0, 0, 60_000),
    SIMULATED_SOURCE_TIMEOUT_MS: bounded(0, 0, 60_000),
    EXCHANGE_PROFILE: z
      .string()
      .trim()
      .default("base-0.1")
      .pipe(z.string().regex(/^[a-z][a-z0-9-]*(\.[0-9]+)*$/, "must be a profile name such as base-0.1")),
    NOTIFICATION_JWKS: required().transform(parseJwks),
    NOTIFICATION_MAX_ATTEMPTS: bounded(8, 1, 50),
    NOTIFICATION_RETRY_BASE_SECONDS: bounded(30, 1, 3_600),
    NOTIFICATION_RETRY_MAX_SECONDS: bounded(3_600, 1, 86_400),
    NOTIFICATION_TIMEOUT_SECONDS: bounded(10, 1, 60),
    NOTIFICATION_POLL_INTERVAL_SECONDS: bounded(5, 1, 300),
    NOTIFICATION_ALLOWED_HOSTS: hostList,
    NOTIFICATION_ALLOW_PRIVATE_TARGETS: z.enum(["true", "false"], { error: "must be true or false" }).optional(),
    RATE_LIMIT_REGISTRATION_MAX: bounded(5, 1, 100_000),
    RATE_LIMIT_REGISTRATION_WINDOW_SECONDS: bounded(3_600, 1, 86_400),
    RATE_LIMIT_CONSUMER_LOGIN_MAX: bounded(10, 1, 100_000),
    RATE_LIMIT_CONSUMER_LOGIN_WINDOW_SECONDS: bounded(300, 1, 86_400),
    CORS_ALLOWED_ORIGINS: originList,
  })
  .superRefine((env, ctx) => {
    if (env.NODE_ENV === "production" && !env.PUBLIC_BASE_URL.startsWith("https://")) {
      ctx.addIssue({ code: "custom", path: ["PUBLIC_BASE_URL"], message: "must use https when NODE_ENV=production" });
    }
    const oidcKeys = new Set((env.OIDC_JWKS?.keys ?? []).map(publicMaterial));
    const notificationKeys = new Set((env.NOTIFICATION_JWKS?.keys ?? []).map(publicMaterial));
    if ([...notificationKeys].some((key) => oidcKeys.has(key))) {
      ctx.addIssue({ code: "custom", path: ["NOTIFICATION_JWKS"], message: "must not reuse a key from OIDC_JWKS" });
    }
    if ((env.ACCESS_LOG_CHECKPOINT_JWKS?.keys ?? []).some((key) => oidcKeys.has(publicMaterial(key)) || notificationKeys.has(publicMaterial(key)))) {
      ctx.addIssue({ code: "custom", path: ["ACCESS_LOG_CHECKPOINT_JWKS"], message: "must not reuse a key from OIDC_JWKS or NOTIFICATION_JWKS" });
    }
    const previousKeys = env.ACCESS_LOG_HMAC_PREVIOUS_KEYS ?? [];
    const keyIds = [env.ACCESS_LOG_HMAC_KEY_ID, ...previousKeys.map((key) => key.id)];
    const repeatedId = keyIds.find((id, index) => keyIds.indexOf(id) !== index);
    if (repeatedId) {
      ctx.addIssue({ code: "custom", path: ["ACCESS_LOG_HMAC_PREVIOUS_KEYS"], message: `repeats the key id "${repeatedId}"; every access log key needs its own id` });
    }
    const keyMaterial = [env.ACCESS_LOG_HMAC_KEY, ...previousKeys.map((key) => key.key)]
      .filter((key): key is Buffer => Buffer.isBuffer(key))
      .map((key) => key.toString("base64url"));
    if (new Set(keyMaterial).size !== keyMaterial.length) {
      ctx.addIssue({ code: "custom", path: ["ACCESS_LOG_HMAC_PREVIOUS_KEYS"], message: "repeats a key; a rotation needs a new ACCESS_LOG_HMAC_KEY" });
    }
    if (env.NODE_ENV === "production" && env.NOTIFICATION_ALLOW_PRIVATE_TARGETS === "true") {
      ctx.addIssue({ code: "custom", path: ["NOTIFICATION_ALLOW_PRIVATE_TARGETS"], message: "must not be true when NODE_ENV=production" });
    }
    if (env.NOTIFICATION_RETRY_MAX_SECONDS < env.NOTIFICATION_RETRY_BASE_SECONDS) {
      ctx.addIssue({ code: "custom", path: ["NOTIFICATION_RETRY_MAX_SECONDS"], message: "must not be lower than NOTIFICATION_RETRY_BASE_SECONDS" });
    }
  });

export function loadConfig(source: NodeJS.ProcessEnv): Config {
  const env = Object.fromEntries(
    Object.entries(source).filter(([, value]) => value !== undefined && value.trim() !== ""),
  );
  const result = envSchema.safeParse(env);
  if (!result.success) {
    const issues = result.error.issues.map((issue) => `${issue.path.join(".") || "environment"}: ${issue.message}`);
    throw new ConfigError([...new Set(issues)]);
  }
  const value = result.data;
  const [signingKey] = value.OIDC_JWKS.keys;
  return {
    nodeEnv: value.NODE_ENV,
    logLevel: value.LOG_LEVEL,
    apiPort: value.API_PORT,
    host: value.HOST,
    publicBaseUrl: value.PUBLIC_BASE_URL,
    issuer: `${value.PUBLIC_BASE_URL}/oauth`,
    apiAudience: `${value.PUBLIC_BASE_URL}/open-finance`,
    trustProxy: value.TRUST_PROXY,
    databaseUrl: value.DATABASE_URL,
    oidc: {
      jwks: value.OIDC_JWKS,
      signingAlg: signingKey!.alg,
      cookieKeys: value.OIDC_COOKIE_KEYS,
    },
    adminTokenSha256: value.ADMIN_TOKEN_SHA256,
    accessLog: {
      keys: {
        active: { id: value.ACCESS_LOG_HMAC_KEY_ID, key: value.ACCESS_LOG_HMAC_KEY },
        previous: value.ACCESS_LOG_HMAC_PREVIOUS_KEYS,
      },
      checkpointJwks: value.ACCESS_LOG_CHECKPOINT_JWKS,
    },
    consentTermsVersion: value.CONSENT_TERMS_VERSION,
    ttl: {
      accessToken: value.ACCESS_TOKEN_TTL_SECONDS,
      authorizationCode: value.AUTHORIZATION_CODE_TTL_SECONDS,
      refreshToken: value.REFRESH_TOKEN_TTL_SECONDS,
      interaction: value.INTERACTION_TTL_SECONDS,
      consumerSession: value.CONSUMER_SESSION_TTL_SECONDS,
    },
    consentMaxValidityDays: value.CONSENT_MAX_VALIDITY_DAYS,
    dataSource: {
      kind: value.CUSTOMER_DATA_SOURCE,
      seed: value.SIMULATED_SOURCE_SEED,
      customers: value.SIMULATED_SOURCE_CUSTOMERS,
      referenceDate: value.SIMULATED_SOURCE_REFERENCE_DATE,
      latencyMs: value.SIMULATED_SOURCE_LATENCY_MS,
      timeoutMs: value.SIMULATED_SOURCE_TIMEOUT_MS,
    },
    exchangeProfile: value.EXCHANGE_PROFILE,
    notifications: {
      jwks: value.NOTIFICATION_JWKS,
      maxAttempts: value.NOTIFICATION_MAX_ATTEMPTS,
      retryBaseSeconds: value.NOTIFICATION_RETRY_BASE_SECONDS,
      retryMaxSeconds: value.NOTIFICATION_RETRY_MAX_SECONDS,
      timeoutSeconds: value.NOTIFICATION_TIMEOUT_SECONDS,
      pollIntervalSeconds: value.NOTIFICATION_POLL_INTERVAL_SECONDS,
      allowedHosts: value.NOTIFICATION_ALLOWED_HOSTS,
      allowPrivateTargets: value.NOTIFICATION_ALLOW_PRIVATE_TARGETS
        ? value.NOTIFICATION_ALLOW_PRIVATE_TARGETS === "true"
        : value.NODE_ENV !== "production",
    },
    rateLimits: {
      registration: { max: value.RATE_LIMIT_REGISTRATION_MAX, windowSeconds: value.RATE_LIMIT_REGISTRATION_WINDOW_SECONDS },
      consumerLogin: { max: value.RATE_LIMIT_CONSUMER_LOGIN_MAX, windowSeconds: value.RATE_LIMIT_CONSUMER_LOGIN_WINDOW_SECONDS },
    },
    corsAllowedOrigins: value.CORS_ALLOWED_ORIGINS,
  };
}
