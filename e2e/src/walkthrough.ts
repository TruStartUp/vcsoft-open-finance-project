import { randomBytes } from "node:crypto";
import { createLocalJWKSet, jwtVerify, type JSONWebKeySet } from "jose";
import { ConsumerBrowser, expectPage, findForm, parseForms, textOf, type Navigation, type Page } from "./browser-client.js";
import { REPO_DIR, loadConfig, readAdminToken, type E2eConfig } from "./config.js";
import { CheckFailed, Reporter, short, shortId } from "./report.js";
import { AdminClient, StateStore, apiLogLines, docker, sleep, waitFor } from "./support.js";
import { ThirdPartyClient, generateKeyMaterial, pkce, publicPart, randomNit, type Discovery, type JsonResponse } from "./third-party.js";

const REDIRECT_URI = "https://app.comparador.example/callback";
const ADMIN_ACTOR = "funcionario.recorrido";
const DAY_MS = 86_400_000;
const NOTIFICATION_TIMEOUT_MS = 30_000;
const TOKEN_REFRESH_AFTER_MS = 200_000;

interface Ctx {
  r: Reporter;
  store: StateStore;
  cfg: E2eConfig;
  admin: AdminClient;
  discovery: Discovery;
}

interface Step {
  id: string;
  run(ctx: Ctx): Promise<void>;
}

interface ConsentTokens {
  consentId: string;
  accessToken: string;
  refreshToken: string;
  obtainedAt: number;
  detail: Record<string, unknown>;
}

const data = (ctx: Ctx) => ctx.store.data;
const tpp = (ctx: Ctx) => new ThirdPartyClient(ctx.cfg.apiUrl, ctx.discovery, data(ctx).clientId, data(ctx).keys);
const errorOf = (response: JsonResponse) => String(response.body.error ?? "");
const receiverUrl = (ctx: Ctx) => `http://127.0.0.1:${ctx.cfg.receiverPort}`;
const consentOf = (ctx: Ctx, key: "products" | "portability") => data(ctx).consents[key] as ConsentTokens;

const maskPath = (path: string) => path.replace(/\/(interaction|oauth\/auth)\/([\w-]{6})[\w-]+/g, "/$1/$2...");

function maskDocument(type: string, number: string) {
  return `${type} ***${number.slice(-3)}`;
}

async function freshConsentToken(ctx: Ctx, key: "products" | "portability"): Promise<string> {
  const consent = consentOf(ctx, key);
  if (Date.now() - consent.obtainedAt < TOKEN_REFRESH_AFTER_MS) return consent.accessToken;
  const refreshed = await tpp(ctx).refresh(consent.refreshToken);
  ctx.r.check(`refresh token renews the ${key} access token after a pause`, refreshed.status === 200, refreshed.status);
  consent.accessToken = refreshed.body.access_token;
  consent.refreshToken = refreshed.body.refresh_token ?? consent.refreshToken;
  consent.obtainedAt = Date.now();
  ctx.store.save();
  return consent.accessToken;
}

async function clientCredentials(ctx: Ctx, scope: string): Promise<string> {
  const response = await tpp(ctx).clientCredentials(scope);
  ctx.r.check(`client_credentials token with the ${scope} scope`, response.status === 200 && response.body.token_type === "DPoP", {
    status: response.status,
    token_type: response.body.token_type,
    scope: response.body.scope,
    access_token: short(response.body.access_token),
  });
  return String(response.body.access_token);
}

function refusalReasons(ctx: Ctx, since: string): string[] {
  return apiLogLines(ctx.cfg.apiContainer, since)
    .filter((line) => line.clientId === data(ctx).clientId && typeof line.detail === "string")
    .map((line) => `${line.event}:${line.detail}`);
}

function panelStatus(html: string, consentId: string): string | null {
  const match = new RegExp(`aria-labelledby="c-${consentId}"[\\s\\S]*?<span class="status">([^<]+)</span>`).exec(html);
  return match ? match[1]! : null;
}

async function consumerSignIn(ctx: Ctx, browser: ConsumerBrowser, page: Page): Promise<Navigation> {
  const consumer = data(ctx).consumer;
  const form = findForm(page.html, "Continuar");
  ctx.r.check("the sign-in form carries an anti-forgery token", Boolean(form.fields.csrf_token), short(form.fields.csrf_token, 6));
  return browser.submit(form, { document_type: consumer.document_type, document_number: consumer.document_number });
}

async function openPanel(ctx: Ctx): Promise<{ browser: ConsumerBrowser; page: Page }> {
  const browser = new ConsumerBrowser(ctx.cfg.apiUrl);
  const login = expectPage(await browser.open("/consumer/authorizations"));
  ctx.r.check("the panel asks an anonymous visitor to sign in first", login.url.endsWith("/consumer/login") && login.status === 200, login.redirects);
  const panel = expectPage(await consumerSignIn(ctx, browser, login));
  ctx.r.check("signed in, the consumer lands on Mis autorizaciones", panel.status === 200 && panel.url.endsWith("/consumer/authorizations") && panel.html.includes("<h1>Mis autorizaciones</h1>"), panel.url.replace(ctx.cfg.apiUrl, ""));
  return { browser, page: panel };
}

async function waitForNotification(ctx: Ctx, consentId: string, status: string): Promise<Record<string, any>> {
  const started = Date.now();
  const { value } = await waitFor(async () => {
    const response = await fetch(`${receiverUrl(ctx)}/received`);
    const received = ((await response.json()) as { data: Record<string, any>[] }).data;
    return received.find((record) => {
      const event = record.verified ? Object.values(record.claims.events as Record<string, any>)[0] : undefined;
      return event?.consent_id === consentId && event.status === status;
    });
  }, NOTIFICATION_TIMEOUT_MS);
  ctx.r.check(`the receiver got a notification that consent ${shortId(consentId)} is ${status}`, value !== undefined, value ? `after ${Date.now() - started} ms of polling` : "timed out");
  return value!;
}

