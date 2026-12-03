import { describe, expect, test } from 'bun:test'
import { environmentConfig, parseSatelliteConfig, resolveSatelliteConfig } from './config'
import { isAccountEnabled } from './accounts'
import { accountIdentity, jobId, newRecordKey } from './jobs'

const account = { identifier: 'games.test', password: 'secret' }

describe('satellite configuration', () => {
  test('accepts account credentials in the main branch custom envelope', () => {
    expect(parseSatelliteConfig({ custom: { accounts: { games: account } }, experiments: [] }))
      .toEqual({ accounts: { games: account }, discordWebhookUrl: undefined })
  })

  test('explicit empty accounts disable posting, but missing accounts are invalid', () => {
    expect(parseSatelliteConfig({ custom: { accounts: {} } })?.accounts).toEqual({})
    expect(parseSatelliteConfig({ custom: {} })).toBeUndefined()
    expect(parseSatelliteConfig({ accounts: {} })).toBeUndefined()
    expect(resolveSatelliteConfig({ accounts: { games: { identifier: 'no-password' } } })).toBeUndefined()
    expect(parseSatelliteConfig({ custom: { accounts: { games: { ...account, serviceUrl: 'invalid' } } } })).toBeUndefined()
  })

  test('preserves legacy environment configuration', () => {
    expect(environmentConfig({ BSKY_ACCOUNTS: JSON.stringify({ games: account }), DISCORD_WEBHOOK_URL: 'https://example.test/hook' }))
      .toEqual({ accounts: { games: account }, discordWebhookUrl: 'https://example.test/hook' })
    expect(environmentConfig({})).toBeUndefined()
  })

  test('matches satellite policies to environment credentials by account name', () => {
    const env = { BSKY_ACCOUNTS: JSON.stringify({
      games: { ...account, serviceUrl: 'https://pds.test', enabled: false, productTypes: ['assets'] },
      test: { identifier: 'test.test', password: 'test-password' },
      environmentOnly: { identifier: 'unused.test', password: 'unused-password' },
    }) }
    const settings = parseSatelliteConfig({ custom: { accounts: {
      games: { enabled: true, productTypes: ['keep', 'timed'] },
      test: { enabled: false, productTypes: ['assets'] },
    } } })
    if (!settings) throw new Error('Expected valid settings')
    const config = resolveSatelliteConfig(settings, env)
    expect(config?.accounts.games).toEqual({
      ...account, serviceUrl: 'https://pds.test', enabled: true, productTypes: ['keep', 'timed'],
    })
    expect(config?.accounts.test).toMatchObject({ identifier: 'test.test', password: 'test-password', enabled: false })
    expect(Object.keys(config?.accounts ?? {})).toEqual(['games', 'test'])
  })

  test('satellite settings control policy defaults and full credentials override environment credentials', () => {
    const env = { BSKY_ACCOUNTS: JSON.stringify({ games: {
      ...account, serviceUrl: 'https://environment-pds.test', enabled: false, productTypes: ['assets'],
    } }) }
    const partial = resolveSatelliteConfig({ accounts: { games: {} } }, env)
    expect(partial?.accounts.games.password).toBe('secret')
    expect(isAccountEnabled(partial!.accounts.games, 'keep')).toBe(true)
    const full = resolveSatelliteConfig({ accounts: { games: { identifier: 'satellite.test', password: 'satellite-password' } } }, env)
    expect(full?.accounts.games.identifier).toBe('satellite.test')
    expect(full?.accounts.games.password).toBe('satellite-password')
    expect(full?.accounts.games.serviceUrl).toBeUndefined()
    expect(isAccountEnabled(full!.accounts.games, 'keep')).toBe(true)
  })

  test('empty maps remain authoritative and unresolved account references are rejected', () => {
    const env = { BSKY_ACCOUNTS: JSON.stringify({ games: account }) }
    expect(resolveSatelliteConfig({ accounts: {} }, env)?.accounts).toEqual({})
    expect(resolveSatelliteConfig({ accounts: { typo: { enabled: true } } }, env)).toBeUndefined()
    expect(parseSatelliteConfig({ custom: { accounts: { games: { password: '' } } } })).toBeUndefined()
    expect(parseSatelliteConfig({ custom: { accounts: { games: { enabled: 'true' } } } })).toBeUndefined()
  })
})

describe('posting identity', () => {
  test('deduplicates independently of password rotation and account config names', () => {
    expect(jobId(123, account)).toBe(jobId(123, { ...account, password: 'rotated', serviceUrl: 'https://bsky.social/' }))
    expect(accountIdentity(account)).toBe(accountIdentity({ ...account, identifier: 'GAMES.TEST' }))
    expect(jobId(123, account)).not.toBe(jobId(124, account))
    expect(jobId(123, account)).not.toBe(jobId(123, { ...account, identifier: 'assets.test' }))
  })

  test('generates a TID-compatible record key', () => {
    expect(newRecordKey()).toMatch(/^[234567abcdefghij][234567abcdefghijklmnopqrstuvwxyz]{12}$/)
  })
})
