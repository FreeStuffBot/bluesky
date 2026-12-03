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

Existing deployments can continue using `BSKY_ACCOUNTS`. Because it contains credentials, keep the environment value in a Cloudflare secret. After valid satellite config is received, only accounts listed in that config are used. Missing credentials can be supplied by a matching environment account name.

### Split credentials and satellite settings

You can keep credentials in Cloudflare's `BSKY_ACCOUNTS` JSON string:

```json
{
  "games": { "identifier": "games.example.com", "password": "games-app-password" },
  "test": { "identifier": "test.example.com", "password": "test-app-password" }
}
```

Then use the same case-sensitive account names in the satellite dashboard's config:

```json
{
  "accounts": {
    "games": { "productTypes": ["keep", "timed", "other"], "enabled": true },
    "test": { "productTypes": ["assets"], "enabled": false }
  }
}
```

Omitted `identifier` and `password` values come from the matching `BSKY_ACCOUNTS` entry. If credentials are inherited, an omitted `serviceUrl` also uses that environment account's service. Full credentials can still be supplied in satellite config; they take precedence and keep the existing service URL/default behavior.

`enabled` and `productTypes` are controlled by satellite config: omitting them uses the normal defaults (enabled, all product types), rather than inheriting environment filters. Accounts present only in the environment are excluded. A missing credential with no matching environment value rejects the update instead of enabling a fallback account.

Only the supplied satellite settings are persisted. Inherited environment credentials are resolved when the config is read, so rotating Cloudflare credentials takes effect without resaving satellite config. Previously saved full satellite credentials continue to take precedence until removed from satellite config.

### Product filters and mentions

Example satellite config (replace the illustrative handles with real official handles):

```json
{
  "accounts": {
    "games": {
      "enabled": true,
      "productTypes": ["keep", "timed", "other"],
      "filters": {
        "default": { "excludeTrash": true },
        "keep": { "stores": { "exclude": ["itch"] } },
        "timed": { "stores": { "include": ["steam", "epic"] } }
      },
      "mentions": { "stores": true, "games": true }
    }
  },
  "storeMentions": {
    "epic": "officialstore.bsky.social"
  }
}
```

- Account `enabled` and `productTypes` are checked first. Missing filters preserve existing behavior.
- `filters.default` applies to every enabled product type. A type's `excludeTrash` overrides that default field. A type's `stores` replaces the entire default store rule, including both lists.
- Omitted `stores.include` allows all stores, including newly added ones. `include: []` allows none. `exclude` removes stores from the allowed set and wins when a store is present in both lists.
- Store matching uses the primary product store code, case-insensitively; missing codes use `other`.
- `excludeTrash: true` excludes FreeStuff's explicit `TRASH` flag. Missing quality data, including older saved jobs, is treated as unclassified and is not excluded by this rule.
- Filters run before queueing and again before posting pending jobs. `/product` includes a `skippedAccounts` map when applicable, with reasons such as `store_filtered`, `trash_filtered`, `account_disabled`, and `product_type_disabled`.
- Both mention options default to `false`. Store mentions use the shared `storeMentions` map; game mentions use the product metadata entry `{ "key": "social.bluesky", "value": "officialgame.bsky.social" }`. Values must be handles without a leading `@` or a profile URL.
- A game mention appears after the title: `🆓 Game name @officialgame.bsky.social`. The store mention replaces the existing store label: `FREE on @officialstore.bsky.social`.
- Handles are resolved through the Bluesky SDK into real mention facets. Resolution is cached persistently for 24 hours on success and five minutes on failure. Missing, invalid, or unresolved game handles leave the game name alone; store lookup failures preserve the normal store name. Posting proceeds in both cases.
- Final text and facets are built together. Hashtags and optional mentions are removed before title truncation; overly long links use a clickable `View offer` label. The formatter respects the 300-grapheme and 3,000-byte limits.

These settings can also be used inside each environment account entry for legacy deployments. The shared store-handle map is supplied through satellite config.

### Configuration precedence and recovery
> Satellites are FreeStuff internal functionality therefore a legacy feature supporting .env values exists.

- Until a valid satellite config is available, the Worker uses `BSKY_ACCOUNTS`.
- Valid satellite config is saved persistently and controls account membership and filters. Missing credentials are resolved by account name from `BSKY_ACCOUNTS`; supplied satellite credentials override them.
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
- When `fsb:event:announcement_created` is received, the bot posts each product to enabled Bluesky accounts that accept its type and pass the configured store and quality filters
- The worker also exposes `POST /product` for manual posting of a single product ID
- Manual `/product` requests are authenticated with `Authorization: Bearer <FREESTUFF_API_KEY>`
- `/event` returns `204` only after all matching account/product jobs have been saved. Storage failures return `503` for FreeStuff to retry.
- `/product` returns `202` with `status: "queued"` after saving jobs; it no longer waits for Bluesky posting to finish. Both routes share duplicate prevention, so a manual request does not repost an already completed account/product pair.
- If no account passes the product type and filters, `/product` returns `200` with `status: "skipped"`, `reason: "no_matching_accounts"`, the `productType`, and `jobs: 0`. The `skippedAccounts` map explains individual exclusions. `success: true` means the request was processed successfully; no post was queued in this case.
- Each account/product job runs through a Durable Object alarm and retries failed deliveries with exponential backoff from one minute to a maximum of one hour between attempts, until successful or cancelled by account removal/disablement/filter changes.
- Retries use current account credentials. Completed account/product markers are retained, and each job reuses the same Bluesky record key to recover posts accepted before a timeout or restart.
- Duplicate prevention covers posts made by this version; posts created before migration cannot be identified automatically. Account identity is the configured service URL plus normalized login identifier, so changing the identifier/service creates a new delivery identity.
- Posts may include hashtags, clickable links, and opt-in game/store mentions using Bluesky rich text facets
- Post text is capped at 300 graphemes and 3,000 bytes; optional hashtags and mentions are dropped before the title is truncated as a last resort

## Notes

- Each account's `serviceUrl` defaults to `https://bsky.social` if not configured
- The worker uses `freestuff@2.3.1` for config fetching (`RestApiClient.getConfig()`), signature verification, event/product parsing, and shared event/config/product types. The SDK owns REST authentication, timeouts, and API error parsing for config recovery.
- Worker code owns Bluesky-specific config validation, serializable product projections, environment fallback, persistent config, durable posting jobs, and duplicate prevention. Manual product fetching remains a direct request because this SDK version has no product-fetch method.
- The `hono` route awaits durable acceptance directly because the SDK's Hono handler acknowledges before async listeners finish. It keeps compatibility-date checks and an additional future-timestamp check around SDK verification.
- The Cloudflare config is defined in `wrangler.jsonc`

## Verification

`bun test` runs account/config tests and local workerd integration tests with SQLite-backed Durable Objects. The integration suite covers signed events, config recovery after restart/outage, invalid config retention, storage failure acknowledgments, retries, account filtering, duplicate prevention, and recovery after a lost Bluesky response. All upstream HTTP is simulated locally; tests do not publish real posts.
