import type { Request } from "express";
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it } from "vitest";
import { SimulatedConsumerAuthenticator, createConsumerAuthenticator } from "../src/consumer/authenticator.js";
import type { Customer, CustomerDataSource } from "../src/data-source/index.js";
import type { SimulatedCustomerDataSource } from "../src/data-source/simulated/simulated-customer-data-source.js";
import { Browser, consentDetail, createFlow, csrfToken, location, panelLogin } from "./helpers/authorization-flow.js";
import { grantDirectly } from "./helpers/consents.js";
import { startTestServer, type TestServer } from "./helpers/server.js";
import { TestThirdParty } from "./helpers/third-party.js";

let server: TestServer;
let tpp: TestThirdParty;
let customer: Customer;
let neighbour: Customer;
let flow: ReturnType<typeof createFlow>;
let taxId: string;

beforeAll(async () => {
  server = await startTestServer();
  tpp = await TestThirdParty.create();
  taxId = (await tpp.register(server)).tax_id;
  await tpp.transition(server, "enable");
  const customers = (server.dataSource as SimulatedCustomerDataSource).snapshot().customers;
  customer = customers[4]!;
  neighbour = customers[5]!;
  flow = createFlow(server, tpp, customer);
});

afterAll(async () => {
  await server.close();
});

beforeEach(() => {
  server.events.length = 0;
});

afterEach(() => {
  expect(server.events.filter((entry) => entry.event === "server_error")).toEqual([]);
});

describe("consent screen", () => {
  it("shows who asks, for which data, what for and until when, and nothing about the consumer", async () => {
    const { browser, interaction } = await flow.startAuthorization(consentDetail());
    const consentStep = await flow.login(browser, interaction);
    const response = await browser.get(consentStep);
    expect(response.status).toBe(200);
    expect(response.headers.get("content-security-policy")).toContain("default-src 'none'");
    expect(response.headers.get("cache-control")).toBe("no-store");
    expect(response.headers.get("x-frame-options")).toBe("DENY");
    const html = await response.text();

    expect(html).toContain('<html lang="es">');
    expect(html).toContain("¿Autorizas a Fintech de Pruebas S.A.S. a consultar tus datos?");
    expect(html).toContain(`NIT ${taxId}`);
    expect(html).toContain("«Comparador de Créditos»");
    expect(html).toContain("Estudio de portabilidad de tu crédito: Estudiar el traslado de tu crédito de consumo");
    expect(html).toContain("<strong>Datos de identificación y contacto.</strong>");
    expect(html).toContain("<strong>Créditos de consumo y sus condiciones.</strong> Saldo, tasa, plazo");
    expect(html).not.toContain("Cuentas y depósitos");
    expect(html).toMatch(/<time datetime="[^"]+">\d{1,2} de [a-z]+ de \d{4}<\/time>/);
    expect(html).toContain("versión 2026-11");
    expect(html).toContain(">Autorizar</button>");
    expect(html).toContain(">No autorizar</button>");
    expect(html.match(/name="csrf_token"/g)).toHaveLength(2);

    for (const personal of [customer.givenNames, customer.familyNames, customer.documentNumber, customer.email, customer.mobilePhone]) {
      expect(html).not.toContain(personal);
    }
  });

  it("escapes what the third party sends", async () => {
    const detail = consentDetail({ purpose_description: '<script>alert("x")</script> para estudio' });
    const { browser, interaction } = await flow.startAuthorization(detail);
    const html = await (await browser.get(await flow.login(browser, interaction))).text();
    expect(html).not.toContain("<script>");
    expect(html).toContain("&lt;script&gt;alert(&quot;x&quot;)&lt;/script&gt; para estudio");
  });

  it("states that the entity's channel authenticates the consumer when the source is not simulated", async () => {
    const authenticator = createConsumerAuthenticator({ kind: "entity-core" } as CustomerDataSource);
    expect(authenticator.kind).toBe("unconfigured");
    expect(authenticator.renderLogin({ action: "/x", csrfToken: "t" })).toContain("la provee el canal de la entidad");
    await expect(authenticator.authenticate({ body: {} } as Request)).rejects.toMatchObject({ status: 501, code: "consumer_authentication_not_configured" });
    expect(createConsumerAuthenticator(server.dataSource)).toBeInstanceOf(SimulatedConsumerAuthenticator);
  });
});

