import { spawn } from "node:child_process";
import { dataLoad, matchAccessLog } from "./data-load.js";
import { receiver, useReceiver } from "./flow.js";
import {
  HttpPool,
  POSTGRES_CONTAINER,
  RECEIVER_CONTAINER,
  activeConsents,
  apiEnv,
  chainShape,
  check,
  docker,
  fmt,
  formBody,
  heading,
  loadState,
  out,
  psql,
  recreateApi,
  refreshAll,
  signers,
  sleep,
  summarize,
  summaryLine,
  verifyChain,
  type Ctx,
  type Sample,
  type StressConsent,
  type StressState,
  type StressThirdParty,
} from "./lib.js";

const OUTAGE_MS = 10_000;
const inList = (ids: string[]) => ids.map((id) => `'${id}'`).join(",");

async function revokeAsEntity(ctx: Ctx, consents: StressConsent[], reason: string) {
  const answers = await Promise.all(consents.map((consent) => ctx.admin.post(`/consents/${consent.consentId}/revoke`, { reason })));
  return answers.every((answer) => answer.status === 200);
}

function outbox(ids: string[]) {
  return psql(`SELECT status, attempts, COALESCE(last_error, ''), COALESCE(last_response_status::text, '') FROM consent_notifications WHERE consent_id IN (${inList(ids)}) AND consent_status = 'REVOKED'`);
}

async function waitDelivered(ids: string[], timeoutMs: number): Promise<number> {
  const started = Date.now();
  while (Date.now() - started < timeoutMs) {
    if (outbox(ids).every((row) => row[0] === "DELIVERED")) return Date.now() - started;
    await sleep(500);
  }
  return Number.NaN;
}

function deliveredEntries(ids: string[]): number {
  return Number(psql(`SELECT COUNT(*) FROM access_log WHERE event_type = 'notification.delivered' AND consent_id IN (${inList(ids)})`)[0]![0]);
}

function takeConsents(pool: { tp: StressThirdParty; consent: StressConsent }[], n: number): StressConsent[] {
  return pool.splice(0, n).map((item) => item.consent);
}

