import { describe, expect, test } from 'bun:test'
import { AppBskyRichtextFacet } from '@atproto/api'
import { createPostContent } from './post-text'
import { normalizeHandle, resolveProductMentions } from './mentions'
import type { PostingProduct } from './product'
import { parseSatelliteConfig } from './config'

const product: PostingProduct = {
  id: 1, title: 'Café 🧑‍🚀', type: 'keep', store: 'epic', urls: [{ url: 'https://store.test/game' }],
  meta: [{ key: 'social.bluesky', value: 'officialgame.bsky.social' }],
}
const account = { identifier: 'games.test', password: 'secret', mentions: { games: true, stores: true } }
const didGame = 'did:plc:bbbbbbbbbbbbbbbbbbbbbbbb'
const didStore = 'did:plc:cccccccccccccccccccccccc'
const mentions = {
  game: { handle: 'officialgame.bsky.social', did: didGame },
  store: { handle: 'officialstore.bsky.social', did: didStore },
}

describe('post mentions and formatting', () => {
  test('places game and store mentions in their intended lines with UTF-8 facets', () => {
    const post = createPostContent(product, undefined, mentions)
    expect(post.text.split('\n')[0]).toBe('🆓 Café 🧑‍🚀 @officialgame.bsky.social')
    expect(post.text.split('\n')[1]).toBe('FREE on @officialstore.bsky.social')
    const bytes = new TextEncoder().encode(post.text)
    const facets = post.facets?.filter(f => f.features.some(AppBskyRichtextFacet.isMention)) ?? []
    expect(facets.map(f => new TextDecoder().decode(bytes.slice(f.index.byteStart, f.index.byteEnd))))
      .toEqual(['@officialgame.bsky.social', '@officialstore.bsky.social'])
    expect(facets.flatMap(f => f.features).filter(AppBskyRichtextFacet.isMention).map(f => f.did)).toEqual([didGame, didStore])
    expect(post.facets?.some(f => f.features.some(AppBskyRichtextFacet.isLink))).toBe(true)
    expect(post.facets?.some(f => f.features.some(AppBskyRichtextFacet.isTag))).toBe(true)
  })

  test('never mentions handles found incidentally in product titles or notices', () => {
    const post = createPostContent({ ...product, title: '@unrelated.bsky.social says hello', notice: '@another.bsky.social' })
    expect(post.facets?.some(f => f.features.some(AppBskyRichtextFacet.isMention)) ?? false).toBe(false)
    expect(post.text).toContain('FREE on Epic Games Store')
  })

  test('drops optional mentions before truncating the title', () => {
    const title = 'A'.repeat(240)
    const post = createPostContent({ ...product, title }, undefined, mentions)
    expect(post.text.split('\n')[0]).toBe(`🆓 ${title}`)
    expect(post.text).not.toContain('@official')
    expect([...new Intl.Segmenter().segment(post.text)].length).toBeLessThanOrEqual(300)
  })

  test('keeps huge URLs clickable and never splits graphemes or exceeds byte limits', () => {
    const url = `https://store.test/${'a'.repeat(1000)}`
    const post = createPostContent({ ...product, title: '👨‍👩‍👧‍👦'.repeat(400), notice: 'N'.repeat(500) }, url, mentions)
    const bytes = new TextEncoder().encode(post.text)
    expect([...new Intl.Segmenter().segment(post.text)].length).toBeLessThanOrEqual(300)
    expect(bytes.length).toBeLessThanOrEqual(3000)
    expect(post.text).not.toContain('\uFFFD')
    expect(post.facets?.some(f => f.features.some(feature => AppBskyRichtextFacet.isLink(feature) && feature.uri === url))).toBe(true)
    for (const facet of post.facets ?? []) expect(facet.index.byteEnd).toBeLessThanOrEqual(bytes.length)
  })

  test('resolves only opted-in metadata/config handles and tolerates lookup failures', async () => {
    const requested: string[] = []
    const resolved = await resolveProductMentions(product, account, { epic: 'officialstore.bsky.social' }, async handle => {
      requested.push(handle)
      if (handle === 'officialgame.bsky.social') return didGame
      throw new Error('Temporary resolver failure')
    })
    expect(requested.sort()).toEqual(['officialgame.bsky.social', 'officialstore.bsky.social'])
    const post = createPostContent(product, undefined, resolved)
    expect(post.text).toContain('Café 🧑‍🚀 @officialgame.bsky.social')
    expect(post.text).toContain('FREE on Epic Games Store')
    requested.length = 0
    await resolveProductMentions(product, { ...account, mentions: undefined }, { epic: 'officialstore.bsky.social' }, async handle => {
      requested.push(handle)
      return didGame
    })
    expect(requested).toEqual([])
    const invalid = await resolveProductMentions({ ...product, meta: [{ key: 'social.bluesky', value: '@invalid.bsky.social' }] },
      { ...account, mentions: { games: true } }, undefined, async () => { throw new Error('Must not resolve invalid metadata') })
    expect(invalid.game).toBeUndefined()
  })

  test('validates handles without @ and normalizes configured store handles', () => {
    expect(normalizeHandle('@game.bsky.social')).toBeUndefined()
    expect(normalizeHandle('not a handle')).toBeUndefined()
    expect(normalizeHandle('https://bsky.app/profile/game.bsky.social')).toBeUndefined()
    expect(normalizeHandle('GAME.BSKY.SOCIAL')).toBe('game.bsky.social')
    expect(parseSatelliteConfig({ custom: { accounts: {}, storeMentions: { EPIC: 'STORE.BSKY.SOCIAL' } } })?.storeMentions)
      .toEqual({ epic: 'store.bsky.social' })
    expect(parseSatelliteConfig({ custom: { accounts: {}, storeMentions: { epic: '@store.bsky.social' } } })).toBeUndefined()
  })
})
