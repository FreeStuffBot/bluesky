export type Env = Pick<CloudflareBindings, 'SATELLITE_CONFIG' | 'POST_JOBS'> & {
  BSKY_ACCOUNTS?: string
  FREESTUFF_PUBLIC_KEY: string
  FREESTUFF_API_KEY?: string
  FREESTUFF_API_URL?: string
  DISCORD_WEBHOOK_URL?: string
}
