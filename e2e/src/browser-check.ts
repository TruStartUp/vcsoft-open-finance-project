import { mkdirSync } from "node:fs";
import { join } from "node:path";
import { chromium, type Page } from "playwright";
import { REPO_DIR, loadConfig, readAdminToken } from "./config.js";
import { CheckFailed, Reporter, short, shortId } from "./report.js";
import { ThirdPartyClient, generateKeyMaterial, pkce, publicPart, randomNit } from "./third-party.js";

const SCREENSHOT_DIR = join(REPO_DIR, "docs", "evidencias", "capturas");
const REDIRECT_URI = "https://app.billetera.example/callback";
const ADMIN_ACTOR = "funcionario.navegador";
const DAY_MS = 86_400_000;
const COLOR_SCHEME = process.argv.includes("--dark") || process.env.COLOR_SCHEME === "dark" ? "dark" : "light";
const SCREENSHOTS = !process.argv.includes("--no-screenshots");
const DARK_SCREENSHOTS = new Set([
  "01_portal-inicio",
  "05_portal-solicitud",
  "09_api-docs-scalar",
  "12_consumidor-pantalla-de-consentimiento",
  "13_consumidor-mis-autorizaciones",
  "15_portal-admin-consentimientos",
  "18_portal-admin-registro-de-accesos",
]);
const BODY_BACKGROUND = { light: "rgb(255, 255, 255)", dark: "rgb(20, 23, 28)" };

interface Issue {
  area: string;
  kind: "console" | "pageerror" | "requestfailed" | "csp";
  text: string;
}

interface ApiCall {
  area: string;
  method: string;
  path: string;
  status: number;
  allowOrigin: string | null;
}

const r = new Reporter();
const cfg = loadConfig();
const date = new Date().toLocaleDateString("sv-SE");
const issues: Issue[] = [];
const apiCalls: ApiCall[] = [];
const screenshots: string[] = [];
let area = "";

function begin(id: string, title: string, proves: string) {
  area = id;
  r.step(id, title, proves);
}

async function capture(page: Page, name: string, fullPage = true) {
  const failure = name.startsWith("zz_");
  if (!failure && (!SCREENSHOTS || (COLOR_SCHEME === "dark" && !DARK_SCREENSHOTS.has(name)))) return;
  const file = join(SCREENSHOT_DIR, `${date}_${name}${COLOR_SCHEME === "dark" ? "_oscuro" : ""}.png`);
  await page.screenshot({ path: file, fullPage });
  screenshots.push(file);
  r.info(`screenshot ${file}`);
}

function assertClean(expectedApiCalls?: (call: ApiCall) => boolean) {
  const mine = issues.filter((issue) => issue.area === area);
  for (const issue of mine) r.info(`${issue.kind}: ${issue.text}`);
  r.check("no console errors, page errors, failed requests or CSP violations", mine.length === 0, `${mine.length} issues`);
  const calls = apiCalls.filter((call) => call.area === area);
  for (const call of calls) r.info(`portal -> API ${call.method} ${call.path} ${call.status} (Access-Control-Allow-Origin: ${call.allowOrigin ?? "none"})`);
  if (expectedApiCalls) {
    r.check("the portal's cross-origin calls to the API succeeded with the portal origin allowed", calls.length > 0 && calls.every(expectedApiCalls), `${calls.length} calls`);
  }
}

const corsOk = (call: ApiCall) => call.status < 400 && call.allowOrigin === cfg.portalUrl;

async function checkColorScheme(page: Page, what: string) {
  const background = await page.evaluate(() => getComputedStyle(document.body).backgroundColor);
  r.equal(`${what} follows the ${COLOR_SCHEME} colour scheme (page background)`, background, BODY_BACKGROUND[COLOR_SCHEME]);
}

async function adminSignIn(page: Page, token: string) {
  await page.goto(`${cfg.portalUrl}/admin`);
  await page.locator('[name="admin_token"]').fill(token);
  await page.locator('[name="admin_actor"]').fill(ADMIN_ACTOR);
  await page.getByRole("button", { name: "Ingresar" }).click();
  await page.getByRole("heading", { level: 1, name: "Terceros" }).waitFor();
}