async function verifyNotification(ctx: Ctx, record: Record<string, any>, consentId: string, status: string, reason: string): Promise<void> {
  const { r, cfg } = ctx;
  const event = Object.entries(record.claims.events as Record<string, any>)[0]!;
  r.check("the receiver verified the signature against the module's notification JWKS", record.verified === true, record.header);
  r.equal("content type is application/secevent+jwt", record.content_type, "application/secevent+jwt");
  r.equal("JOSE header typ", record.header.typ, "secevent+jwt");
  r.equal("issuer is the module", record.claims.iss, cfg.apiUrl);
  r.equal("audience is this third party's client_id", record.claims.aud, data(ctx).clientId);
  r.equal("event type", event[0], `${cfg.apiUrl}/open-finance/events/consent-status-changed`);
  r.equal("event payload", { consent_id: event[1].consent_id, status: event[1].status, reason: event[1].reason }, { consent_id: consentId, status, reason });

  const jwks = (await (await fetch(`${cfg.apiUrl}/open-finance/notifications/jwks`)).json()) as JSONWebKeySet;
  r.check("the signing kid is published at /open-finance/notifications/jwks", jwks.keys.some((key) => key.kid === record.header.kid), record.header.kid);
  const verified = await jwtVerify(record.token, createLocalJWKSet(jwks), { issuer: cfg.apiUrl, audience: data(ctx).clientId, typ: "secevent+jwt" }).then(
    () => true,
    () => false,
  );
  r.check("an independent verification by the third party (jose, same JWKS) also accepts it", verified);

  const notifications = await ctx.admin.get(`/consent-notifications?consent_id=${consentId}`);
  const row = (notifications.body.data as Record<string, any>[]).find((item) => item.notification_id === record.claims.jti);
  r.check("the outbox row with the same jti is delivered", row?.status === "delivered", row && { status: row.status, attempts: row.attempts, last_response_status: row.last_response_status });
}

async function grantConsent(ctx: Ctx, n: string, detail: Record<string, unknown>, label: string): Promise<ConsentTokens> {
  const { r, cfg } = ctx;
  const client = tpp(ctx);
  const consumer = data(ctx).consumer;

  r.step(`${n}.1`, `${label}: pushed authorization request (PAR) with PKCE, private_key_jwt and DPoP`, "the third party asks for a consent through the back channel, authenticated with its own key, with the consent expressed as authorization_details");
  const { verifier, challenge } = pkce();
  const state = randomBytes(12).toString("base64url");
  r.info(`authorization_details: ${JSON.stringify([detail])}`);
  const par = await client.pushAuthorizationRequest({
    redirect_uri: REDIRECT_URI,
    scope: "openid offline_access customer_data consents",
    prompt: "consent",
    state,
    code_challenge: challenge,
    code_challenge_method: "S256",
    authorization_details: JSON.stringify([detail]),
  });
  r.check("PAR accepted", par.status === 201, { status: par.status, request_uri: short(par.body.request_uri, 30), expires_in: par.body.expires_in });

  r.step(`${n}.2`, `${label}: the consumer signs in and approves on the real consent screen`, "consent is prior, express and informed: the screen shows who asks, which data, what for and until when, and only an explicit action authorizes");
  const browser = new ConsumerBrowser(cfg.apiUrl);
  let page = expectPage(await browser.open(client.authorizationUrl(par.body.request_uri)));
  r.info(`redirects followed: ${page.redirects.map(maskPath).join(" -> ")}`);
  if (parseForms(page.html).some((form) => form.buttons.includes("Continuar"))) {
    r.check("the authorization request lands on the simulated sign-in", page.status === 200 && page.html.includes("Identifícate"), maskPath(page.url.replace(cfg.apiUrl, "")));
    r.info(`consumer signs in with ${maskDocument(consumer.document_type, consumer.document_number)}`);
    page = expectPage(await consumerSignIn(ctx, browser, page));
  }
  r.check("the consent screen is shown", page.status === 200 && page.html.includes("¿Autorizas a"), maskPath(page.url.replace(cfg.apiUrl, "")));
  const csp = page.headers.get("content-security-policy") ?? "";
  r.check("the screen is served with a restrictive CSP and no-store", csp.includes("default-src 'none'") && page.headers.get("cache-control") === "no-store", csp);
  const text = textOf(page.html);
  r.check("it names the third party, its NIT and its application", text.includes(data(ctx).legalName) && text.includes(data(ctx).taxId) && text.includes(data(ctx).clientName));
  const shown = [...page.html.matchAll(/<li><strong>([^<]+)\.<\/strong>/g)].map((match) => match[1]);
  r.info(`data categories shown: ${shown.join(" | ")}`);
  r.check("it lists one plain-language entry per requested category", shown.length === (detail.datatypes as string[]).length, shown.length);
  r.check("it shows the purpose description", text.includes(String(detail.purpose_description)));
  const until = /<time datetime="([^"]+)"/.exec(page.html)?.[1];
  r.equal("it shows the validity end the third party requested", until, new Date(String(detail.expires_at)).toISOString());
  r.check("it shows no personal data of the consumer", !page.html.includes(consumer.document_number) && !page.html.includes(consumer.family_names));
  const approve = findForm(page.html, "Autorizar", /\/confirm$/);
  r.check("both actions exist: Autorizar and No autorizar", parseForms(page.html).some((form) => form.buttons.includes("No autorizar")));
  const decided = await browser.submit(approve);
  r.check("approving redirects back to the third party", decided.kind === "external" && decided.location.startsWith(REDIRECT_URI), decided.kind === "external" ? decided.redirects.map((hop) => maskPath(hop.split("?")[0]!)) : decided.page.status);
  const callback = new URL((decided as { location: string }).location);
  r.equal("state is returned unchanged", callback.searchParams.get("state"), state);
  r.equal("iss identifies the authorization server (RFC 9207)", callback.searchParams.get("iss"), ctx.discovery.issuer);
  const code = callback.searchParams.get("code") ?? "";
  r.check("an authorization code is returned", code.length > 20, short(code));

  r.step(`${n}.3`, `${label}: code exchange for a DPoP-bound token`, "the code only becomes a token for the client that pushed the request, with its PKCE verifier and the same DPoP key");
  const token = await client.exchangeCode(code, verifier, REDIRECT_URI);
  const granted = (token.body.authorization_details ?? [])[0] ?? {};
  r.check("token endpoint answers 200", token.status === 200, token.status === 200 ? undefined : token.body);
  r.check("token_type is DPoP and lives 5 minutes", token.body.token_type === "DPoP" && token.body.expires_in === 300, { token_type: token.body.token_type, expires_in: token.body.expires_in });
  r.info(`access_token ${short(token.body.access_token)}, refresh_token ${short(token.body.refresh_token)}, scope "${token.body.scope}"`);
  r.check("a refresh token is issued (offline_access with prompt=consent)", typeof token.body.refresh_token === "string");
  r.check("the token carries the approved authorization_details with its consent_id", typeof granted.consent_id === "string", { consent_id: granted.consent_id, datatypes: granted.datatypes, purpose: granted.purpose });
  r.equal("approved categories are exactly the requested ones", granted.datatypes, detail.datatypes);

  return { consentId: granted.consent_id, accessToken: token.body.access_token, refreshToken: token.body.refresh_token, obtainedAt: Date.now(), detail };
}

