const WEBHOOK_USERNAME = 'FreeStuff · Bluesky'
const WEBHOOK_AVATAR = 'https://web-cdn.bsky.app/static/favicon-32x32.png'

export async function notifyDiscordWebhook(webhook: string | undefined, message: string, details?: string) {
  const webhookUrl = webhook?.trim()
  if (!webhookUrl) return

  const payload = {
    username: WEBHOOK_USERNAME,
    avatar_url: WEBHOOK_AVATAR,
    content: `${message}${details ? `\n${details}` : ''}`,
  }

  try {
    await fetch(webhookUrl, {
      method: 'POST',
      headers: {
        'content-type': 'application/json',
      },
      body: JSON.stringify(payload),
      signal: AbortSignal.timeout(10_000),
    })
  } catch (err) {
    console.error('Failed to send Discord webhook notification:', err)
  }
}