async function openAdminSection(page: Page, name: string, heading: string) {
  await page.getByRole("navigation", { name: "Administración" }).getByRole("link", { name }).click();
  await page.getByRole("heading", { level: 1, name: heading }).waitFor();
}

async function main() {
  mkdirSync(SCREENSHOT_DIR, { recursive: true });
  const adminToken = readAdminToken(cfg);
  r.heading("Open finance module, real-browser check (Chromium through Playwright)");
  r.line(`started ${new Date().toISOString()}; API ${cfg.apiUrl}, portal ${cfg.portalUrl}; CSP enforced (bypassCSP off)`);
  r.line("secrets (admin token, keys, tokens) are never printed");
  r.line(`colour scheme: ${COLOR_SCHEME}; screenshots: ${!SCREENSHOTS ? "none" : COLOR_SCHEME === "dark" ? `${DARK_SCREENSHOTS.size} selected, suffix _oscuro` : "all"}`);

  const browser = await chromium.launch();
  r.line(`browser: Chromium ${browser.version()}`);
  const context = await browser.newContext({ locale: "es-CO", viewport: { width: 1280, height: 900 }, colorScheme: COLOR_SCHEME });
  await context.exposeBinding("__reportCspViolation", (_source, violation: string) => {
    issues.push({ area, kind: "csp", text: violation });
  });
  await context.addInitScript(`document.addEventListener("securitypolicyviolation", (event) => {
    window.__reportCspViolation(event.violatedDirective + " blocked " + (event.blockedURI || "inline") + " in " + event.sourceFile + ":" + event.lineNumber);
  });`);

  const page = await context.newPage();
  page.on("console", (message) => {
    if (message.type() === "error" || message.type() === "warning") issues.push({ area, kind: "console", text: `${message.type()}: ${message.text()}` });
  });
  page.on("pageerror", (error) => issues.push({ area, kind: "pageerror", text: error.message }));
  page.on("requestfailed", (request) => {
    if (request.url().startsWith(REDIRECT_URI)) return;
    issues.push({ area, kind: "requestfailed", text: `${request.method()} ${request.url()} ${request.failure()?.errorText}` });
  });
  page.on("response", (response) => {
    const url = response.url();
    if (!url.startsWith(cfg.apiUrl) || !["fetch", "xhr"].includes(response.request().resourceType()) || !page.url().startsWith(cfg.portalUrl)) return;
    apiCalls.push({ area, method: response.request().method(), path: new URL(url).pathname, status: response.status(), allowOrigin: response.headers()["access-control-allow-origin"] ?? null });
  });

  let failed = false;
  try {
    begin("B1", "Portal: home, guide and consumers pages", "the public portal renders under its CSP (no inline scripts or styles) without errors");
    for (const [path, name, heading] of [
      ["/", "01_portal-inicio", null],
      ["/guia", "02_portal-guia", null],
      ["/consumidores", "03_portal-consumidores", null],
    ] as const) {
      const response = await page.goto(`${cfg.portalUrl}${path}`);
      await page.locator("h1").first().waitFor();
      r.check(`${path} loads (${response?.status()}) with the portal CSP`, response?.status() === 200 && (response.headers()["content-security-policy"] ?? "").includes("script-src 'self'"), await page.locator("h1").first().textContent());
      if (heading) await page.getByRole("heading", { name: heading }).waitFor();
      await capture(page, name);
    }
    await checkColorScheme(page, "the portal");
    const panelLink = page.getByRole("link", { name: /autorizaciones/i }).first();
    r.equal("the consumers page links to the API's Mis autorizaciones", await panelLink.getAttribute("href"), `${cfg.apiUrl}/consumer/authorizations`);
    assertClean();

    begin("B2", "Portal: sandbox with the test consumers (cross-origin GET)", "the portal reads /sandbox/consumers from the API across origins, allowed by CORS for the portal origin only");
    await page.goto(`${cfg.portalUrl}/entorno-de-pruebas`);
    await page.locator("table tbody tr").first().waitFor();
    r.check("the test consumers table is filled", (await page.locator("table tbody tr").count()) > 0, `${await page.locator("table tbody tr").count()} rows`);
    await capture(page, "04_portal-entorno-de-pruebas");
    assertClean(corsOk);

    begin("B3", "Portal: enablement request submitted from the browser (cross-origin POST)", "a third party applies from the portal form; the JSON POST crosses origins with a CORS preflight");
    const keys = await generateKeyMaterial();
    const legalName = "Billetera Digital de Pruebas S.A.S.";
    await page.goto(`${cfg.portalUrl}/solicitud`);
    await page.locator('[name="legal_name"]').fill(legalName);
    await page.locator('[name="tax_id"]').fill(randomNit());
    await page.locator('[name="contact_email"]').fill("integraciones@billetera.example");
    await page.locator('[name="client_name"]').fill("Billetera Digital");
    await page.locator('[name="redirect_uris"]').fill(REDIRECT_URI);
    await page.locator('[name="jwks"]').fill(JSON.stringify({ keys: [publicPart(keys.signing)] }, null, 2));
    await capture(page, "05_portal-solicitud");
    await page.getByRole("button", { name: "Enviar solicitud" }).click();
    await page.getByRole("heading", { level: 1, name: "Solicitud recibida" }).waitFor();
    const thirdPartyId = (await page.locator("dl.summary dd code").nth(0).textContent())?.trim() ?? "";
    const clientId = (await page.locator("dl.summary dd code").nth(1).textContent())?.trim() ?? "";
    r.check("the portal shows the request as received, pending, with its client_id", clientId.length > 10 && thirdPartyId.length > 10, { third_party: shortId(thirdPartyId), client_id: clientId });
    await capture(page, "06_portal-solicitud-recibida");
    assertClean(corsOk);

    begin("B4", "Portal: administration, sign-in with the admin token and enablement", "the admin token stays in memory; the admin calls carry Authorization and X-Admin-Actor across origins");
    await adminSignIn(page, adminToken);
    r.check("signed in, the third parties list opens", true);
    await page.locator(`a[href="/admin/terceros/${thirdPartyId}"]`).click();
    await page.getByRole("heading", { level: 1, name: legalName }).waitFor();
    await capture(page, "07_portal-admin-tercero-pendiente");
    await page.getByRole("button", { name: "Habilitar" }).click();
    await page.getByRole("button", { name: "Confirmar: habilitar" }).click();
    await page.getByRole("button", { name: "Suspender" }).waitFor();
    r.check("the third party is enabled from the browser", await page.getByText("Habilitado").first().isVisible());
    await capture(page, "08_portal-admin-tercero-habilitado");
    assertClean(corsOk);

    begin("B5", "API reference: Scalar renders the OpenAPI operations", "/api/docs works in a real browser with its self-hosted script under a nonce-based CSP");
    const docs = await page.goto(`${cfg.apiUrl}/api/docs`);
    r.check("/api/docs loads with a CSP that has no external origins", docs?.status() === 200 && !/https?:\/\//.test(docs.headers()["content-security-policy"] ?? ""), docs?.headers()["content-security-policy"]);
    await page.getByRole("heading", { name: "Consents" }).first().scrollIntoViewIfNeeded({ timeout: 20_000 });
    await page.getByRole("heading", { name: "Read one of the caller's consents" }).first().waitFor({ timeout: 20_000 });
    r.check("the first group's operations are rendered once scrolled into view", true, "Read one of the caller's consents");
    await page.evaluate(() => window.scrollTo(0, 0));
    r.equal(
      `the API reference follows the ${COLOR_SCHEME} colour scheme (Scalar's mode class)`,
      await page.evaluate(() => (document.body.classList.contains("dark-mode") ? "dark" : document.body.classList.contains("light-mode") ? "light" : "none")),
      COLOR_SCHEME,
    );
    const hostedLabels = ["Ask AI", "Generate SDK", "Generate SDKs & MCP", "Generate MCP", "Connect MCP", "Developer Tools", "Open API Client", "Deploy", "Share"];
    const shownLabels: string[] = [];
    for (const label of hostedLabels) if ((await page.getByText(label, { exact: true }).count()) > 0) shownLabels.push(label);
    const hostedLinks = await page.locator('a[href*="client.scalar.com"], a[href*="dashboard.scalar.com"]').count();
    r.check(
      "no control that depends on Scalar's hosted services is shown (SDK, MCP, assistant, developer tools, hosted client)",
      shownLabels.length === 0 && hostedLinks === 0,
      shownLabels.length > 0 || hostedLinks > 0 ? { shownLabels, hostedLinks } : `${hostedLabels.length} labels and 0 hosted-service links`,
    );
    await capture(page, "09_api-docs-scalar", false);
    await page.getByRole("link", { name: "Portability" }).or(page.getByRole("button", { name: "Portability" })).first().click();
    await page.getByRole("heading", { name: "Request the information of a consumer loan for its portability assessment" }).first().waitFor({ timeout: 20_000 });
    r.check("navigating to the Portability group renders its operations", true, "Request the information of a consumer loan for its portability assessment");
    await capture(page, "10_api-docs-scalar-portabilidad", false);
    assertClean();

    begin("B6", "Consumer: sign-in and consent screen in the browser", "the consumer approves on the real screen in Chromium; its strict CSP does not block anything it needs");
    const sandbox = (await (await fetch(`${cfg.apiUrl}/sandbox/consumers`)).json()) as { data: Record<string, any>[] };
    const consumer = sandbox.data.find((item) => item.deposit_accounts > 0 && item.consumer_loans > 0)!;
    const discovery = await ThirdPartyClient.discover(cfg.apiUrl);
    const client = new ThirdPartyClient(cfg.apiUrl, discovery, clientId, keys);
    const { verifier, challenge } = pkce();
    const par = await client.pushAuthorizationRequest({
      redirect_uri: REDIRECT_URI,
      scope: "openid customer_data",
      state: "browser-check",
      code_challenge: challenge,
      code_challenge_method: "S256",
      authorization_details: JSON.stringify([
        {
          type: "customer_data_access",
          actions: ["read"],
          datatypes: ["customer_profile", "deposit_accounts"],
          purpose: "account_aggregation",
          purpose_description: "Ver tus cuentas junto con las de otras entidades en la billetera",
          expires_at: new Date(Date.now() + 60 * DAY_MS).toISOString().replace(/\.\d{3}Z$/, "Z"),
        },
      ]),
    });
    r.check("the third party's back end pushed the request (PAR 201)", par.status === 201, par.status);
    await page.goto(client.authorizationUrl(par.body.request_uri));
    await page.getByRole("heading", { name: "Identifícate" }).waitFor();
    await capture(page, "11_consumidor-identificacion");
    await page.locator('select[name="document_type"]').selectOption(consumer.document_type);
    await page.locator('[name="document_number"]').fill(consumer.document_number);
    await page.getByRole("button", { name: "Continuar" }).click();
    await page.getByRole("heading", { level: 1, name: /¿Autorizas a/ }).waitFor();
    await checkColorScheme(page, "the consent screen");
    await capture(page, "12_consumidor-pantalla-de-consentimiento");
    const redirected = page.waitForEvent("requestfailed", (request) => request.url().startsWith(REDIRECT_URI));
    await page.getByRole("button", { name: "Autorizar", exact: true }).click();
    const callback = new URL((await redirected).url());
    await page.waitForURL((url) => !url.href.startsWith(cfg.apiUrl), { waitUntil: "load" });
    r.info("the third party's callback host does not exist in this environment, so the browser stops at that redirect; the walkthrough reads the code from it");
    r.check("approving sends the browser to the third party with a code", Boolean(callback.searchParams.get("code")) && callback.searchParams.get("state") === "browser-check", { code: short(callback.searchParams.get("code")), iss: callback.searchParams.get("iss") });
    const token = await client.exchangeCode(callback.searchParams.get("code")!, verifier, REDIRECT_URI);
    const consentId = String(token.body.authorization_details?.[0]?.consent_id ?? "");
    r.check("the code becomes a DPoP token with its consent", token.status === 200 && consentId.length > 0, { status: token.status, consent_id: shortId(consentId) });
    const accounts = await client.api("GET", "/open-finance/products/deposit-accounts", token.body.access_token);
    r.check("the token reads the consented deposit accounts", accounts.status === 200, accounts.status);
    assertClean();

    begin("B7", "Consumer: Mis autorizaciones in the browser, revocation by click", "the consumer panel works in Chromium and revokes with one click");
    await page.goto(`${cfg.apiUrl}/consumer/authorizations`);
    await page.getByRole("heading", { name: "Identifícate" }).waitFor();
    await page.locator('select[name="document_type"]').selectOption(consumer.document_type);
    await page.locator('[name="document_number"]').fill(consumer.document_number);
    await page.getByRole("button", { name: "Continuar" }).click();
    await page.getByRole("heading", { level: 1, name: "Mis autorizaciones" }).waitFor();
    const card = page.locator(`section[aria-labelledby="c-${consentId}"]`);
    r.equal("the new consent is listed as Vigente", (await card.locator(".status").textContent())?.trim(), "Vigente");
    await capture(page, "13_consumidor-mis-autorizaciones");
    await card.getByRole("button", { name: "Revocar esta autorización" }).click();
    await page.getByText("La autorización quedó revocada").waitFor();
    r.equal("after the click it shows Revocada", (await card.locator(".status").textContent())?.trim(), "Revocada");
    await capture(page, "14_consumidor-autorizacion-revocada");
    const after = await client.api("GET", "/open-finance/products/deposit-accounts", token.body.access_token);
    r.check("the third party's token stopped working right away", after.status === 401, after.status);
    assertClean();

    begin("B8", "Portal: administration views after the activity", "after a reload the admin token is asked again (memory only); consents, portability, notifications and the access log integrity work across origins");
    await adminSignIn(page, adminToken);
    r.check("after leaving the portal the admin area asked for the token again and accepted it", true);
    await openAdminSection(page, "Consentimientos", "Consentimientos");
    await page.locator("table tbody tr").first().waitFor();
    await capture(page, "15_portal-admin-consentimientos");
    await openAdminSection(page, "Portabilidad", "Portabilidad");
    await page.locator("table tbody tr").first().waitFor();
    await capture(page, "16_portal-admin-portabilidad");
    await openAdminSection(page, "Notificaciones", "Notificaciones");
    await page.locator("table tbody tr").first().waitFor();
    await capture(page, "17_portal-admin-notificaciones");
    await openAdminSection(page, "Registro de accesos", "Registro de accesos");
    await page.getByRole("button", { name: "Verificar integridad" }).click();
    await page.getByText("La cadena está íntegra.").waitFor();
    r.check("the integrity check says La cadena está íntegra", true, (await page.getByText(/Se verificaron \d+ registros/).first().textContent())?.trim());
    await capture(page, "18_portal-admin-registro-de-accesos");
    await openAdminSection(page, "Terceros", "Terceros");
    await page.locator('select[name="status"]').selectOption("enabled");
    await page.locator(`a[href="/admin/terceros/${thirdPartyId}"]`).click();
    await page.getByRole("heading", { level: 1, name: legalName }).waitFor();
    await page.getByRole("button", { name: "Revocar" }).click();
    await page.locator("form.confirm textarea").fill("Fin de la comprobación en el navegador");
    await page.getByRole("button", { name: "Confirmar: revocar" }).click();
    await page.getByText("Revocado").first().waitFor();
    r.check("the browser's third party is revoked from the admin area", true);
    await capture(page, "19_portal-admin-tercero-revocado");
    assertClean(corsOk);
  } catch (error) {
    failed = true;
    r.line();
    for (const issue of issues.filter((item) => item.area === area)) r.info(`${issue.kind}: ${issue.text}`);
    r.line(`STOPPED in ${area}: ${error instanceof CheckFailed ? `check failed: ${error.message}` : error instanceof Error ? error.message : String(error)}`);
    await capture(page, `zz_fallo-${area}`).catch(() => undefined);
  } finally {
    await browser.close();
  }

  r.heading("Summary");
  r.line(`issues across all pages: ${issues.length}`);
  r.line(`portal -> API calls: ${apiCalls.length}, all with Access-Control-Allow-Origin ${cfg.portalUrl}: ${apiCalls.every((call) => call.allowOrigin === cfg.portalUrl)}`);
  r.line(`screenshots: ${screenshots.length} in ${SCREENSHOT_DIR}`);
  r.line(failed ? "RESULT: FAILED" : `RESULT: all areas passed, ${r.checks} checks`);
  r.line(`finished ${new Date().toISOString()}`);
  if (failed) process.exitCode = 1;
}

await main();
