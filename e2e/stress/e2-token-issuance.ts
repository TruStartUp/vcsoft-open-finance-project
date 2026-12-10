import { performance } from "node:perf_hooks";
import { grantConsent, sandboxConsumers } from "./flow.js";
import {
  HttpPool,
  check,
  closedLoop,
  docker,
  fmt,
  formBody,
  heading,
  loadState,
  out,
  percentile,
  saveState,
  signers,
  summarize,
  summaryLine,
  verifyChain,
  type Ctx,
  type Sample,
} from "./lib.js";

const LEVELS = [1, 10, 50];
const LEVEL_MS = Number(process.env.STRESS_E2_SECONDS ?? 15) * 1000;
const FLOW_LEVELS: [number, number][] = [
  [1, 20],
  [5, 50],
  [20, 100],
];
export const E2_CRITERIA = { errors: 0, tokenP95MsAt10: 300, flowP95MsAt5: 2000 };

const CRYPTO_BENCH = `
const c = require("node:crypto");
const data = Buffer.alloc(600, 7);
const rsa = c.generateKeyPairSync("rsa", { modulusLength: 2048 });
const ec = c.generateKeyPairSync("ec", { namedCurve: "P-256" });
const pss = { padding: c.constants.RSA_PKCS1_PSS_PADDING, saltLength: 32 };
const rsaSig = c.sign("sha256", data, { key: rsa.privateKey, ...pss });
const ecSig = c.sign("sha256", data, { key: ec.privateKey, dsaEncoding: "ieee-p1363" });
const hmacKey = c.randomBytes(32);
const bench = (name, fn) => { const n = 2000; for (let i = 0; i < 200; i++) fn(); const t = process.hrtime.bigint(); for (let i = 0; i < n; i++) fn(); const us = Number(process.hrtime.bigint() - t) / 1000 / n; console.log(name + ": " + us.toFixed(1) + " us/op"); };
bench("PS256 verify (client assertion)", () => c.verify("sha256", data, { key: rsa.publicKey, ...pss }, rsaSig));
bench("ES256 verify (DPoP proof)", () => c.verify("sha256", data, { key: ec.publicKey, dsaEncoding: "ieee-p1363" }, ecSig));
bench("PS256 sign (ID token, checkpoint)", () => c.sign("sha256", data, { key: rsa.privateKey, ...pss }));
bench("ES256 sign (notification, checkpoint)", () => c.sign("sha256", data, { key: ec.privateKey, dsaEncoding: "ieee-p1363" }));
bench("HMAC-SHA256 (chain entry)", () => c.createHmac("sha256", hmacKey).update(data).digest());
bench("SHA-256 (DPoP ath, replay key)", () => c.createHash("sha256").update(data).digest());
`;

