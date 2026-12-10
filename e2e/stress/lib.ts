import { spawn, spawnSync } from "node:child_process";
import { constants, createHash, createPrivateKey, randomUUID, sign, type KeyObject } from "node:crypto";
import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { Agent, request as httpRequest } from "node:http";
import { cpus, totalmem } from "node:os";
import { dirname, join } from "node:path";
import { performance } from "node:perf_hooks";
import { E2E_DIR, REPO_DIR, loadConfig, readAdminToken, type E2eConfig } from "../src/config.js";
import { AdminClient } from "../src/support.js";
import { ThirdPartyClient, type Discovery, type KeyMaterial } from "../src/third-party.js";

export const POSTGRES_CONTAINER = process.env.STRESS_POSTGRES_CONTAINER ?? "open-finance-postgres";
export const RECEIVER_CONTAINER = "open-finance-e2e-receiver";
export const ADMIN_ACTOR = "funcionario.estres";
export const REDIRECT_URI = "https://app.estres.example/callback";
export const DETAIL_DATATYPES = ["customer_profile", "deposit_accounts", "consumer_loans"];
const STATE_FILE = join(E2E_DIR, ".local", "stress-state.json");

export interface StressConsent {
  consentId: string;
  subjectId: string | null;
  document: { type: string; number: string };
  accessToken: string;
  refreshToken: string;
  obtainedAt: number;
}

export interface StressThirdParty {
  thirdPartyId: string;
  clientId: string;
  keys: KeyMaterial;
  consents: StressConsent[];
}

export interface StressState {
  createdAt: string;
  thirdParties: StressThirdParty[];
}

export function loadState(): StressState {
  if (!existsSync(STATE_FILE)) throw new Error("no stress state: run `npm run -s stress -- setup` first");
  return JSON.parse(readFileSync(STATE_FILE, "utf8")) as StressState;
}

export function saveState(state: StressState): void {
  mkdirSync(dirname(STATE_FILE), { recursive: true, mode: 0o700 });
  writeFileSync(STATE_FILE, `${JSON.stringify(state, null, 2)}\n`, { mode: 0o600 });
}

export interface Ctx {
  cfg: E2eConfig;
  admin: AdminClient;
  discovery: Discovery;
}

export async function context(): Promise<Ctx> {
  const cfg = loadConfig();
  return { cfg, admin: new AdminClient(cfg.apiUrl, readAdminToken(cfg), ADMIN_ACTOR), discovery: await ThirdPartyClient.discover(cfg.apiUrl) };
}

export const out = (line = "") => process.stdout.write(`${line.split(REPO_DIR).join("<repo>")}\n`);
export const heading = (text: string) => {
  out();
  out(`== ${text} ==`);
};

let failures = 0;
export function check(description: string, passed: boolean, detail?: unknown): boolean {
  if (!passed) failures += 1;
  const suffix = detail === undefined ? "" : ` -> ${typeof detail === "string" ? detail : JSON.stringify(detail)}`;
  out(`  ${passed ? "PASS" : "FAIL"} ${description}${suffix}`);
  return passed;
}
export const failureCount = () => failures;

export const sleep = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));
export const b64 = (value: unknown) => Buffer.from(JSON.stringify(value)).toString("base64url");
export const prefix = (secret: string) => `${secret.slice(0, 8)}...`;

/** Synchronous signing with node:crypto, so the load generator spends as little as possible per request. */
export class SyncSigner {
  readonly #dpop: KeyObject;
  readonly #auth: KeyObject;
  readonly #dpopJwk: Record<string, unknown>;
  readonly #kid: string;

  constructor(
    readonly clientId: string,
    keys: KeyMaterial,
    private readonly issuer: string,
  ) {
    this.#dpop = createPrivateKey({ key: keys.dpop as never, format: "jwk" });
    this.#auth = createPrivateKey({ key: keys.signing as never, format: "jwk" });
    const { kty, crv, x, y } = keys.dpop;
    this.#dpopJwk = { kty, crv, x, y };
    this.#kid = String(keys.signing.kid);
  }

  dpopProof(method: string, url: string, accessToken?: string): string {
    const htu = new URL(url);
    htu.search = "";
    const payload: Record<string, unknown> = { htm: method, htu: htu.href, iat: Math.floor(Date.now() / 1000), jti: randomUUID() };
    if (accessToken) payload.ath = createHash("sha256").update(accessToken).digest("base64url");
    const input = `${b64({ alg: "ES256", typ: "dpop+jwt", jwk: this.#dpopJwk })}.${b64(payload)}`;
    return `${input}.${sign("sha256", Buffer.from(input), { key: this.#dpop, dsaEncoding: "ieee-p1363" }).toString("base64url")}`;
  }