const steps: Step[] = [
  {
    id: "0",
    async run({ r, cfg, discovery }) {
      r.step("0", "Preflight: the stack answers and publishes its security profile", "the walkthrough talks to the running stack exactly as an outside party would, starting from discovery");
      const health = await fetch(`${cfg.apiUrl}/health`);
      r.check("API /health", health.status === 200, await health.json());
      const portal = await fetch(`${cfg.portalUrl}/healthz`);
      r.check("portal /healthz", portal.status === 200, (await portal.text()).trim());
      r.equal("issuer", discovery.issuer, `${cfg.apiUrl}/oauth`);
      r.check("PAR is required", discovery.require_pushed_authorization_requests === true);
      r.equal("client authentication", discovery.token_endpoint_auth_methods_supported, ["private_key_jwt"]);
      r.equal("PKCE methods", discovery.code_challenge_methods_supported, ["S256"]);
      r.check("DPoP algorithms", Array.isArray(discovery.dpop_signing_alg_values_supported), discovery.dpop_signing_alg_values_supported);
      r.check("authorization_details types", Array.isArray(discovery.authorization_details_types_supported) && (discovery.authorization_details_types_supported as string[]).includes("customer_data_access"), discovery.authorization_details_types_supported);
    },
  },
  {
    id: "1.1",
    async run(ctx) {
      const { r, cfg, store } = ctx;
      r.step("1.1", "Section 7.1: a new third party requests enablement through the public route", "anyone can apply, with public keys only; the third party starts pending and gets its client_id");
      const keys = await generateKeyMaterial();
      const taxId = randomNit();
      const legalName = "Comparador Financiero de Pruebas S.A.S.";
      const clientName = "Comparador de Créditos";
      r.info(`generated a PS256 key for client authentication (kid ${shortId(keys.signing.kid)}) and an ES256 key for DPoP; private parts stay with the third party`);
      const response = await fetch(`${cfg.apiUrl}/registry/third-parties`, {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({
          legal_name: legalName,
          tax_id: taxId,
          contact_email: "integraciones@comparador.example",
          application: {
            client_name: clientName,
            redirect_uris: [REDIRECT_URI],
            grant_types: ["authorization_code", "refresh_token", "client_credentials"],
            jwks: { keys: [publicPart(keys.signing)] },
          },
        }),
      });
      const body = (await response.json()) as Record<string, any>;
      r.check("POST /registry/third-parties answers 201", response.status === 201, response.status === 201 ? undefined : body);
      r.equal("the third party starts pending", body.status, "pending");
      const application = body.applications[0];
      r.check("its first application has a client_id", typeof application.client_id === "string", application.client_id);
      r.equal("token endpoint authentication", application.token_endpoint_auth_method, "private_key_jwt");
      r.check("the stored JWKS holds no private members", !JSON.stringify(application.jwks).includes('"d"'));
      Object.assign(store.data, { keys, taxId, legalName, clientName, thirdPartyId: body.id, clientId: application.client_id, consents: {} });
      r.info(`third party ${shortId(body.id)}, NIT ${taxId}, client_id ${application.client_id}`);
    },
  },
  {
    id: "1.2",
    async run(ctx) {
      const { r } = ctx;
      r.step("1.2", "Section 7.1: a token request before enablement fails with the right reason", "the authorization server only knows enabled third parties: a pending one gets the standard invalid_client, and the reason is recorded on the server");
      const since = new Date(Date.now() - 1000).toISOString();
      const client = tpp(ctx);
      const token = await client.clientCredentials("consents");
      r.check("client_credentials is refused with 401 invalid_client", token.status === 401 && errorOf(token) === "invalid_client", { status: token.status, error: errorOf(token), error_description: token.body.error_description });
      const par = await client.pushAuthorizationRequest({ redirect_uri: REDIRECT_URI, scope: "openid customer_data", code_challenge: pkce().challenge, code_challenge_method: "S256" });
      r.check("a pushed authorization request is refused the same way", par.status === 401 && errorOf(par) === "invalid_client", { status: par.status, error: errorOf(par) });
      await sleep(500);
      const reasons = refusalReasons(ctx, since);
      r.info(`API log entries for this client: ${reasons.join(", ")}`);
      r.check("the API log records third_party_pending for both refusals", reasons.filter((reason) => reason.endsWith(":third_party_pending")).length >= 2);
    },
  },
  {
    id: "1.3",
    async run(ctx) {
      const { r, admin } = ctx;
      r.step("1.3", "Section 7.1: the administrator enables the third party with the admin token", "only the entity enables a third party, the decision is attributed to an officer and kept in the status history");
      const anonymous = await fetch(`${ctx.cfg.apiUrl}/admin/third-parties?status=pending`);
      r.check("without the admin token the admin API answers 401", anonymous.status === 401, ((await anonymous.json()) as Record<string, unknown>).error);
      const pending = await admin.get("/third-parties?status=pending");
      r.check("the pending list includes the new third party", (pending.body.data as Record<string, any>[]).some((item) => item.id === data(ctx).thirdPartyId), `${pending.body.data.length} pending`);
      const enabled = await admin.post(`/third-parties/${data(ctx).thirdPartyId}/enable`, { reason: "Documentación revisada en el recorrido de punta a punta" });
      r.check("POST /admin/third-parties/:id/enable answers 200", enabled.status === 200, { status: enabled.body.status, status_reason: enabled.body.status_reason });
      const detail = await admin.get(`/third-parties/${data(ctx).thirdPartyId}`);
      const history = (detail.body.status_history as Record<string, any>[]).map((change) => `${change.from ?? "(none)"}->${change.to} by ${change.actor}`);
      r.check("the history shows pending -> enabled by the officer", history.some((entry) => entry === `pending->enabled by admin:${ADMIN_ACTOR}`), history);
    },
  },
  {
    id: "1.4",
    async run(ctx) {
      const { r, cfg } = ctx;
      r.step("1.4", "Section 7.1: credentials work once enabled, and the sandbox offers test consumers", "the same keys that were refused now get a DPoP-bound token; the third party tries its integration against simulated data");
      const token = await clientCredentials(ctx, "applications");
      const own = await tpp(ctx).api("GET", "/open-finance/application", token);
      r.check("GET /open-finance/application shows the third party enabled", own.status === 200 && own.body.third_party.status === "enabled", { status: own.status, third_party_status: own.body.third_party?.status, client_id: own.body.client_id });
      const sandbox = (await (await fetch(`${cfg.apiUrl}/sandbox/consumers`)).json()) as { data_source: string; data: Record<string, any>[] };
      r.equal("the sandbox runs on the simulated data source", sandbox.data_source, "simulated");
      const consumer = sandbox.data.find((item) => item.deposit_accounts > 0 && item.consumer_loans > 1) ?? sandbox.data.find((item) => item.deposit_accounts > 0 && item.consumer_loans > 0);
      r.check("a test consumer with deposit accounts and consumer loans is available", consumer !== undefined, consumer && { document: maskDocument(consumer.document_type, consumer.document_number), deposit_accounts: consumer.deposit_accounts, consumer_loans: consumer.consumer_loans });
      data(ctx).consumer = consumer;
    },
  },
  {
    id: "2",
    async run(ctx) {
      const detail = {
        type: "customer_data_access",
        actions: ["read"],
        datatypes: ["deposit_accounts", "consumer_loans"],
        purpose: "personal_finance_management",
        purpose_description: "Mostrarte en un solo lugar tus cuentas y créditos de consumo",
        expires_at: new Date(Date.now() + 90 * DAY_MS).toISOString().replace(/\.\d{3}Z$/, "Z"),
      };
      const consent = await grantConsent(ctx, "2", detail, "Section 7.2, product data consent");
      data(ctx).consents.products = consent;
      ctx.store.save();

      const { r } = ctx;
      r.step("2.4", "Section 7.2: the third party reads back the active consent", "the consent manager answers the third party with an active authorization and its terms");
      const read = await tpp(ctx).api("GET", `/open-finance/consents/${consent.consentId}`, consent.accessToken);
      r.check("GET /open-finance/consents/:id answers 200", read.status === 200, read.status === 200 ? 200 : { status: read.status, error: errorOf(read), description: read.body.error_description });
      r.equal("status, purpose and categories", [read.body.status, read.body.purpose, read.body.data_categories], ["active", detail.purpose, detail.datatypes]);
      r.equal("validity end", read.body.expires_at, new Date(detail.expires_at).toISOString());
    },
  },
  {
    id: "3.1",
    async run(ctx) {
      const { r } = ctx;
      r.step("3.1", "Section 7.3: the third party reads the consented product data", "data leaves the module only under an active consent, through the adaptation layer, and only the consented categories");
      const token = await freshConsentToken(ctx, "products");
      const consent = consentOf(ctx, "products");
      const products = await tpp(ctx).api("GET", "/open-finance/products", token);
      r.check("GET /open-finance/products answers 200", products.status === 200, products.status);
      r.equal("served by the exchange profile", products.headers.get("exchange-profile"), "base-0.1");
      r.equal("meta names the consent", products.body.meta?.consent_id, consent.consentId);
      r.equal("only the consented categories come back", Object.keys(products.body.data).sort(), ["consumer_loans", "deposit_accounts"]);
      const loans = products.body.data.consumer_loans as Record<string, any>[];
      r.check("deposit accounts and consumer loans of the test consumer", products.body.data.deposit_accounts.length === data(ctx).consumer.deposit_accounts && loans.length === data(ctx).consumer.consumer_loans, { deposit_accounts: products.body.data.deposit_accounts.length, consumer_loans: loans.length, loan_statuses: loans.map((loan) => loan.status) });
      const loan = loans.find((item) => item.status !== "paid_off");
      r.check("one loan is still outstanding (it will be the portability candidate)", loan !== undefined, loan && { consumer_loan_id: shortId(loan.consumer_loan_id), product: loan.product, status: loan.status });
      data(ctx).loanId = loan!.consumer_loan_id;
      const one = await tpp(ctx).api("GET", `/open-finance/products/consumer-loans/${encodeURIComponent(loan!.consumer_loan_id)}`, token);
      r.check("the loan detail includes its conditions", one.status === 200 && ["annual_effective_rate", "term_months", "installment_amount", "next_payment_date"].every((field) => field in one.body.data), { status: one.status, rate_type: one.body.data?.rate_type, term_months: one.body.data?.term_months });
    },
  },
  {
    id: "3.2",
    async run(ctx) {
      const { r } = ctx;
      r.step("3.2", "Section 7.3: requests outside the consent or without the bound key are refused", "a category the consumer did not consent to is refused with its code, and the token is useless without the third party's DPoP key");
      const token = await freshConsentToken(ctx, "products");
      const client = tpp(ctx);
      const profile = await client.api("GET", "/open-finance/customer", token);
      r.check("GET /open-finance/customer answers 403 data_category_not_consented", profile.status === 403 && errorOf(profile) === "data_category_not_consented", { status: profile.status, error: errorOf(profile), details: profile.body.details });
      const narrowed = await client.api("GET", "/open-finance/products?categories=deposit_accounts,consumer_loans", token);
      r.check("a request within the consent still works", narrowed.status === 200, narrowed.status);
      const replayed = await client.api("GET", "/open-finance/products?categories=deposit_accounts,consumer_loans", token, { proof: narrowed.proof });
      r.check("replaying a used DPoP proof answers 401 invalid_dpop_proof", replayed.status === 401 && errorOf(replayed) === "invalid_dpop_proof", { status: replayed.status, error: errorOf(replayed), description: replayed.body.error_description });
      const thief = new ThirdPartyClient(ctx.cfg.apiUrl, ctx.discovery, data(ctx).clientId, await generateKeyMaterial());
      const stolen = await thief.api("GET", "/open-finance/products", token);
      r.check("the same token with someone else's DPoP key answers 401 invalid_token", stolen.status === 401 && errorOf(stolen) === "invalid_token", { status: stolen.status, error: errorOf(stolen), description: stolen.body.error_description });
      const bearer = await fetch(`${ctx.cfg.apiUrl}/open-finance/products`, { headers: { authorization: `Bearer ${token}` } });
      r.check("the token as a plain Bearer token answers 401", bearer.status === 401, ((await bearer.json()) as Record<string, unknown>).error);
    },
  },
  {
    id: "3.3",
    async run(ctx) {
      const { r, admin } = ctx;
      r.step("3.3", "Section 7.3: every access and refusal is in the access log", "traceability: who accessed what, when and under which consent, including the refused attempt");
      const consent = consentOf(ctx, "products");
      const entries = await admin.accessLog({ consent_id: consent.consentId });
      for (const entry of entries) r.info(`#${entry.sequence} ${entry.event_type} ${entry.outcome}${entry.reason ? ` (${entry.reason})` : ""}${entry.resource ? ` ${entry.resource}` : ""}`);
      const has = (type: string, outcome: string, extra: (entry: Record<string, any>) => boolean = () => true) => entries.some((entry) => entry.event_type === type && entry.outcome === outcome && extra(entry));
      r.check("consent.requested and consent.granted", has("consent.requested", "allowed") && has("consent.granted", "allowed"));
      r.check("token.issued for the authorization code", has("token.issued", "allowed", (entry) => entry.details?.grant_type === "authorization_code"));
      r.check("consent.read by the third party", has("consent.read", "allowed"));
      r.check("data.access allowed for GET /open-finance/products with both categories", has("data.access", "allowed", (entry) => entry.resource === "GET /open-finance/products" && entry.data_categories.length === 2));
      r.check("data.access allowed for the loan detail", has("data.access", "allowed", (entry) => entry.resource === "GET /open-finance/products/consumer-loans/:loanId"));
      r.check("data.access denied for GET /open-finance/customer with data_category_not_consented", has("data.access", "denied", (entry) => entry.resource === "GET /open-finance/customer" && entry.reason === "data_category_not_consented"));
      r.check("every entry names this third party", entries.every((entry) => entry.third_party_id === data(ctx).thirdPartyId), entries.length);
    },
  },
  {
    id: "4.1",
    async run(ctx) {
      const detail = {
        type: "customer_data_access",
        actions: ["read"],
        datatypes: ["consumer_loans", "consumer_loan_portability"],
        purpose: "credit_portability_assessment",
        purpose_description: "Estudiar el traslado de tu crédito de consumo a nuestra entidad",
        expires_at: new Date(Date.now() + 30 * DAY_MS).toISOString().replace(/\.\d{3}Z$/, "Z"),
      };
      data(ctx).consents.portability = await grantConsent(ctx, "4.1", detail, "Section 7.5, portability consent");
      ctx.store.save();
    },
  },
  {
    id: "4.2",
    async run(ctx) {
      const { r, admin } = ctx;
      r.step("4.2", "Section 7.5: the third party requests the portability package of a consumer loan", "the module delivers the loan's balance, rate, term and installment for the transfer study, and records the request");
      const token = await freshConsentToken(ctx, "portability");
      const consent = consentOf(ctx, "portability");
      const created = await tpp(ctx).api("POST", "/open-finance/portability-requests", token, { body: { consumer_loan_id: data(ctx).loanId } });
      const pack = created.body.data ?? {};
      r.check("POST /open-finance/portability-requests answers 201 with a Location", created.status === 201 && Boolean(created.headers.get("location")), { status: created.status, location: created.headers.get("location")?.replace(/[^/]+$/, (id) => `${shortId(id)}...`) });
      r.equal("status", pack.status, "information_delivered");
      const loanFields = ["outstanding_balance", "balance_as_of", "annual_effective_rate", "rate_type", "remaining_term_months", "installment_amount", "next_payment_date", "status"];
      r.check("the package carries the loan conditions", loanFields.every((field) => field in (pack.consumer_loan ?? {})), Object.fromEntries(loanFields.filter((field) => field !== "outstanding_balance" && field !== "installment_amount").map((field) => [field, pack.consumer_loan?.[field]])));
      r.equal("meta names the portability consent", created.body.meta?.consent_id, consent.consentId);
      data(ctx).portabilityRequestId = pack.portability_request_id;
      const again = await tpp(ctx).api("GET", `/open-finance/portability-requests/${pack.portability_request_id}`, token);
      r.check("the third party reads the request back", again.status === 200 && again.body.data.status === "information_delivered", again.status);
      const listed = await admin.get(`/portability-requests?consent_id=${consent.consentId}`);
      const row = (listed.body.data as Record<string, any>[]).find((item) => item.portability_request_id === pack.portability_request_id || item.id === pack.portability_request_id);
      r.check("the administrator sees it in /admin/portability-requests", row !== undefined, row && { status: row.status, exchange_profile: row.exchange_profile });
    },
  },
  {
    id: "4.3",
    async run(ctx) {
      const { r } = ctx;
      r.step("4.3", "Sections 5 and 7.5: each purpose needs its own consent", "the portability consent does not open the accounts, and the product data consent does not open portability");
      const portabilityToken = await freshConsentToken(ctx, "portability");
      const productsToken = await freshConsentToken(ctx, "products");
      const accounts = await tpp(ctx).api("GET", "/open-finance/products/deposit-accounts", portabilityToken);
      r.check("deposit accounts with the portability consent: 403 data_category_not_consented", accounts.status === 403 && errorOf(accounts) === "data_category_not_consented", { status: accounts.status, error: errorOf(accounts), missing: accounts.body.details?.missing });
      const portability = await tpp(ctx).api("POST", "/open-finance/portability-requests", productsToken, { body: { consumer_loan_id: data(ctx).loanId } });
      r.check("portability with the product data consent: 403 purpose_not_consented", portability.status === 403 && errorOf(portability) === "purpose_not_consented", { status: portability.status, error: errorOf(portability), details: portability.body.details });
    },
  },
  {
    id: "5.1",
    async run(ctx) {
      const { r, cfg } = ctx;
      r.step("5.1", "Self-management: the walkthrough starts the third party's webhook receiver on the stack's network", "the receiver is an independent service; it verifies every notification with the module's public notification keys");
      const up = docker(["compose", "--env-file", ".env", "up", "-d", "--wait"]);
      r.check("docker compose up -d --wait (e2e/docker-compose.yml)", up.status === 0, up.output.split("\n").filter((line) => /Container|Network|error/i.test(line)).map((line) => line.trim()).slice(-3));
      const health = await fetch(`${receiverUrl(ctx)}/health`);
      r.check("the receiver answers on 127.0.0.1", health.status === 200, `port ${cfg.receiverPort}`);
      const inspect = docker(["inspect", "-f", "{{range $name, $net := .NetworkSettings.Networks}}{{$name}} {{end}}", "open-finance-e2e-receiver"]);
      r.check("it is attached to the stack's network", inspect.output.includes("open-finance_default"), inspect.output.trim());
    },
  },
  {
    id: "5.2",
    async run(ctx) {
      const { r, admin } = ctx;
      r.step("5.2", "Self-management: the third party points its notification_uri to the receiver", "the third party manages its own application with a client_credentials token (applications scope), within the target policy");
      const token = await clientCredentials(ctx, "applications");
      const client = tpp(ctx);
      const refused = await client.api("PATCH", "/open-finance/application", token, { body: { notification_uri: "http://hooks.comparador.example/consents" } });
      r.check("a public http target is refused (https required outside private development targets)", refused.status === 400, { status: refused.status, error: errorOf(refused), details: refused.body.details });
      const target = "http://webhook-receiver:" + ctx.cfg.receiverPort + "/notifications";
      const updated = await client.api("PATCH", "/open-finance/application", token, { body: { notification_uri: target } });
      r.check("PATCH /open-finance/application answers 200", updated.status === 200, updated.status === 200 ? undefined : updated.body);
      r.equal("notification_uri is the receiver", updated.body.notification_uri, target);
      const own = await client.api("GET", "/open-finance/application", token);
      r.equal("GET /open-finance/application reads it back", own.body.notification_uri, target);
      const logged = await admin.accessLog({ third_party_id: data(ctx).thirdPartyId, event_type: "application.updated" });
      const last = logged.at(-1);
      r.check("the change is in the access log as application.updated with the changed field", last?.details?.changed?.includes?.("notification_uri") === true, last && { sequence: last.sequence, actor: last.details.actor, changed: last.details.changed });
    },
  },
  {
    id: "6.1",
    async run(ctx) {
      const { r } = ctx;
      r.step("6.1", "Section 7.4: the consumer revokes the product data consent from the panel", "revocation is in the consumer's hands, from the module's own panel, with an anti-forgery token");
      const consent = consentOf(ctx, "products");
      const token = await freshConsentToken(ctx, "products");
      const before = await tpp(ctx).api("GET", "/open-finance/products", token);
      r.check("right before revocation the token works (200)", before.status === 200, before.status);
      const { browser, page } = await openPanel(ctx);
      r.equal("the product data consent shows Vigente", panelStatus(page.html, consent.consentId), "Vigente");
      r.equal("the portability consent shows Vigente", panelStatus(page.html, consentOf(ctx, "portability").consentId), "Vigente");
      const form = findForm(page.html, "Revocar esta autorización", new RegExp(`/consumer/authorizations/${consent.consentId}/revoke$`));
      r.check("the revoke form carries an anti-forgery token", Boolean(form.fields.csrf_token));
      const revokedAt = Date.now();
      const after = expectPage(await browser.submit(form));
      data(ctx).revokedAt = revokedAt;
      ctx.store.save();
      r.check("the panel confirms the revocation", after.url.endsWith("?resultado=revocada") && after.html.includes("La autorización quedó revocada"), after.url.replace(ctx.cfg.apiUrl, ""));
      r.equal("the product data consent now shows Revocada", panelStatus(after.html, consent.consentId), "Revocada");
      r.equal("the portability consent is untouched", panelStatus(after.html, consentOf(ctx, "portability").consentId), "Vigente");
    },
  },
  {
    id: "6.2",
    async run(ctx) {
      const { r } = ctx;
      r.step("6.2", "Section 7.4: the previous token stops working at once", "revocation takes effect immediately: the resource server, introspection and refresh all see it on the next request");
      const consent = consentOf(ctx, "products");
      const client = tpp(ctx);
      const started = Date.now();
      const products = await client.api("GET", "/open-finance/products", consent.accessToken);
      r.check("the token obtained before revocation answers 401 invalid_token", products.status === 401 && errorOf(products) === "invalid_token", { status: products.status, error: errorOf(products), description: products.body.error_description });
      r.info(`first refused call ${started - Number(data(ctx).revokedAt)} ms after the revocation was submitted; it took ${Date.now() - started} ms`);
      const introspection = await client.introspect(consent.accessToken);
      r.equal("introspection says active: false", introspection.body.active, false);
      const refresh = await client.refresh(consent.refreshToken);
      r.check("the refresh token is refused with invalid_grant", refresh.status === 400 && errorOf(refresh) === "invalid_grant", { status: refresh.status, error: errorOf(refresh) });
      const token = await clientCredentials(ctx, "consents");
      const read = await client.api("GET", `/open-finance/consents/${consent.consentId}`, token);
      r.equal("the third party reads the consent as revoked", read.body.status, "revoked");
      const portability = await client.api("GET", `/open-finance/portability-requests/${data(ctx).portabilityRequestId}`, await freshConsentToken(ctx, "portability"));
      r.check("the other consent keeps working", portability.status === 200, portability.status);
    },
  },
  {
    id: "6.3",
    async run(ctx) {
      const { r } = ctx;
      r.step("6.3", "Section 7.4: the third party is notified with a signed SET and the receiver verifies it", "the module tells the third party the authorization ended, in a way it can authenticate (RFC 8417 / RFC 8935)");
      const consent = consentOf(ctx, "products");
      const record = await waitForNotification(ctx, consent.consentId, "revoked");
      await verifyNotification(ctx, record, consent.consentId, "revoked", "revoked_by_consumer");
      r.info(`jti ${record.claims.jti}, occurred_at ${Object.values(record.claims.events as Record<string, any>)[0].occurred_at}, received_at ${record.received_at}`);
      const [header, payload, signature] = String(record.token).split(".");
      const claims = JSON.parse(Buffer.from(payload!, "base64url").toString("utf8"));
      Object.values(claims.events as Record<string, any>)[0].status = "active";
      const forged = `${header}.${Buffer.from(JSON.stringify(claims)).toString("base64url")}.${signature}`;
      const posted = await fetch(`${receiverUrl(ctx)}/notifications`, { method: "POST", headers: { "content-type": "application/secevent+jwt" }, body: forged });
      const answer = (await posted.json()) as Record<string, unknown>;
      r.check("control: a copy altered to say active is rejected by the receiver", posted.status === 400 && answer.description === "bad_signature", { status: posted.status, ...answer });
    },
  },
  {
    id: "7.1",
    async run(ctx) {
      const { r, admin } = ctx;
      r.step("7.1", "Section 8: the administrator suspends the third party and its consents become suspended", "suspending a third party suspends its active consents, cuts its tokens and its access to the authorization server, and the consumer sees it");
      const since = new Date(Date.now() - 1000).toISOString();
      const portability = consentOf(ctx, "portability");
      const tokenBefore = await freshConsentToken(ctx, "portability");
      const suspended = await admin.post(`/third-parties/${data(ctx).thirdPartyId}/suspend`, { reason: "Suspensión preventiva para verificar la cascada" });
      r.check("POST /admin/third-parties/:id/suspend answers 200", suspended.status === 200 && suspended.body.status === "suspended", { status: suspended.body.status, status_reason: suspended.body.status_reason });
      const consents = await admin.get(`/consents?third_party_id=${data(ctx).thirdPartyId}`);
      const statuses = Object.fromEntries((consents.body.data as Record<string, any>[]).map((item) => [item.consent_id, item.status]));
      r.equal("portability consent suspended, product data consent stays revoked", [statuses[portability.consentId], statuses[consentOf(ctx, "products").consentId]], ["suspended", "revoked"]);
      const call = await tpp(ctx).api("GET", `/open-finance/portability-requests/${data(ctx).portabilityRequestId}`, tokenBefore);
      r.check("the portability token stops working (401 invalid_token)", call.status === 401 && errorOf(call) === "invalid_token", { status: call.status, error: errorOf(call), description: call.body.error_description });
      const token = await tpp(ctx).clientCredentials("consents");
      r.check("the authorization server refuses the client (401 invalid_client)", token.status === 401 && errorOf(token) === "invalid_client", { status: token.status, error: errorOf(token) });
      await sleep(500);
      const reasons = refusalReasons(ctx, since);
      r.check("the API log records third_party_suspended", reasons.some((reason) => reason.endsWith(":third_party_suspended")), reasons);
      const { page } = await openPanel(ctx);
      r.equal("the consumer's panel shows the portability consent as Suspendida", panelStatus(page.html, portability.consentId), "Suspendida");
      const record = await waitForNotification(ctx, portability.consentId, "suspended");
      await verifyNotification(ctx, record, portability.consentId, "suspended", "third_party_suspended");
    },
  },
  {
    id: "7.2",
    async run(ctx) {
      const { r, admin } = ctx;
      r.step("7.2", "Section 8: the administrator enables the third party again and the suspended consent comes back", "a suspended consent that is still valid returns to active, the third party is told so, and its refresh token works again");
      const portability = consentOf(ctx, "portability");
      const enabled = await admin.post(`/third-parties/${data(ctx).thirdPartyId}/enable`, { reason: "Verificación superada, se rehabilita" });
      r.check("POST /admin/third-parties/:id/enable answers 200", enabled.status === 200 && enabled.body.status === "enabled", enabled.body.status);
      const detail = await admin.get(`/consents/${portability.consentId}`);
      r.equal("the portability consent is active again", detail.body.status, "active");
      const record = await waitForNotification(ctx, portability.consentId, "active");
      await verifyNotification(ctx, record, portability.consentId, "active", "third_party_reenabled");
      const refreshed = await tpp(ctx).refresh(portability.refreshToken);
      r.check("the refresh token kept through the suspension gets a new access token", refreshed.status === 200, { status: refreshed.status, access_token: short(refreshed.body.access_token) });
      Object.assign(portability, { accessToken: refreshed.body.access_token, refreshToken: refreshed.body.refresh_token ?? portability.refreshToken, obtainedAt: Date.now() });
      ctx.store.save();
      const call = await tpp(ctx).api("GET", `/open-finance/portability-requests/${data(ctx).portabilityRequestId}`, portability.accessToken);
      r.check("data access works again", call.status === 200, call.status);
    },
  },
  {
    id: "7.3",
    async run(ctx) {
      const { r, admin } = ctx;
      r.step("7.3", "Section 8: finally the administrator revokes the third party", "revoking a third party revokes its consents for good and closes the authorization server to it");
      const since = new Date(Date.now() - 1000).toISOString();
      const portability = consentOf(ctx, "portability");
      const revoked = await admin.post(`/third-parties/${data(ctx).thirdPartyId}/revoke`, { reason: "Fin del recorrido de punta a punta" });
      r.check("POST /admin/third-parties/:id/revoke answers 200", revoked.status === 200 && revoked.body.status === "revoked", revoked.body.status);
      const detail = await admin.get(`/consents/${portability.consentId}`);
      r.equal("the portability consent is revoked", detail.body.status, "revoked");
      const call = await tpp(ctx).api("GET", `/open-finance/portability-requests/${data(ctx).portabilityRequestId}`, portability.accessToken);
      r.check("its last access token stops working", call.status === 401 && errorOf(call) === "invalid_token", { status: call.status, error: errorOf(call) });
      const refresh = await tpp(ctx).refresh(portability.refreshToken);
      r.check("the refresh token is refused because the client no longer exists for the server", refresh.status === 401 && errorOf(refresh) === "invalid_client", { status: refresh.status, error: errorOf(refresh) });
      await sleep(500);
      const reasons = refusalReasons(ctx, since);
      r.check("the API log records third_party_revoked", reasons.some((reason) => reason.endsWith(":third_party_revoked")), reasons);
      const reenable = await admin.post(`/third-parties/${data(ctx).thirdPartyId}/enable`, { reason: "Intento de reactivar a un tercero revocado" });
      r.check("a revoked third party cannot be enabled again (409 invalid_status_transition)", reenable.status === 409 && reenable.body.error === "invalid_status_transition", { status: reenable.status, error: reenable.body.error, details: reenable.body.details });
      const record = await waitForNotification(ctx, portability.consentId, "revoked");
      await verifyNotification(ctx, record, portability.consentId, "revoked", "third_party_revoked");
    },
  },
  {
    id: "8.1",
    async run({ r, admin }) {
      r.step("8.1", "Audit: the access log chain is intact", "nobody altered, removed or inserted an entry: every HMAC link verifies from the first entry to the head");
      const result = await admin.get("/access-log/verify");
      r.check("GET /admin/access-log/verify says intact", result.status === 200 && result.body.intact === true, { intact: result.body.intact, checked: result.body.checked, head_sequence: result.body.head?.sequence, head_hash: short(result.body.head?.hash, 12) });
    },
  },
  {
    id: "8.2",
    async run(ctx) {
      const { r, admin } = ctx;
      r.step("8.2", "Audit: the log holds every step of the walkthrough", "the log tells the whole story of this third party: its own lifecycle, consents, tokens, accesses, refusals, portability, self-management, revocations, suspensions and notifications");
      const entries = await admin.accessLog({ third_party_id: data(ctx).thirdPartyId });
      const products = consentOf(ctx, "products").consentId;
      const portability = consentOf(ctx, "portability").consentId;
      const label = (id: string | null) => (id === products ? "products" : id === portability ? "portability" : "-");
      for (const entry of entries) {
        r.info(`#${entry.sequence} ${entry.event_type.padEnd(22)} ${entry.outcome.padEnd(7)} consent=${label(entry.consent_id).padEnd(11)} ${entry.reason ?? ""}${entry.resource ? ` ${entry.resource}` : ""}`);
      }
      const count = (type: string, consent?: string, outcome = "allowed", reason?: string) =>
        entries.filter((entry) => entry.event_type === type && entry.outcome === outcome && (consent === undefined || entry.consent_id === consent) && (reason === undefined || entry.reason === reason)).length;
      const expectations: [string, number, number][] = [
        ["third_party.registered (enablement request)", count("third_party.registered"), 1],
        ["third_party.enabled by the administrator", count("third_party.enabled"), 1],
        ["third_party.suspended", count("third_party.suspended"), 1],
        ["third_party.reenabled", count("third_party.reenabled"), 1],
        ["third_party.revoked", count("third_party.revoked"), 1],
        ["consent.granted (both consents)", count("consent.granted"), 2],
        ["token.issued for both authorization codes", entries.filter((entry) => entry.event_type === "token.issued" && entry.details?.grant_type === "authorization_code").length, 2],
        ["data.access allowed under the product data consent", count("data.access", products), 3],
        ["data.access denied: data_category_not_consented", count("data.access", undefined, "denied", "data_category_not_consented"), 2],
        ["data.access denied: purpose_not_consented", count("data.access", undefined, "denied", "purpose_not_consented"), 1],
        ["portability.read allowed", count("portability.read", portability), 1],
        ["application.updated (notification_uri)", count("application.updated"), 1],
        ["consent.revoked by the consumer", count("consent.revoked", products, "allowed", "revoked_by_consumer"), 1],
        ["consent.suspended by the third party's suspension", count("consent.suspended", portability, "allowed", "third_party_suspended"), 1],
        ["consent.reactivated by the re-enablement", count("consent.reactivated", portability, "allowed", "third_party_reenabled"), 1],
        ["consent.revoked by the third party's revocation", count("consent.revoked", portability, "allowed", "third_party_revoked"), 1],
        ["notification.delivered (revoked, suspended, reactivated, revoked)", count("notification.delivered"), 4],
      ];
      for (const [what, actual, minimum] of expectations) r.check(`${what}: at least ${minimum}`, actual >= minimum, actual);
      const sequences = entries.map((entry) => BigInt(entry.sequence));
      r.check("entries come in strictly increasing sequence", sequences.every((value, index) => index === 0 || value > sequences[index - 1]!), `${entries.length} entries`);
    },
  },
  {
    id: "8.3",
    async run(ctx) {
      const { r, admin } = ctx;
      r.step("8.3", "Audit: each consent keeps its evidence and its full history", "no transition erases history: the evidence of what the consumer saw and every status change remain for audit");
      const expectedHistories: Record<string, string[]> = {
        products: ["(none)->requested", "requested->active", "active->revoked"],
        portability: ["(none)->requested", "requested->active", "active->suspended", "suspended->active", "active->revoked"],
      };
      for (const key of ["products", "portability"] as const) {
        const consent = await admin.get(`/consents/${consentOf(ctx, key).consentId}`);
        const evidence = consent.body.evidence;
        r.check(`${key}: evidence of the module's web channel with the terms version and what was shown`, evidence?.channel === "module_web" && Boolean(evidence.terms_version) && Boolean(evidence.presented?.purpose), { channel: evidence?.channel, terms_version: evidence?.terms_version, captured_at: evidence?.captured_at });
        const history = (consent.body.status_history as Record<string, any>[]).map((change) => `${change.from ?? "(none)"}->${change.to}`);
        r.equal(`${key}: status history`, history, expectedHistories[key]);
        r.info(`${key} actors: ${(consent.body.status_history as Record<string, any>[]).map((change) => `${change.to}:${change.actor}`).join(", ")}`);
      }
      const thirdParty = await admin.get(`/third-parties/${data(ctx).thirdPartyId}`);
      const history = (thirdParty.body.status_history as Record<string, any>[]).map((change) => `${change.from ?? "(none)"}->${change.to}`);
      r.equal("third party status history (registry, append-only)", history, ["(none)->pending", "pending->enabled", "enabled->suspended", "suspended->enabled", "enabled->revoked"]);
    },
  },
  {
    id: "9",
    async run({ r }) {
      r.step("9", "Tear down the webhook receiver", "the walkthrough leaves the stack as it found it, apart from its own records");
      const logs = docker(["logs", "open-finance-e2e-receiver"]);
      for (const line of logs.output.trim().split("\n")) r.info(`receiver: ${line}`);
      const down = docker(["compose", "--env-file", ".env", "down"]);
      r.check("docker compose down (e2e/docker-compose.yml)", down.status === 0);
    },
  },
];

