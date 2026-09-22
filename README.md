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

- `BSKY_ACCOUNTS` - JSON object defining Bluesky accounts, credentials, filters, and enable/disable state
- `FREESTUFF_PUBLIC_KEY` - FreeStuff event public key
- `FREESTUFF_API_KEY` - FreeStuff REST API key, used for manual `/product` fetches and API calls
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

If `BSKY_ACCOUNTS` is absent or invalid, no Bluesky accounts will be posted. Because it contains credentials, configure it as a Cloudflare secret with `wrangler secret put BSKY_ACCOUNTS`.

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
- Incoming FreeStuff events are verified using `FREESTUFF_PUBLIC_KEY`
- When `fsb:event:announcement_created` is received, the bot posts each product to every enabled Bluesky account whose `productTypes` includes that product's type
- The worker also exposes `POST /product` for manual posting of a single product ID
- Manual `/product` requests are authenticated with `Authorization: Bearer <FREESTUFF_API_KEY>`
- Posts may include hashtags and clickable links using BlueSky rich text facets
- Post text is capped at 300 graphemes (Bluesky's limit); hashtags are dropped one by one as needed, then the title is truncated as a last resort

## Notes

- Each account's `serviceUrl` defaults to `https://bsky.social` if not configured
- The worker is implemented with `hono` and `freestuff/hono`
- The Cloudflare config is defined in `wrangler.jsonc`
