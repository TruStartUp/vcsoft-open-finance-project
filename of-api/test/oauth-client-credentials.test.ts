import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it } from "vitest";
import { startTestServer, type TestServer } from "./helpers/server.js";
import { TestThirdParty, postForm } from "./helpers/third-party.js";

let server: TestServer;
let tokenEndpoint: string;

beforeAll(async () => {
  server = await startTestServer();
  tokenEndpoint = `${server.config.issuer}/token`;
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

async function requestToken(tpp: TestThirdParty, options: { dpop?: boolean; audience?: string; scope?: string } = {}) {
  const headers: Record<string, string> = options.dpop === false ? {} : { DPoP: await tpp.dpopProof("POST", tokenEndpoint) };
  return postForm(
    tokenEndpoint,
    { grant_type: "client_credentials", scope: options.scope ?? "consents", ...(await tpp.clientAuth(server, options.audience)) },
    headers,
  );
}

function lastDetail(event = "grant.error"): string | undefined {
  return server.events.filter((entry) => entry.event === event).at(-1)?.detail;
}

describe("authorization server metadata", () => {
  it("publishes a FAPI 2.0 oriented configuration", async () => {
    const response = await fetch(`${server.config.issuer}/.well-known/openid-configuration`);
    expect(response.status).toBe(200);
    const metadata = (await response.json()) as Record<string, unknown>;
    expect(metadata).toMatchObject({
      issuer: server.config.issuer,
      token_endpoint: tokenEndpoint,
      pushed_authorization_request_endpoint: `${server.config.issuer}/request`,
      require_pushed_authorization_requests: true,
      response_types_supported: ["code"],
      code_challenge_methods_supported: ["S256"],
      token_endpoint_auth_methods_supported: ["private_key_jwt"],
      token_endpoint_auth_signing_alg_values_supported: ["PS256", "ES256"],
      dpop_signing_alg_values_supported: ["ES256", "PS256"],
      authorization_details_types_supported: ["customer_data_access"],
      authorization_response_iss_parameter_supported: true,
      grant_types_supported: ["authorization_code", "refresh_token", "client_credentials"],
    });
    expect(metadata.scopes_supported).toEqual(["openid", "offline_access", "customer_data", "consents", "applications"]);
    expect(metadata).not.toHaveProperty("registration_endpoint");
    expect(metadata).not.toHaveProperty("userinfo_endpoint");
  });

  it("serves only public signing keys", async () => {
    const { keys } = (await (await fetch(`${server.config.issuer}/jwks`)).json()) as { keys: Record<string, unknown>[] };
    expect(keys).toHaveLength(1);
    expect(keys[0]).toMatchObject({ kid: "test-signing-key", kty: "EC", alg: "ES256" });
    expect(keys[0]).not.toHaveProperty("d");
  });
});

describe("client credentials with private_key_jwt and DPoP", () => {
  let tpp: TestThirdParty;

  beforeAll(async () => {
    tpp = await TestThirdParty.create();
    await tpp.register(server);
  });

  it("refuses tokens while the third party is pending", async () => {
    const { status, body } = await requestToken(tpp);
    expect(status).toBe(401);
    expect(body).toEqual({ error: "invalid_client", error_description: "client authentication failed" });
    expect(lastDetail()).toBe("third_party_pending");
  });

  it("issues a short-lived, DPoP-bound token once the third party is enabled", async () => {
    await tpp.transition(server, "enable");
    const { status, body } = await requestToken(tpp);
    expect(status).toBe(200);
    expect(body).toMatchObject({ token_type: "DPoP", expires_in: 300, scope: "consents" });
    expect(body).not.toHaveProperty("refresh_token");

    const stored = await server.provider.ClientCredentials.find(body.access_token);
    expect(stored).toMatchObject({ clientId: tpp.clientId, aud: server.config.apiAudience, scope: "consents" });
    expect(stored!["jkt"]).toBe(tpp.dpopThumbprint);
  });

  it("rejects a token request without a DPoP proof", async () => {
    const { status, body } = await requestToken(tpp, { dpop: false });
    expect(status).toBe(400);
    expect(body.error).toBe("invalid_grant");
    expect(lastDetail()).toBe("DPoP proof JWT not provided");
  });

  it("rejects a client assertion whose audience is not the issuer", async () => {
    const { status, body } = await requestToken(tpp, { audience: tokenEndpoint });
    expect(status).toBe(401);
    expect(body.error).toBe("invalid_client");
    expect(lastDetail()).toBe("audience (aud) must equal the issuer identifier url");
  });

  it("rejects a replayed client assertion", async () => {
    const auth = await tpp.clientAuth(server);
    const send = async () =>
      postForm(tokenEndpoint, { grant_type: "client_credentials", scope: "consents", ...auth }, { DPoP: await tpp.dpopProof("POST", tokenEndpoint) });
    expect((await send()).status).toBe(200);
    const replay = await send();
    expect(replay.status).toBe(401);
    expect(replay.body.error).toBe("invalid_client");
    expect(lastDetail()).toBe("client assertion tokens must only be used once");
  });

  it("rejects an assertion signed with a key that is not registered", async () => {
    const stranger = await TestThirdParty.create();
    const assertion = await tpp.clientAssertion(server.config.issuer, { key: stranger.signingKey });
    const { status, body } = await postForm(
      tokenEndpoint,
      {
        grant_type: "client_credentials",
        client_id: tpp.clientId,
        client_assertion_type: "urn:ietf:params:oauth:client-assertion-type:jwt-bearer",
        client_assertion: assertion,
      },
      { DPoP: await tpp.dpopProof("POST", tokenEndpoint) },
    );
    expect(status).toBe(401);
    expect(body.error).toBe("invalid_client");
    expect(lastDetail()).toMatch(/signature verification failed/);
  });

  it("does not accept client secrets", async () => {
    const { status, body } = await postForm(
      tokenEndpoint,
      { grant_type: "client_credentials", client_id: tpp.clientId, client_secret: "guess" },
      { DPoP: await tpp.dpopProof("POST", tokenEndpoint) },
    );
    expect(status).toBe(401);
    expect(body).toEqual({ error: "invalid_client", error_description: "client authentication failed" });
    expect(lastDetail()).toBe("the provided authentication mechanism does not match the registered client authentication method");
  });

  it("never grants consumer data scopes or unknown scopes without a consumer", async () => {
    const { status, body } = await requestToken(tpp, { scope: "customer_data admin consents" });
    expect(status).toBe(200);
    expect(body.scope).toBe("consents");
  });

  it("drops issued tokens and refuses new ones when the third party is suspended", async () => {
    const issued = await requestToken(tpp);
    expect(issued.status).toBe(200);
    await tpp.transition(server, "suspend", "Security review in progress");

    expect(await server.provider.ClientCredentials.find(issued.body.access_token)).toBeUndefined();
    const { status, body } = await requestToken(tpp);
    expect(status).toBe(401);
    expect(body.error).toBe("invalid_client");
    expect(lastDetail()).toBe("third_party_suspended");
  });

  it("issues tokens again after re-enabling and refuses them for good after revocation", async () => {
    await tpp.transition(server, "enable", "Review closed");
    expect((await requestToken(tpp)).status).toBe(200);

    await tpp.transition(server, "revoke", "Contract terminated");
    const { status } = await requestToken(tpp);
    expect(status).toBe(401);
    expect(lastDetail()).toBe("third_party_revoked");
  });
});
