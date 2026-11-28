import { describe, expect, test } from 'bun:test'
import { environmentConfig, parseSatelliteConfig } from './config'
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
    expect(parseSatelliteConfig({ custom: { accounts: { games: { identifier: 'no-password' } } } })).toBeUndefined()
    expect(parseSatelliteConfig({ custom: { accounts: { games: { ...account, serviceUrl: 'invalid' } } } })).toBeUndefined()
  })

  test('preserves legacy environment configuration', () => {
    expect(environmentConfig({ BSKY_ACCOUNTS: JSON.stringify({ games: account }), DISCORD_WEBHOOK_URL: 'https://example.test/hook' }))
      .toEqual({ accounts: { games: account }, discordWebhookUrl: 'https://example.test/hook' })
    expect(environmentConfig({})).toBeUndefined()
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
