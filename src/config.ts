import { getAccountMeta, isHttpUrl, parseAccountMeta, parseAccounts, parseSatelliteAccounts, type AccountMap, type SatelliteAccountMap } from './accounts'
import { parseStoreMentions, type StoreMentions } from './mentions'

export const COMPATIBILITY_DATE = '2026-04-01'

export type RuntimeConfig = {
  accounts: AccountMap
  discordWebhookUrl?: string
  storeMentions?: StoreMentions
}

export type SatelliteSettings = {
  accounts: SatelliteAccountMap
  discordWebhookUrl?: string
  storeMentions?: StoreMentions
}

export function parseSatelliteConfig(payload: unknown): SatelliteSettings | undefined {
  if (!payload || typeof payload !== 'object' || !('custom' in payload)) return undefined
  const custom = payload.custom
  if (!custom || typeof custom !== 'object' || !('accounts' in custom)) return undefined
  const accounts = parseSatelliteAccounts(custom.accounts)
  if (!accounts) return undefined
  const webhook = 'discordWebhookUrl' in custom ? custom.discordWebhookUrl : undefined
  if (webhook !== undefined && webhook !== '' && !isHttpUrl(webhook)) return undefined
  const storeMentions = 'storeMentions' in custom ? parseStoreMentions(custom.storeMentions) : undefined
  if ('storeMentions' in custom && !storeMentions) return undefined
  return { accounts, discordWebhookUrl: webhook, ...(storeMentions ? { storeMentions } : {}) }
}

export function resolveSatelliteConfig(settings: SatelliteSettings, env: { BSKY_ACCOUNTS?: string } = {}): RuntimeConfig | undefined {
  const environmentAccounts = getAccountMeta(env.BSKY_ACCOUNTS)
  const entries = Object.entries(settings.accounts).map(([name, account]) => {
    const base = Object.hasOwn(environmentAccounts, name) ? environmentAccounts[name] : undefined
    const hasCredentials = account.identifier !== undefined && account.password !== undefined
    return [name, {
      ...account,
      identifier: account.identifier ?? base?.identifier,
      password: account.password ?? base?.password,
      // Fully specified satellite accounts keep their existing service/default.
      serviceUrl: account.serviceUrl ?? (hasCredentials ? undefined : base?.serviceUrl),
    }]
  })
  const accounts = parseAccounts(Object.fromEntries(entries))
  return accounts ? { ...settings, accounts } : undefined
}

export function environmentConfig(env: { BSKY_ACCOUNTS?: string; DISCORD_WEBHOOK_URL?: string }): RuntimeConfig | undefined {
  const accounts = parseAccountMeta(env.BSKY_ACCOUNTS)
  return accounts ? { accounts, discordWebhookUrl: env.DISCORD_WEBHOOK_URL } : undefined
}

export function freestuffUrl(env: { FREESTUFF_API_URL?: string }, path: string): string {
  return `${(env.FREESTUFF_API_URL || 'https://api.freestuffbot.xyz').replace(/\/$/, '')}/v2/${path}`
}