describe("Mis autorizaciones", () => {
  it("asks the consumer to sign in first, with an anti-forgery token on the login form", async () => {
    const browser = new Browser(server.baseUrl);
    expect(location(await browser.get("/consumer"))).toBe("/consumer/authorizations");
    expect(location(await browser.get("/consumer/authorizations"))).toBe("/consumer/login");

    const loginPage = await browser.get("/consumer/login");
    expect(loginPage.status).toBe(200);
    expect(await loginPage.text()).toContain("En producción, este paso lo realiza el canal de la entidad.");
    const forged = await browser.post("/consumer/login", { csrf_token: "forged", document_type: customer.documentType, document_number: customer.documentNumber });
    expect(forged.status).toBe(403);
    expect(forged.headers.get("content-type")).toMatch(/^text\/html/);
    expect(forged.headers.get("content-security-policy")).toContain("default-src 'none'");
    const forgedPage = await forged.text();
    expect(forgedPage).toContain("El formulario ya no es válido");
    expect(forgedPage).toContain("<code>csrf_token_invalid</code>");

    const wrong = await browser.submit("/consumer/login", "/consumer/login", { document_type: "CC", document_number: "1999999999" });
    expect(wrong.status).toBe(401);
    expect(await wrong.text()).toContain("No encontramos un cliente con ese documento.");

    const signedIn = await browser.submit("/consumer/login", "/consumer/login", {
      document_type: customer.documentType,
      document_number: customer.documentNumber,
    });
    expect(location(signedIn)).toBe("/consumer/authorizations");
    const cookie = signedIn.headers.getSetCookie().find((header) => header.startsWith("of_consumer_session="))!;
    expect(cookie).toMatch(/Path=\/consumer/);
    expect(cookie).toMatch(/HttpOnly/);
    expect(cookie).toMatch(/SameSite=Strict/);
  });

  it("lists only the consumer's own authorizations with their status and lets them revoke", async () => {
    const active = await grantDirectly(server.consents, customer.id, tpp.clientId, { purpose: "personal_finance_management" });
    const revoked = await grantDirectly(server.consents, customer.id, tpp.clientId, { purpose: "account_aggregation" });
    await server.consents.revoke(revoked.id, { kind: "consumer", subjectId: customer.id });
    const foreign = await grantDirectly(server.consents, neighbour.id, tpp.clientId, { purpose: "credit_application_assessment" });

    const browser = await panelLogin(server, customer);
    const response = await browser.get("/consumer/authorizations");
    expect(response.headers.get("cache-control")).toBe("no-store");
    const html = await response.text();
    expect(html).toContain("<h1>Mis autorizaciones</h1>");
    expect(html).toContain(`<section class="card" aria-labelledby="c-${active.id}">`);
    expect(html).toContain(`<section class="card" aria-labelledby="c-${revoked.id}">`);
    expect(html).not.toContain(foreign.id);
    expect(html).not.toContain("Estudio de una solicitud de crédito");
    expect(html).toContain("Gestión de tus finanzas personales");
    expect(html).toContain(">Vigente</span>");
    expect(html).toContain(">Revocada</span>");
    expect(html).toContain(`NIT</dt><dd>${taxId}`);
    expect(html).toContain(`/consumer/authorizations/${active.id}/revoke`);
    expect(html).not.toContain(`/consumer/authorizations/${revoked.id}/revoke`);
    expect(html).not.toContain(customer.documentNumber);
    expect(html).not.toContain(customer.givenNames);

    const withoutToken = await browser.post(`/consumer/authorizations/${active.id}/revoke`);
    expect(withoutToken.status).toBe(403);
    expect((await server.consents.get(active.id)).status).toBe("ACTIVE");

    const someoneElses = await browser.submit("/consumer/authorizations", `/consumer/authorizations/${foreign.id}/revoke`);
    expect(someoneElses.status).toBe(404);
    expect((await server.consents.get(foreign.id)).status).toBe("ACTIVE");

    const done = await browser.submit("/consumer/authorizations", `/consumer/authorizations/${active.id}/revoke`);
    expect(location(done)).toBe("/consumer/authorizations?resultado=revocada");
    expect((await server.consents.get(active.id)).status).toBe("REVOKED");
    const after = await (await browser.get("/consumer/authorizations?resultado=revocada")).text();
    expect(after).toContain('role="status"');
    expect(after).toContain("La autorización quedó revocada.");

    const repeated = await browser.submit("/consumer/authorizations", `/consumer/authorizations/${active.id}/revoke`);
    expect(location(repeated)).toBe("/consumer/authorizations?resultado=no-revocable");
  });

  it("ends the session on logout and refuses a tampered session cookie", async () => {
    const browser = await panelLogin(server, customer);
    const out = await browser.submit("/consumer/authorizations", "/consumer/logout");
    expect(location(out)).toBe("/consumer/login");
    expect(location(await browser.get("/consumer/authorizations"))).toBe("/consumer/login");

    const forged = Buffer.from(JSON.stringify({ subjectId: neighbour.id, sessionId: "x", expiresAt: Date.now() + 60_000 })).toString("base64url");
    const response = await fetch(`${server.baseUrl}/consumer/authorizations`, {
      headers: { cookie: `of_consumer_session=${forged}.c2lnbmF0dXJl` },
      redirect: "manual",
    });
    expect(response.headers.get("location")).toBe("/consumer/login");
  });

  it("only exposes the anti-forgery token inside the consumer's own pages", async () => {
    const browser = await panelLogin(server, customer);
    const token = csrfToken(await (await browser.get("/consumer/authorizations")).text());
    const other = await panelLogin(server, neighbour);
    const consent = await grantDirectly(server.consents, neighbour.id, tpp.clientId);
    const crossed = await other.post(`/consumer/authorizations/${consent.id}/revoke`, { csrf_token: token });
    expect(crossed.status).toBe(403);
  });
});

