import { AppBskyRichtextFacet, RichText } from '@atproto/api'
import type { PostingProduct } from './product'
import type { ResolvedMentions } from './mentions'
import { buildHashtags, getStoreDisplayName, utf8ByteIndex } from './bluesky-utils'

type Span = { start: number; end: number; did: string }
const segmenter = new Intl.Segmenter('en', { granularity: 'grapheme' })
const graphemes = (text: string) => [...segmenter.segment(text)].map(part => part.segment)
const fits = (text: string) => graphemes(text).length <= 300 && new TextEncoder().encode(text).length <= 3000

export function createPostContent(product: PostingProduct, productUrl?: string, mentions: ResolvedMentions = {}) {
  const url = productUrl || product.urls[0]?.url || `https://google.com/search?q=${encodeURIComponent(product.title)}`
  let title = product.title
  let storeName = getStoreDisplayName(product.store)
  let game = mentions.game
  let store = mentions.store
  let notice = product.notice?.trim() || ''
  let compactLink = false
  const hashtags = buildHashtags(product)
  let status = 'FREE'
  if (product.type === 'timed') status = 'Free Weekend'
  else if (product.type === 'other') status = 'FREE DLC / Addon'
  else if (product.type === 'mobile') status = 'FREE Mobile Game'
  else if (product.type === 'assets') status = 'FREE Game Dev Assets'
  const until = product.until ? new Date(product.until) : undefined
  const untilText = until
    ? ` until ${new Intl.DateTimeFormat('en-US', { dateStyle: 'long', timeZone: 'UTC' }).format(until)} ${new Intl.DateTimeFormat('en-GB', {
      hour: '2-digit', minute: '2-digit', hour12: false, timeZone: 'UTC',
    }).format(until)} UTC` : ''

  const render = () => {
    const first = `🆓 ${title}${game ? ` @${game.handle}` : ''}`
    const storeLabel = store ? `@${store.handle}` : storeName
    const second = `${status}${storeLabel ? ` on ${storeLabel}` : ''}${untilText}`
    const linkLabel = compactLink ? 'View offer' : url
    const third = `🔗 ${linkLabel}`
    const lines = [first, second, third]
    if (notice) lines.push(`ℹ️ ${notice}`)
    if (hashtags.length) lines.push('', hashtags.join(' '))
    const text = lines.join('\n')
    const spans: Span[] = []
    if (game) spans.push({ start: first.length - game.handle.length - 1, end: first.length, did: game.did })
    if (store) {
      const start = first.length + 1 + status.length + ' on '.length
      spans.push({ start, end: start + store.handle.length + 1, did: store.did })
    }
    const linkStart = first.length + 1 + second.length + 1 + '🔗 '.length
    return { text, spans, linkStart, linkLabel }
  }

  while (hashtags.length && !fits(render().text)) hashtags.pop()
  // Optional mentions are removed before any title truncation.
  if (!fits(render().text)) store = undefined
  if (!fits(render().text)) game = undefined
  if (!fits(render().text)) notice = ''
  if (!fits(render().text)) compactLink = true
  // Avoid pathological upstream store labels consuming the entire post.
  if (!fits(render().text) && graphemes(storeName).length > 60) storeName = `${graphemes(storeName).slice(0, 59).join('')}…`
  const titleParts = graphemes(title)
  while (titleParts.length && !fits(render().text)) {
    titleParts.pop()
    title = `${titleParts.join('')}…`
  }

  const result = render()
  const explicit: AppBskyRichtextFacet.Main[] = result.spans.map(span => ({
    $type: 'app.bsky.richtext.facet',
    index: { byteStart: utf8ByteIndex(result.text, span.start), byteEnd: utf8ByteIndex(result.text, span.end) },
    features: [{ $type: 'app.bsky.richtext.facet#mention', did: span.did }],
  }))
  if (compactLink) {
    explicit.push({
      $type: 'app.bsky.richtext.facet',
      index: {
        byteStart: utf8ByteIndex(result.text, result.linkStart),
        byteEnd: utf8ByteIndex(result.text, result.linkStart + result.linkLabel.length),
      },
      features: [{ $type: 'app.bsky.richtext.facet#link', uri: url }],
    })
  }
  const richText = new RichText({ text: result.text })
  richText.detectFacetsWithoutResolution()
  // Only deliberately inserted, resolved mentions can notify accounts. Product
  // titles/descriptions containing arbitrary @handles remain ordinary text.
  const detected = (richText.facets ?? []).flatMap(facet => {
    const features = facet.features.filter(feature => !AppBskyRichtextFacet.isMention(feature))
    const overlaps = explicit.some(other => other.index.byteStart < facet.index.byteEnd && other.index.byteEnd > facet.index.byteStart)
    return features.length && !overlaps ? [{ ...facet, features }] : []
  })
  const facets = [...detected, ...explicit].sort((a, b) => a.index.byteStart - b.index.byteStart)
  return { text: result.text, facets: facets.length ? facets : undefined }
}

export function createPostText(product: PostingProduct, productUrl?: string, mentions?: ResolvedMentions): string {
  return createPostContent(product, productUrl, mentions).text
}
