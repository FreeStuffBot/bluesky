import { describe, expect, test } from 'bun:test'
import { getAccountsForProduct, isAccountEnabled, parseAccountMeta } from './accounts'

describe('Bluesky account configuration', () => {
  test('parses an account map', () => {
    expect(parseAccountMeta('{"games":{"identifier":"games.test","password":"secret","productTypes":["keep"]}}'))
      .toEqual({
        games: {
          identifier: 'games.test',
          password: 'secret',
          productTypes: ['keep'],
        },
      })
  })

  test('rejects invalid top-level values', () => {
    expect(parseAccountMeta('[{"identifier":"games.test"}]')).toBeUndefined()
    expect(parseAccountMeta('invalid')).toBeUndefined()
    expect(parseAccountMeta('{"games":{"identifier":"games.test"}}')).toBeUndefined()
  })

  test('honors enabled and productTypes', () => {
    const base = { identifier: 'games.test', password: 'secret' }

    expect(isAccountEnabled(base, 'keep')).toBe(true)
    expect(isAccountEnabled({ ...base, productTypes: [] }, 'keep')).toBe(true)
    expect(isAccountEnabled({ ...base, productTypes: ['keep'] }, 'keep')).toBe(true)
    expect(isAccountEnabled({ ...base, productTypes: ['assets'] }, 'keep')).toBe(false)
    expect(isAccountEnabled({ ...base, enabled: false }, 'keep')).toBe(false)
  })

  test('selects only matching enabled accounts', () => {
    const accounts = {
      games: { identifier: 'games.test', password: 'secret', productTypes: ['keep'] },
      assets: { identifier: 'assets.test', password: 'secret', productTypes: ['assets'] },
      disabled: { identifier: 'disabled.test', password: 'secret', enabled: false },
      everything: { identifier: 'everything.test', password: 'secret' },
    }

    expect(getAccountsForProduct({ type: 'keep' } as never, accounts)).toEqual(['games', 'everything'])
  })
})