async function receiverFailures(ctx: Ctx, state: StressState) {
  heading("E6.1 the third party's webhook receiver down, failing, slow, and slower than the timeout");
  out(`  . notification settings in the running API: timeout ${apiEnv("NOTIFICATION_TIMEOUT_SECONDS")} s, retry base ${apiEnv("NOTIFICATION_RETRY_BASE_SECONDS")} s, ceiling ${apiEnv("NOTIFICATION_RETRY_MAX_SECONDS")} s, poll ${apiEnv("NOTIFICATION_POLL_INTERVAL_SECONDS")} s, max attempts ${apiEnv("NOTIFICATION_MAX_ATTEMPTS") || "8 (default)"}`);
  const tps = [state.thirdParties[3]!, state.thirdParties[4]!];
  for (const tp of tps) await useReceiver(ctx, tp);
  const available = activeConsents(state).filter((item) => tps.includes(item.tp));
  out(`  . ${available.length} active consents of two third parties whose notification_uri points to the receiver`);

  out("  a) receiver down: container stopped, 10 consents revoked by the entity, receiver started 12 s later");
  docker(["stop", RECEIVER_CONTAINER]);
  const down = takeConsents(available, 10);
  const downIds = down.map((consent) => consent.consentId);
  check("revocations accepted while the receiver is down", await revokeAsEntity(ctx, down, "Receptor caído en la prueba de estrés"));
  await sleep(12_000);
  const whileDown = outbox(downIds);
  const grouped: Record<string, number> = {};
  for (const row of whileDown) grouped[`${row[0]} attempts=${row[1]} ${row[2]}`] = (grouped[`${row[0]} attempts=${row[1]} ${row[2]}`] ?? 0) + 1;
  out(`     outbox while down: ${JSON.stringify(grouped)}`);
  check("nothing is lost or given up while down: every row is pending and retried", whileDown.length === 10 && whileDown.every((row) => row[0] === "PENDING" && Number(row[1]) >= 2), whileDown.length);
  docker(["start", RECEIVER_CONTAINER]);
  await sleep(2000);
  await receiver(ctx, "/reset", {});
  const downMs = await waitDelivered(downIds, 60_000);
  let stats = await receiver(ctx, "/stats");
  out(`     delivered ${fmt(downMs / 1000)} s after the receiver came back; receiver: ${JSON.stringify(stats)}`);
  check("all 10 delivered once the receiver is back, each recorded once in the chain", Number.isFinite(downMs) && deliveredEntries(downIds) === 10, deliveredEntries(downIds));
  check("the receiver got 10 distinct notifications and no duplicate", stats.unique === 10 && stats.duplicates === 0, stats);

  out("  b) receiver answering 503 for 8 s, 5 consents revoked");
  await receiver(ctx, "/reset", {});
  await receiver(ctx, "/mode", { status: 503 });
  const failing = takeConsents(available, 5);
  const failingIds = failing.map((consent) => consent.consentId);
  await revokeAsEntity(ctx, failing, "Receptor con error 503 en la prueba de estrés");
  await sleep(8000);
  await receiver(ctx, "/mode", {});
  const failingMs = await waitDelivered(failingIds, 60_000);
  stats = await receiver(ctx, "/stats");
  const failingRows = outbox(failingIds);
  out(`     delivered ${fmt(failingMs / 1000)} s after it recovered; attempts per notification ${JSON.stringify(failingRows.map((row) => Number(row[1])))}; receiver: ${JSON.stringify(stats)}`);
  check("503 answers are retried and every notification ends delivered, recorded once", Number.isFinite(failingMs) && failingRows.every((row) => Number(row[1]) >= 2) && deliveredEntries(failingIds) === 5);
  check("the receiver accepted each notification once", stats.unique === 5 && stats.duplicates === 0, stats);

  out("  c) receiver answering after 2 s (below the 3 s timeout), 5 consents revoked at once");
  await receiver(ctx, "/reset", {});
  await receiver(ctx, "/mode", { delay_ms: 2000 });
  const slow = takeConsents(available, 5);
  const slowIds = slow.map((consent) => consent.consentId);
  const slowStarted = Date.now();
  await revokeAsEntity(ctx, slow, "Receptor lento en la prueba de estrés");
  const slowMs = await waitDelivered(slowIds, 60_000);
  stats = await receiver(ctx, "/stats");
  const slowRows = outbox(slowIds);
  out(`     all delivered ${fmt((Date.now() - slowStarted) / 1000)} s after the revocations (${fmt(slowMs / 1000)} s of waiting); attempts ${JSON.stringify(slowRows.map((row) => Number(row[1])))}; receiver: ${JSON.stringify(stats)}`);
  check("a slow receiver within the timeout gets each notification on the first attempt", Number.isFinite(slowMs) && slowRows.every((row) => row[1] === "1") && stats.duplicates === 0);

  out("  d) receiver answering after 5 s (above the 3 s timeout) for 15 s, 3 consents revoked");
  await receiver(ctx, "/reset", {});
  await receiver(ctx, "/mode", { delay_ms: 5000 });
  const slower = takeConsents(available, 3);
  const slowerIds = slower.map((consent) => consent.consentId);
  await revokeAsEntity(ctx, slower, "Receptor más lento que el tiempo de espera");
  await sleep(15_000);
  await receiver(ctx, "/mode", {});
  const slowerMs = await waitDelivered(slowerIds, 90_000);
  stats = await receiver(ctx, "/stats");
  const slowerRows = outbox(slowerIds);
  out(`     delivered ${fmt(slowerMs / 1000)} s after the receiver sped up; attempts ${JSON.stringify(slowerRows.map((row) => Number(row[1])))}; receiver: ${JSON.stringify(stats)}`);
  check("timeouts are retried until delivered; the outbox and the chain record each notification once", Number.isFinite(slowerMs) && slowerRows.length === 3 && deliveredEntries(slowerIds) === 3);
  check("the receiver saw only the 3 notifications; repeats carry the same jti, so it can drop them", stats.unique === 3, stats);
  const tpIds = tps.map((tp) => tp.thirdPartyId);
  const pending = psql(`SELECT COUNT(*) FROM consent_notifications n JOIN applications a ON a.id = n.application_id WHERE a.third_party_id IN (${inList(tpIds)}) AND n.status <> 'DELIVERED'`)[0]![0];
  check("no notification of these third parties is left pending or failed", pending === "0", pending);
}

