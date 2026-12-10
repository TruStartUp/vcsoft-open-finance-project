import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it } from "vitest";
import type { Customer } from "../src/data-source/index.js";
import type { SimulatedCustomerDataSource } from "../src/data-source/simulated/simulated-customer-data-source.js";
import { Browser, DAY_MS, consentDetail, createFlow, location, pkce } from "./helpers/authorization-flow.js";
import { startTestServer, type TestServer } from "./helpers/server.js";
import { REDIRECT_URI, TestThirdParty, postForm } from "./helpers/third-party.js";

let server: TestServer;
let tpp: TestThirdParty;
let customer: Customer;

let flow: ReturnType<typeof createFlow>;

beforeAll(async () => {
  server = await startTestServer();
  tpp = await TestThirdParty.create();
  await tpp.register(server);
  await tpp.transition(server, "enable");
  customer = (server.dataSource as SimulatedCustomerDataSource).snapshot().customers[0]!;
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

const pushAuthorizationRequest = (...args: Parameters<typeof flow.pushAuthorizationRequest>) => flow.pushAuthorizationRequest(...args);
const startAuthorization = (detail?: Record<string, unknown>) => flow.startAuthorization(detail);
const login = (browser: Browser, interaction: string) => flow.login(browser, interaction);
const approve = (browser: Browser, interaction: string) => flow.approve(browser, interaction);
const exchangeCode = (code: string, verifier: string, client?: TestThirdParty) => flow.exchangeCode(code, verifier, client);

describe("authorization code with PAR, PKCE, private_key_jwt, DPoP and RAR", () => {
  it("completes the flow end to end and binds the token to the consented details", async () => {
    const detail = consentDetail();
    const { browser, interaction, verifier } = await startAuthorization(detail);

    const loginPage = await browser.get(interaction);
    expect(loginPage.status).toBe(200);
    expect(await loginPage.text()).toContain("Identifícate");

    const consent = await login(browser, interaction);
    const consentPage = await browser.get(consent);
    const html = await consentPage.text();
    expect(html).toContain("Comparador de Créditos");
    expect(html).toContain("Estudiar el traslado de tu crédito de consumo");
    expect(html).toContain("Créditos de consumo y sus condiciones");
    expect(html).toContain("Datos de identificación y contacto");

    const callback = await approve(browser, consent);
    expect(`${callback.origin}${callback.pathname}`).toBe(REDIRECT_URI);
    expect(callback.searchParams.get("iss")).toBe(server.config.issuer);
    const code = callback.searchParams.get("code")!;
    expect(code).toBeTruthy();

    const token = await exchangeCode(code, verifier);
    expect(token.status).toBe(200);
    const granted = { ...detail, consent_id: expect.stringMatching(/^[0-9a-f-]{36}$/) };
    expect(token.body).toMatchObject({ token_type: "DPoP", expires_in: 300, authorization_details: [granted] });
    expect(token.body.scope).toBe("customer_data");
    expect(token.body.id_token).toEqual(expect.any(String));
    expect(token.body).not.toHaveProperty("refresh_token");

    const stored = await server.provider.AccessToken.find(token.body.access_token);
    expect(stored).toMatchObject({ accountId: customer.id, clientId: tpp.clientId, aud: server.config.apiAudience, rar: [granted] });
    expect(stored!["jkt"]).toBe(tpp.dpopThumbprint);

    const introspection = await postForm(`${server.config.issuer}/token/introspection`, {
      token: token.body.access_token,
      ...(await tpp.clientAuth(server)),
    });
    expect(introspection.status).toBe(200);
    expect(introspection.body).toMatchObject({
      active: true,
      client_id: tpp.clientId,
      sub: customer.id,
      token_type: "DPoP",
      cnf: { jkt: tpp.dpopThumbprint },
      authorization_details: [granted],
    });

    const replay = await exchangeCode(code, verifier);
    expect(replay.status).toBe(400);
    expect(replay.body.error).toBe("invalid_grant");
  });

  it("requires a PKCE challenge in the pushed request", async () => {
    const { status, body } = await pushAuthorizationRequest(tpp, { authorization_details: JSON.stringify([consentDetail()]) });
    expect(status).toBe(400);
    expect(body).toEqual({ error: "invalid_request", error_description: "Authorization Server policy requires PKCE to be used for this request" });
  });

  it("rejects the plain PKCE method", async () => {
    const { status, body } = await pushAuthorizationRequest(tpp, { code_challenge: pkce().verifier, code_challenge_method: "plain" });
    expect(status).toBe(400);
    expect(body).toEqual({ error: "invalid_request", error_description: "not supported value of code_challenge_method" });
  });

  it("refuses authorization requests that were not pushed", async () => {
    const browser = new Browser(server.baseUrl);
    const response = await browser.get(
      `${server.config.issuer}/auth?${new URLSearchParams({
        client_id: tpp.clientId,
        response_type: "code",
        redirect_uri: REDIRECT_URI,
        scope: "openid customer_data",
        code_challenge: pkce().challenge,
        code_challenge_method: "S256",
      })}`,
    );
    const callback = new URL(location(response));
    expect(callback.searchParams.get("error")).toBe("invalid_request");
    expect(callback.searchParams.get("error_description")).toBe("Pushed Authorization Request must be used");
  });

  it.each([
    ["an unknown data category", { datatypes: ["tax_returns"] }, "customer_data_access.datatypes.0 must be one of: customer_profile, consumer_loans, deposit_accounts, consumer_loan_portability"],
    [
      "portability under another purpose",
      { datatypes: ["consumer_loans", "consumer_loan_portability"], purpose: "account_aggregation" },
      "customer_data_access.purpose must be credit_portability_assessment when consumer_loan_portability is requested",
    ],
    [
      "portability without consumer loans",
      { datatypes: ["consumer_loan_portability"] },
      "customer_data_access.datatypes consumer_loan_portability requires consumer_loans to identify the loan",
    ],
    ["an expired validity", { expires_at: new Date(Date.now() - DAY_MS).toISOString() }, "customer_data_access.expires_at must be in the future"],
    ["a validity above the maximum", { expires_at: new Date(Date.now() + 400 * DAY_MS).toISOString() }, "customer_data_access.expires_at must be at most 365 days from now"],
    ["a missing purpose", { purpose: undefined }, "customer_data_access.purpose is required"],
    ["an unknown member", { amount: "1000" }, 'customer_data_access.detail Unrecognized key: "amount"'],
    ["a write action", { actions: ["write"] }, 'customer_data_access.actions.0 only "read" is supported'],
  ])("rejects authorization details with %s", async (_label, overrides, description) => {
    const { status, body } = await pushAuthorizationRequest(tpp, {
      code_challenge: pkce().challenge,
      code_challenge_method: "S256",
      authorization_details: JSON.stringify([consentDetail(overrides)]),
    });
    expect(status).toBe(400);
    expect(body).toEqual({ error: "invalid_authorization_details", error_description: description });
  });

  it("rejects an unsupported authorization details type", async () => {
    const { status, body } = await pushAuthorizationRequest(tpp, {
      code_challenge: pkce().challenge,
      code_challenge_method: "S256",
      authorization_details: JSON.stringify([{ type: "payment_initiation" }]),
    });
    expect(status).toBe(400);
    expect(body).toEqual({
      error: "invalid_authorization_details",
      error_description: "unsupported authorization details type value (authorization details index 0)",
    });
  });

  it("does not sign in an unknown consumer", async () => {
    const { browser, interaction } = await startAuthorization();
    const response = await browser.submit(interaction, `${interaction}/login`, { document_type: "CC", document_number: "1999999999" });
    expect(response.status).toBe(401);
    expect(await response.text()).toContain("No encontramos un cliente con ese documento.");
  });

  it("returns access_denied when the consumer does not authorize", async () => {
    const { browser, interaction } = await startAuthorization();
    const consent = await login(browser, interaction);
    const resume = location(await browser.submit(consent, `${consent}/abort`));
    const callback = new URL(location(await browser.get(resume)));
    expect(callback.searchParams.get("error")).toBe("access_denied");
    expect(callback.searchParams.get("error_description")).toBe("The consumer did not authorize the request");
  });

  it("rejects a code exchange with the wrong PKCE verifier", async () => {
    const { browser, interaction } = await startAuthorization();
    const code = (await approve(browser, await login(browser, interaction))).searchParams.get("code")!;
    const { status, body } = await exchangeCode(code, pkce().verifier);
    expect(status).toBe(400);
    expect(body.error).toBe("invalid_grant");
    expect(server.events.at(-1)?.detail).toBe("code_verifier does not match code_challenge");
  });

  it("rejects a code exchange signed with a different DPoP key", async () => {
    const { browser, interaction, verifier } = await startAuthorization();
    const code = (await approve(browser, await login(browser, interaction))).searchParams.get("code")!;
    const { status, body } = await exchangeCode(code, verifier, await TestThirdParty.create());
    expect(status).toBe(400);
    expect(body.error).toBe("invalid_grant");
    expect(server.events.at(-1)?.detail).toBe("DPoP proof key thumbprint does not match dpop_jkt");
  });

  it("stops a flow in progress when the third party is suspended", async () => {
    const { browser, interaction, verifier } = await startAuthorization();
    const code = (await approve(browser, await login(browser, interaction))).searchParams.get("code")!;
    await tpp.transition(server, "suspend", "Security review in progress");
    try {
      const { status, body } = await exchangeCode(code, verifier);
      expect(status).toBe(401);
      expect(body.error).toBe("invalid_client");
      expect(server.events.at(-1)?.detail).toBe("third_party_suspended");
    } finally {
      await tpp.transition(server, "enable", "Review closed");
    }
  });
});