  clientAssertion(): string {
    const now = Math.floor(Date.now() / 1000);
    const payload = { iss: this.clientId, sub: this.clientId, aud: this.issuer, iat: now, nbf: now, exp: now + 60, jti: randomUUID() };
    const input = `${b64({ alg: "PS256", kid: this.#kid })}.${b64(payload)}`;
    const signature = sign("sha256", Buffer.from(input), { key: this.#auth, padding: constants.RSA_PKCS1_PSS_PADDING, saltLength: 32 });
    return `${input}.${signature.toString("base64url")}`;
  }

  clientAuthForm(): Record<string, string> {
    return {
      client_id: this.clientId,
      client_assertion_type: "urn:ietf:params:oauth:client-assertion-type:jwt-bearer",
      client_assertion: this.clientAssertion(),
    };
  }
}

export interface HttpResult {
  status: number;
  headers: Record<string, string | string[] | undefined>;
  body: string;
  startedAt: number;
  endedAt: number;
  ms: number;
  error?: string;
}

/** Keep-alive HTTP client over node:http with a bounded socket pool. */
export class HttpPool {
  readonly agent: Agent;

  constructor(
    readonly origin: string,
    maxSockets: number,
  ) {
    this.agent = new Agent({ keepAlive: true, maxSockets, maxFreeSockets: maxSockets });
  }

  send(method: string, path: string, headers: Record<string, string> = {}, body?: string, timeoutMs = 30_000): Promise<HttpResult> {
    const url = new URL(path, this.origin);
    const startedAt = Date.now();
    const t0 = performance.now();
    return new Promise((resolve) => {
      const finish = (status: number, resHeaders: HttpResult["headers"], text: string, error?: string) =>
        resolve({ status, headers: resHeaders, body: text, startedAt, endedAt: Date.now(), ms: performance.now() - t0, ...(error ? { error } : {}) });
      const req = httpRequest(
        url,
        { method, agent: this.agent, headers: { ...headers, ...(body !== undefined ? { "content-length": String(Buffer.byteLength(body)) } : {}) } },
        (res) => {
          const chunks: Buffer[] = [];
          res.on("data", (chunk: Buffer) => chunks.push(chunk));
          res.on("end", () => finish(res.statusCode ?? 0, res.headers, Buffer.concat(chunks).toString("utf8")));
          res.on("error", (err) => finish(0, {}, "", err.message));
        },
      );
      req.setTimeout(timeoutMs, () => req.destroy(new Error("client_timeout")));
      req.on("error", (err) => finish(0, {}, "", (err as NodeJS.ErrnoException).code ?? err.message));
      req.end(body);
    });
  }

  close(): void {
    this.agent.destroy();
  }
}

export interface Sample {
  worker: number;
  tag: string;
  requestId: string;
  status: number;
  startedAt: number;
  endedAt: number;
  ms: number;
  error?: string;
  errorCode?: string;
  retryAfter?: string;
}

/** Closed loop: `concurrency` workers each send the next request as soon as the previous one answers, until the deadline. */
export async function closedLoop(options: {
  concurrency: number;
  durationMs?: number;
  totalRequests?: number;
  next: (worker: number, seq: number) => Promise<Sample>;
}): Promise<{ samples: Sample[]; wallMs: number }> {
  const samples: Sample[] = [];
  const t0 = performance.now();
  const deadline = options.durationMs ? t0 + options.durationMs : Number.POSITIVE_INFINITY;
  let issued = 0;
  const limit = options.totalRequests ?? Number.POSITIVE_INFINITY;
  await Promise.all(
    Array.from({ length: options.concurrency }, async (_unused, worker) => {
      let seq = 0;
      while (performance.now() < deadline && issued < limit) {
        issued += 1;
        samples.push(await options.next(worker, seq));
        seq += 1;
      }
    }),
  );
  return { samples, wallMs: performance.now() - t0 };
}

export function percentile(sorted: number[], p: number): number {
  if (sorted.length === 0) return Number.NaN;
  const rank = Math.ceil((p / 100) * sorted.length) - 1;
  return sorted[Math.min(sorted.length - 1, Math.max(0, rank))]!;
}

export interface Summary {
  requests: number;
  throughput: number;
  p50: number;
  p95: number;
  p99: number;
  max: number;
  mean: number;
  statuses: Record<string, number>;
  errors: number;
}

export function summarize(samples: Sample[], wallMs: number, ok: (sample: Sample) => boolean = (s) => s.status >= 200 && s.status < 300): Summary {
  const latencies = samples.map((sample) => sample.ms).sort((a, b) => a - b);
  const statuses: Record<string, number> = {};
  for (const sample of samples) {
    const key = sample.status === 0 ? `network:${sample.error}` : String(sample.status);
    statuses[key] = (statuses[key] ?? 0) + 1;
  }
  return {
    requests: samples.length,
    throughput: samples.length / (wallMs / 1000),
    p50: percentile(latencies, 50),
    p95: percentile(latencies, 95),
    p99: percentile(latencies, 99),
    max: latencies.at(-1) ?? Number.NaN,
    mean: latencies.reduce((total, value) => total + value, 0) / Math.max(1, latencies.length),
    statuses,
    errors: samples.filter((sample) => !ok(sample)).length,
  };
}

export const fmt = (value: number, digits = 1) => (Number.isFinite(value) ? value.toFixed(digits) : "-");

export function summaryLine(label: string, summary: Summary): string {
  return `${label}: ${summary.requests} req, ${fmt(summary.throughput)} req/s, p50 ${fmt(summary.p50)} ms, p95 ${fmt(summary.p95)} ms, p99 ${fmt(summary.p99)} ms, max ${fmt(summary.max)} ms, errors ${summary.errors}, statuses ${JSON.stringify(summary.statuses)}`;
}

/** Runs SQL in the stack's PostgreSQL container over its local socket; the password is never needed nor printed. */
export function psql(sql: string): string[][] {
  const result = spawnSync(
    "docker",
    ["exec", "-i", POSTGRES_CONTAINER, "sh", "-c", 'psql -X -q -A -t -F "|" -v ON_ERROR_STOP=1 -U "$POSTGRES_USER" -d "$POSTGRES_DB" -p "$PGPORT"'],
    { input: sql, encoding: "utf8", maxBuffer: 512 * 1024 * 1024 },
  );
  if (result.status !== 0) throw new Error(`psql failed: ${result.stderr}`);
  return result.stdout
    .split("\n")
    .filter((line) => line.length > 0)
    .map((line) => line.split("|"));
}

export const scalar = (sql: string) => psql(sql)[0]?.[0] ?? "";

export function docker(args: string[]): { status: number; output: string } {
  const result = spawnSync("docker", args, { encoding: "utf8" });
  return { status: result.status ?? -1, output: `${result.stdout ?? ""}${result.stderr ?? ""}` };
}

export interface ResourceSample {
  at: number;
  name: string;
  cpu: number;
  memMiB: number;
}

const toMiB = (text: string) => {
  const match = /^([\d.]+)\s*([KMG]i?B|B)$/.exec(text.trim());
  if (!match) return Number.NaN;
  const factor: Record<string, number> = { B: 1 / 1048576, KiB: 1 / 1024, KB: 1 / 1024, MiB: 1, MB: 1, GiB: 1024, GB: 1024 };
  return Number(match[1]) * (factor[match[2]!] ?? Number.NaN);
};

/** Streams `docker stats` for the given containers until stopped. */
export function watchResources(containers: string[]): { stop: () => ResourceSample[] } {
  const samples: ResourceSample[] = [];
  const child = spawn("docker", ["stats", "--format", "{{.Name}};{{.CPUPerc}};{{.MemUsage}}", ...containers]);
  let buffer = "";
  child.stdout.on("data", (chunk: Buffer) => {
    buffer += chunk.toString("utf8").replace(/\u001b\[[0-9;]*[A-Za-z]/g, "\n");
    const lines = buffer.split("\n");
    buffer = lines.pop() ?? "";
    for (const line of lines) {
      const [name, cpu, mem] = line.trim().split(";");
      if (!name || !cpu || !mem) continue;
      samples.push({ at: Date.now(), name, cpu: Number(cpu.replace("%", "")), memMiB: toMiB(mem.split("/")[0]!) });
    }
  });
  return {
    stop() {
      child.kill();
      return samples;
    },
  };
}

export function resourceLine(samples: ResourceSample[], name: string): string {
  const own = samples.filter((sample) => sample.name === name && Number.isFinite(sample.memMiB));
  if (own.length === 0) return `${name}: no samples`;
  const cpu = own.map((sample) => sample.cpu);
  const mem = own.map((sample) => sample.memMiB);
  return `${name}: ${own.length} samples, CPU avg ${fmt(cpu.reduce((a, b) => a + b, 0) / cpu.length)}% max ${fmt(Math.max(...cpu))}%, memory first ${fmt(mem[0]!)} MiB, max ${fmt(Math.max(...mem))} MiB, last ${fmt(mem.at(-1)!)} MiB`;
}

export function machine(): string[] {
  const dockerInfo = docker(["info", "--format", "{{.ServerVersion}};{{.NCPU}};{{.MemTotal}};{{.OperatingSystem}}"]).output.trim().split(";");
  const os = spawnSync("sw_vers", ["-productVersion"], { encoding: "utf8" }).stdout?.trim();
  return [
    `CPU: ${cpus()[0]?.model ?? "unknown"}, ${cpus().length} cores; memory ${fmt(totalmem() / 1024 ** 3, 0)} GiB; macOS ${os || "unknown"}`,
    `Docker ${dockerInfo[0]} (${dockerInfo[3]}), VM with ${dockerInfo[1]} CPUs and ${fmt(Number(dockerInfo[2]) / 1024 ** 3, 1)} GiB`,
    `Node ${process.version} (load generator, same machine as the stack)`,
  ];
}

export function chainHead(): bigint {
  return BigInt(scalar("SELECT COALESCE(MAX(sequence), 0) FROM access_log") || "0");
}

export async function verifyChain(ctx: Ctx): Promise<{ intact: boolean; checked: number; ms: number; body: Record<string, any> }> {
  const t0 = performance.now();
  const response = await ctx.admin.get("/access-log/verify");
  const ms = performance.now() - t0;
  return { intact: response.body.intact === true, checked: Number(response.body.checked ?? 0), ms, body: response.body };
}

export function chainShape(): { entries: number; maxSequence: number; distinct: number } {
  const [row] = psql("SELECT COUNT(*), COALESCE(MAX(sequence),0), COUNT(DISTINCT sequence) FROM access_log");
  return { entries: Number(row![0]), maxSequence: Number(row![1]), distinct: Number(row![2]) };
}

export function signers(state: StressState, ctx: Ctx): Map<string, SyncSigner> {
  return new Map(state.thirdParties.map((tp) => [tp.clientId, new SyncSigner(tp.clientId, tp.keys, ctx.discovery.issuer)]));
}

export const formBody = (params: Record<string, string>) => new URLSearchParams(params).toString();

/** Refreshes every consent's access token (refresh_token grant with private_key_jwt and DPoP). */
export async function refreshAll(ctx: Ctx, state: StressState, pool: HttpPool): Promise<number> {
  const all = signers(state, ctx);
  const tokenPath = new URL(ctx.discovery.token_endpoint).pathname;
  let refreshed = 0;
  for (const tp of state.thirdParties) {
    const signer = all.get(tp.clientId)!;
    await Promise.all(
      tp.consents.map(async (consent) => {
        const response = await pool.send(
          "POST",
          tokenPath,
          { "content-type": "application/x-www-form-urlencoded", dpop: signer.dpopProof("POST", ctx.discovery.token_endpoint) },
          formBody({ ...signer.clientAuthForm(), grant_type: "refresh_token", refresh_token: consent.refreshToken }),
        );
        if (response.status !== 200) return;
        const body = JSON.parse(response.body) as Record<string, string>;
        consent.accessToken = body.access_token!;
        consent.refreshToken = body.refresh_token ?? consent.refreshToken;
        consent.obtainedAt = Date.now();
        refreshed += 1;
      }),
    );
  }
  saveState(state);
  return refreshed;
}

export function activeConsents(state: StressState): { tp: StressThirdParty; consent: StressConsent }[] {
  const ids = state.thirdParties.flatMap((tp) => tp.consents.map((consent) => consent.consentId));
  if (ids.length === 0) return [];
  const active = new Set(psql(`SELECT id FROM consents WHERE status = 'ACTIVE' AND id IN (${ids.map((id) => `'${id}'`).join(",")})`).map((row) => row[0]));
  return state.thirdParties.flatMap((tp) => tp.consents.filter((consent) => active.has(consent.consentId)).map((consent) => ({ tp, consent })));
}

export const STRESS_COMPOSE = ["compose", "-f", "docker-compose.yml", "-f", "e2e/stress/docker-compose.stress.yml"];

/** Recreates only the API container with the stress overrides and the given STRESS_* settings, and waits until it is healthy. */
export function recreateApi(settings: Record<string, string> = {}): { status: number; output: string } {
  const result = spawnSync("docker", [...STRESS_COMPOSE, "up", "-d", "--no-deps", "--wait", "api"], {
    cwd: REPO_DIR,
    encoding: "utf8",
    env: { ...process.env, ...settings },
  });
  return { status: result.status ?? -1, output: `${result.stdout ?? ""}${result.stderr ?? ""}` };
}

export function apiEnv(name: string): string {
  return docker(["exec", "open-finance-api", "printenv", name]).output.trim();
}
