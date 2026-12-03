import type { PostingProduct as Product } from './product'
import { postProduct, type PostDelivery } from './bluesky'
import { createPostContent } from './post-text'
import { resolveProductMentions, type StoreMentions } from './mentions'
import type { AccountMap } from './accounts'

export async function sendProductPost(
  product: Product, to: string, accountMeta: AccountMap,
  bindings: { DISCORD_WEBHOOK_URL?: string }, delivery: PostDelivery,
  storeMentions?: StoreMentions, resolveHandle: (handle: string) => Promise<string | null> = async () => null,
) {
  const account = accountMeta[to]
  if (!account) {
    throw new Error(`Unknown Bluesky account: ${to}`)
  }

  console.log(`Processing product: "${product.title}" (id: ${product.id}) -> account: ${to}`)
  const productUrl = product.urls[0]?.url || `https://google.com/search?q=${encodeURIComponent(product.title)}`
  const descriptionText = product.description?.find((d) => d.lang === 'en-US')?.text
    || product.description?.[0]?.text
    || 'Free game deal'
  const mentions = await resolveProductMentions(product, account, storeMentions, resolveHandle)

  return await postProduct({
    ...createPostContent(product, productUrl, mentions),
    title: product.title,
    url: productUrl,
    summary: descriptionText,
    imageUrl: product.images?.[0]?.url,
    store: product.store ?? undefined,
  }, account, to, delivery, bindings.DISCORD_WEBHOOK_URL)
}
