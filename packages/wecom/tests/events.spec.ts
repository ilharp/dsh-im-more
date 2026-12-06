import type { Context } from '@deepseek-ai/cordis'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { decodeMessage } from '../src/adapter.ts'
import { messageFields, mountWecom } from './mount.ts'

const contexts: Context[] = []

afterEach(async () => {
  for (const ctx of contexts.splice(0)) await ctx.fiber.dispose()
})

/** Decode one event of a fixture. */
async function decodeEvent(overrides: Record<string, string>) {
  const { ctx, bot } = await mountWecom()
  contexts.push(ctx)
  const debug = vi.spyOn(ctx.logger, 'debug')
  const session = decodeMessage(
    bot,
    messageFields({ MsgType: 'event', ...overrides }),
  )
  return { session, debug }
}

describe('events without a contract consumer', () => {
  it('drops a subscribe event', async () => {
    const { session, debug } = await decodeEvent({ Event: 'subscribe' })
    expect(session).toBeUndefined()
    expect(debug).toHaveBeenCalled()
  })

  it('drops an unsubscribe event', async () => {
    expect(
      (await decodeEvent({ Event: 'unsubscribe' })).session,
    ).toBeUndefined()
  })

  it('drops an enter_agent event', async () => {
    expect(
      (await decodeEvent({ Event: 'enter_agent' })).session,
    ).toBeUndefined()
  })

  it('drops a menu click event', async () => {
    expect(
      (await decodeEvent({ Event: 'click', EventKey: 'menu-1' })).session,
    ).toBeUndefined()
  })

  it('drops a menu view event', async () => {
    expect(
      (await decodeEvent({ Event: 'view', EventKey: 'https://example.com' }))
        .session,
    ).toBeUndefined()
  })

  it('drops a scancode event', async () => {
    expect(
      (await decodeEvent({ Event: 'scancode_push', EventKey: 'scan-1' }))
        .session,
    ).toBeUndefined()
  })

  it('drops a template card menu event', async () => {
    expect(
      (await decodeEvent({ Event: 'template_card_menu_event' })).session,
    ).toBeUndefined()
  })

  it('drops a task card click event', async () => {
    expect(
      (await decodeEvent({ Event: 'taskcard_click' })).session,
    ).toBeUndefined()
  })

  it('drops an event message without an Event field', async () => {
    expect((await decodeEvent({})).session).toBeUndefined()
  })
})
