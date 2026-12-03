import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, test } from 'bun:test'
import { generateKeyPairSync, sign } from 'node:crypto'
import { mkdir, mkdtemp, rm } from 'node:fs/promises'
import { resolve, sep } from 'node:path'
import { Miniflare, Response as MockResponse, type MiniflareOptions } from 'miniflare'
import type { TestConfig, TestJob } from './runtime-worker'
import { accountIdentity, jobId } from '../src/jobs'
import { COMPATIBILITY_DATE } from '../src/config'

const account = { identifier: 'games.test', password: 'app-password', productTypes: ['keep'] }
const product = { id: 123, title: 'Test game', type: 'keep', urls: [{ url: 'https://store.test/game' }] }
const keys = generateKeyPairSync('ed25519')
const publicKey = keys.publicKey.export({ type: 'spki', format: 'der' }).toString('base64')
const did = 'did:plc:abcdefghijklmnopqrstuvwx'
const cid = 'bafyreihdwdcefgh4dqkjv67uzcmw7ojee6xedzdetojuzjevtenxquvyku'
type Bindings = {
  SATELLITE_CONFIG: DurableObjectNamespace<TestConfig>
  POST_JOBS: DurableObjectNamespace<TestJob>
}
let directory: string
let storage: string
let mf: Miniflare
let options: MiniflareOptions & { bindings: Record<string, string | boolean> }
let bindings: Bindings
let remoteConfig: unknown
let configStatus: number
let failCreate: boolean
let loseCreateResponse: boolean
let failRecordRead: boolean
let creates: number
let configReads: number
let lastLoginPassword: unknown
let upstreamProduct: Record<string, unknown>
let handleLookups: string[]
let records: Map<string, { uri: string; cid: string; value: Record<string, unknown> }>

beforeAll(async () => {
  await mkdir('.wrangler', { recursive: true })
  directory = await mkdtemp(resolve('.wrangler/runtime-tests-'))
  const bundle = await Bun.build({
    entrypoints: ['./tests/runtime-worker.ts'], outdir: directory,
    target: 'browser', external: ['cloudflare:workers', 'node:*'],
  })
  if (!bundle.success) throw new AggregateError(bundle.logs, 'Test Worker did not bundle')
}, 30_000)