async function main() {
  const args = process.argv.slice(2);
  const fresh = args.includes("--fresh");
  const stopAfter = args.includes("--stop-after") ? args[args.indexOf("--stop-after") + 1] : undefined;
  const r = new Reporter();
  const cfg = loadConfig();
  const store = StateStore.load(fresh);
  const resumed = store.state.completed.length > 0;

  r.heading(`Open finance module, end-to-end walkthrough (run ${store.state.runId})`);
  r.line(`started ${new Date().toISOString()}${resumed ? `, resuming a run started ${store.state.startedAt} after step ${store.state.completed.at(-1)}` : ""}`);
  r.line(`API ${cfg.apiUrl}, portal ${cfg.portalUrl}, receiver 127.0.0.1:${cfg.receiverPort}, repository ${REPO_DIR}`);
  r.line("secrets (keys, tokens, admin token) are never printed; tokens appear as a short prefix");

  const ctx: Ctx = { r, store, cfg, admin: new AdminClient(cfg.apiUrl, readAdminToken(cfg), ADMIN_ACTOR), discovery: await ThirdPartyClient.discover(cfg.apiUrl) };
  for (const step of steps) {
    if (store.done(step.id)) {
      r.line();
      r.line(`[${step.id}] already completed in this run, skipped`);
      continue;
    }
    try {
      await step.run(ctx);
      store.complete(step.id);
    } catch (error) {
      store.save();
      r.line();
      r.line(`STOPPED at step ${step.id}: ${error instanceof CheckFailed ? `check failed: ${error.message}` : error instanceof Error ? error.stack ?? error.message : String(error)}`);
      r.line("Run the walkthrough again to resume from this step, or with --fresh to start over.");
      process.exitCode = 1;
      return;
    }
    if (stopAfter === step.id) {
      r.line();
      r.line(`stopped after step ${step.id} as requested (--stop-after); run again to resume`);
      return;
    }
  }
  r.heading(`Result: all ${steps.length} steps passed, ${r.checks} checks in this invocation`);
  r.line(`finished ${new Date().toISOString()}`);
}

await main();
