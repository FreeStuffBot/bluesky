import type { PostingProduct as Product } from './product'
import { getFilterReason, isProductFilters, type ProductFilters } from './filters'
import { isMentionSettings, type MentionSettings } from './mentions'

export type BlueskyAccountConfig = {
  identifier: string
  password: string
  serviceUrl?: string
  enabled?: boolean
  productTypes?: string[]
  filters?: ProductFilters
  mentions?: MentionSettings
}

export type AccountMap = Record<string, BlueskyAccountConfig>
export type SatelliteAccountConfig = Partial<BlueskyAccountConfig>
export type SatelliteAccountMap = Record<string, SatelliteAccountConfig>

export function parseAccounts(value: unknown): AccountMap | undefined {
  if (typeof value !== 'object' || value === null || Array.isArray(value)) return undefined
  const entries = Object.entries(value)
  if (!entries.every(([name, account]) => name.trim().length > 0 && isAccountConfig(account))) return undefined
  return Object.fromEntries(entries)
}

function isAccountConfig(value: unknown): value is BlueskyAccountConfig {
  return isSatelliteAccountConfig(value)
    && typeof value.identifier === 'string'
    && typeof value.password === 'string'
}

export function parseSatelliteAccounts(value: unknown): SatelliteAccountMap | undefined {
  if (typeof value !== 'object' || value === null || Array.isArray(value)) return undefined
  const entries = Object.entries(value)
  if (!entries.every(([name, account]) => name.trim().length > 0 && isSatelliteAccountConfig(account))) return undefined
  return Object.fromEntries(entries)
}

function isSatelliteAccountConfig(value: unknown): value is SatelliteAccountConfig {
  if (typeof value !== 'object' || value === null || Array.isArray(value)) return false
  const account = value as SatelliteAccountConfig
  return (account.identifier === undefined || typeof account.identifier === 'string' && account.identifier.trim().length > 0)
    && (account.password === undefined || typeof account.password === 'string' && account.password.length > 0)
    && (account.serviceUrl === undefined || isHttpUrl(account.serviceUrl))
    && (account.enabled === undefined || typeof account.enabled === 'boolean')
    && (account.productTypes === undefined
      || (Array.isArray(account.productTypes) && account.productTypes.every(type => typeof type === 'string')))
    && (account.filters === undefined || isProductFilters(account.filters))
    && (account.mentions === undefined || isMentionSettings(account.mentions))
}

export function isHttpUrl(value: unknown): value is string {
  if (typeof value !== 'string') return false
  try {
    const url = new URL(value)
    return ['http:', 'https:'].includes(url.protocol) && !url.username && !url.password
  } catch {
    return false
  }
}

export function parseAccountMeta(raw?: string): Record<string, BlueskyAccountConfig> | undefined {
  if (!raw) {
    return undefined
  }

  try {
    return parseAccounts(JSON.parse(raw))
  } catch {
    // Parser errors may include credentials, so do not log their messages.
    console.warn('Invalid BSKY_ACCOUNTS JSON')
    return undefined
  }
}

export function getAccountMeta(raw?: string): Record<string, BlueskyAccountConfig> {
  return parseAccountMeta(raw) ?? {}
}

export function isAccountEnabled(account: BlueskyAccountConfig, productType: string): boolean {
  if (account.enabled === false) {
    return false
  }

  if (!account.productTypes || account.productTypes.length === 0) {
    return true
  }

  return account.productTypes.includes(productType)
}

export function getAccountsForProduct(
  product: Product,
  accountMeta: Record<string, BlueskyAccountConfig>,
): string[] {
  return Object.entries(accountMeta)
    .filter(([, config]) => getFilterReason(product, config) === undefined)
    .map(([key]) => key)
}
