import type { Context } from '@deepseek-ai/cordis'
import type { MessageHandle, Target } from '@deepseek-ai/cordis-plugin-im-core'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import {
  answering,
  bodyOf,
  callsTo,
  hookApi,
  jsonAnswer,
  mountWecom,
  USER_ID,
} from './mount.ts'
import type { ApiCall } from './mount.ts'

const contexts: Context[] = []

afterEach(async () => {
  for (const ctx of contexts.splice(0)) await ctx.fiber.dispose()
})

const GET_TOKEN = '/cgi-bin/gettoken'
const RECALL = '/cgi-bin/message/recall'

/** The fixed instant the deletion window is measured from. */
const NOW = new Date('2026-01-01T00:00:00Z')

beforeEach(() => {
  // `Bot.delete` measures the window with `Date.now`; a fixed clock makes a 24-hour boundary exact, not a race.
  vi.useFakeTimers()
  vi.setSystemTime(NOW)
})

afterEach(() => {
  vi.useRealTimers()
})

/** A handle of one published message, `age` milliseconds old. */
function handleOf(age: number): MessageHandle {
  const createdAt = Date.now() - age
  const target: Target = { chat: { id: USER_ID, type: 'direct' } }
  return {
    bot: 'wecom:218',
    target,
    mode: 'markdown',
    parts: [{ id: 'msg-1', kind: 'message', time: createdAt }],
    createdAt,
    edits: 0,
    content: { type: 'message', attrs: {}, children: [] },
  }
}

/** One mounted adapter whose recall answers with `recall`. */
async function mount(
  recall: (call: ApiCall) => Response | Promise<Response> = () =>
    jsonAnswer({ errcode: 0, errmsg: 'ok' }),
) {
  const mounted = await mountWecom()
  contexts.push(mounted.ctx)
  const calls = hookApi(
    mounted.ctx,
    answering({
      [GET_TOKEN]: () =>
        jsonAnswer({ errcode: 0, access_token: 'token-1', expires_in: 7_200 }),
      [RECALL]: recall,
    }),
  )
  return { ...mounted, calls }
}

describe('recalling one message', () => {
  it('posts the platform msgid', async () => {
    const { bot, calls } = await mount()
    await bot.delete(handleOf(60_000))
    expect(callsTo(calls, RECALL)).toHaveLength(1)
    expect(bodyOf(callsTo(calls, RECALL)[0]!)).toEqual({ msgid: 'msg-1' })
  })

  it('does not call the platform once the 24-hour window has closed', async () => {
    const { bot, ctx, calls } = await mount()
    const warn = vi.spyOn(ctx.logger, 'warn')
    await bot.delete(handleOf(25 * 60 * 60 * 1_000))
    expect(callsTo(calls, RECALL)).toEqual([])
    expect(warn).toHaveBeenCalled()
  })

  it('logs a refused recall instead of throwing', async () => {
    const { bot, ctx } = await mount(() =>
      jsonAnswer({ errcode: 40007, errmsg: 'invalid media_id' }),
    )
    const warn = vi.spyOn(ctx.logger, 'warn')
    await expect(bot.delete(handleOf(60_000))).resolves.toBeUndefined()
    expect(warn).toHaveBeenCalled()
  })
})
