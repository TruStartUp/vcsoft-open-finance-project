import { randomBytes } from "node:crypto";
import { performance } from "node:perf_hooks";
import { ConsumerBrowser, expectPage, findForm, type HtmlForm, type Navigation } from "../src/browser-client.js";
import { ThirdPartyClient, pkce } from "../src/third-party.js";
import { DETAIL_DATATYPES, REDIRECT_URI, type Ctx, type StressConsent, type StressThirdParty } from "./lib.js";

export interface SandboxConsumer {
  document_type: string;
  document_number: string;
  given_names: string;
  family_names: string;
  consumer_loans: number;
  deposit_accounts: number;
}

export interface FlowTimings {
  par: number;
  authorize: number;
  login: number;
  approve: number;
  exchange: number;
  total: number;
}

export interface FlowResult {
  consent?: StressConsent;
  timings: FlowTimings;
  failedAt?: string;
  status?: number;
  detail?: string;
}

export const detail = () => ({
  type: "customer_data_access",
  actions: ["read"],
  datatypes: DETAIL_DATATYPES,
  purpose: "personal_finance_management",
  purpose_description: "Mostrarte en un solo lugar tus productos financieros",
  expires_at: new Date(Date.now() + 30 * 86_400_000).toISOString(),
});

export async function sandboxConsumers(ctx: Ctx): Promise<SandboxConsumer[]> {
  return ((await (await fetch(`${ctx.cfg.apiUrl}/sandbox/consumers`)).json()) as { data: SandboxConsumer[] }).data;
}

export function clientFor(ctx: Ctx, tp: StressThirdParty): ThirdPartyClient {
  return new ThirdPartyClient(ctx.cfg.apiUrl, ctx.discovery, tp.clientId, tp.keys);
}

/** Reaches the consent screen for a new consent: PAR, authorization request and simulated sign-in. */
export async function reachConsentScreen(ctx: Ctx, tp: StressThirdParty, consumer: SandboxConsumer, timings: Partial<FlowTimings>) {
  const client = clientFor(ctx, tp);
  const { verifier, challenge } = pkce();
  let t = performance.now();
  const par = await client.pushAuthorizationRequest({
    redirect_uri: REDIRECT_URI,
    scope: "openid offline_access customer_data consents",
    prompt: "consent",
    state: randomBytes(12).toString("base64url"),
    code_challenge: challenge,
    code_challenge_method: "S256",
    authorization_details: JSON.stringify([detail()]),
  });
  timings.par = performance.now() - t;
  if (par.status !== 201) return { failedAt: "par", status: par.status, detail: String(par.body.error ?? "") };
  const browser = new ConsumerBrowser(ctx.cfg.apiUrl);
  t = performance.now();
  const login = expectPage(await browser.open(client.authorizationUrl(String(par.body.request_uri))));
  timings.authorize = performance.now() - t;
  if (login.status !== 200) return { failedAt: "authorize", status: login.status };
  t = performance.now();
  const screen = expectPage(
    await browser.submit(findForm(login.html, "Continuar"), { document_type: consumer.document_type, document_number: consumer.document_number }),
  );
  timings.login = performance.now() - t;
  if (screen.status !== 200 || !screen.html.includes("Autorizar")) return { failedAt: "login", status: screen.status };
  return { client, browser, verifier, approve: findForm(screen.html, "Autorizar", /\/confirm$/) };
}

export function codeFrom(navigation: Navigation): string | null {
  if (navigation.kind !== "external" || !navigation.location.startsWith(REDIRECT_URI)) return null;
  return new URL(navigation.location).searchParams.get("code");
}

export async function exchange(client: ThirdPartyClient, code: string, verifier: string, consumer: SandboxConsumer) {
  const token = await client.exchangeCode(code, verifier, REDIRECT_URI);
  if (token.status !== 200) return { status: token.status, error: String(token.body.error ?? "") };
  const granted = (token.body.authorization_details ?? [])[0] ?? {};
  const consent: StressConsent = {
    consentId: String(granted.consent_id),
    subjectId: null,
    document: { type: consumer.document_type, number: consumer.document_number },
    accessToken: String(token.body.access_token),
    refreshToken: String(token.body.refresh_token),
    obtainedAt: Date.now(),
  };
  return { status: 200, consent };
}

/** Full consent flow as a third party and a consumer would run it, timing each step. */
export async function grantConsent(ctx: Ctx, tp: StressThirdParty, consumer: SandboxConsumer): Promise<FlowResult> {
  const timings: Partial<FlowTimings> = {};
  const started = performance.now();
  const reached = await reachConsentScreen(ctx, tp, consumer, timings);
  const done = (result: Omit<FlowResult, "timings">): FlowResult => ({ ...result, timings: { ...timings, total: performance.now() - started } as FlowTimings });
  if ("failedAt" in reached) return done(reached);
  let t = performance.now();
  const decided = await reached.browser.submit(reached.approve as HtmlForm);
  timings.approve = performance.now() - t;
  const code = codeFrom(decided);
  if (!code) return done({ failedAt: "approve", status: decided.kind === "page" ? decided.page.status : 0 });
  t = performance.now();
  const exchanged = await exchange(reached.client, code, reached.verifier, consumer);
  timings.exchange = performance.now() - t;
  if (!exchanged.consent) return done({ failedAt: "exchange", status: exchanged.status, detail: exchanged.error });
  return done({ consent: exchanged.consent });
}

export const receiverTarget = (ctx: Ctx) => `http://webhook-receiver:${ctx.cfg.receiverPort}/notifications`;

/** The third party points its notification_uri to the webhook receiver through self-management. */
export async function useReceiver(ctx: Ctx, tp: StressThirdParty): Promise<void> {
  const client = clientFor(ctx, tp);
  const token = await client.clientCredentials("applications");
  if (token.status !== 200) throw new Error(`applications token refused with ${token.status}`);
  const updated = await client.api("PATCH", "/open-finance/application", String(token.body.access_token), { body: { notification_uri: receiverTarget(ctx) } });
  if (updated.status !== 200) throw new Error(`notification_uri update refused with ${updated.status}: ${JSON.stringify(updated.body)}`);
}

export async function receiver(ctx: Ctx, path: string, body?: unknown): Promise<Record<string, any>> {
  const response = await fetch(`http://127.0.0.1:${ctx.cfg.receiverPort}${path}`, body === undefined ? {} : { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify(body) });
  return (await response.json()) as Record<string, any>;
}
