# Open finance module

Lets a financial entity share its customers' data with authorized third parties, always under the
customer's prior, express and informed consent. It is built on the current regulatory framework
for security and technology, ready to adopt the financial supervisor's exchange standards through
an adaptation layer when they are published, and it works against a simulated customer data source
until the entity's data interface is available.

## Repository map

| Folder | What it is |
|---|---|
| [`of-api/`](of-api/README.md) | Backend (Node 22, TypeScript, Express 5, PostgreSQL with Prisma): OAuth 2.0 authorization server towards the FAPI 2.0 profile (PAR, PKCE, `private_key_jwt`, DPoP, RAR), consent manager, third-party registry, product data and portability API, adaptation layer, hash-chained access log, signed consent notifications, consumer screens, OpenAPI 3.1 and its browsable reference |
| [`of-portal/`](of-portal/README.md) | Web portal (React, Vite, TypeScript): integration guide, enablement request form and test environment for third parties, and the entity's administration screens |
| [`e2e/`](e2e/README.md) | End-to-end walkthrough against the running stack, acting as a real third party (with a webhook receiver for the signed notifications), and a real-browser check with Chromium |
| `docs/` | Project records (in Spanish): delivery records and raw test evidence (`docs/evidencias/`, indexed in `INDICE.md`) |
| `docker-compose.yml` | The whole stack: PostgreSQL, migrations and optional demo seed, API and portal |

## Run everything with one command

Requirements: Docker with Compose v2, and Node 22.12 or later to generate the API secrets once.

```bash
cp .env.example .env                       # stack ports, database password, public URLs
cp of-api/.env.example of-api/.env         # API settings
npm --prefix of-api ci
npm --prefix of-api run -s secrets:generate
# paste the printed values into of-api/.env; the admin token is printed on stderr:
# hand it to the administrator and keep it out of every file
docker compose up -d --build
```

Startup is ordered and controlled: PostgreSQL starts and reports healthy, then the one-shot
`migrate` service applies the pending migrations (`prisma migrate deploy`, idempotent, under
Prisma's migration lock) and, when `SEED_DEMO_DATA=true`, creates an enabled demo third party
(idempotent; its private key is written to `.local/stack/`). The API starts only after `migrate`
finished successfully, and the portal only once the API reports healthy.

Check it:

```bash
curl http://localhost:3070/health
curl http://localhost:3070/oauth/.well-known/openid-configuration
open http://localhost:3070/api/docs          # browsable API reference
open http://localhost:3071/                  # portal
open http://localhost:3070/consumer/authorizations
```

Stop it with `docker compose stop` (or `docker compose down`, adding `-v` to drop the database).

## Ports

Nothing listens on a default port; every port comes from `.env`.

| Service | Variable | Port |
|---|---|---|
| PostgreSQL (bound to 127.0.0.1) | `POSTGRES_PORT` | 5462 |
| API | `API_PORT` | 3070 |
| Portal | `PORTAL_PORT` | 3071 |

`API_PUBLIC_URL` is the API's base URL as the browser sees it (the OAuth issuer is
`<API_PUBLIC_URL>/oauth`) and `PORTAL_PUBLIC_URL` is the portal origin, the only origin the API
accepts cross-origin calls from.

## Tests

Each project runs its own suite:

```bash
# API: real PostgreSQL in a database whose name ends in _test
cd of-api && docker compose up -d postgres && npm run typecheck && npm test

# Portal: components and flows with a simulated API, then the production build
cd of-portal && npm run typecheck && npm test && npm run build

# End to end, against the running stack (see e2e/README.md)
cd e2e && npm ci && npx playwright install chromium && cp .env.example .env
npm run -s walkthrough -- --fresh && npm run -s browser
```

Stress and failure scenarios run from `e2e/stress/` against the stack with its stress overrides (see
`e2e/README.md`); their results are in `docs/INFORME-SEGURIDAD-Y-ESTRES.md`.

`of-api/docker-compose.yml` only runs the development and test database. It uses the same host
port as the stack's database, so stop one before starting the other (or change `POSTGRES_PORT`).

## Configuration and secrets

Secrets live only in `.env` files, which git ignores, or in the secrets manager of the hosting
environment. `.env.example` (stack) and `of-api/.env.example` (API) document every variable; the
API validates its configuration at startup and stops with one line per problem.

The stack is a local demonstration: it runs the API with `NODE_ENV=development` over plain http.
A production deployment terminates TLS in front of the API, sets an `https` `PUBLIC_BASE_URL`,
`NODE_ENV=production` (which also forbids private notification targets) and `TRUST_PROXY=true`
behind the proxy, and keeps the secrets in the environment's secrets manager.
