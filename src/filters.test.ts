import { describe, expect, test } from 'bun:test'
import { getFilterReason, isProductFilters } from './filters'
import { getAccountsForProduct, parseAccountMeta, type BlueskyAccountConfig } from './accounts'
import type { PostingProduct } from './product'

const product: PostingProduct = { id: 1, title: 'Game', type: 'keep', store: 'steam', urls: [] }
const account: BlueskyAccountConfig = { identifier: 'games.test', password: 'secret' }

describe('product filters', () => {
  test('legacy accounts pass, while account/type switches remain authoritative', () => {
    expect(getFilterReason(product, account)).toBeUndefined()
    expect(getFilterReason(product, { ...account, enabled: false })).toBe('account_disabled')
    expect(getFilterReason(product, { ...account, productTypes: ['timed'] })).toBe('product_type_disabled')
    expect(getFilterReason(product, { ...account, productTypes: [] })).toBeUndefined()
  })

  test('supports excluding one store and lets newly added stores through', () => {
    const config = { ...account, filters: { default: { stores: { exclude: ['itch'] } } } }
    expect(getFilterReason(product, config)).toBeUndefined()
    expect(getFilterReason({ ...product, store: 'itch' }, config)).toBe('store_filtered')
    expect(getFilterReason({ ...product, store: 'new-store' }, config)).toBeUndefined()
  })

  test('store exclusion wins, and an empty include list permits no stores', () => {
    const config = { ...account, filters: { keep: { stores: { include: ['steam', 'epic'], exclude: ['steam'] } } } }
    expect(getFilterReason(product, config)).toBe('store_filtered')
    expect(getFilterReason({ ...product, store: { code: 'EPIC', name: 'Epic Games' } }, config)).toBeUndefined()
    expect(getFilterReason({ ...product, store: 'gog' }, config)).toBe('store_filtered')
    expect(getFilterReason(product, { ...account, filters: { keep: { stores: { include: [] } } } })).toBe('store_filtered')
  })

  test('inherits fields individually while per-type stores replaces the complete default store rule', () => {
    const config = { ...account, filters: {
      default: { excludeTrash: true, stores: { include: ['epic'], exclude: ['steam'] } },
      keep: { stores: { include: ['steam'] } },
      timed: { excludeTrash: false },
    } }
    expect(getFilterReason(product, config)).toBeUndefined()
    expect(getFilterReason({ ...product, isTrash: true }, config)).toBe('trash_filtered')
    expect(getFilterReason({ ...product, type: 'timed', store: 'epic', isTrash: true }, config)).toBeUndefined()
    expect(getFilterReason({ ...product, type: 'other', store: 'steam' }, config)).toBe('store_filtered')
  })

  test('only explicit low quality flags are excluded and selection uses every filter', () => {
    const config = { ...account, filters: { default: { excludeTrash: true } } }
    expect(getFilterReason(product, config)).toBeUndefined()
    expect(getAccountsForProduct({ ...product, isTrash: true }, { games: config })).toEqual([])
    expect(getAccountsForProduct({ ...product, isTrash: false }, { games: config })).toEqual(['games'])
  })

  test('rejects malformed configuration instead of silently ignoring it', () => {
    expect(isProductFilters({ keep: { stores: ['steam'] } })).toBe(false)
    expect(isProductFilters({ keep: { stores: { include: [123] } } })).toBe(false)
    expect(isProductFilters({ keep: { excludeTrash: 'true' } })).toBe(false)
    expect(isProductFilters({ keep: { excludeTrsh: true } })).toBe(false)
    expect(parseAccountMeta(JSON.stringify({ games: { ...account, mentions: { games: 'yes' } } }))).toBeUndefined()
    expect(parseAccountMeta(JSON.stringify({ games: { ...account, filters: { default: { stores: { exclude: ['itch'] } } } } }))).toBeDefined()
  })
})
