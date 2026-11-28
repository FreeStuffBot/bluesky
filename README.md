# FreeStuff Bluesky Bot

A Cloudflare Worker bot that listens for FreeStuff announcement events and posts matching product alerts to one or more Bluesky accounts.

## Requirements

- Bun installed on your system
- Cloudflare account configured for `wrangler`
- One or more Bluesky accounts and app credentials
- FreeStuff webhook events configured to send POST requests to this worker's `/event` endpoint

## Setup

1. Clone the repository

2. Install dependencies with Bun:

```bash
bun install
```

> If you do not use Bun, `npm install` also works, but Bun is the preferred workflow in this project.

## Configuration

Set the following environment variables for the worker:

- `BSKY_ACCOUNTS` - legacy/fallback JSON object defining Bluesky accounts, credentials, filters, and enable/disable state
- `FREESTUFF_PUBLIC_KEY` - FreeStuff event public key
- `FREESTUFF_API_KEY` - FreeStuff REST API key, used for satellite config recovery and authenticated manual `/product` requests
- `FREESTUFF_API_URL` - optional FreeStuff API origin, defaults to `https://api.freestuffbot.xyz`; override for a staging API
- `DISCORD_WEBHOOK_URL` - optional Discord webhook URL for error and filter notifications

Example `BSKY_ACCOUNTS` value:

```json
{"games":{"identifier":"games.example.com","password":"app-password-1","serviceUrl":"https://bsky.social","enabled":true,"productTypes":["keep","timed","mobile"]},"assets":{"identifier":"assets.example.com","password":"app-password-2","enabled":true,"productTypes":["assets"]}}
```

Each account supports:

- `identifier` and `password` - required Bluesky login credentials
- `serviceUrl` - optional service URL; defaults to `https://bsky.social`
- `enabled` - optional; set to `false` to disable the account
- `productTypes` - optional list of product types posted by that account; if omitted or empty, all types are posted

Existing deployments can continue using `BSKY_ACCOUNTS`. Because it contains credentials, keep the environment value in a Cloudflare secret. After valid satellite config is received, the saved satellite account map takes precedence and is never merged with the environment account map.

### Configuration precedence and recovery
> Satellites are FreeStuff internal functionality therefore a legacy feature supporting .env values exists.

- Until a valid satellite config is available, the Worker uses `BSKY_ACCOUNTS`.
- Valid satellite config is saved persistently and replaces the entire account map, including passwords and filters.
- `{"accounts":{}}` explicitly disables posting. It never falls back to environment accounts.
- Missing `accounts` or an invalid account entry rejects the whole update and preserves the last valid config. A new satellite with its initial empty config object therefore does not disable an existing environment deployment.
- Incoming posting requests and job retries refresh config from `GET /v2/config` when the last check is at least five minutes old. Config pushes are saved immediately and trigger reconciliation on the next config read.
- Failed fetches or invalid updates retain the last saved config, including after a Worker restart. Without any valid saved or environment config, announcements receive `503` so FreeStuff can retry.
- Delayed config pushes are checked against the last update time. Concurrent refresh responses cannot overwrite a newer accepted push.

`wrangler.jsonc` includes SQLite Durable Object bindings and their initial migration. Deploy this configuration with the Worker; no separate KV namespace or queue setup is needed. This adds persistent storage and alarm usage to the Worker.

You can use `.env.example` as a starter template for local development.

```bash
cp .env.example .env
```

Then edit `.env` with your real values.

## Local development

Run the worker locally with Wrangler:

```bash
bun run dev
```

If you prefer to run Wrangler directly through Bun:

```bash
bunx wrangler dev
```

## Deployment

Deploy the worker to Cloudflare:

```bash
bun run deploy
```

or:

```bash
bunx wrangler deploy --minify
```

## Worker behavior

- The worker exposes `POST /event`
- Incoming FreeStuff events are verified using `FREESTUFF_PUBLIC_KEY`, their signed timestamp, and the configured compatibility date
- When `fsb:event:announcement_created` is received, the bot posts each product to every enabled Bluesky account whose `productTypes` includes that product's type
- The worker also exposes `POST /product` for manual posting of a single product ID
- Manual `/product` requests are authenticated with `Authorization: Bearer <FREESTUFF_API_KEY>`
- `/event` returns `204` only after all matching account/product jobs have been saved. Storage failures return `503` for FreeStuff to retry.
- `/product` returns `202` with `status: "queued"` after saving jobs; it no longer waits for Bluesky posting to finish. Both routes share duplicate prevention, so a manual request does not repost an already completed account/product pair.
- If no enabled account accepts the product's type, `/product` returns `200` with `status: "skipped"`, `reason: "no_matching_accounts"`, the `productType`, and `jobs: 0`. `success: true` means the request was processed successfully; no post was queued in this case.
- Each account/product job runs through a Durable Object alarm and retries failed deliveries with exponential backoff from one minute to a maximum of one hour between attempts, until successful or cancelled by account removal/disablement/filter changes.
- Retries use current account credentials. Completed account/product markers are retained, and each job reuses the same Bluesky record key to recover posts accepted before a timeout or restart.
- Duplicate prevention covers posts made by this version; posts created before migration cannot be identified automatically. Account identity is the configured service URL plus normalized login identifier, so changing the identifier/service creates a new delivery identity.
- Posts may include hashtags and clickable links using BlueSky rich text facets
- Post text is capped at 300 graphemes (Bluesky's limit); hashtags are dropped one by one as needed, then the title is truncated as a last resort

## Notes

- Each account's `serviceUrl` defaults to `https://bsky.social` if not configured
- The worker uses `freestuff@2.3.1` for config fetching (`RestApiClient.getConfig()`), signature verification, event/product parsing, and shared event/config/product types. The SDK owns REST authentication, timeouts, and API error parsing for config recovery.
- Worker code owns Bluesky-specific config validation, serializable product projections, environment fallback, persistent config, durable posting jobs, and duplicate prevention. Manual product fetching remains a direct request because this SDK version has no product-fetch method.
- The `hono` route awaits durable acceptance directly because the SDK's Hono handler acknowledges before async listeners finish. It keeps compatibility-date checks and an additional future-timestamp check around SDK verification.
- The Cloudflare config is defined in `wrangler.jsonc`

## Verification

`bun test` runs account/config tests and local workerd integration tests with SQLite-backed Durable Objects. The integration suite covers signed events, config recovery after restart/outage, invalid config retention, storage failure acknowledgments, retries, account filtering, duplicate prevention, and recovery after a lost Bluesky response. All upstream HTTP is simulated locally; tests do not publish real posts.
