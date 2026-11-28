import { createHash } from 'node:crypto'
import type { PostingProduct as Product } from './product'
import { getAccountsForProduct, type BlueskyAccountConfig } from './accounts'
import type { RuntimeConfig } from './config'
import type { Env } from './env'

export function accountIdentity(account: BlueskyAccountConfig): string {
  const service = new URL(account.serviceUrl || 'https://bsky.social').toString().replace(/\/$/, '')
  return JSON.stringify([service, account.identifier.trim().toLowerCase()])
}

export function jobId(productId: number, account: BlueskyAccountConfig): string {
  return createHash('sha256').update(JSON.stringify([accountIdentity(account), productId])).digest('hex')
}

// Generate a TID once and persist it with the job for reuse on every attempt.
export function newRecordKey(): string {
  const alphabet = '234567abcdefghijklmnopqrstuvwxyz'
  const random = crypto.getRandomValues(new Uint16Array(2))
  let value = ((BigInt(Date.now()) * 1000n + BigInt(random[0] % 1000)) << 10n) | BigInt(random[1] & 1023)
  let key = ''
  for (let i = 0; i < 13; i++) {
    key = alphabet[Number(value & 31n)] + key
    value >>= 5n
  }
  return key
}

export async function enqueueProducts(products: Product[], config: RuntimeConfig, env: Env): Promise<number> {
  let count = 0
  for (const product of products) {
    for (const name of getAccountsForProduct(product, config.accounts)) {
      const account = config.accounts[name]
      const stub = env.POST_JOBS.getByName(jobId(product.id, account))
      // Partial fan-out can safely be retried: one durable job per account/product.
      await stub.enqueue(product, accountIdentity(account))
      count++
    }
  }
  return count
}
