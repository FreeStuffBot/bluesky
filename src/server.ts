import { Hono, type Context } from 'hono'
import { timingSafeEqual, createHash } from 'node:crypto'
import { parseProduct } from 'freestuff/parser'
import { COMPATIBILITY_DATE, freestuffUrl } from './config'
import { enqueueProducts } from './jobs'
import { isProduct, verifyEvent, WebhookRejection } from './webhook'
import { toPostingProduct } from './product'
import { skippedAccounts } from './filters'
import type { Env } from './env'

const app = new Hono<{ Bindings: Env }>()

app.onError(() => {
  console.error('Request failed; no successful acknowledgment sent')
  return Response.json({ error: 'Request could not be completed; retry later' }, { status: 503 })
})

app.post('/event', async c => {
  c.header('X-Set-Compatibility-Date', COMPATIBILITY_DATE)
  c.header('X-Client-Library', 'freestuff-bluesky/1.0.0')
  if (!c.env.FREESTUFF_PUBLIC_KEY) return c.json({ error: 'Public key is not configured' }, 503)
  let event
  try {
    event = verifyEvent(await c.req.arrayBuffer(), c.req.raw.headers, c.env.FREESTUFF_PUBLIC_KEY, c.env)
  } catch (error) {
    const reason = error instanceof WebhookRejection ? error.reason : 'invalid_event'
    const status = error instanceof WebhookRejection ? error.status : 400
    console.warn('FreeStuff webhook rejected', { reason })
    return c.json({ error: 'Webhook rejected', reason }, status)
  }
  const configStore = c.env.SATELLITE_CONFIG.getByName('config')
  if (event?.type === 'fsb:event:config_updated') {
    await configStore.update(event.data, event.timestamp)
  } else if (event?.type === 'fsb:event:announcement_created') {
    const products = event.data.resolvedProducts.map(toPostingProduct)
    const config = await configStore.getConfig()
    // Acknowledge only after every matching account/product job is persisted.
    await enqueueProducts(products, config, c.env)
  }
  // Ping and other intentionally ignored, authenticated events are acknowledged.
  return c.body(null, 204)
})

function verifyProductPostAuth(c: Context<{ Bindings: Env }>) {
  const expectedKey = c.env.FREESTUFF_API_KEY
  if (!expectedKey) return c.json({ error: 'FREESTUFF_API_KEY is not configured' }, 503)
  const header = c.req.header('authorization')?.trim() ?? ''
  if (!header.startsWith('Bearer ')) return c.json({ error: 'Authorization header must be Bearer token' }, 401)
  const digest = (value: string) => createHash('sha256').update(value).digest()
  if (!timingSafeEqual(digest(header.slice(7)), digest(expectedKey))) return c.json({ error: 'Unauthorized' }, 401)
  return null
}

app.post('/product', async c => {
  const authError = verifyProductPostAuth(c)
  if (authError) return authError
  const body = await c.req.json().catch(() => null)
  const productId = String(body?.productId ?? c.req.query('productId') ?? '').trim()
  if (!/^\d+$/.test(productId)) return c.json({ error: 'A numeric productId is required' }, 400)
  const response = await fetch(freestuffUrl(c.env, `products/${encodeURIComponent(productId)}`), {
    headers: {
      Authorization: `Bearer ${c.env.FREESTUFF_API_KEY}`,
      Accept: 'application/json',
      'X-Compatibility-Date': COMPATIBILITY_DATE,
    },
    signal: AbortSignal.timeout(10_000),
  })
  if (response.status === 404) return c.json({ error: 'Product not found' }, 404)
  if (!response.ok) return c.json({ error: 'FreeStuff API fetch failed' }, 502)
  const product: unknown = await response.json()
  if (!isProduct(product) || String(product.id) !== String(Number(productId))) {
    return c.json({ error: 'FreeStuff API returned an invalid product' }, 502)
  }
  const config = await c.env.SATELLITE_CONFIG.getByName('config').getConfig()
  const parsed = parseProduct({ ...product, images: product.images ?? [] })
  const snapshot = toPostingProduct(parsed)
  const jobs = await enqueueProducts([snapshot], config, c.env)
  const skipped = skippedAccounts(snapshot, config.accounts)
  const details = Object.keys(skipped).length ? { skippedAccounts: skipped } : {}
  if (jobs === 0) {
    return c.json({
      success: true,
      status: 'skipped',
      reason: 'no_matching_accounts',
      productId,
      productType: parsed.type,
      jobs,
      ...details,
    }, 200)
  }
  return c.json({ success: true, status: 'queued', productId, jobs, ...details }, 202)
})

export default app