beforeEach(async () => {
  configStatus = 403
  remoteConfig = { custom: { accounts: { games: account } } }
  failCreate = false
  loseCreateResponse = false
  failRecordRead = false
  creates = 0
  configReads = 0
  lastLoginPassword = undefined
  upstreamProduct = { ...product, until: Date.parse('2026-12-01T12:00:00Z') }
  handleLookups = []
  records = new Map()
  storage = await mkdtemp(resolve(directory, 'storage-'))
  options = {
    modules: true,
    scriptPath: resolve(directory, 'runtime-worker.js'),
    compatibilityDate: '2026-02-10', compatibilityFlags: ['nodejs_compat'],
    durableObjectsPersist: storage,
    durableObjects: {
      SATELLITE_CONFIG: { className: 'TestConfig', useSQLite: true },
      POST_JOBS: { className: 'TestJob', useSQLite: true },
    },
    bindings: {
      FREESTUFF_PUBLIC_KEY: publicKey, FREESTUFF_API_KEY: 'test-rest-key',
      BSKY_ACCOUNTS: JSON.stringify({ games: account }),
    },
    // All outbound HTTP stays local. Responses follow the FreeStuff main source
    // and the AT Protocol XRPC schemas; no Bluesky or FreeStuff accounts are used.
    outboundService: async request => {
      const url = new URL(request.url)
      if (url.pathname === '/v2/config') {
        configReads++
        expect(request.headers.get('authorization')).toBe('Bearer test-rest-key')
        expect(request.headers.get('user-agent')).toStartWith('fsb-ts-sdk/2.3.1')
        expect(request.headers.get('x-set-compatibility-date')).toBe(COMPATIBILITY_DATE)
        if (configStatus !== 200) {
          return MockResponse.json({
            type: configStatus === 403 ? 'fsb:problem:api:unavailable_for_unapproved_apps' : 'fsb:problem:generic:bad_gateway',
            title: 'Configuration unavailable',
          }, { status: configStatus, headers: { 'Content-Type': 'application/problem+json' } })
        }
        return MockResponse.json(remoteConfig, { status: configStatus })
      }
      if (url.pathname === '/v2/products/123') {
        // Match the monorepo's REST route: data.until is an epoch-millisecond number.
        return MockResponse.json(upstreamProduct)
      }
      if (url.pathname.endsWith('/com.atproto.identity.resolveHandle')) {
        const handle = url.searchParams.get('handle') || ''
        handleLookups.push(handle)
        if (handle === 'missing.bsky.social') return MockResponse.json({ error: 'HandleNotFound' }, { status: 400 })
        return MockResponse.json({ did: handle === 'officialgame.bsky.social'
          ? 'did:plc:bbbbbbbbbbbbbbbbbbbbbbbb' : 'did:plc:cccccccccccccccccccccccc' })
      }
      if (url.pathname.endsWith('/com.atproto.server.createSession')) {
        const login = await request.json() as { password?: unknown }
        lastLoginPassword = login.password
        return MockResponse.json({ did, handle: account.identifier, accessJwt: 'access', refreshJwt: 'refresh' })
      }
      if (url.pathname.endsWith('/com.atproto.repo.getRecord')) {
        if (failRecordRead) return MockResponse.json({ error: 'InternalServerError' }, { status: 503 })
        const record = records.get(url.searchParams.get('rkey') || '')
        return record ? MockResponse.json(record)
          : MockResponse.json({ error: 'RecordNotFound', message: 'Record not found' }, { status: 400 })
      }
      if (url.pathname.endsWith('/com.atproto.repo.createRecord')) {
        creates++
        if (failCreate) return MockResponse.json({ error: 'InternalServerError' }, { status: 503 })
        const body = await request.json() as { rkey: string; record: Record<string, unknown> }
        const uri = `at://${did}/app.bsky.feed.post/${body.rkey}`
        records.set(body.rkey, { uri, cid, value: body.record })
        if (loseCreateResponse) {
          failRecordRead = true
          return MockResponse.json({ error: 'InternalServerError' }, { status: 503 })
        }
        return MockResponse.json({ uri, cid })
      }
      throw new Error(`Unexpected outbound request: ${url.origin}${url.pathname}`)
    },
  }
  mf = new Miniflare(options)
  bindings = await mf.getBindings<Bindings>()
}, 30_000)

afterEach(async () => { await mf?.dispose() })
afterAll(async () => {
  if (directory && directory.startsWith(resolve('.wrangler') + sep)) await rm(directory, { recursive: true, force: true })
})

async function event(type: string, data: unknown, timestamp = new Date().toISOString(), signingKey = keys.privateKey) {
  const body = JSON.stringify({ type, timestamp, data })
  const id = `msg_${crypto.randomUUID()}`
  const seconds = String(Math.floor((Date.now() - Date.UTC(2025, 0, 1)) / 1000))
  const signature = sign(null, Buffer.from(`${id}.${seconds}.${body}`), signingKey).toString('base64')
  return mf.dispatchFetch('https://worker.test/event', {
    method: 'POST', body,
    headers: {
      'webhook-id': id, 'webhook-timestamp': seconds,
      'webhook-signature': `v1a,${signature}`, 'x-compatibility-date': COMPATIBILITY_DATE,
    },
  })
}

const configStub = () => bindings.SATELLITE_CONFIG.get(bindings.SATELLITE_CONFIG.idFromName('config'))
const jobStub = () => bindings.POST_JOBS.get(bindings.POST_JOBS.idFromName(jobId(product.id, account)))

