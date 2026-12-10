export function guideSnippets(api: string) {
  const issuer = `${api}/oauth`;
  return {
    discovery: `curl ${issuer}/.well-known/openid-configuration`,

    keys: `import { exportJWK, generateKeyPair } from "jose";

// Signing key for private_key_jwt. Keep the private key in your secrets manager.
const signing = await generateKeyPair("ES256", { extractable: true });
const kid = crypto.randomUUID();
const publicJwk = { ...(await exportJWK(signing.publicKey)), kid, alg: "ES256", use: "sig" };
console.log(JSON.stringify({ keys: [publicJwk] }));`,

    register: `curl -X POST ${api}/registry/third-parties \\
  -H "content-type: application/json" \\
  -d '{
    "legal_name": "Fintech Ejemplo S.A.S.",
    "tax_id": "900123456-8",
    "contact_email": "integraciones@fintech.example",
    "application": {
      "client_name": "Comparador de créditos",
      "redirect_uris": ["https://fintech.example/callback"],
      "grant_types": ["authorization_code", "refresh_token", "client_credentials"],
      "jwks": { "keys": [ { "kty": "EC", "crv": "P-256", "x": "…", "y": "…", "kid": "…", "alg": "ES256", "use": "sig" } ] },
      "notification_uri": "https://fintech.example/consent-events"
    }
  }'`,

    helpers: `import { createHash, randomBytes } from "node:crypto";
import { SignJWT, exportJWK, generateKeyPair } from "jose";

const issuer = "${issuer}";
const clientId = "<client_id>";

// private_key_jwt: a fresh, single-use assertion for every call to the authorization server.
const clientAssertion = () =>
  new SignJWT({})
    .setProtectedHeader({ alg: "ES256", kid })
    .setIssuer(clientId)
    .setSubject(clientId)
    .setAudience(issuer)
    .setIssuedAt()
    .setExpirationTime("60s")
    .setJti(crypto.randomUUID())
    .sign(signing.privateKey);

const clientAuth = async () => ({
  client_id: clientId,
  client_assertion_type: "urn:ietf:params:oauth:client-assertion-type:jwt-bearer",
  client_assertion: await clientAssertion(),
});

// DPoP: one key pair per session; a new proof for every request.
const dpop = await generateKeyPair("ES256", { extractable: true });
const dpopJwk = await exportJWK(dpop.publicKey);
const dpopProof = (htm, htu, accessToken) =>
  new SignJWT({
    htm,
    htu,
    ...(accessToken ? { ath: createHash("sha256").update(accessToken).digest("base64url") } : {}),
  })
    .setProtectedHeader({ alg: "ES256", typ: "dpop+jwt", jwk: dpopJwk })
    .setIssuedAt()
    .setJti(crypto.randomUUID())
    .sign(dpop.privateKey);`,

    par: `const verifier = randomBytes(32).toString("base64url");
const challenge = createHash("sha256").update(verifier).digest("base64url");
const state = randomBytes(16).toString("hex");

const authorizationDetails = [{
  type: "customer_data_access",
  actions: ["read"],
  datatypes: ["customer_profile", "consumer_loans", "consumer_loan_portability"],
  purpose: "credit_portability_assessment",
  purpose_description: "Estudiar el traslado de tu crédito de consumo",
  expires_at: "2027-05-17T00:00:00Z",
}];

const parEndpoint = \`\${issuer}/request\`;
const par = await fetch(parEndpoint, {
  method: "POST",
  headers: { "content-type": "application/x-www-form-urlencoded", DPoP: await dpopProof("POST", parEndpoint) },
  body: new URLSearchParams({
    response_type: "code",
    redirect_uri: "https://fintech.example/callback",
    scope: "openid offline_access customer_data",
    state,
    code_challenge: challenge,
    code_challenge_method: "S256",
    authorization_details: JSON.stringify(authorizationDetails),
    ...(await clientAuth()),
  }),
});
const { request_uri } = await par.json(); // 201 Created

// Send the consumer's browser here:
const authorizeUrl = \`\${issuer}/auth?\${new URLSearchParams({ client_id: clientId, request_uri })}\`;`,

    callback: `// https://fintech.example/callback?code=…&state=…&iss=${encodeURIComponent(issuer)}
const callback = new URL(requestUrl);
if (callback.searchParams.get("state") !== state) throw new Error("state mismatch");
if (callback.searchParams.get("iss") !== issuer) throw new Error("issuer mismatch");
if (callback.searchParams.has("error")) throw new Error(callback.searchParams.get("error")); // access_denied if the consumer declined`,

    token: `const tokenEndpoint = \`\${issuer}/token\`;
const response = await fetch(tokenEndpoint, {
  method: "POST",
  headers: { "content-type": "application/x-www-form-urlencoded", DPoP: await dpopProof("POST", tokenEndpoint) },
  body: new URLSearchParams({
    grant_type: "authorization_code",
    code: callback.searchParams.get("code"),
    redirect_uri: "https://fintech.example/callback",
    code_verifier: verifier,
    ...(await clientAuth()),
  }),
});
const token = await response.json();
// token.token_type === "DPoP"; token.authorization_details[0].consent_id identifies the consent.`,

    data: `async function callApi(method, path, accessToken, body) {
  const url = \`${api}\${path}\`;
  const response = await fetch(url, {
    method,
    headers: {
      authorization: \`DPoP \${accessToken}\`,
      DPoP: await dpopProof(method, url.split("?")[0], accessToken),
      ...(body ? { "content-type": "application/json" } : {}),
    },
    ...(body ? { body: JSON.stringify(body) } : {}),
  });
  return { status: response.status, profile: response.headers.get("exchange-profile"), body: await response.json() };
}

await callApi("GET", "/open-finance/customer", token.access_token);
await callApi("GET", "/open-finance/products", token.access_token);
await callApi("GET", "/open-finance/products/consumer-loans", token.access_token);
await callApi("GET", "/open-finance/products/deposit-accounts", token.access_token);`,

    portability: `const request = await callApi("POST", "/open-finance/portability-requests", token.access_token, {
  consumer_loan_id: "<loan id from /open-finance/products/consumer-loans>",
});
// 201: balance at date, annual effective rate, remaining term, installment, next payment date and status.
await callApi("GET", \`/open-finance/portability-requests/\${request.body.portability_request_id}\`, token.access_token);`,

    consents: `async function clientCredentials(scope) {
  const response = await fetch(tokenEndpoint, {
    method: "POST",
    headers: { "content-type": "application/x-www-form-urlencoded", DPoP: await dpopProof("POST", tokenEndpoint) },
    body: new URLSearchParams({ grant_type: "client_credentials", scope, ...(await clientAuth()) }),
  });
  return (await response.json()).access_token;
}

const consentsToken = await clientCredentials("consents");
const consentId = token.authorization_details[0].consent_id;
await callApi("GET", \`/open-finance/consents/\${consentId}\`, consentsToken);
// Terminate it when your service no longer needs the data:
await callApi("DELETE", \`/open-finance/consents/\${consentId}\`, consentsToken);`,

    refresh: `const refreshed = await fetch(tokenEndpoint, {
  method: "POST",
  headers: { "content-type": "application/x-www-form-urlencoded", DPoP: await dpopProof("POST", tokenEndpoint) },
  body: new URLSearchParams({ grant_type: "refresh_token", refresh_token: token.refresh_token, ...(await clientAuth()) }),
});
// invalid_grant when the consent is no longer active.`,

    notifications: `import { createRemoteJWKSet, jwtVerify } from "jose";

const moduleKeys = createRemoteJWKSet(new URL("${api}/open-finance/notifications/jwks"));
const EVENT = "${api}/open-finance/events/consent-status-changed";

// POST to your notification_uri, content-type application/secevent+jwt
export async function onConsentEvent(rawBody) {
  const { payload } = await jwtVerify(rawBody, moduleKeys, {
    issuer: "${api}",
    audience: clientId,
    typ: "secevent+jwt",
  });
  if (await alreadyProcessed(payload.jti)) return 202; // retries keep the same jti
  const { consent_id, status, reason, occurred_at } = payload.events[EVENT];
  // status: revoked | expired | suspended | active (reactivated)
  return 202; // any 2xx; otherwise the module retries with backoff
}`,

    selfService: `const appToken = await clientCredentials("applications");

await callApi("GET", "/open-finance/application", appToken);

// Change where notifications are delivered (null removes it):
await callApi("PATCH", "/open-finance/application", appToken, {
  notification_uri: "https://fintech.example/new-consent-events",
});

// Rotate keys: publish the new key next to the current one, switch your signer, then remove the old key.
await callApi("PATCH", "/open-finance/application", appToken, {
  jwks: { keys: [newPublicJwk, currentPublicJwk] },
});`,
  };
}