export async function e2(ctx: Ctx): Promise<void> {
  heading("E2. Token issuance: client_credentials and refresh with private_key_jwt and DPoP, and the full consent flow");
  out(`  criteria (fixed before the run): 0 errors; token endpoint p95 <= ${E2_CRITERIA.tokenP95MsAt10} ms at concurrency 10; full consent flow (PAR, authorization, sign-in, approval, code exchange) p95 <= ${E2_CRITERIA.flowP95MsAt5} ms at concurrency 5; chain intact`);
  const state = loadState();
  const all = signers(state, ctx);
  const pool = new HttpPool(ctx.cfg.apiUrl, 60);
  const tokenPath = new URL(ctx.discovery.token_endpoint).pathname;

  heading("E2 cryptographic cost");
  const signer = all.get(state.thirdParties[0]!.clientId)!;
  let t = performance.now();
  for (let i = 0; i < 500; i += 1) signer.clientAssertion();
  const assertionMs = (performance.now() - t) / 500;
  t = performance.now();
  for (let i = 0; i < 500; i += 1) signer.dpopProof("POST", ctx.discovery.token_endpoint);
  const proofMs = (performance.now() - t) / 500;
  out(`  . third party side (load generator): PS256 client assertion ${fmt(assertionMs, 2)} ms, ES256 DPoP proof ${fmt(proofMs, 3)} ms per request`);
  const bench = docker(["exec", "open-finance-api", "node", "-e", CRYPTO_BENCH]);
  for (const line of bench.output.trim().split("\n")) out(`  . module side (inside the API container): ${line}`);
  const health = await closedLoop({
    concurrency: 10,
    durationMs: 5000,
    async next(worker) {
      const result = await pool.send("GET", "/health");
      return { worker, tag: "health", requestId: "", status: result.status, startedAt: result.startedAt, endedAt: result.endedAt, ms: result.ms };
    },
  });
  out(`  . ${summaryLine("baseline GET /health (one database round trip), concurrency 10", summarize(health.samples, health.wallMs))}`);

  const results: Record<string, { p95: number; errors: number }> = {};
  for (const [grant, label] of [
    ["client_credentials", "client_credentials (scope consents)"],
    ["refresh_token", "refresh_token"],
  ] as const) {
    heading(`E2 ${label}`);
    const consents = state.thirdParties.flatMap((tp) => tp.consents.map((consent) => ({ tp, consent })));
    for (const level of LEVELS) {
      const { samples, wallMs } = await closedLoop({
        concurrency: level,
        durationMs: LEVEL_MS,
        async next(worker, seq): Promise<Sample> {
          const target = consents[(worker + seq * level) % consents.length]!;
          const own = all.get(target.tp.clientId)!;
          const params: Record<string, string> =
            grant === "client_credentials"
              ? { grant_type: "client_credentials", scope: "consents" }
              : { grant_type: "refresh_token", refresh_token: target.consent.refreshToken };
          const result = await pool.send(
            "POST",
            tokenPath,
            { "content-type": "application/x-www-form-urlencoded", dpop: own.dpopProof("POST", ctx.discovery.token_endpoint) },
            formBody({ ...own.clientAuthForm(), ...params }),
          );
          if (result.status === 200 && grant === "refresh_token") {
            const body = JSON.parse(result.body) as Record<string, string>;
            target.consent.accessToken = body.access_token!;
            target.consent.refreshToken = body.refresh_token ?? target.consent.refreshToken;
            target.consent.obtainedAt = Date.now();
          }
          return { worker, tag: grant, requestId: "", status: result.status, startedAt: result.startedAt, endedAt: result.endedAt, ms: result.ms, ...(result.status !== 200 ? { error: result.body.slice(0, 120) } : {}) };
        },
      });
      const summary = summarize(samples, wallMs);
      out(`  . concurrency ${level}: ${summaryLine("tokens", summary)}`);
      const failed = samples.find((sample) => sample.status !== 200);
      if (failed) out(`    first failure: ${failed.status} ${failed.error}`);
      results[`${grant}:${level}`] = { p95: summary.p95, errors: summary.errors };
    }
  }

  heading("E2 full consent flow (PAR, authorization request, sign-in, consent screen, approval, code exchange)");
  const consumers = await sandboxConsumers(ctx);
  const tp = state.thirdParties[1]!;
  const flowResults: Record<number, { p95: number; errors: number }> = {};
  for (const [level, total] of FLOW_LEVELS) {
    const timings: Record<string, number[]> = { par: [], authorize: [], login: [], approve: [], exchange: [], total: [] };
    let failures = 0;
    let index = 0;
    const started = performance.now();
    await closedLoop({
      concurrency: level,
      totalRequests: total,
      async next(worker) {
        const result = await grantConsent(ctx, tp, consumers[index++ % consumers.length]!);
        if (!result.consent) failures += 1;
        for (const [step, ms] of Object.entries(result.timings)) timings[step]!.push(ms);
        return { worker, tag: "flow", requestId: "", status: result.consent ? 200 : 0, startedAt: 0, endedAt: 0, ms: result.timings.total };
      },
    });
    const wallMs = performance.now() - started;
    const p = (step: string, q: number) => fmt(percentile([...timings[step]!].sort((a, b) => a - b), q));
    out(`  . concurrency ${level}: ${total} flows in ${fmt(wallMs / 1000)} s (${fmt(total / (wallMs / 1000), 2)} consents/s), failures ${failures}`);
    out(`    total p50 ${p("total", 50)} ms, p95 ${p("total", 95)} ms; p95 per step: PAR ${p("par", 95)}, authorization ${p("authorize", 95)}, sign-in ${p("login", 95)}, approval ${p("approve", 95)}, code exchange ${p("exchange", 95)} ms`);
    flowResults[level] = { p95: percentile([...timings.total!].sort((a, b) => a - b), 95), errors: failures };
  }
  pool.close();
  saveState(state);

  heading("E2 checks");
  for (const [key, result] of Object.entries(results)) check(`${key}: no errors`, result.errors === 0, result.errors);
  check(`client_credentials at concurrency 10: p95 <= ${E2_CRITERIA.tokenP95MsAt10} ms`, results["client_credentials:10"]!.p95 <= E2_CRITERIA.tokenP95MsAt10, `${fmt(results["client_credentials:10"]!.p95)} ms`);
  check(`refresh_token at concurrency 10: p95 <= ${E2_CRITERIA.tokenP95MsAt10} ms`, results["refresh_token:10"]!.p95 <= E2_CRITERIA.tokenP95MsAt10, `${fmt(results["refresh_token:10"]!.p95)} ms`);
  for (const [level, result] of Object.entries(flowResults)) check(`full flow at concurrency ${level}: no failures`, result.errors === 0, result.errors);
  check(`full flow at concurrency 5: p95 <= ${E2_CRITERIA.flowP95MsAt5} ms`, flowResults[5]!.p95 <= E2_CRITERIA.flowP95MsAt5, `${fmt(flowResults[5]!.p95)} ms`);
  const verification = await verifyChain(ctx);
  check("chain intact", verification.intact, { checked: verification.checked });
}
