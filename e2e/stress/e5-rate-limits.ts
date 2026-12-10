import { HttpPool, apiEnv, check, closedLoop, fmt, heading, out, psql, recreateApi, summarize, summaryLine, type Ctx, type HttpResult } from "./lib.js";

const DEFAULTS = { STRESS_RATE_LIMIT_REGISTRATION_MAX: "5", STRESS_RATE_LIMIT_CONSUMER_LOGIN_MAX: "10" };

async function burst(pool: HttpPool, total: number, send: () => Promise<HttpResult>) {
  const results = await Promise.all(Array.from({ length: total }, send));
  const passed = results.filter((result) => result.status !== 429);
  const limited = results.filter((result) => result.status === 429);
  const retryAfter = limited.map((result) => Number(result.headers["retry-after"]));
  const statuses: Record<string, number> = {};
  for (const result of results) statuses[String(result.status)] = (statuses[String(result.status)] ?? 0) + 1;
  return { results, passed, limited, retryAfter, statuses };
}

export async function e5(ctx: Ctx): Promise<void> {
  heading("E5. Rate limits on the public routes under a burst, with the default configuration");
  out("  criteria (fixed before the run): within a window no more requests pass than configured (registration 5 per hour, consumer sign-in 10 per 5 minutes, shared by both screens); every refusal is 429 with a Retry-After between 1 and the window; no 5xx");
  const recreated = recreateApi(DEFAULTS);
  check("API recreated with the default limits and healthy", recreated.status === 0, recreated.output.split("\n").filter((line) => /api/i.test(line)).slice(-1));
  const registration = { max: Number(apiEnv("RATE_LIMIT_REGISTRATION_MAX")), window: Number(apiEnv("RATE_LIMIT_REGISTRATION_WINDOW_SECONDS") || 3600) };
  const login = { max: Number(apiEnv("RATE_LIMIT_CONSUMER_LOGIN_MAX")), window: Number(apiEnv("RATE_LIMIT_CONSUMER_LOGIN_WINDOW_SECONDS") || 300) };
  out(`  . limits in the running API: registration ${registration.max} per ${registration.window} s, consumer sign-in ${login.max} per ${login.window} s`);
  psql("DELETE FROM rate_limit_counters");
  out("  . counters of the stress database emptied so the burst starts a clean window");
  const pool = new HttpPool(ctx.cfg.apiUrl, 200);

  heading("E5.1 registration: 50 simultaneous requests");
  const reg = await burst(pool, 50, () => pool.send("POST", "/registry/third-parties", { "content-type": "application/json" }, "{}"));
  out(`  . answers: ${JSON.stringify(reg.statuses)}`);
  check(`exactly ${registration.max} requests pass the limit`, reg.passed.length === registration.max, reg.passed.length);
  check("those reach validation (400) and register nothing", reg.passed.every((result) => result.status === 400));
  check("every refusal carries Retry-After within the window", reg.retryAfter.every((value) => Number.isInteger(value) && value >= 1 && value <= registration.window), [Math.min(...reg.retryAfter), Math.max(...reg.retryAfter)]);
  const body = JSON.parse(reg.limited[0]!.body) as Record<string, any>;
  check("the refusal is the catalog's rate_limited error", body.error === "rate_limited" && Number(body.details?.retry_after_seconds) >= 1, body);

  heading("E5.2 consumer sign-in: 100 simultaneous posts to the panel, then 20 to the consent screen");
  const panel = await burst(pool, 100, () => pool.send("POST", "/consumer/login", { "content-type": "application/x-www-form-urlencoded", accept: "text/html" }, "document_type=CC&document_number=12345"));
  out(`  . panel answers: ${JSON.stringify(panel.statuses)}`);
  check(`exactly ${login.max} requests pass the limit`, panel.passed.length === login.max, panel.passed.length);
  check("those are stopped by the anti-forgery check (403)", panel.passed.every((result) => result.status === 403));
  check("every refusal carries Retry-After within the window", panel.retryAfter.every((value) => Number.isInteger(value) && value >= 1 && value <= login.window), [Math.min(...panel.retryAfter), Math.max(...panel.retryAfter)]);
  check("the consumer gets an HTML page in Spanish, not JSON", String(panel.limited[0]!.headers["content-type"]).startsWith("text/html") && panel.limited[0]!.body.includes("lang=\"es\""));
  const screen = await burst(pool, 20, () => pool.send("POST", "/interaction/unknown-session/login", { "content-type": "application/x-www-form-urlencoded", accept: "text/html" }, "csrf_token=x"));
  out(`  . consent screen answers: ${JSON.stringify(screen.statuses)}`);
  check("the consent screen shares the exhausted budget: all 429", screen.limited.length === 20, screen.statuses);

  heading("E5.3 sustained abuse: 3000 registration attempts at concurrency 50 once the budget is spent");
  const sustained = await closedLoop({
    concurrency: 50,
    totalRequests: 3000,
    async next(worker) {
      const result = await pool.send("POST", "/registry/third-parties", { "content-type": "application/json" }, "{}");
      return { worker, tag: "abuse", requestId: "", status: result.status, startedAt: result.startedAt, endedAt: result.endedAt, ms: result.ms };
    },
  });
  const summary = summarize(sustained.samples, sustained.wallMs, (sample) => sample.status === 429);
  out(`  . ${summaryLine("refused attempts", summary)}`);
  check("not one more request passes", summary.errors === 0, summary.statuses);
  const counters = psql("SELECT split_part(bucket, ':', 1), hits FROM rate_limit_counters ORDER BY 1");
  out(`  . counters stored (bucket name and hits; the client address is kept only as an HMAC): ${JSON.stringify(counters)}`);
  check("no counter stores a client address in clear", psql("SELECT COUNT(*) FROM rate_limit_counters WHERE bucket ~ '[0-9]+\\.[0-9]+\\.[0-9]+\\.[0-9]+'")[0]![0] === "0");
  const all = [...reg.results, ...panel.results, ...screen.results];
  check("no 5xx in any burst", all.every((result) => result.status < 500) && sustained.samples.every((sample) => sample.status < 500));
  out(`  . cost of a refusal under abuse: p50 ${fmt(summary.p50)} ms, p95 ${fmt(summary.p95)} ms (one indexed upsert per request)`);
  pool.close();
  const restored = recreateApi();
  check("API recreated again with the stress limits", restored.status === 0);
}
