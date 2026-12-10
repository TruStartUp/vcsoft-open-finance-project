import { createHash, randomBytes } from "node:crypto";
import { exportJWK, generateKeyPair } from "jose";

async function signingJwk() {
  const { privateKey } = await generateKeyPair("ES256", { extractable: true });
  return { ...(await exportJWK(privateKey)), kid: randomBytes(8).toString("base64url"), alg: "ES256", use: "sig" };
}

const jwk = await signingJwk();
const notificationJwk = await signingJwk();
const checkpointJwk = await signingJwk();
const cookieKeys = [randomBytes(32).toString("base64url"), randomBytes(32).toString("base64url")];
const adminToken = randomBytes(32).toString("base64url");

process.stdout.write(
  [
    `OIDC_JWKS='${JSON.stringify({ keys: [jwk] })}'`,
    `OIDC_COOKIE_KEYS=${cookieKeys.join(",")}`,
    `ADMIN_TOKEN_SHA256=${createHash("sha256").update(adminToken).digest("hex")}`,
    `ACCESS_LOG_HMAC_KEY=${randomBytes(32).toString("base64url")}`,
    `NOTIFICATION_JWKS='${JSON.stringify({ keys: [notificationJwk] })}'`,
    `ACCESS_LOG_CHECKPOINT_JWKS='${JSON.stringify({ keys: [checkpointJwk] })}'`,
    "",
  ].join("\n"),
);
process.stderr.write(`Admin token (hand it to the administrator; only its hash goes in .env):\n${adminToken}\n`);
