import { openPanel, panelRevoke } from "./consumer-panel.js";
import { dataLoad } from "./data-load.js";
import { grantConsent, sandboxConsumers } from "./flow.js";
import { HttpPool, check, docker, fmt, heading, loadState, out, percentile, psql, sleep, summarize, summaryLine, verifyChain, type Ctx, type Sample } from "./lib.js";

const ROUNDS = Number(process.env.STRESS_E7_ROUNDS ?? 20);
const WORKERS = Number(process.env.STRESS_E7_WORKERS ?? 8);
const BEFORE_MS = 2000;
const AFTER_MS = 1500;

export async function e7(ctx: Ctx): Promise<void> {
  const latency = docker(["exec", "open-finance-api", "printenv", "SIMULATED_SOURCE_LATENCY_MS"]).output.trim() || "0";
  heading(`E7. Revocation while the third party reads at full speed (${ROUNDS} rounds, ${WORKERS} workers, data source latency ${latency} ms)`);
  out("  criteria (fixed before the run): no request sent after the revocation was confirmed returns data; no ALLOWED data.access entry for the consent after its consent.revoked entry; no 5xx; chain intact");
  const state = loadState();
  const tp = state.thirdParties[0]!;
  const consumers = await sandboxConsumers(ctx);
  const pool = new HttpPool(ctx.cfg.apiUrl, WORKERS);
  const stopAfterAck: number[] = [];
  const stopAfterSend: number[] = [];
  const confirm: number[] = [];
  let lateData = 0;
  let allowedAfterRevoked = 0;
  let inFlightServed = 0;
  let serverErrors = 0;
  const refusals: Record<string, number> = {};
  for (let round = 0; round < ROUNDS; round += 1) {
    const consumer = consumers[round % consumers.length]!;
    const granted = await grantConsent(ctx, tp, consumer);
    if (!granted.consent) throw new Error(`could not grant the round's consent: ${granted.failedAt}`);
    const consent = granted.consent;
    const panel = await openPanel(ctx, consent.document);
    const samples: Sample[] = [];
    const tag = `e7-${Date.now().toString(36)}-r${String(round).padStart(2, "0")}`;
    const load = dataLoad(ctx, state, { concurrency: WORKERS, durationMs: BEFORE_MS + AFTER_MS + 1000, tag, targets: [{ tp, consent }], pool, paths: ["/open-finance/products"], onSample: (s) => samples.push(s) });
    await sleep(BEFORE_MS);
    const revoked = await panelRevoke(ctx, panel, consent.consentId);
    const { wallMs } = await load;
    if (revoked.status !== 303 || !revoked.location.includes("resultado=revocada")) throw new Error(`panel revocation answered ${revoked.status} ${revoked.location}`);
    confirm.push(revoked.endedAt - revoked.startedAt);
    const served = samples.filter((s) => s.status === 200);
    const lastServedEnd = Math.max(...served.map((s) => s.endedAt));
    const firstRefusal = samples.filter((s) => s.status !== 200 && s.startedAt >= revoked.startedAt).sort((a, b) => a.endedAt - b.endedAt)[0];
    const late = served.filter((s) => s.startedAt > revoked.endedAt).length;
    const inFlight = served.filter((s) => s.startedAt <= revoked.endedAt && s.endedAt > revoked.startedAt).length;
    lateData += late;
    inFlightServed += inFlight;
    serverErrors += samples.filter((s) => s.status >= 500).length;
    for (const s of samples.filter((x) => x.status !== 200)) refusals[`${s.status} ${s.errorCode}`] = (refusals[`${s.status} ${s.errorCode}`] ?? 0) + 1;
    stopAfterAck.push(lastServedEnd - revoked.endedAt);
    if (firstRefusal) stopAfterSend.push(firstRefusal.endedAt - revoked.startedAt);
    const [row] = psql(`SELECT
        (SELECT sequence FROM access_log WHERE consent_id = '${consent.consentId}' AND event_type = 'consent.revoked'),
        (SELECT COUNT(*) FROM access_log a WHERE a.consent_id = '${consent.consentId}' AND a.event_type = 'data.access' AND a.outcome = 'ALLOWED'
           AND a.sequence > (SELECT sequence FROM access_log WHERE consent_id = '${consent.consentId}' AND event_type = 'consent.revoked'))`);
    allowedAfterRevoked += Number(row![1]);
    out(`  . round ${String(round + 1).padStart(2)}: ${summaryLine("reads", summarize(samples, wallMs))}`);
    out(`    revocation confirmed in ${revoked.endedAt - revoked.startedAt} ms; last data response ${lastServedEnd - revoked.endedAt} ms after the confirmation; first refusal ${firstRefusal ? firstRefusal.endedAt - revoked.startedAt : "-"} ms after the revocation was sent; in flight and served ${inFlight}; sent after the confirmation and served ${late}; ALLOWED entries after consent.revoked ${row![1]}`);
  }
  pool.close();
  heading("E7 checks");
  const sortedAck = [...stopAfterAck].sort((a, b) => a - b);
  const sortedSend = [...stopAfterSend].sort((a, b) => a - b);
  const sortedConfirm = [...confirm].sort((a, b) => a - b);
  out(`  . revocation confirmation time: p50 ${fmt(percentile(sortedConfirm, 50))} ms, max ${fmt(sortedConfirm.at(-1)!)} ms`);
  out(`  . first refusal after the revocation was sent: p50 ${fmt(percentile(sortedSend, 50))} ms, max ${fmt(sortedSend.at(-1)!)} ms`);
  out(`  . last data response relative to the confirmation (negative = before it): p50 ${fmt(percentile(sortedAck, 50))} ms, max ${fmt(sortedAck.at(-1)!)} ms`);
  out(`  . refusals after the revocation: ${JSON.stringify(refusals)}; requests in flight during the revocation that were served: ${inFlightServed}`);
  check("no request sent after the revocation was confirmed returned data", lateData === 0, lateData);
  check("no ALLOWED data.access entry follows the consent.revoked entry of its consent", allowedAfterRevoked === 0, allowedAfterRevoked);
  check("no 5xx", serverErrors === 0, serverErrors);
  const verification = await verifyChain(ctx);
  check("chain intact", verification.intact, { checked: verification.checked });
}
