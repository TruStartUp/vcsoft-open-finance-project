import { generateKeyMaterial, publicPart, randomNit } from "../src/third-party.js";
import { grantConsent, sandboxConsumers } from "./flow.js";
import { REDIRECT_URI, check, closedLoop, fmt, heading, out, percentile, psql, saveState, type Ctx, type StressState, type StressThirdParty } from "./lib.js";

const THIRD_PARTIES = Number(process.env.STRESS_THIRD_PARTIES ?? 5);
const CONSENTS_PER_THIRD_PARTY = Number(process.env.STRESS_CONSENTS_PER_THIRD_PARTY ?? 20);
const SETUP_CONCURRENCY = 10;

export async function registerThirdParty(ctx: Ctx, label: string): Promise<StressThirdParty> {
  const keys = await generateKeyMaterial();
  const response = await fetch(`${ctx.cfg.apiUrl}/registry/third-parties`, {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({
      legal_name: `Tercero de Estrés ${label} S.A.S.`,
      tax_id: randomNit(),
      contact_email: `estres-${label.toLowerCase()}@tpp.example`,
      application: {
        client_name: `Aplicación de estrés ${label}`,
        redirect_uris: [REDIRECT_URI],
        grant_types: ["authorization_code", "refresh_token", "client_credentials"],
        jwks: { keys: [publicPart(keys.signing)] },
      },
    }),
  });
  const body = (await response.json()) as Record<string, any>;
  if (response.status !== 201) throw new Error(`registration failed with ${response.status}: ${JSON.stringify(body)}`);
  const enabled = await ctx.admin.post(`/third-parties/${body.id}/enable`, { reason: "Tercero de la prueba de estrés" });
  if (enabled.status !== 200) throw new Error(`enable failed with ${enabled.status}`);
  return { thirdPartyId: String(body.id), clientId: String(body.applications[0].client_id), keys, consents: [] };
}

export async function setup(ctx: Ctx): Promise<void> {
  heading(`Setup: ${THIRD_PARTIES} third parties with ${CONSENTS_PER_THIRD_PARTY} consents each`);
  const consumers = await sandboxConsumers(ctx);
  out(`  . ${consumers.length} simulated consumers available`);
  const state: StressState = { createdAt: new Date().toISOString(), thirdParties: [] };
  for (let index = 0; index < THIRD_PARTIES; index += 1) {
    state.thirdParties.push(await registerThirdParty(ctx, String.fromCharCode(65 + index)));
  }
  check("third parties registered and enabled", state.thirdParties.length === THIRD_PARTIES, state.thirdParties.length);

  const jobs = state.thirdParties.flatMap((tp, tpIndex) =>
    Array.from({ length: CONSENTS_PER_THIRD_PARTY }, (_unused, index) => ({ tp, consumer: consumers[(tpIndex * CONSENTS_PER_THIRD_PARTY + index) % consumers.length]! })),
  );
  const totals: number[] = [];
  const failures: string[] = [];
  let next = 0;
  await closedLoop({
    concurrency: SETUP_CONCURRENCY,
    totalRequests: jobs.length,
    async next(worker) {
      const job = jobs[next++]!;
      const result = await grantConsent(ctx, job.tp, job.consumer);
      totals.push(result.timings.total);
      if (result.consent) job.tp.consents.push(result.consent);
      else failures.push(`${result.failedAt}:${result.status}:${result.detail ?? ""}`);
      return { worker, tag: "flow", requestId: "", status: result.consent ? 200 : 0, startedAt: 0, endedAt: 0, ms: result.timings.total };
    },
  });
  const ids = state.thirdParties.flatMap((tp) => tp.consents.map((consent) => consent.consentId));
  const subjects = new Map(psql(`SELECT id, subject_id FROM consents WHERE id IN (${ids.map((id) => `'${id}'`).join(",")})`).map(([id, subject]) => [id!, subject!]));
  for (const tp of state.thirdParties) for (const consent of tp.consents) consent.subjectId = subjects.get(consent.consentId) ?? null;
  saveState(state);
  const sorted = [...totals].sort((a, b) => a - b);
  out(`  . full consent flows: ${totals.length}, concurrency ${SETUP_CONCURRENCY}, p50 ${fmt(percentile(sorted, 50))} ms, p95 ${fmt(percentile(sorted, 95))} ms`);
  check("every consent flow ended with a DPoP-bound token and a consent_id", failures.length === 0 && ids.length === jobs.length, { consents: ids.length, failures });
  check("every consent is active in the database", subjects.size === ids.length && Number(psql(`SELECT COUNT(*) FROM consents WHERE status='ACTIVE' AND id IN (${ids.map((id) => `'${id}'`).join(",")})`)[0]![0]) === ids.length);
}
