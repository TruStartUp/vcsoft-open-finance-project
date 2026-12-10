# of-portal

Web portal of the open finance module. A single-page application (React, Vite, strict TypeScript,
no UI or CSS libraries) that talks to `of-api` over HTTP. The interface is in Spanish.

## Areas

| Area | Path | What it does |
|---|---|---|
| Third parties (public) | `/` | What the module is and how to integrate |
| | `/guia` | Step-by-step guide: registration, enablement, keys, PAR + PKCE + `private_key_jwt` + DPoP with `customer_data_access` authorization details, consumer consent, code exchange, product data and portability calls, consents and refresh, signed notifications, application self-management (`applications` scope), with code samples that use the configured API URL |
| | `/solicitud` | Enablement request form: creates the third party and its first application, `pending` until the entity enables it (`POST /registry/third-parties`) |
| | `/entorno-de-pruebas` | Sandbox: how to use the simulated data source and its test consumers (`GET /sandbox/consumers`) |
| | header link | Browsable API reference served by the API (`/api/docs`) |
| Consumers | `/consumidores` | Only a link to "Mis autorizaciones", which the API serves (`/consumer/authorizations`); the portal does not duplicate the consumer screens |
| Administration | `/admin/...` | For the entity's officers: third parties and their lifecycle (enable, suspend, revoke with a reason), consents with filters, detail, evidence, history and revocation, the access log with its integrity check, portability requests, and consent notifications with retry of failed ones |

### Admin token

The administration area uses the existing admin service token of `of-api` (`Authorization: Bearer`)
and an optional officer name sent as `X-Admin-Actor`. The token is checked against the API on
sign-in and then kept **only in memory** (React state of the admin area): never in
`localStorage`, `sessionStorage`, cookies or the URL. Reloading or closing the tab, signing out, or
any `401` from the API forgets it and shows the sign-in form again. This keeps a long-lived
credential out of persistent browser storage, where any script injected into the origin could read
it later; the trade-off is that officers type it again after a reload. When the entity's corporate
identity provider replaces the service token, only `src/api/admin.ts` and the sign-in form change.

## Configuration

| Setting | Where | Purpose |
|---|---|---|
| `PORTAL_PORT` | `.env` (see `.env.example`) | Port of `npm run dev` and `npm run preview` (`strictPort`; no default, the server refuses to start without it) |
| `config.json` | served next to `index.html` | Runtime configuration: `{"apiBaseUrl": "http://localhost:3070"}`. The container writes it at startup from `API_BASE_URL` |
| `VITE_API_BASE_URL` | `.env`, build time | Fallback API URL when there is no `/config.json` (local development) |

The API URL must be an absolute `http(s)` URL; otherwise the portal shows a configuration error.
`of-api` must allow the portal origin in `CORS_ALLOWED_ORIGINS`.

## Scripts

| Script | What it does |
|---|---|
| `dev` | Vite development server on `PORTAL_PORT` |
| `build` | `tsc --noEmit` and production build to `dist/` |
| `preview` | Serves `dist/` on `PORTAL_PORT` |
| `typecheck` | `tsc --noEmit` |
| `test` | vitest with Testing Library on jsdom |

```bash
npm ci
cp .env.example .env
npm run dev
```

## Tests

```bash
npm run typecheck && npm test && npm run build
```

The tests render the whole application with a mocked `fetch` and cover the enablement form
(client-side validation, request body, result, API validation details, duplicate tax id and rate
limit), the admin session (token only in memory, sign-out, `401` back to sign-in, invalid token),
the third-party lifecycle (allowed actions per status, mandatory reason for suspend and revoke,
headers sent), consents (evidence, history, revocation with a reason), the access log (paging,
filters, integrity check intact and broken), notification retry, portability requests, the sandbox
page and the configuration loader.

## Docker

`Dockerfile` builds the application with `npm ci` and `npm run build` on `node:22-alpine` and serves
`dist/` with `nginx:1.30.2-alpine`. The container expects:

| Variable | Purpose |
|---|---|
| `PORTAL_PORT` | Port nginx listens on |
| `API_BASE_URL` | Origin of `of-api` as the browser reaches it, e.g. `http://localhost:3070` |

At startup `docker/05-portal-config.sh` validates both values and writes `config.json`; nginx then
renders `nginx/default.conf.template`. nginx falls back to `index.html` for client-side routes, serves
`config.json` and `index.html` with `Cache-Control: no-cache` and the hashed assets as immutable, and
adds a Content-Security-Policy without inline scripts or styles (`connect-src` limited to the portal
and `API_BASE_URL`), `X-Content-Type-Options`, `Referrer-Policy: no-referrer` and `X-Frame-Options`.
`GET /healthz` answers `ok` for health checks.

## Layout

```
src/
  api/          HTTP client, admin and public API calls, response types
  components/   form fields, notices, code blocks, reason form
  lib/          labels, formatting, NIT check digit, registration validation, guide samples
  pages/public/ home, guide, enablement request, sandbox, consumers
  pages/admin/  sign-in, third parties, consents, access log, portability, notifications
  router.tsx    minimal History API router
  config.ts     runtime configuration loader
test/           vitest + Testing Library
nginx/, docker/ container configuration
```
