import { spawn } from "node:child_process";
import { performance } from "node:perf_hooks";
import { dataLoad, matchAccessLog } from "./data-load.js";
import {
  HttpPool,
  POSTGRES_CONTAINER,
  activeConsents,
  chainHead,
  chainShape,
  check,
  fmt,
  heading,
  loadState,
  out,
  refreshAll,
  resourceLine,
  sleep,
  summarize,
  summaryLine,
  watchResources,
  type Ctx,
  type ResourceSample,
} from "./lib.js";

const CONCURRENCY = Number(process.env.STRESS_E4_CONCURRENCY ?? 100);
const TARGET_ENTRIES = BigInt(process.env.STRESS_E4_TARGET ?? 150_000);
const MIN_MS = 60_000;
const MAX_MS = 420_000;
const SLICE_MS = 60_000;
export const E4_CRITERIA = { minEntriesPerSecond: 200, verifySecondsAt100k: 60, verifyMemoryGrowthMiB: 150 };

/** Samples, every half second, how many database sessions wait for the chain's advisory lock. */
function watchLockWaiters(seconds: number) {
  const query = "SELECT COUNT(*) FILTER (WHERE wait_event_type = 'Lock' AND wait_event = 'advisory'), COUNT(*) FILTER (WHERE state = 'active') FROM pg_stat_activity WHERE datname = current_database()";
  const script = `for i in $(seq 1 ${seconds * 2}); do psql -X -q -A -t -F "|" -U "$POSTGRES_USER" -d "$POSTGRES_DB" -p "$PGPORT" -c "${query}"; sleep 0.5; done`;
  const child = spawn("docker", ["exec", POSTGRES_CONTAINER, "sh", "-c", script]);
  let output = "";
  child.stdout.on("data", (chunk: Buffer) => (output += chunk.toString("utf8")));
  return {
    stop() {
      child.kill();
      return output
        .split("\n")
        .filter(Boolean)
        .map((line) => line.split("|").map(Number) as [number, number]);
    },
  };
}

async function timedVerify(ctx: Ctx, label: string, call: () => Promise<{ status: number; body: Record<string, any> }>) {
  const watcher = watchResources(["open-finance-api"]);
  await sleep(3000);
  const startedAt = Date.now();
  const t0 = performance.now();
  const response = await call();
  const ms = performance.now() - t0;
  await sleep(2500);
  const samples: ResourceSample[] = watcher.stop();
  const baseline = samples.filter((sample) => sample.at < startedAt).at(-1)?.memMiB ?? samples[0]?.memMiB ?? Number.NaN;
  const peak = Math.max(...samples.map((sample) => sample.memMiB));
  out(`  . ${label}: ${response.status} in ${fmt(ms / 1000, 2)} s, ${JSON.stringify({ intact: response.body.intact, checked: response.body.checked, problem: response.body.problem })}; API memory before ${fmt(baseline)} MiB, peak ${fmt(peak)} MiB`);
  return { ms, growth: peak - baseline, body: response.body, status: response.status };
}