async function postgresRestart(ctx: Ctx, state: StressState) {
  heading(`E6.2 PostgreSQL stopped for ${OUTAGE_MS / 1000} s and started again while third parties read data (concurrency 10)`);
  const pool = new HttpPool(ctx.cfg.apiUrl, 10);
  await refreshAll(ctx, state, pool);
  const targets = activeConsents(state);
  const apiBefore = docker(["inspect", "-f", "{{.RestartCount}} {{.State.StartedAt}}", "open-finance-api"]).output.trim();
  const samples: Sample[] = [];
  const tag = `e6db-${Date.now().toString(36)}`;
  const load = dataLoad(ctx, state, { concurrency: 10, durationMs: 60_000, tag, targets, pool, onSample: (sample) => samples.push(sample) });
  await sleep(10_000);
  const restartAt = Date.now();
  const run = (args: string[]) => new Promise<number>((resolve) => spawn("docker", args).on("exit", () => resolve(Date.now())));
  const stoppedAt = await run(["stop", POSTGRES_CONTAINER]);
  await sleep(OUTAGE_MS);
  const startedAt = await run(["start", POSTGRES_CONTAINER]);
  let healthyAt = Number.NaN;
  while (Number.isNaN(healthyAt) && Date.now() - startedAt < 60_000) {
    if (docker(["inspect", "-f", "{{.State.Health.Status}}", POSTGRES_CONTAINER]).output.trim() === "healthy") healthyAt = Date.now();
    else await sleep(250);
  }
  const { wallMs } = await load;
  const restartEnd = healthyAt;
  pool.close();
  const during = samples.filter((sample) => sample.startedAt >= stoppedAt && sample.endedAt <= startedAt);
  const duringSummary = summarize(during, Math.max(1, startedAt - stoppedAt));
  out(`  . PostgreSQL stopped ${fmt((stoppedAt - restartAt) / 1000)} s after the stop was issued, kept down ${OUTAGE_MS / 1000} s, healthy again ${fmt((healthyAt - startedAt) / 1000)} s after starting`);
  out(`  . ${summaryLine("answers while the database was down", duringSummary)}`);
  const failed = samples.filter((sample) => sample.status !== 200);
  const firstFailure = Math.min(...failed.map((sample) => sample.endedAt));
  const lastFailure = Math.max(...failed.map((sample) => sample.endedAt));
  const recovered = samples.filter((sample) => sample.status === 200 && sample.startedAt > lastFailure).sort((a, b) => a.endedAt - b.endedAt)[0];
  const codes: Record<string, number> = {};
  for (const sample of failed) {
    const key = `${sample.status} ${sample.errorCode ?? sample.error} retry-after=${sample.retryAfter ?? "none"}`;
    codes[key] = (codes[key] ?? 0) + 1;
  }
  out(`  . ${summaryLine("reads", summarize(samples, wallMs))}`);
  out(`  . outage from the stop to healthy: ${fmt((restartEnd - restartAt) / 1000)} s; failures from ${fmt((firstFailure - restartAt) / 1000)} s to ${fmt((lastFailure - restartAt) / 1000)} s after the restart began; first success after the last failure at ${recovered ? fmt((recovered.endedAt - restartAt) / 1000) : "-"} s`);
  out(`  . failures by answer: ${JSON.stringify(codes)}`);
  const apiAfter = docker(["inspect", "-f", "{{.RestartCount}} {{.State.StartedAt}}", "open-finance-api"]).output.trim();
  check("the API recovered by itself, without being restarted", apiBefore === apiAfter && recovered !== undefined, { before: apiBefore, after: apiAfter });
  check("failures are confined to the outage: none starting 5 s after the database is healthy", samples.filter((sample) => sample.startedAt > healthyAt + 5000).every((sample) => sample.status === 200));
  check("while the database is down the API answers at once instead of hanging (p99 < 5 s)", duringSummary.p99 < 5000, `${fmt(duringSummary.p99)} ms`);
  check(
    "every failure is 503 database_unavailable with Retry-After, never 500",
    failed.length > 0 && failed.every((sample) => sample.status === 503 && sample.errorCode === "database_unavailable" && sample.retryAfter !== undefined),
    codes,
  );
  const health = await fetch(`${ctx.cfg.apiUrl}/health`);
  check("/health answers 200 again", health.status === 200, health.status);
  const match = matchAccessLog(samples, tag);
  check("every 200 has exactly one ALLOWED entry; no refused request was recorded as served", match.servedWithoutEntry.length === 0 && match.refusedWithAllowedEntry.length === 0 && match.duplicated.length === 0, { served_with_entry: match.servedWithEntry, without: match.servedWithoutEntry.length, refused_with_allowed: match.refusedWithAllowedEntry.length });
  const verification = await verifyChain(ctx);
  const shape = chainShape();
  check("chain intact after the restart", verification.intact, { checked: verification.checked });
  check("sequences are contiguous (count = max = distinct)", shape.entries === shape.maxSequence && shape.distinct === shape.entries, shape);
}

