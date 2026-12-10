import { openPanel } from "./consumer-panel.js";
import { dataLoad } from "./data-load.js";
import { sandboxConsumers } from "./flow.js";
import { HttpPool, activeConsents, check, docker, heading, loadState, out, refreshAll, type Ctx } from "./lib.js";

/** Sends ordinary traffic and checks that the API's own log carries no token, key or personal data of the consumers. */
export async function logs(ctx: Ctx): Promise<void> {
  heading("Personal data and secrets in the API log");
  out("  criteria (fixed before the run): no access or refresh token, DPoP proof, client assertion, session cookie, document number, name or email of a simulated consumer in the API log");
  const since = new Date(Date.now() - 1000).toISOString();
  const state = loadState();
  const pool = new HttpPool(ctx.cfg.apiUrl, 10);
  await refreshAll(ctx, state, pool);
  const targets = activeConsents(state);
  const { samples } = await dataLoad(ctx, state, { concurrency: 10, totalRequests: 500, tag: `logs-${Date.now().toString(36)}`, targets, pool });
  const consumers = await sandboxConsumers(ctx);
  const signedIn = targets[0]!.consent.document;
  await openPanel(ctx, signedIn);
  const wrongProof = await pool.send("GET", "/open-finance/customer", { authorization: `DPoP ${targets[0]!.consent.accessToken}`, dpop: "not-a-proof" });
  pool.close();
  out(`  . traffic: ${samples.length} data reads, token refreshes for ${targets.length} consents, one consumer panel sign-in, one request with an invalid proof (${wrongProof.status})`);
  await new Promise((resolve) => setTimeout(resolve, 1500));
  const lines = docker(["logs", "--since", since, "open-finance-api"]).output.split("\n").filter(Boolean);
  const tokens = state.thirdParties.flatMap((tp) => tp.consents.flatMap((consent) => [consent.accessToken, consent.refreshToken]));
  const findings: Record<string, number> = {
    "a JWT (proof, assertion or signed token)": lines.filter((line) => /eyJ[A-Za-z0-9_-]{8,}\.[A-Za-z0-9_-]{8,}\./.test(line)).length,
    "an access or refresh token of the run": lines.filter((line) => tokens.some((token) => line.includes(token))).length,
    "a consumer session cookie": lines.filter((line) => line.includes("of_consumer_session=")).length,
    "a consumer's document number": lines.filter((line) => consumers.some((consumer) => line.includes(`"${consumer.document_number}"`) || line.includes(`=${consumer.document_number}`))).length,
    "a consumer's family names": lines.filter((line) => consumers.some((consumer) => line.includes(consumer.family_names))).length,
    "an email address": lines.filter((line) => /[A-Za-z0-9._%+-]+@[A-Za-z0-9.-]+\.[a-z]{2,}/.test(line)).length,
  };
  out(`  . API log lines written during the run: ${lines.length}; lines with "[redacted]": ${lines.filter((line) => line.includes("[redacted]")).length}`);
  for (const [what, count] of Object.entries(findings)) check(`no log line contains ${what}`, count === 0, count);
  out("  . what the log does keep per request: method, path, status, timing, request id and the client address and port (needed for security review; covered by the entity's log retention policy)");
}
