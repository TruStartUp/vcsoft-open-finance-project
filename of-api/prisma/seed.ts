import { randomUUID } from "node:crypto";
import { existsSync, mkdirSync, writeFileSync } from "node:fs";
import { exportJWK, generateKeyPair } from "jose";
import { createApplication } from "../src/app.js";
import { loadConfig } from "../src/config.js";
import { createCustomerDataSource } from "../src/data-source/index.js";
import { createDatabase } from "../src/db.js";
import { createLogger } from "../src/logger.js";
import { nitCheckDigit } from "../src/registry/schemas.js";

const KEY_FILE = ".local/demo-third-party.json";
const NIT_BASE = "900000001";
const TAX_ID = `${NIT_BASE}-${nitCheckDigit(NIT_BASE)}`;
const REDIRECT_URI = "https://tpp.example/callback";

if (existsSync(".env")) process.loadEnvFile(".env");
const config = loadConfig(process.env);
const db = createDatabase(config.databaseUrl);
const { thirdParties } = createApplication({
  config,
  db,
  dataSource: createCustomerDataSource(config.dataSource),
  logger: createLogger("silent"),
});

async function newKey() {
  const { privateKey, publicKey } = await generateKeyPair("ES256", { extractable: true });
  const kid = randomUUID();
  return {
    privateJwk: { ...(await exportJWK(privateKey)), kid, alg: "ES256", use: "sig" },
    publicJwk: { ...(await exportJWK(publicKey)), kty: "EC" as const, kid, alg: "ES256", use: "sig" as const },
  };
}

try {
  const existing = await db.thirdParty.findUnique({ where: { taxId: TAX_ID }, include: { applications: true } });
  let clientId = existing?.applications[0]?.clientId;
  let privateJwk: Record<string, unknown> | undefined;

  if (!existing) {
    const key = await newKey();
    const created = await thirdParties.register(
      {
        legal_name: "Fintech Demostración S.A.S.",
        tax_id: TAX_ID,
        contact_email: "demo@tpp.example",
        application: {
          client_name: "Aplicación de demostración",
          redirect_uris: [REDIRECT_URI],
          grant_types: ["authorization_code", "refresh_token", "client_credentials"],
          scope: "openid offline_access customer_data consents applications",
          jwks: { keys: [key.publicJwk] },
        },
      },
      "seed",
    );
    await thirdParties.changeStatus(created.id, "ENABLED", { reason: "Demo third party for local development", actor: "seed" });
    clientId = created.applications[0]!.clientId;
    privateJwk = key.privateJwk;
  } else if (!existsSync(KEY_FILE) && clientId) {
    const key = await newKey();
    await db.application.update({ where: { clientId }, data: { jwks: { keys: [key.publicJwk] } } });
    privateJwk = key.privateJwk;
  }

  if (privateJwk) {
    mkdirSync(".local", { recursive: true, mode: 0o700 });
    writeFileSync(
      KEY_FILE,
      `${JSON.stringify({ issuer: config.issuer, client_id: clientId, redirect_uri: REDIRECT_URI, private_jwk: privateJwk }, null, 2)}\n`,
      { mode: 0o600 },
    );
  }
  process.stdout.write(`Demo third party ${TAX_ID} is enabled with client_id ${clientId}; its private key is in ${KEY_FILE}\n`);
} finally {
  await db.$disconnect();
}
