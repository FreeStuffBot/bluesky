import { DurableObject } from 'cloudflare:workers'
import { RestApiClient, type FsbEventConfigUpdated } from 'freestuff'
import { environmentConfig, freestuffUrl, parseSatelliteConfig, resolveSatelliteConfig, type RuntimeConfig, type SatelliteSettings } from './config'
import type { Env } from './env'
import { BskyAgent } from '@atproto/api'
import { createHash } from 'node:crypto'
import { normalizeHandle } from './mentions'

const REFRESH_INTERVAL = 5 * 60_000

type StoredConfig = {
  config?: SatelliteSettings
  checkedAt: number
  updatedAt: number
  revision: number
}

export class SatelliteConfig extends DurableObject<Env> {
  private refreshing?: Promise<boolean>

  async resolveMention(value: string, serviceUrl = 'https://bsky.social'): Promise<string | null> {
    const handle = normalizeHandle(value)
    if (!handle) return null
    const key = `mention:${createHash('sha256').update(JSON.stringify([serviceUrl, handle])).digest('hex')}`
    const cached = await this.ctx.storage.get<{ did: string | null; expiresAt: number }>(key)
    if (cached && cached.expiresAt > Date.now()) return cached.did
    let did: string | null = null
    try {
      const agent = new BskyAgent({ service: serviceUrl })
      const result = await agent.com.atproto.identity.resolveHandle({ handle }, { signal: AbortSignal.timeout(3000) })
      if (result.data.did.startsWith('did:')) did = result.data.did
    } catch {
      // Short negative cache; failed lookups must not break posting.
    }
    await this.ctx.storage.put(key, { did, expiresAt: Date.now() + (did ? 24 * 60 * 60_000 : 5 * 60_000) })
    return did
  }

  private async read(): Promise<StoredConfig> {
    return await this.ctx.storage.get<StoredConfig>('config')
      ?? { checkedAt: 0, updatedAt: 0, revision: 0 }
  }

  private async refresh(): Promise<boolean> {
    if (this.refreshing) return this.refreshing
    this.refreshing = this.fetchConfig().finally(() => { this.refreshing = undefined })
    return this.refreshing
  }

  private async fetchConfig(): Promise<boolean> {
    const before = await this.read()
    if (!this.env.FREESTUFF_API_KEY) return false
    const started = Date.now()
    try {
      const client = new RestApiClient(this.env.FREESTUFF_API_KEY, {
        baseUrl: freestuffUrl(this.env, ''),
        // Leave time to persist jobs within FreeStuff's 10-second delivery timeout.
        timeout: 3000,
      })
      const config = parseSatelliteConfig(await client.getConfig())
      if (!config || !resolveSatelliteConfig(config, this.env)) throw new Error('Invalid satellite config')
      await this.ctx.storage.transaction(async storage => {
        const current = await storage.get<StoredConfig>('config') ?? before
        // A concurrent push must not be overwritten by an older HTTP response.
        if (current.revision !== before.revision) return
        await storage.put('config', {
          config, checkedAt: started, updatedAt: started, revision: current.revision + 1,
        } satisfies StoredConfig)
      })
      return true
    } catch {
      await this.ctx.storage.transaction(async storage => {
        const current = await storage.get<StoredConfig>('config') ?? before
        await storage.put('config', { ...current, checkedAt: started })
      })
      console.warn('Satellite config refresh failed; retaining previous configuration')
      return false
    }
  }

  async getConfig(): Promise<RuntimeConfig> {
    let stored = await this.read()
    if (Date.now() - stored.checkedAt >= REFRESH_INTERVAL) {
      await this.refresh()
      stored = await this.read()
    }
    // Persist the supplied settings, not environment credentials. Resolve them on
    // each read so secret rotation takes effect without another dashboard edit.
    const config = stored.config ? resolveSatelliteConfig(stored.config, this.env) : environmentConfig(this.env)
    if (!config) throw new Error('No valid account configuration available')
    return { ...config, discordWebhookUrl: config.discordWebhookUrl ?? this.env.DISCORD_WEBHOOK_URL }
  }

  async update(payload: FsbEventConfigUpdated['data'], timestamp: FsbEventConfigUpdated['timestamp']): Promise<void> {
    const config = parseSatelliteConfig(payload)
    const updatedAt = timestamp.getTime()
    if (!config || !resolveSatelliteConfig(config, this.env) || !Number.isFinite(updatedAt)) throw new Error('Invalid satellite configuration')
    await this.ctx.storage.transaction(async storage => {
      const current = await storage.get<StoredConfig>('config')
      if (current && current.updatedAt >= updatedAt) return
      await storage.put('config', {
        config, updatedAt, checkedAt: 0, revision: (current?.revision ?? 0) + 1,
      } satisfies StoredConfig)
    })
  }
}
