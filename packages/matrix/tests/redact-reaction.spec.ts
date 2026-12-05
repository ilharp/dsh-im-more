import type { Context } from '@deepseek-ai/cordis'
import { h } from '@deepseek-ai/cordis-plugin-im-core'
import type { MessageHandle } from '@deepseek-ai/cordis-plugin-im-core'
import { afterEach, describe, expect, it, vi } from 'vitest'
import {
  bodyOf,
  GROUP_TARGET,
  hookApi,
  jsonAnswer,
  mountMatrix,
} from './mount.ts'
import type { ApiCall } from './mount.ts'

const contexts: Context[] = []

afterEach(async () => {
  for (const ctx of contexts.splice(0)) await ctx.fiber.dispose()
})

/** A one-part handle naming the group chat. */
function handle(): MessageHandle {
  return {
    bot: 'matrix:@dshbot:matrix.test',
    target: GROUP_TARGET,
    mode: 'html',
    parts: [{ id: '$m', kind: 'message', time: 0 }],
    createdAt: Date.now(),
    edits: 0,
    content: h('message'),
  }
}

describe('redaction and reactions', () => {
  it('redacts the part with a fresh transaction id', async () => {
    const { ctx, bot } = await mountMatrix()
    contexts.push(ctx)
    bot.txnBase = 7
    bot.txnCounter = 0
    let call: ApiCall | undefined
    hookApi(ctx, (request) => {
      call = request
      return jsonAnswer({ event_id: '$redaction' })
    })
    await bot.deletePart(handle().parts[0]!, handle())
    expect(call!.path).toBe(
      `/_matrix/client/v3/rooms/${GROUP_TARGET.chat.id}/redact/$m/7`,
    )
    expect(bodyOf(call!)).toEqual({})
  })

  it('sends an m.annotation reaction', async () => {
    const { ctx, bot } = await mountMatrix()
    contexts.push(ctx)
    let call: ApiCall | undefined
    hookApi(ctx, (request) => {
      call = request
      return jsonAnswer({ event_id: '$reaction' })
    })
    await bot.createReaction({ id: '$m', chat: GROUP_TARGET.chat }, '👍')
    expect(call!.path).toContain('/send/m.reaction/')
    expect(bodyOf(call!)).toEqual({
      'm.relates_to': { rel_type: 'm.annotation', event_id: '$m', key: '👍' },
    })
  })

  it('passes a shortcode key through unchanged', async () => {
    const { ctx, bot } = await mountMatrix()
    contexts.push(ctx)
    let call: ApiCall | undefined
    hookApi(ctx, (request) => {
      call = request
      return jsonAnswer({ event_id: '$reaction' })
    })
    await bot.createReaction({ id: '$m', chat: GROUP_TARGET.chat }, ':smile:')
    expect(bodyOf(call!)['m.relates_to']).toMatchObject({ key: ':smile:' })
  })

  it('logs a refused deletion instead of failing the caller', async () => {
    const { ctx, bot } = await mountMatrix()
    contexts.push(ctx)
    hookApi(ctx, () =>
      jsonAnswer({ errcode: 'M_FORBIDDEN', error: 'no' }, { status: 403 }),
    )
    const warn = vi.spyOn(ctx.logger, 'warn')
    await expect(
      bot.delete({ id: '$m', chat: GROUP_TARGET.chat }),
    ).resolves.toBeUndefined()
    expect(warn).toHaveBeenCalled()
  })
})
