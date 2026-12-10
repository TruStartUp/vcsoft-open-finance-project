import { dataLoad, matchAccessLog } from "./data-load.js";
import {
  HttpPool,
  activeConsents,
  chainHead,
  chainShape,
  check,
  fmt,
  heading,
  loadState,
  out,
  psql,
  refreshAll,
  resourceLine,
  summarize,
  summaryLine,
  verifyChain,
  watchResources,
  type Ctx,
  type Sample,
} from "./lib.js";

const LEVELS = (process.env.STRESS_E1_LEVELS ?? "1,10,50,100").split(",").map(Number);
const LEVEL_MS = Number(process.env.STRESS_E1_SECONDS ?? 20) * 1000;
export const E1_CRITERIA = {
  errors: 0,
  p95MsUpTo50: 500,
  minThroughputAt50: 200,
};

export async function e1(ctx: Ctx): Promise<void> {
  heading("E1. Product data reads with DPoP under increasing concurrency");
  out(`  criteria (fixed before the run): 0 errors at every level; p95 <= ${E1_CRITERIA.p95MsUpTo50} ms up to concurrency 50; >= ${E1_CRITERIA.minThroughputAt50} req/s at 50; every 200 with exactly one ALLOWED entry in the chain and no entry for anything refused; chain intact`);
  const state = loadState();
  const run = Date.now().toString(36);
  const pool = new HttpPool(ctx.cfg.apiUrl, Math.max(...LEVELS));
  const before = chainHead();
  const watcher = watchResources(["open-finance-api", "open-finance-postgres"]);
  const all: Sample[] = [];
  const results: { level: number; p95: number; throughput: number; errors: number }[] = [];
  for (const level of LEVELS) {
    const refreshed = await refreshAll(ctx, state, pool);
    const targets = activeConsents(state);
    const thirdParties = new Set(targets.map((target) => target.tp.clientId)).size;
    const tag = `e1-${run}-c${String(level).padStart(3, "0")}`;
    const levelBefore = chainHead();
    const { samples, wallMs } = await dataLoad(ctx, state, { concurrency: level, durationMs: LEVEL_MS, tag, targets, pool });
    const summary = summarize(samples, wallMs);
    const appended = Number(chainHead() - levelBefore);
    out(`  . concurrency ${level}: ${targets.length} consents of ${thirdParties} third parties (${refreshed} tokens refreshed), ${fmt(wallMs / 1000)} s`);
    out(`    ${summaryLine("data reads", summary)}`);
    out(`    chain entries appended during the level: ${appended} (${fmt(appended / (wallMs / 1000))} entries/s)`);
    results.push({ level, p95: summary.p95, throughput: summary.throughput, errors: summary.errors });
    all.push(...samples);
  }
  const resources = watcher.stop();
  out(`  . ${resourceLine(resources, "open-finance-api")}`);
  out(`  . ${resourceLine(resources, "open-finance-postgres")}`);

  heading("E1 checks");
  for (const result of results) {
    check(`concurrency ${result.level}: no errors`, result.errors === E1_CRITERIA.errors, result.errors);
    if (result.level <= 50) check(`concurrency ${result.level}: p95 <= ${E1_CRITERIA.p95MsUpTo50} ms`, result.p95 <= E1_CRITERIA.p95MsUpTo50, `${fmt(result.p95)} ms`);
    if (result.level === 50) check(`concurrency 50: >= ${E1_CRITERIA.minThroughputAt50} req/s`, result.throughput >= E1_CRITERIA.minThroughputAt50, `${fmt(result.throughput)} req/s`);
  }
  const match = matchAccessLog(all, `e1-${run}`);
  out(`  . responses: ${all.length}; data.access entries with this run's request ids: ${match.entriesForRun} (${match.deniedEntries} denied)`);
  check("every 200 has exactly one ALLOWED data.access entry with its request id", match.servedWithoutEntry.length === 0 && match.servedWithEntry === all.filter((s) => s.status === 200).length, { served_with_entry: match.servedWithEntry, served_without_entry: match.servedWithoutEntry.slice(0, 5) });
  check("no refused request has an ALLOWED entry, and no request id is recorded twice", match.refusedWithAllowedEntry.length === 0 && match.duplicated.length === 0, { refused_with_allowed: match.refusedWithAllowedEntry.length, duplicated: match.duplicated.length });
  const thirdParties = psql(`SELECT COUNT(DISTINCT third_party_id), COUNT(DISTINCT consent_id) FROM access_log WHERE request_id LIKE 'e1-${run}-%'`)[0]!;
  out(`  . the entries name ${thirdParties[0]} third parties and ${thirdParties[1]} consents`);
  const verification = await verifyChain(ctx);
  const shape = chainShape();
  out(`  . chain grew from ${before} to ${shape.maxSequence} entries`);
  check("GET /admin/access-log/verify reports the chain intact", verification.intact, { checked: verification.checked, ms: Math.round(verification.ms) });
  check("sequences are contiguous (count = max = distinct)", shape.entries === shape.maxSequence && shape.distinct === shape.entries, shape);
  pool.close();
}
