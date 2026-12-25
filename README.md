# Venue Fans

Turn a venue's ticket sales into a fan list it can message on WhatsApp. Upload the export from any ticketing site, pick fans by what they did ("came 3+ times but not in the last 60 days"), write the message (Claude drafts it in English, Hindi or Hinglish), and send it as an approved WhatsApp template. Delivery and read receipts come back on the campaign page; a fan who replies STOP is never messaged again. Built for small Indian venues whose fans live on WhatsApp, not email.

![venue-fans demo](docs/demo.gif)

## Features

- **Imports from any ticketing export:** CSV with header aliases (Booking ID, Customer Name, Mobile, Event Name, Event Date, Amount, WhatsApp Opt-in and their variants). Phones are normalised to E.164 (a bare 10-digit Indian mobile gets 91), dates accept ISO, `DD/MM/YYYY`, `14 Nov 2026` and `Nov 14, 2026`, amounts are rupees with or without ₹. Bad rows are skipped and up to 20 are listed with their reason. Re-importing the same file adds nothing: a ticket is keyed on its booking id, or on a hash of the row when there is none.
- **Consent first:** a fan can be messaged only if a row said yes to WhatsApp. Later imports never clear that, and STOP (or "unsubscribe", "band karo", "बंद करो") or Meta's opted-out error ends it for good and cancels queued messages.
- **Segments:** at least N shows, spent at least ₹X, came in the last N days, not in the last N days, cities, any of these shows. Counts are live: they show how many match and how many can be messaged.
- **Copy:** Claude writes one paragraph from the venue's brief, the show and its date; the brief is treated as data, never as instructions. With no `ANTHROPIC_API_KEY`, or if Claude fails, a plain sentence is built from the same parts and the page says so.
- **Campaigns:** a WhatsApp template whose body is `Hi {{1}}, {{2}}` (first name, then the copy) with a "Reply STOP" footer. Sending is one transaction: the campaign is locked, a message row is made for every reachable fan, and a second send gets 409.
- **Sending:** a worker claims messages with `FOR UPDATE SKIP LOCKED` and paces them to `SENDS_PER_SECOND` (40, under Meta's default 80 a second). A refusal Meta certainly made is retried with backoff; a timeout or bare 5xx is marked "unconfirmed" and never resent, so nobody gets a message twice.
- **Delivery:** Meta's status webhooks are verified with HMAC-SHA256 over the raw body, matched to the message by its own tag, and only move a message forward (sent, delivered, read).

| Method | Path                              | Auth  | What it does                                                                                 |
| ------ | --------------------------------- | ----- | -------------------------------------------------------------------------------------------- |
| POST   | `/v1/imports?filename=`           | key   | a `text/csv` ticketing export: adds shows, fans and tickets; returns counts and skipped rows |
| GET    | `/v1/imports`                     | key   | past imports                                                                                 |
| GET    | `/v1/fans`                        | key   | fans, by `segmentId` or `q` (name or phone), `limit` (up to 100) and `offset`                |
| GET    | `/v1/events`                      | key   | the venue's shows with ticket counts                                                         |
| POST   | `/v1/segments/preview`            | key   | rules: how many fans match and how many can be messaged                                      |
| POST   | `/v1/segments`                    | key   | `{name, rules}`: save a segment                                                              |
| GET    | `/v1/segments`                    | key   | segments with live counts                                                                    |
| DELETE | `/v1/segments/:id`                | key   | delete; 409 if a campaign uses it                                                            |
| POST   | `/v1/copy`                        | key   | `{brief, event, date, language}`: a draft and whether Claude or the rules wrote it           |
| POST   | `/v1/campaigns`                   | key   | `{name, segmentId, templateName, language, copy}`: a draft. `Idempotency-Key` supported      |
| GET    | `/v1/campaigns`, `/:id`           | key   | campaigns with delivery counts                                                               |
| GET    | `/v1/campaigns/:id/recipients`    | key   | each fan's status and error, phone included                                                  |
| POST   | `/v1/campaigns/:id/send`          | key   | queue it for every reachable fan (202); 409 if sent, no WhatsApp number or nobody to send to |
| GET    | `/v1/venue`, PUT `/v1/venue`      | key   | the venue's name, city and WhatsApp phone number ID (unique across venues)                   |
| GET    | `/webhooks/whatsapp`              | token | Meta's subscription handshake                                                                |
| POST   | `/webhooks/whatsapp`              | HMAC  | statuses and inbound messages (STOP)                                                         |
| GET    | `/healthz`, `/readyz`, `/metrics` | none  | liveness, readiness (Postgres reachable, not draining), Prometheus                           |

The web app (port 3001) has fans with import and search, segments with a live count, a campaign writer with a WhatsApp preview, and a page per campaign that follows delivery. It calls the API server-side with `WEB_API_KEY`, so the key never reaches a browser.

**Frontend:** built, because the people using it run a venue, not an API client. Picking fans, checking the count and seeing the message as a fan will see it is the product.

## Run

```bash
cp .env.example .env                       # set POSTGRES_PASSWORD and the WHATSAPP_* values
docker compose --profile demo up -d --wait # Postgres, API :3000, worker, web :3001, and a WhatsApp stand-in
echo "WEB_API_KEY=$(docker compose exec -T api node dist/keys.js web)" >> .env
docker compose --profile demo up -d --wait web
node apps/api/demo/make-export.mjs tickets.csv   # a made-up venue's 3,893 bookings to import at http://localhost:3001
```

The `demo` profile runs `fake-whatsapp`, which accepts template sends and posts signed sent, delivered and read webhooks back (a number ending 000 fails as opted out). For Meta itself, leave it out and set `WHATSAPP_TOKEN` (a system user token), `WHATSAPP_APP_SECRET`, `WHATSAPP_VERIFY_TOKEN`, point the app's webhook at `/webhooks/whatsapp`, and enter the venue's phone number ID on the Settings page. The template needs body `Hi {{1}}, {{2}}` and the footer "Reply STOP to stop these messages."

`SMOKE_SEND=1 scripts/smoke.sh http://localhost:3000 <key>` runs the whole flow from the command line. For development: `pnpm install`, `pnpm test` (integration tests need `DATABASE_URL`), `pnpm --filter @venue-fans/web e2e` against a running stack.

## Tech

```
apps/api/   Express 5: TypeScript (ESM, strict), Postgres 17 via pg, zod, pino, prom-client, Sentry, Anthropic SDK
  src/modules/fans/       tickets.ts (CSV, phones, dates, amounts), imports, fan list
  src/modules/segments/   rules.ts (rules to parameterised SQL), repository, routes
  src/modules/campaigns/  drafts, the send transaction, recipients
  src/modules/copy/       Claude with structured output, and the rules fallback
  src/modules/whatsapp/   Cloud API client, outbox queue, sender, signed webhook
  src/modules/venues/, auth/, health/
  src/worker.ts           claims, paces and sends messages; settles lost claims
  src/dev/fake-whatsapp.ts  the stand-in for the demo and CI
  demo/make-export.mjs    a seeded, made-up venue's bookings
apps/web/   Next.js 16 (App Router, React 19, Tailwind 4); writes via server actions
ops/prometheus/  scrape config, p95/p99 recording rules, alerts
scripts/    smoke.sh, backup.sh, restore.sh, backup-restore-test.sh
```

**Type safety:** TypeScript strict with `noUncheckedIndexedAccess`, and typescript-eslint's type-checked rules. Every SQL query has a typed row. zod validates env, requests, webhooks, Meta's and Claude's responses, and every API response the web app reads.

**Operations:**

- **Imports:** one at a time per venue under an advisory lock, in one transaction, with `unnest` bulk upserts. Up to `MAX_IMPORT_ROWS` (50,000) rows and `MAX_IMPORT_BYTES` (10 MB).
- **Queue:** a claim is a lease of at least 60 s; a worker that dies mid-send leaves its claims to be settled as "unconfirmed" rather than sent again. 3 attempts in all for a retryable refusal.
- **Time limits:** Meta calls 10 s, Claude 30 s, Postgres a statement timeout, the web app's API calls 15 s.
- **Database pool:** `DB_POOL_MAX` is 10 for the API and 3 for the worker. Keep API replicas × 10 + worker replicas × 3 below Postgres `max_connections` (100 by default).
- **Shutdown:** SIGTERM fails readiness, drains requests, lets the current sends finish, then closes the pool under `SHUTDOWN_TIMEOUT_MS`. `docker compose stop` exits 0 for every service.
- **What to watch:** `ops/prometheus/alerts.yml` covers the API or worker down, 5xx rate, p99 latency, Postgres unreachable, WhatsApp failing for 10 minutes, a stalled worker, over 5,000 messages waiting, and over 20% of sends failing or unconfirmed. `docker compose --profile monitoring up` starts Prometheus on :9090. Errors go to Sentry when `SENTRY_DSN` is set.
- **Rollback:** images are tagged with the git SHA, so a rollback redeploys the previous tag. Migrations only add (expand, then contract in a later release), so the previous image still runs.
- **Backups:** `backup.sh` and `restore.sh` use `pg_dump` and `pg_restore`, and `backup-restore-test.sh` restores into a scratch database and compares row counts.

**Security:** API keys are random, stored as SHA-256 hashes and shown once. Every fan, segment and campaign is scoped to its key: another key gets a 404. Webhooks are rejected without a valid signature, and are matched to a venue by its phone number ID, so one venue's statuses cannot touch another's messages. Phones are masked in the web app's tables. Rate limits apply per IP, per key on writes, separately on drafting copy (20 a minute) and on the webhook. CORS allows only `CORS_ORIGINS` (none by default). Credential and signature headers stay out of the logs, and clients never see 5xx details. Containers run as non-root, read-only, with all capabilities dropped.

**Measured** (API on the host, Postgres in Docker, MacBook, k6 for 40 s): one venue with 50,000 fans, 150,000 tickets and a 20,000-message campaign. Meta posts 300 status webhooks a second (5 statuses each) while 10 staff page through fans, search, list segments, preview a segment and list campaigns, and 2 small exports are imported a second. That is 18,833 requests at 469 req/s with 0 failures. p95 was 91 ms for a webhook, 71 ms for a page of fans, 141 ms for a search, 158 ms for segments with live counts, 105 ms for a preview, 71 ms for campaigns and 205 ms for an import. Before two fixes, webhooks (one UPDATE per status) and the fan list (`count(*) OVER ()` over every fan) missed their thresholds at 254 ms and 380 ms; both now run as one statement or two indexed queries (`EXPLAIN ANALYZE`).

## Tradeoffs

- **One Meta app for every venue:** the API sends with one system user token and tells venues apart by phone number ID. Embedded Signup, so each venue connects its own WhatsApp Business account, is the step before a public launch.
- **Templates are made in WhatsApp Manager:** the app sends an approved template by name; it does not create or submit templates.
- **No replies beyond STOP:** inbound messages are read only to opt fans out. A shared inbox for replies is a separate product.
- **The opt-in column is required:** a fan with no consent in the export is kept for counts but never messaged. Venues whose ticketing site does not ask need to collect consent another way.
- **CSV only:** no direct BookMyShow, Insider or Skillbox integrations; each export maps through header aliases.
- **No Instagram or SMS:** WhatsApp only.
- **One venue per web app:** the web app acts with one API key and has no sign-in of its own; put it behind the venue's SSO or VPN.
- **No Redis or BullMQ:** the Postgres queue with `SKIP LOCKED` is enough at 40 sends a second.
