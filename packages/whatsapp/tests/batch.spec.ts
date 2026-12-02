import type { Context } from '@deepseek-ai/cordis'
import { afterEach, describe, expect, it, vi } from 'vitest'
import {
  captureSessions,
  changeOf,
  deliverSigned,
  deliveryOf,
  entryOf,
  OTHER_PHONE_NUMBER_ID,
  startWebhook,
  statusOf,
  textMessage,
  valueOf,
} from './mount.ts'

const contexts: Context[] = []

afterEach(async () => {
  for (const ctx of contexts.splice(0)) await ctx.fiber.dispose()
})

/** Start a webhook route and capture the sessions it publishes. */
async function started() {
  const mounted = await startWebhook()
  contexts.push(mounted.ctx)
  const sessions = captureSessions(mounted.bot)
  return { ...mounted, sessions }
}

describe('one delivery carrying several items', () => {
  it('handles every entry of the delivery', async () => {
    const { handler, sessions } = await started()
    const first = entryOf([
      changeOf(valueOf([textMessage('one', { id: 'wamid.1' })])),
    ])
    const second = entryOf(
      [changeOf(valueOf([textMessage('two', { id: 'wamid.2' })]))],
      { id: 'waba-2' },
    )
    const state = await deliverSigned(
      handler,
      JSON.stringify(deliveryOf([first, second])),
    )
    expect(state.status).toBe(200)
    expect(sessions.map((session) => session.event.id)).toEqual([
      'wamid.1',
      'wamid.2',
    ])
  })

  it('handles every change of one entry', async () => {
    const { handler, sessions } = await started()
    const entry = entryOf([
      changeOf(valueOf([textMessage('one', { id: 'wamid.1' })])),
      changeOf(valueOf([textMessage('two', { id: 'wamid.2' })])),
    ])
    const state = await deliverSigned(
      handler,
      JSON.stringify(deliveryOf([entry])),
    )
    expect(state.status).toBe(200)
    expect(sessions.map((session) => session.event.id)).toEqual([
      'wamid.1',
      'wamid.2',
    ])
  })

  it('handles every message of one change', async () => {
    const { handler, sessions } = await started()
    const messages = [
      textMessage('one', { id: 'wamid.1' }),
      textMessage('two', { id: 'wamid.2' }),
      textMessage('three', { id: 'wamid.3' }),
    ]
    const entry = entryOf([changeOf(valueOf(messages))])
    const state = await deliverSigned(
      handler,
      JSON.stringify(deliveryOf([entry])),
    )
    expect(state.status).toBe(200)
    expect(sessions).toHaveLength(3)
  })
})

describe('items of a delivery this row does not own', () => {
  it('skips a change addressed to another phone number', async () => {
    const { handler, sessions } = await started()
    const change = changeOf(
      valueOf([textMessage('hello')], {
        metadata: {
          display_phone_number: '+1 555 0199',
          phone_number_id: OTHER_PHONE_NUMBER_ID,
        },
      }),
    )
    const state = await deliverSigned(
      handler,
      JSON.stringify(deliveryOf([entryOf([change])])),
    )
    expect(state.status).toBe(200)
    expect(sessions).toHaveLength(0)
  })

  it('never stores a delivery receipt', async () => {
    const { handler, sessions } = await started()
    const change = changeOf(
      valueOf(undefined, {
        statuses: [statusOf('delivered'), statusOf('read')],
      }),
    )
    const state = await deliverSigned(
      handler,
      JSON.stringify(deliveryOf([entryOf([change])])),
    )
    expect(state.status).toBe(200)
    expect(sessions).toHaveLength(0)
  })

  it('drops a change of another field family', async () => {
    const { handler, sessions, ctx } = await started()
    const debug = vi.spyOn(ctx.logger, 'debug')
    const change = changeOf(
      valueOf(undefined),
      'message_template_status_update',
    )
    const state = await deliverSigned(
      handler,
      JSON.stringify(deliveryOf([entryOf([change])])),
    )
    expect(state.status).toBe(200)
    expect(sessions).toHaveLength(0)
    expect(debug).toHaveBeenCalledWith(
      'whatsapp: ignoring a %s change',
      'message_template_status_update',
    )
  })

  it('drops a delivery of another Meta product', async () => {
    const { handler, sessions } = await started()
    const entry = entryOf([changeOf(valueOf([textMessage('hi')]))])
    const state = await deliverSigned(
      handler,
      JSON.stringify(deliveryOf([entry], 'page')),
    )
    expect(state.status).toBe(200)
    expect(sessions).toHaveLength(0)
  })
})
