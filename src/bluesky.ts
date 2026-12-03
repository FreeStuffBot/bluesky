import { BskyAgent } from '@atproto/api'
import type { AppBskyEmbedExternal, AppBskyEmbedImages, AppBskyRichtextFacet } from '@atproto/api'
import type { BlobRef } from '@atproto/lexicon'
import { getStoreDisplayName } from './bluesky-utils'
import { notifyDiscordWebhook } from './discord'
import type { BlueskyAccountConfig } from './accounts'

// HTMLRewriter is a Cloudflare Workers built-in (not in @types/node)
declare class HTMLRewriter {
  on(selector: string, handlers: { element?(el: { getAttribute(name: string): string | null }): void }): this
  transform(response: Response): Response
}

type BlueskyPost = {
  text: string
  facets?: AppBskyRichtextFacet.Main[]
  imageUrl?: string
  title?: string
  url?: string
  summary?: string
  store?: string | { code?: string; name?: string }
}

export type PostDelivery = {
  recordKey: string
  createdAt: string
}

async function existingPost(agent: BskyAgent, did: string, delivery: PostDelivery): Promise<string | undefined> {
  try {
    const result = await agent.com.atproto.repo.getRecord({
      repo: did, collection: 'app.bsky.feed.post', rkey: delivery.recordKey,
    })
    if (result.data.value.createdAt !== delivery.createdAt) throw new Error('Post record key collision')
    return result.data.uri
  } catch (error) {
    if (error && typeof error === 'object' && 'error' in error && error.error === 'RecordNotFound') return undefined
    throw error
  }
}

async function createAgent(account: BlueskyAccountConfig) {
  const service = account.serviceUrl ?? 'https://bsky.social'
  const agent = new BskyAgent({
    service,
    fetch: new Proxy(fetch, {
      apply(target, receiver, [input, init]) {
        return target.call(receiver, input, { ...init, signal: AbortSignal.timeout(20_000) })
      },
    }),
  })

  await agent.login({
    identifier: account.identifier.trim(),
    password: account.password,
  })

  return agent
}

function buildEmbedDescription(text: string, summary?: string) {
  return summary?.trim() || text.slice(0, 240)
}

const MAX_EXTERNAL_EMBED_THUMB_SIZE = 1_000_000

async function fetchImageBlob(imageUrl: string): Promise<Blob> {
  const response = await fetch(imageUrl, { signal: AbortSignal.timeout(10_000) })
  if (!response.ok) {
    throw new Error(`Failed to fetch image from ${imageUrl}: ${response.status} ${response.statusText}`)
  }

  return await response.blob()
}

type OgCard = {
  title: string
  description: string
  imageUrl?: string
}

async function fetchOgCard(url: string): Promise<OgCard> {
  const og: { title?: string; description?: string; image?: string } = {}

  let response: Response
  try {
    response = await fetch(url, {
      headers: { 'User-Agent': 'Mozilla/5.0 (compatible; bot)' },
      signal: AbortSignal.timeout(10_000),
    })
  } catch {
    console.warn(`Failed to reach ${url} for OG card, skipping`)
    return { title: '', description: '' }
  }

  if (!response.ok) {
    return { title: '', description: '' }
  }

  await new HTMLRewriter()
    .on('meta', {
      element(el: { getAttribute(name: string): string | null }) {
        const property = el.getAttribute('property')
        const name = el.getAttribute('name')
        const content = el.getAttribute('content')
        if (!content) return
        if (property === 'og:title') og.title = content
        else if (property === 'og:description') og.description = content
        else if (property === 'og:image') og.image = content
        else if (name === 'description' && !og.description) og.description = content
      },
    })
    .transform(response)
    .arrayBuffer()

  let imageUrl = og.image
  if (imageUrl && !imageUrl.includes('://')) {
    const base = new URL(url)
    imageUrl = `${base.protocol}//${base.host}${imageUrl.startsWith('/') ? '' : '/'}${imageUrl}`
  }

  return {
    title: og.title ?? '',
    description: og.description ?? '',
    imageUrl,
  }
}

async function fetchResizedImageBlob(imageUrl: string, maxSize: number): Promise<Blob | null> {
  const attempts = [
    { w: 1200, q: 85 },
    { w: 900, q: 80 },
    { w: 700, q: 75 },
    { w: 500, q: 65 },
    { w: 350, q: 55 },
  ]

  for (const { w, q } of attempts) {
    const resizeUrl = `https://images.weserv.nl/?url=${encodeURIComponent(imageUrl)}&w=${w}&output=webp&q=${q}`
    let response: Response
    try {
      response = await fetch(resizeUrl, { signal: AbortSignal.timeout(10_000) })
    } catch {
      // weserv.nl is unreachable — bail out immediately rather than retrying
      console.warn('images.weserv.nl is unreachable, skipping resize')
      return null
    }
    if (!response.ok) continue
    const blob = await response.blob()
    if (blob.size <= maxSize) return blob
  }

  return null
}

