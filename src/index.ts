import { on } from 'freestuff'
import { sendToAll } from './product-post'
import type { Env } from './server'

type HonoEvent = {
  $hono: {
    env: Env
    executionCtx: {
      waitUntil: (promise: Promise<unknown>) => void
    }
  }
}

on('fsb:event:ping', (event) => {
  console.log('Received ping event:', event)
})

on('fsb:event:announcement_created', (event) => {
  console.log('/event announcement_created:', JSON.stringify(event.data))
  const hono = (event as typeof event & HonoEvent).$hono
  hono.executionCtx.waitUntil(sendToAll(event.data.resolvedProducts, hono.env))
})

export { default } from './server'
