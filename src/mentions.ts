import { lexicons } from '@atproto/api'
import type { BlueskyAccountConfig } from './accounts'
import type { PostingProduct } from './product'
import { getStoreCode } from './filters'

export type MentionSettings = { stores?: boolean; games?: boolean }
export type StoreMentions = Record<string, string>
export type ResolvedMention = { handle: string; did: string }
export type ResolvedMentions = { game?: ResolvedMention; store?: ResolvedMention }

export function normalizeHandle(value: unknown): string | undefined {
  if (typeof value !== 'string' || value !== value.trim() || value.startsWith('@')) return undefined
  const handle = value.toLowerCase()
  try {
    lexicons.assertValidXrpcParams('com.atproto.identity.resolveHandle', { handle })
    return handle
  } catch {
    return undefined
  }
}

export function isMentionSettings(value: unknown): value is MentionSettings {
  return !!value && typeof value === 'object' && !Array.isArray(value)
    && Object.entries(value).every(([key, flag]) => (key === 'stores' || key === 'games') && typeof flag === 'boolean')
}

export function parseStoreMentions(value: unknown): StoreMentions | undefined {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return undefined
  const entries = Object.entries(value)
  if (!entries.every(([store, handle]) => /^[a-z0-9][a-z0-9_-]*$/i.test(store) && normalizeHandle(handle))) return undefined
  const normalized = entries.map(([store, handle]) => [store.toLowerCase(), normalizeHandle(handle)!])
  if (new Set(normalized.map(([store]) => store)).size !== entries.length) return undefined
  return Object.fromEntries(normalized)
}

export async function resolveProductMentions(
  product: PostingProduct,
  account: BlueskyAccountConfig,
  stores: StoreMentions | undefined,
  resolve: (handle: string) => Promise<string | null>,
): Promise<ResolvedMentions> {
  const store = getStoreCode(product.store)
  const gameHandle = account.mentions?.games
    ? normalizeHandle(product.meta?.find(item => item.key === 'social.bluesky')?.value) : undefined
  const storeHandle = account.mentions?.stores && stores && Object.hasOwn(stores, store)
    ? normalizeHandle(stores[store]) : undefined
  const lookup = async (handle?: string): Promise<ResolvedMention | undefined> => {
    if (!handle) return undefined
    try {
      const did = await resolve(handle)
      return did ? { handle, did } : undefined
    } catch {
      return undefined // Optional mentions must not prevent delivery.
    }
  }
  const [game, storeMention] = await Promise.all([lookup(gameHandle), lookup(storeHandle)])
  return { game, store: storeMention }
}
