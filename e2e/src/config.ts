import { readFileSync } from "node:fs";
import { dirname, resolve } from "node:path";
import { fileURLToPath } from "node:url";

export const E2E_DIR = resolve(dirname(fileURLToPath(import.meta.url)), "..");
export const REPO_DIR = resolve(E2E_DIR, "..");

export interface E2eConfig {
  apiUrl: string;
  portalUrl: string;
  adminTokenFile: string;
  demoThirdPartyFile: string;
  apiInternalUrl: string;
  receiverPort: number;
  apiContainer: string;
}

function required(env: NodeJS.ProcessEnv, name: string): string {
  const value = env[name]?.trim();
  if (!value) throw new Error(`${name} is not set (copy .env.example to .env)`);
  return value;
}

const origin = (env: NodeJS.ProcessEnv, name: string) => {
  const url = URL.parse(required(env, name));
  if (!url || !/^https?:$/.test(url.protocol)) throw new Error(`${name} must be an absolute http(s) URL`);
  return url.origin;
};

export function loadConfig(env: NodeJS.ProcessEnv = process.env): E2eConfig {
  const receiverPort = Number(required(env, "E2E_RECEIVER_PORT"));
  if (!Number.isInteger(receiverPort) || receiverPort < 1 || receiverPort > 65535) throw new Error("E2E_RECEIVER_PORT must be a port number");
  return {
    apiUrl: origin(env, "E2E_API_URL"),
    portalUrl: origin(env, "E2E_PORTAL_URL"),
    adminTokenFile: resolve(E2E_DIR, required(env, "E2E_ADMIN_TOKEN_FILE")),
    demoThirdPartyFile: resolve(E2E_DIR, required(env, "E2E_DEMO_THIRD_PARTY_FILE")),
    apiInternalUrl: origin(env, "E2E_API_INTERNAL_URL"),
    receiverPort,
    apiContainer: required(env, "E2E_API_CONTAINER"),
  };
}

export function readAdminToken(config: E2eConfig): string {
  const token = readFileSync(config.adminTokenFile, "utf8").trim();
  if (!token) throw new Error("the admin token file is empty");
  return token;
}
