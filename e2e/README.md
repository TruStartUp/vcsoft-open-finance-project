# e2e

End-to-end checks of the open finance module against the running stack (`docker compose up -d
--build` at the repository root). Nothing here imports the module's code: both scripts talk to it
over HTTP, as an outside third party, a consumer, an officer and a browser would.

| Script | What it does |
|---|---|
| `npm run walkthrough` | Walks the whole lifecycle as a new third party with its own keys: enablement request, refusal before enablement, enablement by the administrator, consent with PAR + PKCE + `private_key_jwt` + DPoP and `authorization_details`, consumer sign-in and approval on the real screens (following their HTML forms and anti-forgery tokens), product data, refusals, portability, self-management of the `notification_uri`, revocation from the consumer panel, signed notifications checked by a webhook receiver, suspension, re-enablement and revocation of the third party, and the access log audit. Every step prints what it proves and each check's result |
| `npm run browser` | Opens the portal, the API reference (`/api/docs`), the consent screen and the consumer panel in Chromium (Playwright), fails on any console error, page error, failed request or Content-Security-Policy violation, checks the portal's cross-origin calls to the API and that the pages follow the browser's colour scheme, and saves screenshots to `docs/evidencias/capturas/`. `-- --dark` (or `COLOR_SCHEME=dark`) runs it with the dark scheme and saves only a selection of screenshots with the suffix `_oscuro`; `-- --no-screenshots` runs every check without saving screenshots |
| `npm run stress -- <scenario>` | Stress and failure scenarios against the running stack (see "Stress runs") |
| `npm run typecheck` | `tsc --noEmit` |

Secrets are never printed: keys and the admin token are read from files, and tokens appear only as
a short prefix.

## Setup

```bash
npm ci
npx playwright install chromium
cp .env.example .env      # URLs, files with secrets, receiver port; no default ports
```

## Walkthrough

The walkthrough is resumable. Its progress (step by step, with the third party's keys and tokens)
is kept in `.local/walkthrough-state.json`, git-ignored and readable only by its owner. When a step
fails, fix the cause and run it again: completed steps are skipped and it continues from the failed
one. `--fresh` starts a new run with a new third party; `--stop-after <step>` stops after a step.

```bash
npm run -s walkthrough -- --fresh
```

Consent notifications go to a webhook receiver (`receiver/server.mjs`, Node built-ins only) that
the walkthrough starts with `docker-compose.yml` on the stack's network, so the API reaches it by
its service name (`http://webhook-receiver:<port>/notifications`, a private development target the
API accepts outside production). The receiver verifies each Security Event Token against the
module's notification JWKS before accepting it, and lists what it received on `/received`, published
only on 127.0.0.1. The walkthrough removes it at the end.

Public routes are rate limited per client address (registration: 5 per hour; consumer sign-in: 10
per 5 minutes). Each walkthrough registers one third party and signs the consumer in four times.

The receiver also answers `GET /stats` (attempts, accepted, duplicates by `jti`) and `POST /mode`
with `{"status": 503}` to fail on purpose or `{"delay_ms": 5000}` to answer slowly; `{}` restores it,
and `POST /reset` forgets what it received. The stress runs use these to simulate a failing receiver.

## Stress runs

`stress/` holds load and failure scenarios. They run against the stack started with the overrides in
`stress/docker-compose.stress.yml` (own database volume, raised public route limits, short notification
retries and an optionally slow simulated source):

```bash
docker compose -f docker-compose.yml -f e2e/stress/docker-compose.stress.yml up -d --build   # from the repository root
npm run -s receiver:up
npm run -s stress -- setup                  # third parties and consents through the real flow
npm run -s stress -- e1 e2 e3 e4 e7 e6 e5   # or one at a time
npm run -s stress -- logs                   # personal data and secrets in the API log
```

| Scenario | What it does |
|---|---|
| `setup` | Registers and enables third parties and obtains consents through PAR, sign-in, approval and code exchange |
| `e1` | Product data reads with DPoP at increasing concurrency; every 200 must have its access log entry |
| `e2` | Token issuance (`client_credentials`, `refresh_token`, full consent flow) and the cost of the cryptography |
| `e3` | Simultaneous approvals, one consent screen approved several times at once, simultaneous revocations by every actor |
| `e4` | Sustained writes to the access log chain, lock contention, and verification of a large chain |
| `e5` | Rate limits under bursts, with the default limits (recreates the API and restores it) |
| `e6` | Webhook receiver down, failing and slow; PostgreSQL stopped and started; slow data source (recreates the API) |
| `e7` | Revocation while a third party reads at full speed |
| `logs` | Ordinary traffic, then a scan of the API log for tokens and personal data |

Each scenario prints its acceptance criteria before measuring and a PASS or FAIL per check. Results
are measured on the machine that runs them, together with the stack: they compare runs and reveal
bottlenecks, not production capacity. The run state (third parties, keys and tokens) is kept in
`.local/stress-state.json`, git-ignored and readable only by its owner; tokens are never printed in
full.

