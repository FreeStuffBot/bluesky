import { newSignedMessageVerifier, type FsbEvent } from 'freestuff'
import { parseEpochTimestamp, parseEvent } from 'freestuff/parser'
import type { ProductInput as Product } from './product'
import { COMPATIBILITY_DATE, parseSatelliteConfig, resolveSatelliteConfig } from './config'

// These reasons contain no request bodies, credentials, or raw SDK exceptions.
export class WebhookRejection extends Error {
  constructor(readonly reason: string, readonly status: 400 | 503 = 400) {
    super(reason)
  }
}

export function verifyEvent(body: ArrayBuffer, headers: Headers, publicKey: string, env: { BSKY_ACCOUNTS?: string } = {}): FsbEvent | undefined {
  const timestamp = headers.get('webhook-timestamp') || ''
  const deliveredAt = parseEpochTimestamp(timestamp)
  // The SDK checks old timestamps; additionally reject dates far in the future.
  if (!deliveredAt || !Number.isFinite(deliveredAt.getTime())
    || deliveredAt.getTime() - Date.now() > 60_000) throw new WebhookRejection('invalid_timestamp')
  let verify
  try {
    verify = newSignedMessageVerifier({ publicKey })
  } catch {
    throw new WebhookRejection('invalid_public_key', 503)
  }
  const verified = verify({
    data: Buffer.from(body),
    signature: headers.get('webhook-signature') || '',
    messageId: headers.get('webhook-id') || '',
    timestamp,
  })
  if (!verified.success) throw new WebhookRejection(String(verified.status).replaceAll('-', '_'))
  if (!verified.payloadJson) throw new WebhookRejection('missing_payload')
  const event = verified.payloadJson
  if (typeof event.type !== 'string' || typeof event.timestamp !== 'string'
    || !Number.isFinite(Date.parse(event.timestamp))) throw new WebhookRejection('invalid_event')
  if (headers.get('x-compatibility-date') !== COMPATIBILITY_DATE) throw new WebhookRejection('incompatible_compatibility_date')
  if (event.type === 'fsb:event:config_updated') {
    const settings = parseSatelliteConfig(event.data)
    if (!settings || !resolveSatelliteConfig(settings, env)) throw new WebhookRejection('invalid_configuration')
  } else if (event.type === 'fsb:event:announcement_created') {
    if (!event.data || typeof event.data !== 'object') throw new WebhookRejection('invalid_announcement')
    const products = announcementProducts(event.data)
    if (!products) throw new WebhookRejection('invalid_announcement')
    // The SDK parser requires image arrays, even when a product has no images.
    event.data = { ...event.data, resolvedProducts: products.map(p => ({ ...p, images: p.images ?? [] })) }
  } else if (event.type !== 'fsb:event:ping') {
    return undefined // Other authenticated events are deliberately ignored.
  }
  // SDK parsing supplies its event union, Dates, and Product/Bitfield models.
  // Boundary validation above stays local: the parser does not validate input.
  return parseEvent(event)
}

export function isProduct(value: unknown): value is Product {
  if (!value || typeof value !== 'object') return false
  const p = value as Record<string, unknown>
  return Number.isSafeInteger(p.id) && Number(p.id) > 0
    && typeof p.title === 'string' && p.title.length > 0
    && typeof p.type === 'string'
    && (p.flags === undefined || Number.isSafeInteger(p.flags) && Number(p.flags) >= 0 && Number(p.flags) <= 0xFFFFFFFF)
    && (p.meta === undefined || Array.isArray(p.meta) && p.meta.every(item =>
      item && typeof item === 'object' && typeof item.key === 'string' && typeof item.value === 'string'))
    && Array.isArray(p.urls) && p.urls.every(isUrl)
    && (p.images === undefined || Array.isArray(p.images) && p.images.every(isUrl))
    && (p.description === undefined || Array.isArray(p.description) && p.description.every(d =>
      d && typeof d === 'object' && typeof d.lang === 'string' && typeof d.text === 'string'))
    && (p.tags === undefined || Array.isArray(p.tags) && p.tags.every(t => typeof t === 'string'))
    && (p.platforms === undefined || Array.isArray(p.platforms) && p.platforms.every(t => typeof t === 'string'))
    && (p.notice === undefined || p.notice === null || typeof p.notice === 'string')
    && (p.until === undefined || p.until === null
      || (typeof p.until === 'string' || typeof p.until === 'number')
        && Number.isFinite(new Date(p.until).getTime()))
    && (p.store === undefined || p.store === null || typeof p.store === 'string'
      || typeof p.store === 'object' && !Array.isArray(p.store)
        && Object.entries(p.store).every(([key, item]) => !['code', 'name'].includes(key) || typeof item === 'string'))
}

function isUrl(value: unknown): boolean {
  return !!value && typeof value === 'object' && 'url' in value && typeof value.url === 'string'
}

export function announcementProducts(data: unknown): Product[] | undefined {
  if (!data || typeof data !== 'object' || !('resolvedProducts' in data)) return undefined
  return Array.isArray(data.resolvedProducts) && data.resolvedProducts.every(isProduct)
    ? data.resolvedProducts : undefined
}
