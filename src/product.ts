import type { Product, ProductUrl, ProductImage } from 'freestuff'

// Durable jobs keep a small serializable projection of the SDK's parsed Product.
// Open string values also support stores/channels added before the SDK catches up.
export type PostingProduct = Pick<Product, 'id' | 'title'> & {
  type: Product['type'] | (string & {})
  urls: Pick<ProductUrl, 'url'>[]
  images?: Pick<ProductImage, 'url'>[]
  description?: Product['description']
  tags?: Product['tags']
  platforms?: string[]
  notice?: Product['notice'] | null
  until?: string | null
  store?: Product['store'] | (string & {}) | { code?: string; name?: string } | null
  isTrash?: boolean
  meta?: { key: string; value: string }[]
}

// FreeStuff's REST route returns expiry timestamps as epoch milliseconds;
// older deliveries may use ISO strings. The SDK parser handles both.
export type ProductInput = Omit<PostingProduct, 'until' | 'isTrash'> & {
  until?: string | number | null
  flags?: number
}

export function toPostingProduct(product: Product): PostingProduct {
  return {
    id: product.id,
    title: product.title,
    type: product.type,
    urls: product.urls.map(({ url }) => ({ url })),
    images: product.images.map(({ url }) => ({ url })),
    description: product.description,
    tags: product.tags,
    platforms: product.platforms,
    notice: product.notice,
    until: product.until?.toISOString() ?? null,
    store: product.store,
    isTrash: typeof product.flags.getBits() === 'number' ? product.flags.has('TRASH') : undefined,
    meta: product.meta?.filter(item => String(item.key) === 'social.bluesky').map(({ key, value }) => ({ key, value })),
  }
}