async function restart(nextOptions: MiniflareOptions = options) {
  await mf.dispose()
  mf = new Miniflare(nextOptions)
  bindings = await mf.getBindings<Bindings>()
}

describe('Worker satellite configuration and durable posting', () => {
  test('accepts debugger-style pings and reports a mismatched app signing key safely', async () => {
    const valid = await event('fsb:event:ping', { manual: true })
    expect(valid.status).toBe(204)
    const otherApp = generateKeyPairSync('ed25519')
    const rejected = await event('fsb:event:ping', { manual: true }, new Date().toISOString(), otherApp.privateKey)
    expect(rejected.status).toBe(400)
    expect(await rejected.json()).toEqual({ error: 'Webhook rejected', reason: 'invalid_signature' })
    // This header is returned on success and failure; it does not identify the rejection cause.
    expect(valid.headers.get('x-set-compatibility-date')).toBe(COMPATIBILITY_DATE)
    expect(rejected.headers.get('x-set-compatibility-date')).toBe(COMPATIBILITY_DATE)
    expect(configReads).toBe(0)
  })

  test('keeps environment fallback, then persists remote config across a runtime restart and outage', async () => {
    expect((await configStub().getConfig()).accounts).toEqual({ games: account })
    expect(configReads).toBe(1)
    configStatus = 200
    remoteConfig = { custom: { accounts: { assets: { ...account, password: 'rotated', productTypes: ['assets'] } } } }
    await configStub().expire()
    expect(Object.keys((await configStub().getConfig()).accounts)).toEqual(['assets'])
    remoteConfig = { custom: { accounts: { invalid: {} } } }
    await configStub().expire()
    expect(Object.keys((await configStub().getConfig()).accounts)).toEqual(['assets'])
    await mf.dispose()
    configStatus = 503
    mf = new Miniflare(options)
    bindings = await mf.getBindings<Bindings>()
    await configStub().expire()
    expect(Object.keys((await configStub().getConfig()).accounts)).toEqual(['assets'])
  }, 30_000)

  test('accepts signed config pushes, rejects invalid updates, and keeps explicit empty accounts authoritative', async () => {
    expect((await event('fsb:event:config_updated', { custom: { accounts: {} } })).status).toBe(204)
    expect((await configStub().getConfig()).accounts).toEqual({})
    expect((await event('fsb:event:config_updated', { custom: { accounts: { bad: { password: 'missing-id' } } } })).status).toBe(400)
    expect((await configStub().getConfig()).accounts).toEqual({})
    expect((await event('fsb:event:config_updated', remoteConfig, '2025-01-01T00:00:00Z')).status).toBe(204)
    expect((await configStub().getConfig()).accounts).toEqual({})
    expect((await event('fsb:event:announcement_created', { resolvedProducts: [product] })).status).toBe(204)
    expect(await jobStub().inspect()).toBeUndefined()
  })

  test('persists policy-only satellite settings, uses environment credentials, and picks up password rotation after restart', async () => {
    const policy = { enabled: true, productTypes: ['keep'] }
    expect((await event('fsb:event:config_updated', { custom: { accounts: { games: policy } } })).status).toBe(204)
    expect((await configStub().getConfig()).accounts.games).toMatchObject(account)
    // Missing environment references must reject the entire update, preserving games.
    const invalid = await event('fsb:event:config_updated', { custom: { accounts: { unknown: policy } } })
    expect(invalid.status).toBe(400)
    expect(await invalid.json()).toMatchObject({ reason: 'invalid_configuration' })
    expect(Object.keys((await configStub().getConfig()).accounts)).toEqual(['games'])
    expect(JSON.stringify(await configStub().inspect())).not.toContain(account.password)

    // Exercise recovery through the REST config helper, using the same partial shape.
    configStatus = 200
    remoteConfig = { custom: { accounts: { games: policy } } }
    await configStub().expire()
    expect((await configStub().getConfig()).accounts.games.password).toBe(account.password)
    configStatus = 503
    await restart({ ...options, bindings: { ...options.bindings, BSKY_ACCOUNTS: JSON.stringify({
      games: { ...account, password: 'rotated-password' },
      environmentOnly: { identifier: 'unused.test', password: 'unused-password' },
    }) } })
    await configStub().expire()
    const config = await configStub().getConfig()
    expect(config.accounts.games.password).toBe('rotated-password')
    expect(Object.keys(config.accounts)).toEqual(['games'])
    expect(JSON.stringify(await configStub().inspect())).not.toContain('rotated-password')
    expect((await event('fsb:event:announcement_created', { resolvedProducts: [product] })).status).toBe(204)
    await jobStub().runAlarm()
    expect((await jobStub().inspect())?.status).toBe('completed')
    expect(creates).toBe(1)
    expect(lastLoginPassword).toBe('rotated-password')

    expect((await event('fsb:event:config_updated', { custom: { accounts: {} } })).status).toBe(204)
    expect((await configStub().getConfig()).accounts).toEqual({})
  }, 30_000)

  test('rejects unauthenticated and malformed announcements without scheduling posts', async () => {
    const response = await mf.dispatchFetch('https://worker.test/event', { method: 'POST', body: '{}' })
    expect(response.status).toBe(400)
    expect((await event('fsb:event:announcement_created', { resolvedProducts: [{ id: 123 }] })).status).toBe(400)
    expect(await jobStub().inspect()).toBeUndefined()
  })

  test('returns a retryable error when durable job acceptance fails', async () => {
    await restart({ ...options, bindings: { ...options.bindings, FAIL_ENQUEUE: true } })
    expect((await event('fsb:event:announcement_created', { resolvedProducts: [product] })).status).toBe(503)
    bindings = await mf.getBindings<Bindings>()
    expect(await jobStub().inspect()).toBeUndefined()
    await restart()
    expect((await event('fsb:event:announcement_created', { resolvedProducts: [product] })).status).toBe(204)
    bindings = await mf.getBindings<Bindings>()
    expect((await jobStub().inspect())?.status).toBe('pending')
  }, 30_000)

  test('acknowledges only persisted jobs, retries failures, and deduplicates repeated announcements after restart', async () => {
    expect((await event('fsb:event:announcement_created', { resolvedProducts: [product] })).status).toBe(204)
    expect((await jobStub().inspect())?.status).toBe('pending')
    failCreate = true
    await jobStub().runAlarm()
    expect((await jobStub().inspect())?.attempts).toBe(1)
    expect((await jobStub().inspect())?.status).toBe('pending')
    expect(await jobStub().nextAlarm()).toBeGreaterThan(Date.now())
    await mf.dispose()
    mf = new Miniflare(options)
    bindings = await mf.getBindings<Bindings>()
    failCreate = false
    await jobStub().runAlarm()
    expect((await jobStub().inspect())?.status).toBe('completed')
    expect(records.size).toBe(1)
    expect((await event('fsb:event:announcement_created', { resolvedProducts: [product] })).status).toBe(204)
    await jobStub().runAlarm()
    expect(creates).toBe(2) // one failed create, one successful create
    expect(await jobStub().nextAlarm()).toBeNull()
  }, 30_000)

  test('recovers an accepted Bluesky post whose response and initial recovery lookup both failed', async () => {
    await jobStub().enqueue(product, accountIdentity(account))
    loseCreateResponse = true
    await jobStub().runAlarm()
    expect((await jobStub().inspect())?.status).toBe('pending')
    expect(records.size).toBe(1)
    loseCreateResponse = false
    failRecordRead = false
    await jobStub().runAlarm()
    expect((await jobStub().inspect())?.status).toBe('completed')
    expect(creates).toBe(1)
    expect(records.size).toBe(1)
  })

  test('tracks account deliveries independently and filters disabled or nonmatching accounts', async () => {
    const second = { ...account, identifier: 'second.test' }
    await restart({
      ...options,
      bindings: {
        ...options.bindings,
        BSKY_ACCOUNTS: JSON.stringify({
          games: account, second,
          disabled: { ...account, identifier: 'disabled.test', enabled: false },
          assets: { ...account, identifier: 'assets.test', productTypes: ['assets'] },
        }),
      },
    })
    bindings = await mf.getBindings<Bindings>()
    const secondJob = bindings.POST_JOBS.get(bindings.POST_JOBS.idFromName(jobId(product.id, second)))
    expect((await event('fsb:event:announcement_created', { resolvedProducts: [product] })).status).toBe(204)
    failCreate = true
    await jobStub().runAlarm()
    failCreate = false
    await secondJob.runAlarm()
    expect((await jobStub().inspect())?.status).toBe('pending')
    expect((await secondJob.inspect())?.status).toBe('completed')
    expect((await event('fsb:event:announcement_created', { resolvedProducts: [product] })).status).toBe(204)
    await jobStub().runAlarm()
    await secondJob.runAlarm()
    expect(creates).toBe(3) // one failed attempt and exactly one successful post per account
    expect(records.size).toBe(2)
    const disabled = bindings.POST_JOBS.get(bindings.POST_JOBS.idFromName(jobId(product.id, { ...account, identifier: 'disabled.test' })))
    const assets = bindings.POST_JOBS.get(bindings.POST_JOBS.idFromName(jobId(product.id, { ...account, identifier: 'assets.test' })))
    expect(await disabled.inspect()).toBeUndefined()
    expect(await assets.inspect()).toBeUndefined()
  }, 30_000)

  test('reports skipped manual products when no configured account accepts their type', async () => {
    await configStub().update({ custom: { accounts: { assets: { ...account, productTypes: ['assets'] } } } }, new Date())
    const response = await mf.dispatchFetch('https://worker.test/product', {
      method: 'POST', body: JSON.stringify({ productId: 123 }),
      headers: { Authorization: 'Bearer test-rest-key', 'Content-Type': 'application/json' },
    })
    expect(response.status).toBe(200)
    expect(await response.json()).toEqual({
      success: true, status: 'skipped', reason: 'no_matching_accounts',
      productId: '123', productType: 'keep', jobs: 0,
      skippedAccounts: { assets: 'product_type_disabled' },
    })
    expect(await jobStub().inspect()).toBeUndefined()
    expect(creates).toBe(0)
  })

  test('explains store and trash exclusions and cancels pending jobs after filter changes', async () => {
    const policy = { productTypes: ['keep'], filters: { default: { excludeTrash: true, stores: { exclude: ['itch'] } } } }
    expect((await event('fsb:event:config_updated', { custom: { accounts: { games: policy } } })).status).toBe(204)
    const manual = () => mf.dispatchFetch('https://worker.test/product', {
      method: 'POST', body: JSON.stringify({ productId: 123 }),
      headers: { Authorization: 'Bearer test-rest-key', 'Content-Type': 'application/json' },
    })
    upstreamProduct = { ...product, store: 'itch', flags: 1 }
    const storeRejected = await manual()
    expect(storeRejected.status).toBe(200)
    expect(await storeRejected.json()).toMatchObject({ status: 'skipped', jobs: 0, skippedAccounts: { games: 'store_filtered' } })
    upstreamProduct = { ...product, store: 'steam', flags: 1 }
    const trashRejected = await manual()
    expect(trashRejected.status).toBe(200)
    expect(await trashRejected.json()).toMatchObject({ status: 'skipped', jobs: 0, skippedAccounts: { games: 'trash_filtered' } })
    expect(await jobStub().inspect()).toBeUndefined()

    upstreamProduct = { ...product, store: 'steam', flags: 0 }
    expect((await manual()).status).toBe(202)
    expect((await jobStub().inspect())?.product?.isTrash).toBe(false)
    const changed = { productTypes: ['keep'], filters: { default: { stores: { include: [] } } } }
    expect((await event('fsb:event:config_updated', { custom: { accounts: { games: changed } } })).status).toBe(204)
    await jobStub().runAlarm()
    expect((await jobStub().inspect())?.status).toBe('cancelled')
    expect(creates).toBe(0)
  })

  test('posts metadata/store mentions, persists resolution cache, and delivers through failed game lookups', async () => {
    const gameHandle = 'officialgame.bsky.social'
    const storeHandle = 'officialstore.bsky.social'
    const settings = { custom: {
      accounts: { games: { productTypes: ['keep'], mentions: { stores: true, games: true } } },
      storeMentions: { epic: storeHandle },
    } }
    expect((await event('fsb:event:config_updated', settings)).status).toBe(204)
    const announced = { ...product, store: 'epic', flags: 0, meta: [{ key: 'social.bluesky', value: gameHandle }] }
    expect((await event('fsb:event:announcement_created', { resolvedProducts: [announced] })).status).toBe(204)
    expect((await jobStub().inspect())?.product?.meta).toEqual(announced.meta)
    await jobStub().runAlarm()
    expect((await jobStub().inspect())?.status).toBe('completed')
    const posted = [...records.values()][0].value
    expect(posted.text).toContain(`Test game @${gameHandle}`)
    expect(posted.text).toContain(`FREE on @${storeHandle}`)
    expect(posted.facets).toEqual(expect.arrayContaining([
      expect.objectContaining({ features: [{ $type: 'app.bsky.richtext.facet#mention', did: 'did:plc:bbbbbbbbbbbbbbbbbbbbbbbb' }] }),
      expect.objectContaining({ features: [{ $type: 'app.bsky.richtext.facet#mention', did: 'did:plc:cccccccccccccccccccccccc' }] }),
    ]))
    expect(handleLookups.filter(handle => handle === storeHandle)).toHaveLength(1)
    await restart()
    expect(await configStub().resolveMention(storeHandle)).toBe('did:plc:cccccccccccccccccccccccc')
    expect(handleLookups.filter(handle => handle === storeHandle)).toHaveLength(1)
    expect(await configStub().resolveMention('missing.bsky.social')).toBeNull()
    expect(await configStub().resolveMention('missing.bsky.social')).toBeNull()
    expect(handleLookups.filter(handle => handle === 'missing.bsky.social')).toHaveLength(1)

    const second = { ...announced, id: 124, meta: [{ key: 'social.bluesky', value: 'missing.bsky.social' }] }
    const secondJob = bindings.POST_JOBS.get(bindings.POST_JOBS.idFromName(jobId(second.id, account)))
    await secondJob.enqueue(second, accountIdentity(account))
    await secondJob.runAlarm()
    expect((await secondJob.inspect())?.status).toBe('completed')
    const secondPost = [...records.values()][1].value
    expect(secondPost.text).not.toContain('@missing.bsky.social')
    expect(secondPost.text).toContain(`FREE on @${storeHandle}`)
    expect(records.size).toBe(2)
  }, 30_000)

  test('cancels pending posts after account removal and queues authenticated manual requests', async () => {
    const response = await mf.dispatchFetch('https://worker.test/product', {
      method: 'POST', body: JSON.stringify({ productId: 123 }),
      headers: { Authorization: 'Bearer test-rest-key', 'Content-Type': 'application/json' },
    })
    expect(response.status).toBe(202)
    expect(await response.json()).toEqual({ success: true, status: 'queued', productId: '123', jobs: 1 })
    expect((await jobStub().inspect())?.status).toBe('pending')
    expect((await jobStub().inspect())?.product?.until).toBe('2026-12-01T12:00:00.000Z')
    expect((await mf.dispatchFetch('https://worker.test/product', { method: 'POST' })).status).toBe(401)
    await configStub().update({ custom: { accounts: {} } }, new Date())
    await jobStub().runAlarm()
    expect((await jobStub().inspect())?.status).toBe('cancelled')
    expect(creates).toBe(0)
  })
})
