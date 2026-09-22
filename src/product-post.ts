import type { Product } from 'freestuff'
import { createPostText, postProduct } from './bluesky'
import { getAccountMeta, getAccountsForProduct } from './accounts'
import type { Env } from './server'

export async function sendProductPost(product: Product, to: string, accountMeta: ReturnType<typeof getAccountMeta>, bindings: Env) {
  const account = accountMeta[to]
  if (!account) {
    throw new Error(`Unknown Bluesky account: ${to}`)
  }

  console.log(`Processing product: "${product.title}" (id: ${product.id}) -> account: ${to}`)
  const productUrl = product.urls[0]?.url || `https://google.com/search?q=${encodeURIComponent(product.title)}`
  const descriptionText = product.description?.find((d) => d.lang === 'en-US')?.text
    || product.description?.[0]?.text
    || 'Free game deal'

  await postProduct({
    text: createPostText(product, productUrl),
    title: product.title,
    url: productUrl,
    summary: descriptionText,
    imageUrl: product.images?.[0]?.url,
    store: (product as any).store,
  }, account, to, bindings.DISCORD_WEBHOOK_URL)
}

export async function sendToAll(products: Product[], bindings: Env) {
  const accountMeta = getAccountMeta(bindings.BSKY_ACCOUNTS)
  const accountCount = Object.keys(accountMeta).length
  console.log(`sendToAll: ${products.length} product(s), ${accountCount} configured account(s)`)

  if (accountCount === 0) {
    console.warn('No accounts configured — nothing will be posted. Is BSKY_ACCOUNTS set?')
    return
  }

  const errors: unknown[] = []
  for (const product of products) {
    const accounts = getAccountsForProduct(product, accountMeta)
    for (const account of accounts) {
      try {
        await sendProductPost(product, account, accountMeta, bindings)
      } catch (error) {
        errors.push(error)
      }
    }
  }

  if (errors.length > 0) {
    throw new AggregateError(errors, `Failed to send ${errors.length} Bluesky post(s)`)
  }
}
