import { createPublicKey, verify, constants } from "node:crypto";
import { createServer } from "node:http";

const port = Number(process.env.RECEIVER_PORT);
const jwksUrl = process.env.NOTIFICATION_JWKS_URL;
const expectedIssuer = process.env.EXPECTED_ISSUER;
if (!Number.isInteger(port) || port < 1 || port > 65535 || !jwksUrl || !expectedIssuer) {
  console.error("RECEIVER_PORT, NOTIFICATION_JWKS_URL and EXPECTED_ISSUER are required");
  process.exit(1);
}

const MAX_BODY = 64 * 1024;
const received = [];
const seen = new Set();
const mode = { delayMs: 0, status: null };
const stats = { attempts: 0, accepted: 0, duplicates: 0, rejected: 0, failedOnPurpose: 0 };
let jwks = { keys: [] };

async function keyFor(kid) {
  let key = jwks.keys.find((candidate) => candidate.kid === kid);
  if (!key) {
    const response = await fetch(jwksUrl);
    if (!response.ok) throw new Error(`jwks_unavailable (${response.status})`);
    jwks = await response.json();
    key = jwks.keys.find((candidate) => candidate.kid === kid);
  }
  if (!key) throw new Error("unknown_kid");
  return key;
}

const decode = (part) => JSON.parse(Buffer.from(part, "base64url").toString("utf8"));

async function verifySecurityEventToken(token) {
  const parts = token.split(".");
  if (parts.length !== 3) throw new Error("not_a_compact_jws");
  const [encodedHeader, encodedPayload, encodedSignature] = parts;
  const header = decode(encodedHeader);
  if (header.typ !== "secevent+jwt") throw new Error("wrong_typ");
  if (header.alg !== "ES256" && header.alg !== "PS256") throw new Error("alg_not_allowed");
  const jwk = await keyFor(header.kid);
  if (jwk.alg && jwk.alg !== header.alg) throw new Error("alg_mismatch");
  const key = createPublicKey({ key: jwk, format: "jwk" });
  const signed = Buffer.from(`${encodedHeader}.${encodedPayload}`);
  const signature = Buffer.from(encodedSignature, "base64url");
  const valid =
    header.alg === "ES256"
      ? verify("sha256", signed, { key, dsaEncoding: "ieee-p1363" }, signature)
      : verify("sha256", signed, { key, padding: constants.RSA_PKCS1_PSS_PADDING, saltLength: 32 }, signature);
  if (!valid) throw new Error("bad_signature");
  const claims = decode(encodedPayload);
  if (claims.iss !== expectedIssuer) throw new Error("wrong_issuer");
  if (typeof claims.jti !== "string" || typeof claims.iat !== "number") throw new Error("missing_claims");
  if (!claims.events || typeof claims.events !== "object") throw new Error("missing_events");
  return { header: { alg: header.alg, kid: header.kid, typ: header.typ }, claims };
}

function readBody(req) {
  return new Promise((resolve, reject) => {
    const chunks = [];
    let size = 0;
    req.on("data", (chunk) => {
      size += chunk.length;
      if (size > MAX_BODY) {
        reject(new Error("body_too_large"));
        req.destroy();
      } else chunks.push(chunk);
    });
    req.on("end", () => resolve(Buffer.concat(chunks).toString("utf8")));
    req.on("error", reject);
  });
}

function send(res, status, body) {
  res.writeHead(status, { "content-type": "application/json", "cache-control": "no-store" });
  res.end(JSON.stringify(body));
}

const server = createServer(async (req, res) => {
  const url = new URL(req.url ?? "/", "http://receiver");
  if (req.method === "GET" && url.pathname === "/health") return send(res, 200, { ok: true });
  if (req.method === "GET" && url.pathname === "/received") return send(res, 200, { data: received });
  if (req.method === "GET" && url.pathname === "/stats") return send(res, 200, { ...stats, unique: seen.size, mode });
  if (req.method === "POST" && url.pathname === "/mode") {
    const body = JSON.parse((await readBody(req)) || "{}");
    mode.delayMs = Number.isInteger(body.delay_ms) && body.delay_ms >= 0 ? body.delay_ms : 0;
    mode.status = Number.isInteger(body.status) ? body.status : null;
    return send(res, 200, { mode });
  }
  if (req.method === "POST" && url.pathname === "/reset") {
    received.length = 0;
    seen.clear();
    Object.keys(stats).forEach((key) => (stats[key] = 0));
    return send(res, 200, { reset: true });
  }
  if (req.method !== "POST" || url.pathname !== "/notifications") return send(res, 404, { error: "not_found" });

  const record = { received_at: new Date().toISOString(), content_type: req.headers["content-type"] ?? null };
  stats.attempts += 1;
  if (mode.status !== null) {
    stats.failedOnPurpose += 1;
    await readBody(req).catch(() => "");
    return send(res, mode.status, { err: "unavailable", description: "failing on purpose" });
  }
  try {
    if (record.content_type !== "application/secevent+jwt") throw new Error("wrong_content_type");
    const token = (await readBody(req)).trim();
    record.token = token;
    const { header, claims } = await verifySecurityEventToken(token);
    record.verified = true;
    record.header = header;
    record.claims = claims;
    record.duplicate = seen.has(claims.jti);
    seen.add(claims.jti);
    received.push(record);
    stats.accepted += 1;
    if (record.duplicate) stats.duplicates += 1;
    console.log(`accepted ${claims.jti} ${Object.keys(claims.events).join(",")}${record.duplicate ? " (duplicate)" : ""}`);
    if (mode.delayMs > 0) await new Promise((resolve) => setTimeout(resolve, mode.delayMs));
    return send(res, 202, { accepted: true });
  } catch (error) {
    record.verified = false;
    stats.rejected += 1;
    record.error = error instanceof Error ? error.message : String(error);
    received.push(record);
    console.log(`rejected: ${record.error}`);
    return send(res, 400, { err: "invalid_request", description: record.error });
  }
});

server.listen(port, "0.0.0.0", () => console.log(`webhook receiver listening on ${port}`));