async function slowSource(ctx: Ctx, state: StressState) {
  heading("E6.3 slow data source");
  const phases: { label: string; settings: Record<string, string> }[] = [
    { label: "source answering in 800 ms, no timeout", settings: { STRESS_SOURCE_LATENCY_MS: "800", STRESS_SOURCE_TIMEOUT_MS: "0" } },
    { label: "source that would take 3000 ms, with a 1000 ms timeout", settings: { STRESS_SOURCE_LATENCY_MS: "3000", STRESS_SOURCE_TIMEOUT_MS: "1000" } },
  ];
  for (const [index, phase] of phases.entries()) {
    const recreated = recreateApi(phase.settings);
    check(`API recreated (${phase.label})`, recreated.status === 0 && apiEnv("SIMULATED_SOURCE_LATENCY_MS") === phase.settings.STRESS_SOURCE_LATENCY_MS);
    const pool = new HttpPool(ctx.cfg.apiUrl, 20);
    const targets = activeConsents(state);
    const tag = `e6src${index}-${Date.now().toString(36)}`;
    const { samples, wallMs } = await dataLoad(ctx, state, { concurrency: 20, durationMs: 15_000, tag, targets, pool, paths: ["/open-finance/products/deposit-accounts"] });
    const summary = summarize(samples, wallMs);
    out(`  . ${phase.label}: ${summaryLine("reads", summary)}`);
    const codes = [...new Set(samples.filter((sample) => sample.status !== 200).map((sample) => `${sample.status} ${sample.errorCode}`))];
    const health = await fetch(`${ctx.cfg.apiUrl}/health`);
    const denied = Number(psql(`SELECT COUNT(*) FROM access_log WHERE request_id LIKE '${tag}-%' AND outcome = 'DENIED' AND reason = 'data_source_unavailable'`)[0]![0]);
    if (index === 0) {
      check("every read answered 200 with the source's latency added", summary.errors === 0 && summary.p50 >= 800 && summary.p95 <= 1100, { p50: fmt(summary.p50), p95: fmt(summary.p95) });
    } else {
      check("every read answered 503 data_source_unavailable", samples.every((sample) => sample.status === 503 && sample.errorCode === "data_source_unavailable"), codes);
      check("each answer came within the timeout plus 300 ms", summary.p99 <= 1300 && summary.p50 >= 1000, { p50: fmt(summary.p50), p99: fmt(summary.p99) });
      check("each refusal is in the chain as DENIED data_source_unavailable", denied === samples.length, { denied, requests: samples.length });
      const signer = signers(state, ctx).get(targets[0]!.tp.clientId)!;
      const refresh = await pool.send(
        "POST",
        new URL(ctx.discovery.token_endpoint).pathname,
        { "content-type": "application/x-www-form-urlencoded", dpop: signer.dpopProof("POST", ctx.discovery.token_endpoint) },
        formBody({ ...signer.clientAuthForm(), grant_type: "refresh_token", refresh_token: targets[0]!.consent.refreshToken }),
      );
      out(`  . a token refresh while the source times out: ${refresh.status} ${refresh.body.slice(0, 160)}`);
    }
    check("/health stays 200: it does not depend on the slow lookups", health.status === 200, health.status);
    pool.close();
  }
  const restored = recreateApi({ STRESS_SOURCE_LATENCY_MS: "0", STRESS_SOURCE_TIMEOUT_MS: "0" });
  check("API recreated with an immediate source", restored.status === 0 && apiEnv("SIMULATED_SOURCE_LATENCY_MS") === "0");
}

export async function e6(ctx: Ctx): Promise<void> {
  heading("E6. Failures: notification receiver, PostgreSQL restart and slow data source");
  out("  criteria (fixed before the run): notifications are retried until delivered without losing any and with one delivered record each (repeats on the wire keep the same jti); the API recovers from a PostgreSQL restart by itself, with errors only during the outage and every one of them 503 database_unavailable with Retry-After, no 200 without its entry and the chain intact and contiguous; a slow source adds its latency without errors, and a source that times out yields 503 data_source_unavailable within the timeout, recorded as refused; no 500 outside the outage");
  const state = loadState();
  const only = (process.env.STRESS_E6_PARTS ?? "receiver,postgres,source").split(",");
  if (only.includes("receiver")) await receiverFailures(ctx, state);
  if (only.includes("postgres")) await postgresRestart(ctx, state);
  if (only.includes("source")) await slowSource(ctx, state);
}
