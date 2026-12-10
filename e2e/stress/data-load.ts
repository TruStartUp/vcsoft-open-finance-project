import { HttpPool, closedLoop, psql, signers, type Ctx, type Sample, type StressConsent, type StressState, type StressThirdParty } from "./lib.js";

export const DATA_PATHS = ["/open-finance/customer", "/open-finance/products", "/open-finance/products/deposit-accounts", "/open-finance/products/consumer-loans"];

export interface DataLoadOptions {
  concurrency: number;
  durationMs?: number;
  totalRequests?: number;
  tag: string;
  targets: { tp: StressThirdParty; consent: StressConsent }[];
  pool: HttpPool;
  paths?: string[];
  onSample?: (sample: Sample) => void;
}

/** Third parties reading consented product data with DPoP, each request with a fresh proof and its own request id. */
export async function dataLoad(ctx: Ctx, state: StressState, options: DataLoadOptions) {
  const all = signers(state, ctx);
  const paths = options.paths ?? DATA_PATHS;
  return closedLoop({
    concurrency: options.concurrency,
    ...(options.durationMs ? { durationMs: options.durationMs } : {}),
    ...(options.totalRequests ? { totalRequests: options.totalRequests } : {}),
    async next(worker, seq) {
      const target = options.targets[(worker + seq * options.concurrency) % options.targets.length]!;
      const path = paths[(worker + seq) % paths.length]!;
      const signer = all.get(target.tp.clientId)!;
      const requestId = `${options.tag}-w${String(worker).padStart(3, "0")}-n${String(seq).padStart(6, "0")}`;
      const result = await options.pool.send("GET", path, {
        authorization: `DPoP ${target.consent.accessToken}`,
        dpop: signer.dpopProof("GET", `${ctx.cfg.apiUrl}${path}`, target.consent.accessToken),
        "x-request-id": requestId,
      });
      let errorCode: string | undefined;
      if (result.status !== 200 && result.body) {
        try {
          errorCode = String((JSON.parse(result.body) as { error?: string }).error);
        } catch {
          errorCode = "unparsable";
        }
      }
      const sample: Sample = {
        worker,
        tag: `${target.consent.consentId}|${path}`,
        requestId,
        status: result.status,
        startedAt: result.startedAt,
        endedAt: result.endedAt,
        ms: result.ms,
        ...(result.error ? { error: result.error } : {}),
        ...(errorCode ? { errorCode } : {}),
        ...(result.status !== 200 && typeof result.headers["retry-after"] === "string" ? { retryAfter: result.headers["retry-after"] } : {}),
      };
      options.onSample?.(sample);
      return sample;
    },
  });
}

export interface LogMatch {
  servedWithEntry: number;
  servedWithoutEntry: string[];
  refusedWithAllowedEntry: string[];
  duplicated: string[];
  entriesForRun: number;
  deniedEntries: number;
}

/** Every 200 must have exactly one ALLOWED data.access entry with its request id, and nothing else may have one. */
export function matchAccessLog(samples: Sample[], tagPrefix: string): LogMatch {
  const rows = psql(`SELECT request_id, outcome, COUNT(*) FROM access_log WHERE event_type = 'data.access' AND request_id LIKE '${tagPrefix}-%' GROUP BY request_id, outcome`);
  const allowed = new Map<string, number>();
  let denied = 0;
  let entries = 0;
  for (const [requestId, outcome, count] of rows) {
    entries += Number(count);
    if (outcome === "ALLOWED") allowed.set(requestId!, Number(count));
    else denied += Number(count);
  }
  const result: LogMatch = { servedWithEntry: 0, servedWithoutEntry: [], refusedWithAllowedEntry: [], duplicated: [], entriesForRun: entries, deniedEntries: denied };
  for (const sample of samples) {
    const count = allowed.get(sample.requestId) ?? 0;
    if (count > 1) result.duplicated.push(sample.requestId);
    if (sample.status === 200) {
      if (count === 1) result.servedWithEntry += 1;
      else if (count === 0) result.servedWithoutEntry.push(sample.requestId);
    } else if (count > 0) {
      result.refusedWithAllowedEntry.push(sample.requestId);
    }
  }
  return result;
}
