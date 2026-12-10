import { openPanel, panelRevoke, type PanelSession } from "./consumer-panel.js";
import { codeFrom, exchange, grantConsent, reachConsentScreen, sandboxConsumers, useReceiver, type FlowTimings, type SandboxConsumer } from "./flow.js";
import {
  HttpPool,
  chainShape,
  check,
  closedLoop,
  formBody,
  heading,
  loadState,
  out,
  psql,
  signers,
  verifyChain,
  type Ctx,
  type StressConsent,
  type StressThirdParty,
} from "./lib.js";
import { registerThirdParty } from "./setup.js";

const APPROVALS = Number(process.env.STRESS_E3_APPROVALS ?? 60);
const APPROVAL_CONCURRENCY = 30;
const DOUBLE_SUBMITS = 20;
const SUBMITS_PER_SCREEN = 5;
const REVOCATION_WAVE = 10;

const inList = (ids: string[]) => ids.map((id) => `'${id}'`).join(",");

async function approveMany(ctx: Ctx, tp: StressThirdParty, consumers: SandboxConsumer[], total: number, offset: number): Promise<{ consents: StressConsent[]; failures: string[] }> {
  const consents: StressConsent[] = [];
  const failures: string[] = [];
  let index = offset;
  await closedLoop({
    concurrency: APPROVAL_CONCURRENCY,
    totalRequests: total,
    async next(worker) {
      const result = await grantConsent(ctx, tp, consumers[index++ % consumers.length]!);
      if (result.consent) consents.push(result.consent);
      else failures.push(`${result.failedAt}:${result.status}`);
      return { worker, tag: "flow", requestId: "", status: result.consent ? 200 : 0, startedAt: 0, endedAt: 0, ms: result.timings.total };
    },
  });
  return { consents, failures };
}

