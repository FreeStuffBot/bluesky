import { describe, expect, test } from 'bun:test'
import { generateKeyPairSync, sign } from 'node:crypto'
import { isProduct, verifyEvent } from './webhook'
import { toPostingProduct } from './product'
import { COMPATIBILITY_DATE } from './config'

const keys = generateKeyPairSync('ed25519')
const publicKey = keys.publicKey.export({ type: 'spki', format: 'der' }).toString('base64')

function signedEvent(type: string, data: unknown) {
  const body = Buffer.from(JSON.stringify({ type, timestamp: '2026-11-29T12:00:00Z', data }))
  const messageId = `msg_${crypto.randomUUID()}`
  const timestamp = String(Math.floor((Date.now() - Date.UTC(2025, 0, 1)) / 1000))
  const signature = sign(null, Buffer.from(`${messageId}.${timestamp}.${body}`), keys.privateKey).toString('base64')
  return verifyEvent(body.buffer.slice(body.byteOffset, body.byteOffset + body.byteLength), new Headers({
    'webhook-id': messageId,
    'webhook-timestamp': timestamp,
    'webhook-signature': `v1a,${signature}`,
    'x-compatibility-date': COMPATIBILITY_DATE,
  }), publicKey)
}

describe('SDK event parsing and durable serialization', () => {
  test('parses the SDK config event while retaining Worker-specific validation', () => {
    const event = signedEvent('fsb:event:config_updated', { custom: { accounts: {} } })
    expect(event?.type).toBe('fsb:event:config_updated')
    expect(event?.timestamp).toBeInstanceOf(Date)
    expect(event?.timestamp.toISOString()).toBe('2026-11-29T12:00:00.000Z')
    expect(() => signedEvent('fsb:event:config_updated', { custom: {} })).toThrow('invalid_configuration')
  })

  test('uses SDK Dates and Bitfields but stores only serializable posting data', () => {
    const event = signedEvent('fsb:event:announcement_created', {
      id: 456,
      products: [123],
      resolvedProducts: [{
        id: 123, title: 'Test game', type: 'keep',
        until: '2026-12-01T12:00:00Z', flags: 1,
        urls: [{ url: 'https://store.test/game', flags: 1 }],
      }],
    })
    if (event?.type !== 'fsb:event:announcement_created') throw new Error('Expected announcement')
    expect(event.data.id).toBe(456)
    expect(event.data.products).toEqual([123])
    const product = event.data.resolvedProducts[0]
    expect(product.until).toBeInstanceOf(Date)
    expect(product.flags.has('TRASH')).toBe(true)
    const snapshot = toPostingProduct(product)
    expect(snapshot.until).toBe('2026-12-01T12:00:00.000Z')
    expect(snapshot.urls).toEqual([{ url: 'https://store.test/game' }])
    expect(snapshot.images).toEqual([])
    expect(structuredClone(snapshot)).toEqual(snapshot)
    expect('flags' in snapshot).toBe(false)
    expect(snapshot.isTrash).toBe(true)
  })

  test('continues to ignore authenticated events with no posting handler', () => {
    expect(signedEvent('fsb:event:product_updated', {})).toBeUndefined()
  })

  test('accepts numeric REST expiry timestamps and normalizes them through the SDK', () => {
    const product = {
      id: 123, title: 'Test game', type: 'keep',
      until: Date.parse('2026-12-01T12:00:00Z'),
      urls: [{ url: 'https://store.test/game' }],
    }
    expect(isProduct(product)).toBe(true)
    expect(isProduct({ ...product, until: 1e20 })).toBe(false)
    expect(isProduct({ ...product, until: 'not-a-date' })).toBe(false)
    const event = signedEvent('fsb:event:announcement_created', { resolvedProducts: [product] })
    if (event?.type !== 'fsb:event:announcement_created') throw new Error('Expected announcement')
    expect(toPostingProduct(event.data.resolvedProducts[0]).until).toBe('2026-12-01T12:00:00.000Z')
  })
})