export async function e4(ctx: Ctx): Promise<void> {
  heading(`E4. Access log chain under sustained load (concurrency ${CONCURRENCY}) and verification of a large chain`);
  out(`  criteria (fixed before the run): sustained >= ${E4_CRITERIA.minEntriesPerSecond} entries/s with no errors; the chain reaches >= 100000 entries; verifying it takes <= ${E4_CRITERIA.verifySecondsAt100k} s with an API memory growth <= ${E4_CRITERIA.verifyMemoryGrowthMiB} MiB; chain intact and contiguous; every 200 recorded once`);
  const state = loadState();
  const pool = new HttpPool(ctx.cfg.apiUrl, CONCURRENCY);
  const start = chainHead();
  out(`  . chain before: ${start} entries; target ${TARGET_ENTRIES}`);
  const run = Date.now().toString(36);
  const resources = watchResources(["open-finance-api", "open-finance-postgres"]);
  const waiters = watchLockWaiters(MAX_MS / 1000);
  const t0 = performance.now();
  const all = [];
  let slice = 0;
  while (performance.now() - t0 < MAX_MS && (performance.now() - t0 < MIN_MS || chainHead() < TARGET_ENTRIES)) {
    await refreshAll(ctx, state, pool);
    const targets = activeConsents(state);
    const sliceStart = chainHead();
    const { samples, wallMs } = await dataLoad(ctx, state, { concurrency: CONCURRENCY, durationMs: SLICE_MS, tag: `e4-${run}-s${slice}`, targets, pool });
    const appended = Number(chainHead() - sliceStart);
    out(`  . slice ${slice + 1}: ${summaryLine("reads", summarize(samples, wallMs))}`);
    out(`    ${appended} entries appended, ${fmt(appended / (wallMs / 1000))} entries/s`);
    all.push(...samples);
    slice += 1;
  }
  const totalMs = performance.now() - t0;
  const lockSamples = waiters.stop();
  const resourceSamples = resources.stop();
  const end = chainHead();
  const sustained = Number(end - start) / (totalMs / 1000);
  const overall = summarize(all, totalMs);
  out(`  . overall: ${summaryLine("reads", overall)}`);
  out(`  . chain grew from ${start} to ${end} entries: ${fmt(sustained)} entries/s sustained over ${fmt(totalMs / 1000)} s (includes token refreshes between slices)`);
  const waiting = lockSamples.map(([advisory]) => advisory);
  const active = lockSamples.map(([, act]) => act);
  const avg = (values: number[]) => values.reduce((a, b) => a + b, 0) / Math.max(1, values.length);
  out(`  . sessions waiting for the chain lock: ${lockSamples.length} samples, average ${fmt(avg(waiting))}, max ${Math.max(...waiting)}; active sessions average ${fmt(avg(active))}, max ${Math.max(...active)}`);
  out(`  . ${resourceLine(resourceSamples, "open-finance-api")}`);
  out(`  . ${resourceLine(resourceSamples, "open-finance-postgres")}`);
  const match = matchAccessLog(all, `e4-${run}`);
  pool.close();

  heading("E4 verification of the whole chain");
  const verifications = [];
  for (let attempt = 1; attempt <= 3; attempt += 1) verifications.push(await timedVerify(ctx, `GET /admin/access-log/verify, run ${attempt}`, () => ctx.admin.get("/access-log/verify")));
  const checkpoint = await ctx.admin.get("/access-log/checkpoint");
  out(`  . GET /admin/access-log/checkpoint: ${checkpoint.status}, anchors sequence ${checkpoint.body.sequence}`);
  const anchored = await timedVerify(ctx, "POST /admin/access-log/verify with the checkpoint", () => ctx.admin.post("/access-log/verify", { checkpoint: checkpoint.body.checkpoint }));
  const shape = chainShape();

  heading("E4 checks");
  check("no errors under sustained load", overall.errors === 0, overall.statuses);
  check(`sustained >= ${E4_CRITERIA.minEntriesPerSecond} entries/s`, sustained >= E4_CRITERIA.minEntriesPerSecond, `${fmt(sustained)} entries/s`);
  check("every 200 recorded exactly once, nothing refused recorded as allowed", match.servedWithoutEntry.length === 0 && match.refusedWithAllowedEntry.length === 0 && match.duplicated.length === 0, { served_with_entry: match.servedWithEntry, without: match.servedWithoutEntry.length, refused_with_allowed: match.refusedWithAllowedEntry.length, duplicated: match.duplicated.length });
  check("the chain holds at least 100000 entries", shape.entries >= 100_000, shape.entries);
  check("sequences are contiguous (count = max = distinct)", shape.entries === shape.maxSequence && shape.distinct === shape.entries, shape);
  check("every verification reports the chain intact", verifications.every((v) => v.body.intact === true) && anchored.body.intact === true);
  const slowest = Math.max(...verifications.map((v) => v.ms));
  check(`verification takes <= ${E4_CRITERIA.verifySecondsAt100k} s`, slowest <= E4_CRITERIA.verifySecondsAt100k * 1000, `${fmt(slowest / 1000, 2)} s for ${verifications[0]!.body.checked} entries (${fmt(Number(verifications[0]!.body.checked) / (slowest / 1000), 0)} entries/s)`);
  const growth = Math.max(...verifications.map((v) => v.growth), anchored.growth);
  check(`API memory growth during verification <= ${E4_CRITERIA.verifyMemoryGrowthMiB} MiB`, growth <= E4_CRITERIA.verifyMemoryGrowthMiB, `${fmt(growth)} MiB`);
}