export async function e3(ctx: Ctx): Promise<void> {
  heading("E3. Concurrency on consents: simultaneous approvals, repeated approvals of one screen, and simultaneous revocations by every actor");
  out("  criteria (fixed before the run): no duplicated consent for one authorization session; exactly one REVOKED transition per consent whatever the number of simultaneous revocations; every history is requested -> active -> revoked; at most one notification per consent, only when the consumer or the entity revoked; no 5xx; the grant and its tokens deleted; chain intact without sequence gaps");
  const state = loadState();
  const consumers = await sandboxConsumers(ctx);
  const tp = await registerThirdParty(ctx, "E3");
  await useReceiver(ctx, tp);
  out(`  . a new third party for this scenario (${tp.clientId.slice(0, 8)}...), with its notification_uri on the webhook receiver`);
  const signer = signers({ ...state, thirdParties: [tp] }, ctx).get(tp.clientId)!;
  const pool = new HttpPool(ctx.cfg.apiUrl, 100);
  const statuses: Record<string, number> = {};
  const count = (key: string) => (statuses[key] = (statuses[key] ?? 0) + 1);

  heading(`E3.1 ${APPROVALS} approval flows at concurrency ${APPROVAL_CONCURRENCY}`);
  const approved = await approveMany(ctx, tp, consumers, APPROVALS, 0);
  out(`  . consents granted: ${approved.consents.length}; failures: ${JSON.stringify(approved.failures)}`);
  check("every approval flow produced a consent", approved.consents.length === APPROVALS, approved.consents.length);
  const ids = approved.consents.map((consent) => consent.consentId);
  check("each consent_id is distinct and stored once", new Set(ids).size === ids.length && Number(psql(`SELECT COUNT(*) FROM consents WHERE id IN (${inList(ids)})`)[0]![0]) === ids.length);

  heading(`E3.2 the same consent screen approved ${SUBMITS_PER_SCREEN} times at once, ${DOUBLE_SUBMITS} screens`);
  const sessions: string[] = [];
  let codes = 0;
  let exchanged = 0;
  const submitStatuses: Record<string, number> = {};
  await Promise.all(
    Array.from({ length: DOUBLE_SUBMITS }, async (_unused, index) => {
      const consumer = consumers[(index + 7) % consumers.length]!;
      const timings: Partial<FlowTimings> = {};
      const reached = await reachConsentScreen(ctx, tp, consumer, timings);
      if ("failedAt" in reached) throw new Error(`could not reach the consent screen: ${reached.failedAt}`);
      sessions.push(/\/interaction\/([^/]+)\/confirm$/.exec(reached.approve.action)![1]!);
      const outcomes = await Promise.all(Array.from({ length: SUBMITS_PER_SCREEN }, () => reached.browser.submit(reached.approve)));
      for (const outcome of outcomes) {
        const code = codeFrom(outcome);
        const key = code ? "redirect with code" : outcome.kind === "page" ? `page ${outcome.page.status}` : `redirect ${outcome.location.split("?")[0]}`;
        submitStatuses[key] = (submitStatuses[key] ?? 0) + 1;
        if (!code) continue;
        codes += 1;
        if ((await exchange(reached.client, code, reached.verifier, consumer)).status === 200) exchanged += 1;
      }
    }),
  );
  out(`  . answers to the ${DOUBLE_SUBMITS * SUBMITS_PER_SCREEN} submissions: ${JSON.stringify(submitStatuses)}; codes redeemed: ${exchanged} of ${codes}`);
  const perSession = psql(`SELECT e.session_reference, COUNT(*) FROM consent_evidence e WHERE e.session_reference IN (${inList(sessions)}) GROUP BY e.session_reference`);
  check("each authorization session produced exactly one consent", perSession.length === DOUBLE_SUBMITS && perSession.every((row) => row[1] === "1"), { sessions: perSession.length, counts: [...new Set(perSession.map((row) => row[1]))] });
  check("no submission answered 5xx", !Object.keys(submitStatuses).some((key) => /page 5\d\d/.test(key)), submitStatuses);

  heading(`E3.3 ${ids.length} consents revoked simultaneously by every actor (8 requests per consent, waves of ${REVOCATION_WAVE} consents), while ${APPROVALS / 2} more approvals run`);
  const ccResponse = await pool.send(
    "POST",
    new URL(ctx.discovery.token_endpoint).pathname,
    { "content-type": "application/x-www-form-urlencoded", dpop: signer.dpopProof("POST", ctx.discovery.token_endpoint) },
    formBody({ ...signer.clientAuthForm(), grant_type: "client_credentials", scope: "consents" }),
  );
  const ccToken = String((JSON.parse(ccResponse.body) as Record<string, string>).access_token);
  const panels = new Map<string, PanelSession>();
  for (const consent of approved.consents) {
    if (!panels.has(consent.document.number)) panels.set(consent.document.number, await openPanel(ctx, consent.document));
  }
  const revocationPath = new URL(ctx.discovery.revocation_endpoint as string).pathname;
  const won: Record<string, number> = {};
  const parallelApprovals = approveMany(ctx, tp, consumers, APPROVALS / 2, 13);
  for (let start = 0; start < approved.consents.length; start += REVOCATION_WAVE) {
    const wave = approved.consents.slice(start, start + REVOCATION_WAVE);
    await Promise.all(
      wave.flatMap((consent) => {
        const panel = panels.get(consent.document.number)!;
        const deletePath = `/open-finance/consents/${consent.consentId}`;
        const tokenRevocation = (token: string, hint: string) => () =>
          pool.send("POST", revocationPath, { "content-type": "application/x-www-form-urlencoded" }, formBody({ ...signer.clientAuthForm(), token, token_type_hint: hint })).then((r) => `oauth revocation (${hint}) ${r.status}`);
        const actions: (() => Promise<string>)[] = [
          ...Array.from({ length: 2 }, () => () => panelRevoke(ctx, panel, consent.consentId).then((r) => `consumer panel ${r.status} ${r.location.split("resultado=")[1] ?? ""}`)),
          ...Array.from({ length: 2 }, () => () =>
            pool
              .send("DELETE", deletePath, { authorization: `DPoP ${ccToken}`, dpop: signer.dpopProof("DELETE", `${ctx.cfg.apiUrl}${deletePath}`, ccToken) })
              .then((r) => `third party DELETE ${r.status} ${r.status === 200 ? "" : (JSON.parse(r.body) as { error?: string }).error}`),
          ),
          ...Array.from({ length: 2 }, () => () => ctx.admin.post(`/consents/${consent.consentId}/revoke`, { reason: "Revocación simultánea de la prueba de estrés" }).then((r) => `admin ${r.status} ${r.status === 200 ? "" : r.body.error}`)),
          tokenRevocation(consent.accessToken, "access_token"),
          tokenRevocation(consent.refreshToken, "refresh_token"),
        ];
        return actions.map((action) => action().then(count));
      }),
    );
  }
  const parallel = await parallelApprovals;
  out(`  . answers: ${JSON.stringify(statuses)}`);
  out(`  . approvals running at the same time: ${parallel.consents.length} granted, failures ${JSON.stringify(parallel.failures)}`);
  check("no revocation request answered 5xx", !Object.keys(statuses).some((key) => / 5\d\d/.test(key)), statuses);
  check("the parallel approvals all succeeded", parallel.consents.length === APPROVALS / 2, parallel.consents.length);

  const changes = psql(`SELECT consent_id, string_agg(COALESCE(from_status::text,'none') || '>' || to_status::text, ',' ORDER BY occurred_at, id), COUNT(*) FILTER (WHERE to_status = 'REVOKED'), MAX(actor) FILTER (WHERE to_status = 'REVOKED'), MAX(reason) FILTER (WHERE to_status = 'REVOKED') FROM consent_status_changes WHERE consent_id IN (${inList(ids)}) GROUP BY consent_id`);
  for (const row of changes) won[`${row[3]?.replace(/:.*/, "")} (${row[4]})`] = (won[`${row[3]?.replace(/:.*/, "")} (${row[4]})`] ?? 0) + 1;
  out(`  . who revoked each consent: ${JSON.stringify(won)}`);
  check("exactly one REVOKED transition per consent", changes.length === ids.length && changes.every((row) => row[2] === "1"), { consents: changes.length, revoked_counts: [...new Set(changes.map((row) => row[2]))] });
  check("every history is none>REQUESTED, REQUESTED>ACTIVE, ACTIVE>REVOKED", changes.every((row) => row[1] === "none>REQUESTED,REQUESTED>ACTIVE,ACTIVE>REVOKED"), [...new Set(changes.map((row) => row[1]))]);
  check("every consent ended REVOKED", psql(`SELECT DISTINCT status FROM consents WHERE id IN (${inList(ids)})`).map((row) => row[0]).join() === "REVOKED");
  const notifications = psql(`SELECT c.id, COUNT(n.id), MAX(s.actor) FROM consents c JOIN consent_status_changes s ON s.consent_id = c.id AND s.to_status = 'REVOKED' LEFT JOIN consent_notifications n ON n.consent_id = c.id AND n.consent_status = 'REVOKED' WHERE c.id IN (${inList(ids)}) GROUP BY c.id`);
  const wrongNotifications = notifications.filter(([, n, actor]) => {
    const notified = Number(n);
    const expected = actor === "consumer" || actor!.startsWith("admin:") ? 1 : 0;
    return notified !== expected;
  });
  check("one notification when the consumer or the entity revoked, none when the third party did", wrongNotifications.length === 0, { checked: notifications.length, wrong: wrongNotifications.length });
  const deadline = Date.now() + 60_000;
  let pending = 1;
  while (pending > 0 && Date.now() < deadline) {
    pending = Number(psql(`SELECT COUNT(*) FROM consent_notifications WHERE consent_id IN (${inList(ids)}) AND status <> 'DELIVERED'`)[0]![0]);
    if (pending > 0) await new Promise((resolve) => setTimeout(resolve, 1000));
  }
  const delivered = psql(`SELECT COUNT(*), COUNT(DISTINCT n.id), (SELECT COUNT(*) FROM access_log a WHERE a.event_type = 'notification.delivered' AND a.consent_id IN (${inList(ids)})) FROM consent_notifications n WHERE n.consent_id IN (${inList(ids)}) AND n.status = 'DELIVERED'`)[0]!;
  check("every notification was delivered, with one notification.delivered entry each", pending === 0 && delivered[0] === delivered[2], { delivered: delivered[0], entries: delivered[2], pending });
  const grants = psql(`SELECT grant_id FROM consents WHERE id IN (${inList(ids)}) AND grant_id IS NOT NULL`).map((row) => row[0]!);
  const leftovers = Number(psql(`SELECT COUNT(*) FROM oidc_payloads WHERE grant_id IN (${inList(grants)}) OR (type = 'Grant' AND id IN (${inList(grants)}))`)[0]![0]);
  check("no grant, token or code of a revoked consent is left", leftovers === 0, leftovers);
  const revokedEntries = psql(`SELECT consent_id, COUNT(*) FROM access_log WHERE event_type = 'consent.revoked' AND outcome = 'ALLOWED' AND consent_id IN (${inList(ids)}) GROUP BY consent_id`);
  check("one consent.revoked entry per consent in the chain", revokedEntries.length === ids.length && revokedEntries.every((row) => row[1] === "1"));
  const verification = await verifyChain(ctx);
  const shape = chainShape();
  check("chain intact", verification.intact, { checked: verification.checked });
  check("sequences are contiguous (count = max = distinct)", shape.entries === shape.maxSequence && shape.distinct === shape.entries, shape);
  pool.close();
}
