import { createHmac } from "node:crypto";
import { pino, type DestinationStream, type Logger } from "pino";

export type { Logger };

export const REDACTED_PATHS = [
  "req.headers.authorization",
  "req.headers.cookie",
  "req.headers.dpop",
  'req.headers["x-forwarded-for"]',
  "req.headers.forwarded",
  'req.headers["x-real-ip"]',
  'res.headers["set-cookie"]',
  "*.client_assertion",
  "*.code_verifier",
  "*.access_token",
  "*.refresh_token",
];

export function createLogger(level: string, destination?: DestinationStream): Logger {
  return pino(
    {
      level,
      base: { service: "of-api" },
      redact: { paths: REDACTED_PATHS, censor: "[redacted]" },
      timestamp: pino.stdTimeFunctions.isoTime,
    },
    destination,
  );
}

interface SerializedRequest {
  remoteAddress?: string;
  remotePort?: number;
  raw?: { ip?: string };
  [field: string]: unknown;
}

export function clientDigest(secret: string, address: string): string {
  return createHmac("sha256", secret).update(`log-client\n${address}`).digest("base64url").slice(0, 16);
}

/** Replaces the client address and port with a keyed digest that correlates one client's requests without storing its address. */
export function requestWithoutClientAddress(secret: string) {
  return (req: SerializedRequest) => {
    const { remoteAddress, remotePort: _port, ...rest } = req;
    const address = req.raw?.ip ?? remoteAddress;
    return { ...rest, client: address ? clientDigest(secret, address) : null };
  };
}
