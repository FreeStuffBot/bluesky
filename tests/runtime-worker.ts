// Test-only RPC methods inspect the real classes inside workerd; never exported by production.
import app from '../src/server'
import { SatelliteConfig } from '../src/satellite-config'
import { PostJob } from '../src/post-job'
import type { PostingProduct } from '../src/product'
import type { PostJobState } from '../src/post-job'

export class TestConfig extends SatelliteConfig {
  async inspect() { return this.ctx.storage.get('config') }
  async expire() {
    const state = await this.ctx.storage.get<Record<string, unknown>>('config')
    if (state) await this.ctx.storage.put('config', { ...state, checkedAt: 0 })
  }
}

export class TestJob extends PostJob {
  async enqueue(product: PostingProduct, identity: string) {
    if ('FAIL_ENQUEUE' in this.env && this.env.FAIL_ENQUEUE) throw new Error('Injected storage failure')
    await super.enqueue(product, identity)
    // Tests trigger the same alarm handler explicitly instead of waiting for wall time.
    if (await this.ctx.storage.getAlarm()) await this.ctx.storage.setAlarm(Date.now() + 86_400_000)
  }
  async inspect() { return this.ctx.storage.get<PostJobState>('job') }
  async runAlarm() { await this.alarm() }
  async nextAlarm() { return this.ctx.storage.getAlarm() }
}

export default app
