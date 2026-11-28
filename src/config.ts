import { isHttpUrl, parseAccountMeta, parseAccounts, type AccountMap } from './accounts'

export const COMPATIBILITY_DATE = '2026-04-01'

export type RuntimeConfig = {
  accounts: AccountMap
  discordWebhookUrl?: string
}

export function parseSatelliteConfig(payload: unknown): RuntimeConfig | undefined {
  if (!payload || typeof payload !== 'object' || !('custom' in payload)) return undefined
  const custom = payload.custom
  if (!custom || typeof custom !== 'object' || !('accounts' in custom)) return undefined
  const accounts = parseAccounts(custom.accounts)
  if (!accounts) return undefined
  const webhook = 'discordWebhookUrl' in custom ? custom.discordWebhookUrl : undefined
  if (webhook !== undefined && webhook !== '' && !isHttpUrl(webhook)) return undefined
  return { accounts, discordWebhookUrl: webhook }
}

export function environmentConfig(env: { BSKY_ACCOUNTS?: string; DISCORD_WEBHOOK_URL?: string }): RuntimeConfig | undefined {
  const accounts = parseAccountMeta(env.BSKY_ACCOUNTS)
  return accounts ? { accounts, discordWebhookUrl: env.DISCORD_WEBHOOK_URL } : undefined
}

export function freestuffUrl(env: { FREESTUFF_API_URL?: string }, path: string): string {
  return `${(env.FREESTUFF_API_URL || 'https://api.freestuffbot.xyz').replace(/\/$/, '')}/v2/${path}`
}
