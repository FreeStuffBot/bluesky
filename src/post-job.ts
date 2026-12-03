import { DurableObject } from 'cloudflare:workers'
import type { PostingProduct as Product } from './product'
import { getFilterReason } from './filters'
import { accountIdentity, newRecordKey } from './jobs'
import { sendProductPost } from './product-post'
import type { Env } from './env'

export type PostJobState = {
  status: 'pending' | 'completed' | 'cancelled'
  product?: Product
  identity: string
  recordKey: string
  createdAt: string
  attempts: number
  uri?: string
}

export class PostJob extends DurableObject<Env> {
  async enqueue(product: Product, identity: string): Promise<void> {
    await this.ctx.storage.transaction(async storage => {
      const existing = await storage.get<PostJobState>('job')
      if (existing?.status === 'completed' || existing?.status === 'pending') return
      const job: PostJobState = {
        status: 'pending', product, identity,
        recordKey: existing?.recordKey ?? newRecordKey(),
        createdAt: existing?.createdAt ?? new Date().toISOString(),
        attempts: 0,
      }
      await storage.put('job', job)
      await storage.setAlarm(Date.now() + 1000)
    })
  }

  async alarm(): Promise<void> {
    const job = await this.ctx.storage.get<PostJobState>('job')
    if (!job || job.status !== 'pending' || !job.product) return
    // Arm recovery before external I/O so a crash cannot strand this job.
    job.attempts++
    await this.ctx.storage.transaction(async storage => {
      await storage.put('job', job)
      await storage.setAlarm(Date.now() + Math.min(3_600_000, 60_000 * 2 ** Math.min(job.attempts - 1, 6)))
    })
    try {
      const config = await this.env.SATELLITE_CONFIG.getByName('config').getConfig()
      const product = job.product
      const entry = Object.entries(config.accounts).find(([, account]) =>
        accountIdentity(account) === job.identity && getFilterReason(product, account) === undefined)
      if (!entry) {
        await this.finish(job, 'cancelled')
        return
      }
      const [name, account] = entry
      const uri = await sendProductPost(job.product, name, { [name]: account }, {
        DISCORD_WEBHOOK_URL: config.discordWebhookUrl,
      }, { recordKey: job.recordKey, createdAt: job.createdAt }, config.storeMentions,
      handle => this.env.SATELLITE_CONFIG.getByName('config').resolveMention(handle, account.serviceUrl))
      await this.finish({ ...job, uri }, 'completed')
    } catch {
      console.error('Bluesky job failed; retry scheduled', { attempt: job.attempts })
    }
  }

  private async finish(job: PostJobState, status: 'completed' | 'cancelled'): Promise<void> {
    await this.ctx.storage.transaction(async storage => {
      // Keep a small marker permanently for account/product deduplication.
      await storage.put('job', { ...job, product: undefined, status })
      await storage.deleteAlarm()
    })
  }
}
