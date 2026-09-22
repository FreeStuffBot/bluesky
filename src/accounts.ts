import type { Product } from 'freestuff'

export type BlueskyAccountConfig = {
  identifier: string
  password: string
  serviceUrl?: string
  enabled?: boolean
  productTypes?: string[]
}

function isAccountConfig(value: unknown): value is BlueskyAccountConfig {
  if (typeof value !== 'object' || value === null || Array.isArray(value)) {
    return false
  }

  const account = value as Partial<BlueskyAccountConfig>
  return typeof account.identifier === 'string'
    && account.identifier.trim().length > 0
    && typeof account.password === 'string'
    && account.password.length > 0
    && (account.serviceUrl === undefined || typeof account.serviceUrl === 'string')
    && (account.enabled === undefined || typeof account.enabled === 'boolean')
    && (account.productTypes === undefined
      || (Array.isArray(account.productTypes) && account.productTypes.every(type => typeof type === 'string')))
}

export function parseAccountMeta(raw?: string): Record<string, BlueskyAccountConfig> | undefined {
  if (!raw) {
    return undefined
  }

  try {
    const value: unknown = JSON.parse(raw)
    if (typeof value !== 'object' || value === null || Array.isArray(value)) {
      return undefined
    }

    const entries = Object.entries(value)
    if (!entries.every(([name, account]) => name.length > 0 && isAccountConfig(account))) {
      console.warn('Invalid account entry in BSKY_ACCOUNTS')
      return undefined
    }

    return Object.fromEntries(entries)
  } catch (error) {
    console.warn('Failed to parse BSKY_ACCOUNTS JSON:', error)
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
    .filter(([, config]) => isAccountEnabled(config, product.type as string))
    .map(([key]) => key)
}