async function uploadBlob(agent: BskyAgent, blob: Blob): Promise<BlobRef> {
  const uploadResponse = await agent.uploadBlob(blob, {
    headers: {
      'content-type': blob.type || 'application/octet-stream',
    },
  })

  return uploadResponse.data.blob
}

/**
 * Tries each image source in priority order, returning the first blob that fits
 * under the Bluesky thumb size limit. Returns null if nothing works.
 *
 * Priority: product image → resize product image → OG image → resize OG image
 */
async function resolveThumbBlob(imageUrl: string, pageUrl: string): Promise<Blob | null> {
  try {
    const productImage = await fetchImageBlob(imageUrl)
    console.log(`Product image: ${productImage.size} bytes`)
    if (productImage.size <= MAX_EXTERNAL_EMBED_THUMB_SIZE) return productImage

    console.log(`Product image too large, attempting resize via weserv.nl`)
    const resizedProduct = await fetchResizedImageBlob(imageUrl, MAX_EXTERNAL_EMBED_THUMB_SIZE)
    if (resizedProduct) return resizedProduct
  } catch {
    console.warn(`Failed to fetch product image: ${imageUrl}`)
  }

  const og = await fetchOgCard(pageUrl)
  console.log(`Falling back to OG image: ${og.imageUrl ?? 'none'}`)
  if (!og.imageUrl) return null

  try {
    const ogImage = await fetchImageBlob(og.imageUrl)
    console.log(`OG image: ${ogImage.size} bytes`)
    if (ogImage.size <= MAX_EXTERNAL_EMBED_THUMB_SIZE) return ogImage

    console.log(`OG image too large, attempting resize via weserv.nl`)
    return await fetchResizedImageBlob(og.imageUrl, MAX_EXTERNAL_EMBED_THUMB_SIZE)
  } catch {
    console.warn(`Failed to fetch OG image: ${og.imageUrl}`)
    return null
  }
}

type BlueskyEmbed =
  | (AppBskyEmbedExternal.Main & { $type: 'app.bsky.embed.external' })
  | (AppBskyEmbedImages.Main & { $type: 'app.bsky.embed.images' })

export async function postProduct(
  post: BlueskyPost,
  account: BlueskyAccountConfig,
  accountName: string,
  delivery: PostDelivery,
  discordWebhookUrl?: string,
) {
  const text = String(post.text ?? '').trim()
  if (!text) {
    throw new Error('Bluesky post text is missing or empty')
  }

  const agent = await createAgent(account)
  const did = agent.session?.did
  if (!did) {
    throw new Error('Unable to resolve authenticated DID')
  }

  // Recover a post that succeeded remotely before a timeout or Worker restart.
  const existing = await existingPost(agent, did, delivery)
  if (existing) return existing

  let embed: BlueskyEmbed | undefined
  const storeNameForEmbed = getStoreDisplayName(post.store)

  if (post.url) {
    const description = buildEmbedDescription(text, post.summary)
    const embedTitle = `${post.title ?? 'Free game deal'}${storeNameForEmbed ? ` on ${storeNameForEmbed}` : ''}`

    if (post.imageUrl) {
      const thumbBlob = await resolveThumbBlob(post.imageUrl, post.url)
      if (thumbBlob) {
        const thumb = await uploadBlob(agent, thumbBlob)
        embed = {
          $type: 'app.bsky.embed.external',
          external: { uri: post.url, title: embedTitle, description, thumb },
        }
      } else {
        console.warn(`No thumbnail resolved for "${post.title ?? 'unknown'}", posting without embed`)
      }
    } else {
      // No product image — external embed without thumb
      embed = {
        $type: 'app.bsky.embed.external',
        external: { uri: post.url, title: embedTitle, description },
      }
    }
  } else if (post.imageUrl) {
    const blob = await fetchImageBlob(post.imageUrl)
    const imageBlob = await uploadBlob(agent, blob)
    embed = {
      $type: 'app.bsky.embed.images',
      images: [
        {
          $type: 'app.bsky.embed.images#image',
          image: imageBlob,
          alt: post.title ?? 'Free game image',
        },
      ],
    }
  }

  const facets = post.facets

  try {
    const response = await agent.com.atproto.repo.createRecord({
      repo: did,
      collection: 'app.bsky.feed.post',
      rkey: delivery.recordKey,
      record: {
        $type: 'app.bsky.feed.post',
        text,
        facets,
        embed,
        langs: ['en-US'],
        createdAt: delivery.createdAt,
      },
    })
    console.log(`Successfully posted to ${accountName}: "${post.title ?? 'unknown'}"`)
    return response.data.uri
  } catch (error) {
    const recovered = await existingPost(agent, did, delivery)
    if (recovered) return recovered
    const details = [`Account: ${accountName}`, `Product: ${post.title ?? 'unknown'}`].join('\n')
    console.error(`Post to ${accountName} failed`)
    await notifyDiscordWebhook(discordWebhookUrl, 'Bluesky post failed', details)
    throw error
  }
}