describe("errors on the consumer screens", () => {
  const expectHtmlError = async (response: Response, status: number, code: string, text: string) => {
    expect(response.status).toBe(status);
    expect(response.headers.get("content-type")).toMatch(/^text\/html/);
    expect(response.headers.get("content-security-policy")).toContain("default-src 'none'");
    expect(response.headers.get("cache-control")).toBe("no-store");
    const html = await response.text();
    expect(html).toContain('<html lang="es">');
    expect(html).toContain(text);
    expect(html).toContain(`<code>${code}</code>`);
    expect(html).not.toContain("error_description");
    return html;
  };

  it("answers an expired panel session, a foreign consent and an unknown authorization session in HTML", async () => {
    const consent = await grantDirectly(server.consents, neighbour.id, tpp.clientId);
    const anonymous = new Browser(server.baseUrl);
    const html = await expectHtmlError(
      await anonymous.post(`/consumer/authorizations/${consent.id}/revoke`, { csrf_token: "x" }),
      401,
      "consumer_session_required",
      "Tu sesión terminó",
    );
    expect(html).toContain('<a href="/consumer/login">');
    expect(await anonymous.post("/consumer/logout").then((response) => response.status)).toBe(401);

    const browser = await panelLogin(server, customer);
    await expectHtmlError(
      await browser.submit("/consumer/authorizations", `/consumer/authorizations/${consent.id}/revoke`),
      404,
      "consent_not_found",
      "No encontramos esa autorización",
    );
    await expectHtmlError(await anonymous.get("/interaction/unknown-session"), 400, "interaction_not_found", "La solicitud de autorización no existe o venció");
    expect((await server.consents.get(consent.id)).status).toBe("ACTIVE");
  });
});

describe("consumer login rate limit", () => {
  let limited: TestServer;

  beforeAll(async () => {
    limited = await startTestServer({ env: { RATE_LIMIT_CONSUMER_LOGIN_MAX: "2", RATE_LIMIT_CONSUMER_LOGIN_WINDOW_SECONDS: "300" } });
  });

  afterAll(async () => {
    await limited.close();
  });

  it("limits sign-in attempts per client on the panel and on the consent screen, answering in HTML", async () => {
    const browser = new Browser(limited.baseUrl);
    const attempt = () => browser.submit("/consumer/login", "/consumer/login", { document_type: "CC", document_number: "1999999999" });
    expect((await attempt()).status).toBe(401);
    expect((await attempt()).status).toBe(401);
    const blocked = await attempt();
    expect(blocked.status).toBe(429);
    expect(Number(blocked.headers.get("retry-after"))).toBeGreaterThan(0);
    expect(Number(blocked.headers.get("retry-after"))).toBeLessThanOrEqual(300);
    expect(await blocked.text()).toContain("Demasiados intentos");

    const rightDocument = await browser.submit("/consumer/login", "/consumer/login", { document_type: customer.documentType, document_number: customer.documentNumber });
    expect(rightDocument.status).toBe(429);
    const interactionLogin = await browser.post("/interaction/any-session/login", { document_type: "CC", document_number: "1999999999" });
    expect(interactionLogin.status).toBe(429);
  });
});
