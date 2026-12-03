import type { PostingProduct } from './product'
import type { BlueskyAccountConfig } from './accounts'

export type StoreFilter = { include?: string[]; exclude?: string[] }
export type ProductFilter = { stores?: StoreFilter; excludeTrash?: boolean }
export type ProductFilters = Record<string, ProductFilter>
export type FilterReason = 'account_disabled' | 'product_type_disabled' | 'store_filtered' | 'trash_filtered'

export function getStoreCode(store: PostingProduct['store']): string {
  return (typeof store === 'string' ? store : store?.code)?.trim().toLowerCase() || 'other'
}

export function isProductFilters(value: unknown): value is ProductFilters {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return false
  return Object.entries(value).every(([type, rule]) => {
    if (!type.trim() || !rule || typeof rule !== 'object' || Array.isArray(rule)) return false
    if (!Object.keys(rule).every(key => key === 'stores' || key === 'excludeTrash')) return false
    if ('excludeTrash' in rule && typeof rule.excludeTrash !== 'boolean') return false
    if (!('stores' in rule)) return true
    const stores = rule.stores
    if (!stores || typeof stores !== 'object' || Array.isArray(stores)) return false
    return Object.entries(stores).every(([key, list]) =>
      (key === 'include' || key === 'exclude') && Array.isArray(list)
      && list.every(code => typeof code === 'string' && /^[a-z0-9][a-z0-9_-]*$/i.test(code)))
  })
}

export function getFilterReason(product: PostingProduct, account: BlueskyAccountConfig): FilterReason | undefined {
  if (account.enabled === false) return 'account_disabled'
  if (account.productTypes?.length && !account.productTypes.includes(product.type)) return 'product_type_disabled'
  const defaults = account.filters?.default
  const rule = Object.hasOwn(account.filters ?? {}, product.type) ? account.filters?.[product.type] : undefined
  const stores = rule?.stores ?? defaults?.stores
  const code = getStoreCode(product.store)
  if (stores?.exclude?.some(store => store.toLowerCase() === code)) return 'store_filtered'
  if (stores?.include && !stores.include.some(store => store.toLowerCase() === code)) return 'store_filtered'
  if ((rule?.excludeTrash ?? defaults?.excludeTrash ?? false) && product.isTrash === true) return 'trash_filtered'
  return undefined
}

export function skippedAccounts(product: PostingProduct, accounts: Record<string, BlueskyAccountConfig>): Record<string, FilterReason> {
  return Object.fromEntries(Object.entries(accounts).flatMap(([name, account]) => {
    const reason = getFilterReason(product, account)
    return reason ? [[name, reason]] : []
  }))
}
