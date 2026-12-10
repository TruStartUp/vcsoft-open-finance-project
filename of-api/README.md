# of-api

Backend of the open finance module. It lets the entity share its customers' data with authorized
third parties, always under the customer's prior, express and informed consent.

It contains:

- an OAuth 2.0 authorization server built on [`oidc-provider`](https://github.com/panva/node-oidc-provider),
  configured towards the FAPI 2.0 security profile and persisted in PostgreSQL;
- the third-party registry, with its lifecycle (pending, enabled, suspended, revoked) and the
  administrator actions that drive it, and the third party's self-management of its application
  (notification URI and key rotation);
- the consent manager: consents as first-class records with their evidence, the full lifecycle,
  revocation with immediate effect by the consumer, the third party or the administrator, and the
  cascades from the third-party lifecycle;
- the consumer consent screen and the "Mis autorizaciones" panel (server-rendered HTML in Spanish);
- the hash-chained access log and its integrity check;
- the consents API for third parties and the consent and access-log queries for administrators;
- the product data API (customer profile, deposit accounts, consumer loans), limited to the
  consented categories and purpose, with every access and refusal in the access log;
- consumer loan portability: the information package the destination entity needs to assess
  moving a consumer loan, with each request recorded;
- the adaptation layer: third-party responses come from an interchangeable exchange profile;
- signed notifications to the third party when a consent stops being active or is reactivated,
  delivered from a PostgreSQL outbox with retries, only to public targets;
- rate limits on the public routes, kept in PostgreSQL;
- the test environment catalog of simulated consumers, and cross-origin access for the portal;
- the OpenAPI 3.1 document and a browsable reference, kept in sync with the code by a test;
- the customer data interface (`CustomerDataSource`) and a deterministic simulated implementation;
- health check and OAuth discovery.

Stack: Node 22, TypeScript (strict, ESM), Express 5, Prisma 7 with PostgreSQL 16, pino, vitest.

## Getting started

Requirements: Node 22.12 or later and Docker.

```bash
npm ci
cp .env.example .env
npm run -s secrets:generate        # prints OIDC_JWKS, OIDC_COOKIE_KEYS, ADMIN_TOKEN_SHA256, ACCESS_LOG_HMAC_KEY, NOTIFICATION_JWKS
                                   # and ACCESS_LOG_CHECKPOINT_JWKS for .env;
                                   # the admin token itself goes to stderr, keep it outside .env
docker compose up -d postgres      # PostgreSQL 16 on POSTGRES_PORT (5462), for development and tests
npm run prisma:migrate
npm run seed                       # optional: an enabled demo third party, key in .local/
npm run dev                        # API on API_PORT (3070)
```

The `docker-compose.yml` in this folder only runs the development database. The whole stack
(database, migrations and seed, API and portal) runs from the repository root; see the root
`README.md`. Every port comes from `.env`; nothing listens on a default port.

Check it:

```bash
curl http://localhost:3070/health
curl http://localhost:3070/oauth/.well-known/openid-configuration
open http://localhost:3070/api/docs
```

## Tests

```bash
npm run typecheck && npm test
```

The suite runs against the real PostgreSQL from `docker-compose.yml`, in the database named by
`TEST_DATABASE_URL` (its name must end in `_test`). The global setup creates that database if
needed, drops its schema and applies the migrations, so each run starts clean. Test files run
sequentially.

## Configuration

All configuration comes from environment variables, validated at startup. Invalid or missing
values stop the process with one line per problem, for example:

```
config_invalid: Invalid configuration:
  - API_PORT: must be an integer between 1 and 65535
  - OIDC_JWKS: key 0 must be a private key (missing "d")
```

`.env.example` documents every variable. Secrets live only in `.env` (git-ignored) or in the
secrets manager of the hosting environment.

A database connection that cannot be opened within 5 seconds (`DATABASE_CONNECT_TIMEOUT_MS` in
`src/db.ts`) fails the request instead of holding it until the database is reachable again.

**Unavailable dependencies.** `isDatabaseUnavailable` (`src/db.ts`) tells a database that cannot be
reached, closed the connection, timed out or is shutting down apart from a query that failed. Such a
request answers `503 database_unavailable` with `Retry-After: 5` (an HTML page in Spanish on the
consumer screens), and an unavailable customer data source answers `503 data_source_unavailable`
with the same header. The authorization server answers both with the standard
`503 temporarily_unavailable`, `Retry-After` and an `error_description` that names the dependency
and nothing else; the cause stays in the server log. The refresh token is resolved against the data
source before it is rotated, and the authorization code is exchanged without asking the data source
(the consumer has just been identified and the code is already spent at that point, so a failure
there would turn the third party's retry into a code replay that revokes the consent). Either way,
a token request refused for an unavailable dependency can be retried as is.

## HTTP surface

| Path | Purpose |
|---|---|
| `GET /health` | Database and data source checks (`503` when one fails) |
| `/oauth/*` | Authorization server: discovery, JWKS, PAR, authorization, token, introspection, revocation |
| `/interaction/:uid` | Consumer identification and consent screen (`/login`, `/confirm`, `/abort`) |
| `/consumer` | "Mis autorizaciones": `/login`, `/authorizations`, `POST /authorizations/:id/revoke`, `POST /logout` |
| `POST /registry/third-parties` | A third party registers itself and its first application; starts `pending`. Rate limited |
| `GET /open-finance/application`, `PATCH /open-finance/application` | The third party reads its application and its status, updates its `notification_uri` or rotates its keys (DPoP token with the `applications` scope) |
| `GET /sandbox/consumers` | Simulated consumers (document, name, products) to sign in with; only with the simulated data source |
| `GET /open-finance/consents/:id`, `DELETE /open-finance/consents/:id` | The third party reads or terminates one of its consents (DPoP token with the `consents` scope) |
| `GET /open-finance/customer`, `/open-finance/products`, `/products/deposit-accounts`, `/products/consumer-loans`, `/products/consumer-loans/:loanId` | Consented customer data (DPoP token with the `customer_data` scope) |
| `POST /open-finance/portability-requests`, `GET /open-finance/portability-requests/:id` | Consumer loan portability (same scope, `consumer_loan_portability` category) |
| `GET /open-finance/notifications/jwks` | Public keys that verify consent notifications |
| `GET /api/openapi.yaml`, `GET /api/docs`, `GET /api/docs/scalar.js`, `GET /api/docs/setup.js` | OpenAPI 3.1 document, browsable reference, its self-hosted script and the script's setup |
| `/admin/third-parties` | List (`?status=`), detail, `POST /:id/enable`, `/:id/suspend`, `/:id/revoke`, `/:id/applications` |
| `/admin/consents` | List (`?status=&third_party_id=&subject_id=&purpose=&limit=&before=`), detail with evidence and history, `POST /:id/revoke` (reason required) |
| `/admin/access-log` | Entries (`?consent_id=&third_party_id=&subject_id=&event_type=&limit=&after=`), `GET /verify` for the chain integrity, `POST /verify` against a stored checkpoint, `GET /checkpoint` (signed checkpoint of the last entry) and `GET /checkpoint/jwks` (keys that verify it) |
| `/admin/consent-notifications` | Notifications and their delivery status (`?consent_id=&status=`), `POST /:id/retry` for a failed one (recorded in the access log with the officer) |
| `/admin/portability-requests` | Portability requests (`?consent_id=&third_party_id=&subject_id=&status=`) |

`openapi.yaml` describes every route above (the consumer screens included) and the
authorization server endpoints. Errors share one shape, with a stable `snake_case` code from the
catalog in `src/error-codes.ts` (`AppError` only accepts codes from it):

```json
{ "error": "invalid_status_transition", "error_description": "A pending third party cannot become suspended", "details": { "from": "pending", "to": "suspended", "allowed": ["enabled", "revoked"] } }
```

## Security decisions

**FAPI 2.0 profile.** `oidc-provider` runs with its FAPI 2.0 profile: authorization code only,
Pushed Authorization Requests required, PKCE with `S256` required, `private_key_jwt` as the only
client authentication (assertion audience must be the issuer, single use), `iss` in the
authorization response, and only `PS256`/`ES256`. Dynamic client registration, userinfo and logout
endpoints are off.

**Sender-constrained tokens: DPoP, not mTLS.** Every client is registered with
`dpop_bound_access_tokens`, so the token endpoint refuses requests without a DPoP proof and the
pushed request binds the code to the same key. DPoP works at the application layer, through any
TLS-terminating load balancer or gateway of the hosting cloud, and needs no client-certificate PKI
before the official participant directory exists. mTLS stays available in the library if the
standard ends up requiring it.

**Short-lived opaque tokens.** Access tokens last 5 minutes (configurable up to 10) and are opaque
records in PostgreSQL, so the resource server checks them against the store and a suspension or
revocation takes effect on the next request.

**Consent as Rich Authorization Requests.** A consent request travels as `authorization_details`
of type `customer_data_access`, validated on the pushed request:

```json
{
  "type": "customer_data_access",
  "actions": ["read"],
  "datatypes": ["customer_profile", "consumer_loans", "deposit_accounts"],
  "purpose": "credit_portability_assessment",
  "purpose_description": "Assess moving your consumer loan",
  "expires_at": "2027-05-17T00:00:00Z"
}
```

The approved details are stored in the grant and returned with the token and by introspection.
Tokens obtained with `client_credentials` never carry consumer data scopes.

**Consent-aware tokens.** Every consumer grant belongs to exactly one consent. The token endpoint
refuses to issue an access token (authorization code or refresh) when that consent is not active,
introspection answers `{"active": false}` for tokens whose consent is not active, and the grant's
lifetime ends with the consent's validity.

**Third-party API authentication.** `/open-finance/*` accepts only `Authorization: DPoP <token>`
with a DPoP proof that is signed with the key the token is bound to and matches the method, the URL
and the token (`ath`), is at most 60 seconds old and is used once. The token must be active, issued
for this API (`aud`), carry the route's scope, and belong to an enabled third party.

**Only enabled third parties get tokens.** The authorization server reads OAuth clients straight
from the registry through a dedicated adapter: a client resolves only when its application is
active and its third party is `enabled`. Callers get the standard `invalid_client`; the reason
(`third_party_pending`, `third_party_suspended`, `third_party_revoked`, `application_disabled`) is
logged on the server. Suspending a third party deletes its access tokens, codes and pushed
requests; revoking it also deletes its refresh tokens and grants.

**Third-party self-management.** A `client_credentials` token with the `applications` scope lets
the third party read its application and its status, change its `notification_uri` (or remove
it) and replace its JWKS or JWKS URI (`PATCH /open-finance/application`). The scope is granted only
to client credentials, never with a consumer's consent, and only to applications registered with
it. New keys are validated by the authorization server before they are stored, take effect on the
next client assertion, and the change is appended to the access log as `application.updated` with
the fields that changed. Rotation without downtime: publish old and new key together, switch the
assertions to the new key, then publish the new key alone.

**Rate limits on public routes: PostgreSQL, not process memory.** Self-registration
(`RATE_LIMIT_REGISTRATION_*`, 5 per hour by default) and the simulated consumer sign-in of both
screens (`RATE_LIMIT_CONSUMER_LOGIN_*`, 10 per 5 minutes) are limited per client address with a
fixed window. The counter is one `INSERT ... ON CONFLICT DO UPDATE ... RETURNING` on
`rate_limit_counters`, so every API instance shares it: the module already supports several
instances (the notification outbox, the authorization server state) and a per-process limit would
multiply the allowance by the number of instances and reset on every deploy. These routes are low
traffic, so one indexed write per request costs little, and there is still no Redis to operate.
The bucket stores an HMAC of the address, not the address, and expired windows are purged with the
other periodic clean-ups. Answers are `429 rate_limited` with `Retry-After` (an HTML page on the
consumer screens). Behind a proxy, set `TRUST_PROXY=true` so the client address is the real one; a
gateway or WAF in front can add volumetric protection on top.

**Client address in the technical log: a keyed digest, not the address.** The request log
records `req.client`, the first 16 characters of an HMAC-SHA256 of the client address (the one
Express resolves, so behind a proxy with `TRUST_PROXY=true` it is the real client) with the first
key of `OIDC_COOKIE_KEYS`, the key the rate limiter already uses for its buckets, under a different
label. The address, the port and the `X-Forwarded-For`, `Forwarded` and `X-Real-IP` headers are not
logged. Nothing in the module needs the address in the log, but investigating an incident does need
to tell whether many requests came from one client, and the digest keeps that without storing
personal data in the clear. With the key, an operator can check a known address against the log
(`clientDigest` in `src/logger.ts`); without it, the digest cannot be turned back into an address.
It changes when that key rotates. The consent evidence keeps the address on purpose: it is part of
the proof of the consumer's consent.

**Cross-origin access for the portal.** `/registry`, `/admin` and `/sandbox` answer cross-origin
requests only from `CORS_ALLOWED_ORIGINS` (no credentials, no wildcard). The third-party API, the
authorization server and the consumer screens stay same-origin.

**Administrator authentication.** The admin routes accept one service token, sent as
`Authorization: Bearer`. Only its SHA-256 digest is configured (`ADMIN_TOKEN_SHA256`), and the
comparison is constant-time. This is the smallest secure option while the entity's corporate
identity provider is unknown: it keeps the admin surface out of the third-party OAuth server (no
admin scope that a third-party flow could ever obtain), a leaked configuration does not reveal the
token, and it is replaced by the entity's SSO, or a gateway in front of `/admin`, without touching
the routes. The optional `X-Admin-Actor` header names the officer in the status history.

## Consent manager

`src/consents/consent-service.ts` is the only place that changes a consent's status. Each
transition locks the consent row, checks the lifecycle, writes a row in `consent_status_changes`
(from, to, reason, actor) and an entry in the access log, and invalidates the grant's tokens when
the consent stops being active, all in one transaction.

```
REQUESTED -> ACTIVE | REJECTED
ACTIVE    -> REVOKED | EXPIRED | SUSPENDED
SUSPENDED -> ACTIVE | REVOKED | EXPIRED
```

**Where a consent starts.** The consent row is created when the consumer decides, because only
then is there a holder: the pushed request carries no consumer, and an abandoned request would
otherwise leave orphan rows. The history still starts with `REQUESTED`, dated when the authorization
request reached the module and attributed to the third party, followed in the same transaction by
`ACTIVE` (or `REJECTED`) attributed to the consumer.

**Grant and consent.** Approving creates a new grant for every consent, in the same database
transaction as the consent, its evidence, its history and its log entries (the authorization
server's adapter joins the surrounding transaction). The link is kept both ways: `consents.grant_id`
is unique, and the grant's authorization details carry the `consent_id`, which the third party
receives in the token response and in introspection. One authorization session yields at most one
decision, and a request carries exactly one `customer_data_access` detail: a different purpose needs
a different consent.

**Evidence.** `consent_evidence` stores when and through which channel the consumer decided, the
terms version (`CONSENT_TERMS_VERSION`), exactly what the screen showed (third party, NIT,
application, purpose, data categories in plain language, validity), the user agent and the IP.

**Expiry** is computed when a consent is read (`expires_at` against the clock), so nothing depends
on a scheduled job. The server also records due expiries every ten minutes (`expireDue`), which is
idempotent.

**Cascades.** Suspending a third party suspends its active consents; enabling it again reactivates
the suspended ones that are still valid and records the rest as expired; revoking it revokes its
active and suspended consents. The actor is the administrator who changed the third party, and the
third party's own entry precedes its consents' entries in the access log.

**Immediate revocation.** Revoking deletes the grant and every token issued under it, so the next
use fails: introspection, refresh and the resource server all see it at once. A suspension deletes
the access tokens and authorization codes but keeps the refresh token for a later reactivation.
`ConsentService.assertConsentActive(token)` is the check the resource server calls before serving
data: it resolves the consent from the token's grant and fails with `consent_not_active` and a
reason (`consent_revoked`, `consent_expired`, `consent_suspended`, `consent_mismatch`...).

**Authorization code replay.** When an authorization code is redeemed a second time, the
authorization server refuses it with `invalid_grant` and deletes its grant and tokens, as the OAuth
security profile requires. The `grant.revoked` event of `oidc-provider` then revokes the consent in
the same request, before the answer is sent, with the actor `system:authorization_server` and the
reason `authorization_code_replay`: the change is in the consent's history and in the access log,
and the third party is notified like any other revocation it did not cause.

**Refresh token replay.** The authorization server rotates a refresh token once 70% of its lifetime
has passed (`oidc-provider`'s default for confidential clients). Presenting the old refresh
token again after that is a replay: the library answers `invalid_grant` and deletes the grant and
every token issued under it, and the same event revokes the consent with the actor
`system:authorization_server` and the reason `refresh_token_replay`. It is in the consent's history
and in the access log, and the third party is notified: it may not have caused the replay itself (a
copy of its token may have leaked), so the notification is also a security signal.

**Tokens revoked by the third party.** Revoking a refresh token or an access token at the
revocation endpoint deletes its grant and every token issued under it: `revokeGrantPolicy` is set to
always revoke the grant (the library's default keeps it when an access token is revoked, which
would leave an active consent without tokens). The `grant.revoked` event then terminates the
consent with the actor `third_party:<client_id>` and the reason
`refresh_token_revoked_by_third_party` or `access_token_revoked_by_third_party`. As with any
termination by the third party, it is not notified. A client can only revoke its own tokens.

## Consumer screens

Plain server-rendered HTML in Spanish, without front-end dependencies, with a restrictive
Content-Security-Policy, `no-store` caching and anti-forgery tokens (HMAC bound to the authorization
session or to the panel session) on every form. They show no personal data of the consumer.

- **Consent screen** (`/interaction/:uid`): who asks (legal name, NIT and application), which data,
  what for (purpose and its description) and until when, with two explicit actions: authorize or
  reject.
- **Mis autorizaciones** (`/consumer/authorizations`): the consumer's consents with their status,
  and a button to revoke the active or suspended ones. The panel session is a signed, `HttpOnly`,
  `SameSite=Strict` cookie scoped to `/consumer`.

Errors on these screens (an expired form or session, an unknown authorization session, a
consent that is not the consumer's, too many sign-in attempts...) are HTML pages in Spanish with
the same status code, a plain explanation, a way back where there is one, and the error code for
support. They never answer JSON.

**Consumer authentication is an extension point.** Both screens depend only on
`ConsumerAuthenticator` (`src/consumer/authenticator.ts`). The implementation in this repository
identifies simulated customers by document type and number and only works with the simulated data
source. In production the entity's channel authenticates the consumer: a new implementation of the
interface (for example, one that verifies an assertion issued by the entity's own login) replaces
the simulated one in `createConsumerAuthenticator`, and neither screen changes.

## Product data API

`src/data-api/` serves the consumer's data to the third party. The consumer is always the one
behind the token's consent: no route takes a customer identifier. Each call goes through
`DataAccessGuard`:

1. `ConsentService.assertConsentActive` with the token's grant, client and subject;
2. the purpose, where the operation serves a specific one;
3. the categories the operation returns must all be in the consent (`data_category_not_consented`
   otherwise, with `requested`, `consented` and `missing`);
4. the data is read through `CustomerDataSource` only;
5. the access is appended to the access log as `data.access` (`ALLOWED`) with the consent, the
   third party, the subject, the route, the categories served and the purpose, before the
   response is sent. Every refusal from steps 1 to 4 is appended as `DENIED` with its reason.
   The consent is checked again while the chain lock is held: if it was revoked, suspended or
   expired while the data was being read, nothing is served and the access is appended as
   `DENIED`, so no `ALLOWED` entry ever follows the entry that ended its consent.

| Route | Category |
|---|---|
| `GET /open-finance/customer` | `customer_profile` |
| `GET /open-finance/products/deposit-accounts` | `deposit_accounts` |
| `GET /open-finance/products/consumer-loans`, `/:loanId` | `consumer_loans` |
| `GET /open-finance/products` | The consented subset of `deposit_accounts` and `consumer_loans`; with `?categories=` every listed one must be consented |

A loan that is not the consumer's answers `consumer_loan_not_found`, an unavailable data source
answers `503 data_source_unavailable`, and an answer outside the data contract answers
`502 data_source_invalid_response` (see "Validation at the boundary"); all are recorded as refused
accesses.

## Consumer loan portability

The module plays the entity that delivers the information of a consumer loan, so that the
destination entity can assess moving it. The exchange standard for portability does not exist yet,
so the model is the minimum the current framework supports:

- a new consent category, `consumer_loan_portability`, accepted only with the
  `credit_portability_assessment` purpose and together with `consumer_loans` (which lets the
  destination entity identify the loan); the consent screen explains it in plain Spanish;
- `POST /open-finance/portability-requests` with `{"consumer_loan_id": "..."}` returns the package:
  balance at date, annual effective rate, rate type, remaining term in months, installment, next
  payment date and status, with the loan's identification and a request identifier;
- every request is stored in `portability_requests` with its status (`information_delivered` or
  `rejected` with `consumer_loan_not_found` or `consumer_loan_not_eligible` for a paid-off loan),
  the exchange profile that shaped it, and an access log entry; the third party reads it back with
  `GET /open-finance/portability-requests/:id`, administrators with `/admin/portability-requests`.

The fields, statuses and any later steps (for example, the destination entity reporting the outcome)
will follow the official standard when it is published; its format arrives as an exchange profile
(see below) and its rules through change control.

## Exchange profiles (adaptation layer)

Services work with the internal domain model (`CustomerDataSource` types and the portability
package in `src/exchange/profile.ts`). The external representation is produced by an
`ExchangeProfile`: one serializer per resource (customer profile, products, accounts, loans, loan
detail, portability package and request, consent and consent notification). `EXCHANGE_PROFILE`
selects the active one at startup, and every response names it in the `Exchange-Profile` header.

`base-0.1` (`src/exchange/base-profile.ts`) is the module's own format, versioned and provisional
until the financial supervisor publishes its exchange standards; `openapi.yaml` documents it. It
writes every amount and rate with exactly two decimals (`"1000"` becomes `"1000.00"`, `"18.5"`
becomes `"18.50"`), which loses nothing because the boundary admits at most two. An
official format is one new profile registered in `BUILT_IN_PROFILES`: services, consent rules and
the access log do not change, which `test/exchange-profile.test.ts` checks by running the same
scenario under a second profile.

## Consent notifications

When a consent stops being active for a reason the third party did not cause (the consumer or an
administrator revokes it, the module revokes it after an authorization code or a rotated refresh
token was presented again, it expires, or it is suspended because its third party was suspended),
and when a suspended consent becomes active again because its third party was enabled again, the
module notifies the application at its `notification_uri` (optional, registered with the
application or updated by the third party). The third party's own termination is not notified.

- **Catalogued reasons only.** The notification's `reason` is always a code: `revoked_by_consumer`,
  `revoked_by_entity`, `authorization_code_replay`, `refresh_token_replay`, `validity_ended`,
  `third_party_suspended`, `third_party_reenabled` or `third_party_revoked`. The text an officer
  writes when revoking a consent or changing a third party's status stays in the consent's or the
  third party's history and in the access log; it never leaves the entity.
- **Transactional outbox.** The status change and its `consent_notifications` row are written in
  the same transaction, one row per status change (`status_change_id` is unique), so a notification
  is never lost or duplicated by a crash.
- **Worker.** `ConsentNotificationDispatcher` polls the outbox (`NOTIFICATION_POLL_INTERVAL_SECONDS`),
  claims due rows with `FOR UPDATE SKIP LOCKED` and a lease, so several API instances can run it
  without Redis or double delivery. The claimed batch is attempted concurrently, one consent's
  notifications in order, so a slow receiver neither delays the other third parties' notifications
  nor outlasts the lease of the batch. It does not follow redirects and discards the response body.
- **Retries.** Any non-`2xx` answer, network error or timeout is retried with exponential backoff
  (`NOTIFICATION_RETRY_BASE_SECONDS`, doubling up to `NOTIFICATION_RETRY_MAX_SECONDS`) until
  `NOTIFICATION_MAX_ATTEMPTS`; then the row is `failed`, and an administrator can queue it again.
- **Signature.** The body is a Security Event Token (RFC 8417) pushed as
  `application/secevent+jwt` (RFC 8935): a JWS with `typ: secevent+jwt`, signed with the first key
  of `NOTIFICATION_JWKS` (separate from the authorization server keys) and verifiable with
  `GET /open-finance/notifications/jwks`. `jti` is the notification id and stays the same on every
  retry, so the receiver can drop duplicates.
- **Record.** Each row keeps its attempts, last status and error; the final outcome is appended to the
  access log as `notification.delivered` or `notification.failed`. An administrator's retry is
  appended as `notification.requeued`, with the officer, the previous attempts and the last error.
- **Targets (server-side request forgery).** A `notification_uri` must be `https`, without
  credentials or fragment, and must not name a private, loopback, link-local, reserved or
  multicast address (IPv4, IPv6 and IPv4-mapped), nor `localhost`, single-label or `.internal`/
  `.local` names. `NOTIFICATION_ALLOWED_HOSTS` restricts the hosts further (`hooks.tpp.example` or
  `*.tpp.example`). The same rules apply at registration, on self-management and again on every
  delivery: the worker resolves the name, checks every address it resolved to, and the socket
  connects only to the checked address (a custom `lookup`), so a name that later resolves to an
  internal address (DNS rebinding) is refused. A refused target fails the notification at once
  (`notification_address_not_allowed`, `notification_host_not_allowed`...), without retries.
  Outside production, `NOTIFICATION_ALLOW_PRIVATE_TARGETS` (true by default there) lets local
  receivers work, and plain `http` is accepted only to private targets; in production the flag
  cannot be enabled.

## API documentation

`openapi.yaml` (OpenAPI 3.1) documents every route with request and response schemas, security
(DPoP with OAuth scopes for third parties, bearer token for administrators), the error code
catalog and the consent notification webhook. It is served at `GET /api/openapi.yaml` and rendered
at `GET /api/docs` with [Scalar](https://github.com/scalar/scalar), under a nonce-based
Content-Security-Policy that only allows the module's own origin. The page loads Scalar's
standalone bundle (version 1.76.0, MIT) from `/api/docs/scalar.js`, a copy kept in
`vendor/scalar/` with its SHA-256 and the steps to update it; nothing is loaded from a CDN. A
one-line script served before it (`/api/docs/setup.js`) puts the bundle's schema library in
jitless mode, so it never probes `Function` and the policy needs no `'unsafe-eval'`. The features
that depend on Scalar's hosted services (developer tools with share and deploy, SDK and MCP
generation, the AI assistant and the link to the hosted API client) are turned off in the
configuration (`API_REFERENCE_OFFLINE_OPTIONS`), since the policy blocks them anyway.

`test/openapi.test.ts` fails when a registered route is not documented or a documented one does not
exist, when an operation declares a scope other than the one its middleware enforces (read from
the middleware itself), when the `/oauth` paths differ from the published discovery endpoints, or
when the error catalog differs from `src/error-codes.ts`. The data, portability and notification
tests also validate real responses against the documented schemas.

## Access log

Every grant, rejection, revocation, status change, token issuance, data access, portability request,
notification outcome or requeue, third-party lifecycle change (`third_party.registered`, `.enabled`,
`.suspended`, `.reenabled`, `.revoked`, with the actor, the reason and the third party's client ids),
application registration or change and refusal is appended to `access_log` through `AccessLog.append`
(`src/audit/access-log.ts`). Entries are chained: each one stores a contiguous `sequence`, the
previous entry's hash, the id of the key that sealed it (`key_id`) and its own `hash`, an
HMAC-SHA256 over all its fields and the previous hash, keyed with `ACCESS_LOG_HMAC_KEY`. Without the
key, a forged, altered or deleted entry cannot be re-chained. Writers serialize on a transactional
advisory lock, so concurrent appends never fork the chain. `GET /admin/access-log/verify` walks the
chain page by page, checks each entry with the key its `key_id` names, and reports either
`{"intact": true, "checked": n, "head": {...}}` or where it breaks (`sequence_gap`,
`previous_hash_mismatch` or `hash_mismatch`, with the entry's `key_id`). An entry sealed with a key
that is no longer configured is reported as `unknown_key`, not as an alteration: if that key id once
existed, configure the key again among the previous ones; an id that never existed means the entry
was altered.

**Keys.** `ACCESS_LOG_HMAC_KEY` is the active key and `ACCESS_LOG_HMAC_KEY_ID` its id (`k1` by
default); only the active key seals new entries. `ACCESS_LOG_HMAC_PREVIOUS_KEYS` lists retired
keys as `<id>:<key>`, which only verify the entries they sealed. Ids and keys must be unique.
Entries written before key ids existed were labelled `k1` by the migration that added the column.

**Rotating the access log key:**

1. Generate a new key: `node -e "console.log(require('crypto').randomBytes(32).toString('base64url'))"`
   (or take the `ACCESS_LOG_HMAC_KEY` line of `npm run -s secrets:generate`).
2. Move the current key to the retired list, with its current id: append
   `<current id>:<current key>` to `ACCESS_LOG_HMAC_PREVIOUS_KEYS` (comma-separated).
3. Set `ACCESS_LOG_HMAC_KEY` to the new key and `ACCESS_LOG_HMAC_KEY_ID` to a new id never used
   before (for example `k2`, or the date `2026-12`).
4. Deploy the new configuration to every API instance. During a rolling deployment, instances still
   on the old configuration keep sealing with the old key; the chain stays valid because each entry
   names its key, but those instances report the new entries as `unknown_key` until they are updated.
5. Check `GET /admin/access-log/verify`: it must answer `intact: true`, and new entries carry the new
   `key_id`. Then take a new checkpoint (below).
6. Keep every retired key in `ACCESS_LOG_HMAC_PREVIOUS_KEYS` for as long as the entries it sealed are
   kept, which for an append-only log means for good. Removing it turns its entries into
   `unknown_key`. If a key was compromised, rotate it the same way: entries sealed before the
   compromise stay verifiable, and the checkpoints kept outside the module show whether any of
   them were rewritten.

**Checkpoints (anchoring the end of the chain).** The chain proves that no entry was altered or
removed from the middle, but deleting the last entries leaves a shorter chain that is still valid.
`GET /admin/access-log/checkpoint` verifies the whole chain and, only when it is intact, returns
its last `sequence` and `hash` signed as a JWT (`typ: access-log-checkpoint+jwt`, `iss`, `iat`,
`sequence`, `hash`) with the first key of `ACCESS_LOG_CHECKPOINT_JWKS`; a broken chain answers
`409 access_log_checkpoint_unavailable`. `POST /admin/access-log/verify` with
`{"checkpoint": "..."}` verifies the chain and also requires it to reach that sequence with the same
hash: it reports `truncated_before_checkpoint` when the chain ends before the checkpoint and
`checkpoint_hash_mismatch` when the entry at that sequence is not the one anchored (a tail rewritten
with the key). A checkpoint that the module did not sign is refused with
`400 access_log_checkpoint_invalid`. `GET /admin/access-log/checkpoint/jwks` publishes the public keys,
so the entity's audit system can check a checkpoint's signature on its own.

**The entity must store checkpoints periodically outside the module's database**, for example
every hour and at the end of each day, in its archive, document management or audit system (or any
write-once storage the module's operators cannot change), and verify against the latest one in its
audit routine. A checkpoint protects the entries up to its sequence: the interval between
checkpoints is the window in which a deletion of the last entries would go unnoticed.

The checkpoint key is its own key, not the notification key: notifications are statements to third
parties, with keys published to them and rotated on their schedule, while checkpoints are evidence
for the entity's auditors that must stay verifiable for as long as the archive keeps them. Separate
keys keep one signature from ever being accepted as the other, and let each be rotated or revoked
without affecting the other. Rotate it like the other key sets: put the new key first and keep the
old ones while checkpoints signed with them are kept.

Requests that fail authentication are logged by the HTTP logger only, so anonymous traffic cannot
grow the chain; authenticated attempts on someone else's consent are appended as `DENIED`.

## Data model

Defined in `prisma/schema.prisma`:

- `third_parties`, `third_party_status_changes` and `applications` (OAuth clients with their JWKS
  or JWKS URI);
- `consents` (subject, third party, purpose, data categories, validity, status and the requested
  authorization details), `consent_evidence` (when, through which channel, which terms version and
  what was shown) and `consent_status_changes`, with the states `REQUESTED`, `ACTIVE`, `REJECTED`,
  `REVOKED`, `EXPIRED` and `SUSPENDED`;
- `access_log`, ordered by a contiguous `sequence`, with `previous_hash` and `hash` forming the
  hash chain (`hash` is mandatory and only the first entry has no previous hash) and `key_id`
  naming the key that sealed each entry;
- `portability_requests` (consent, third party, subject, loan, status, reason, exchange profile);
- `consent_notifications`, the outbox of notifications to third parties (status change, consent
  status, delivery status, attempts, next attempt, last response and error);
- `oidc_payloads`, where the authorization server keeps its sessions, grants, codes and tokens;
- `rate_limit_counters` (bucket, window start, hits, expiry) for the public route limits.

Database triggers make `access_log`, `consent_evidence` and both status histories append-only:
updates, deletes and truncation fail with `append_only_violation`.

## Customer data interface

The module never talks to the core banking systems. Everything reads customers and products
through `CustomerDataSource` (`src/data-source/customer-data-source.ts`): customers, consumer loans
(balance, rate, term, installment, dates and status) and deposit accounts. `CUSTOMER_DATA_SOURCE`
selects the implementation.

**Validation at the boundary.** Whatever implementation is configured, the application wraps it in
`ValidatedCustomerDataSource` (`src/data-source/validated-data-source.ts`), the single place where
every answer is checked against the data contract before anything uses it: required fields present
(nullable ones included), no undefined fields, ISO calendar dates, `COP` amounts and rates as
decimals with a dot, at most two decimals and no leading zeros (only deposit account balances may be
negative, for an overdraft), enums, integer counts, document, email and phone formats, masked numbers showing
at most the last four digits, and that every record belongs to the customer (and the loan) asked
for. An answer outside the contract is never delivered: the third party gets
`502 data_source_invalid_response`, the access is appended as `DENIED` with that reason and the
operation, and the server log names the operation, the field and the rule, never the value. Only the
sandbox listing reads the simulated source directly.

`simulated` generates fictitious Colombian customers (names, cédulas, COP amounts, French
amortization) from `SIMULATED_SOURCE_SEED` and `SIMULATED_SOURCE_REFERENCE_DATE`: the same seed
always yields the same data, and growing the population keeps the existing customers.
`SIMULATED_SOURCE_LATENCY_MS` and `SIMULATED_SOURCE_TIMEOUT_MS` (both 0 by default) make it answer
slowly, or fail as unavailable when the latency reaches the timeout, to test a slow source. A real
implementation is one class implementing the interface plus one case in
`src/data-source/index.ts`; nothing else changes. The simulated consumer login only works with the
simulated source (see "Consumer authentication is an extension point").

## Scripts

| Script | What it does |
|---|---|
| `dev` / `build` / `start` | Watch mode with tsx / compile to `dist` / run the compiled server |
| `typecheck` / `test` | `tsc --noEmit` / vitest against PostgreSQL |
| `prisma:generate`, `prisma:migrate`, `prisma:migrate:dev`, `prisma:status`, `prisma:studio` | Prisma client and migrations |
| `seed` | Enabled demo third party; its private key goes to `.local/demo-third-party.json` |
| `secrets:generate` | Signing key, cookie keys, admin token digest, access log key, notification signing key and checkpoint signing key for `.env` |
