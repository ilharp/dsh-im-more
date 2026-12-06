import type { Context } from '@deepseek-ai/cordis'
import { afterEach, describe, expect, it } from 'vitest'
import {
  classifyZulipError,
  createReaction,
  decodeEvent,
  deleteReaction,
} from '../src/adapter.ts'
import type { ZulipEvent } from '../src/adapter.ts'
import { answering, formOf, hookApi, jsonAnswer, mountZulip } from './mount.ts'

const contexts: Context[] = []

afterEach(async () => {
  for (const ctx of contexts.splice(0)) await ctx.fiber.dispose()
})

/** A mounted bot whose reaction calls are answered by the fake platform. */
async function mountReacting() {
  const mounted = await mountZulip()
  contexts.push(mounted.ctx)
  const calls = hookApi(
    mounted.ctx,
    answering({
      '/api/v1/messages/42/reactions': () => jsonAnswer({ result: 'success' }),
    }),
  )
  return { ...mounted, calls }
}

/** One reaction event of the queue. */
function reactionEvent(op: 'add' | 'remove', id = 5): ZulipEvent {
  return {
    id,
    type: 'reaction',
    op,
    message_id: 42,
    user_id: 31,
    emoji_name: 'tada',
  }
}

describe('reactions', () => {
  it('adds a reaction with the emoji name without colons', async () => {
    const { bot, calls } = await mountReacting()
    await createReaction(
      bot,
      { id: '42', chat: { id: 'stream:9/announce', type: 'topic' } },
      ':tada:',
    )
    expect(calls[0]).toMatchObject({
      method: 'POST',
      path: '/api/v1/messages/42/reactions',
    })
    expect(formOf(calls[0]!)).toEqual({ emoji_name: 'tada' })
  })

  it('removes a reaction with the emoji name', async () => {
    const { bot, calls } = await mountReacting()
    await deleteReaction(
      bot,
      { id: '42', chat: { id: 'stream:9/announce', type: 'topic' } },
      'tada',
    )
    expect(calls[0]!.method).toBe('DELETE')
    expect(Object.fromEntries(calls[0]!.query)).toEqual({ emoji_name: 'tada' })
  })

  it('decodes a reaction-added event without reading the message', async () => {
    const { ctx, bot } = await mountZulip()
    contexts.push(ctx)
    const calls = hookApi(ctx, answering({}))
    const session = await decodeEvent(bot, reactionEvent('add'))
    expect(calls.length).toBe(0)
    expect(session?.type).toBe('reaction-added')
    expect(session?.event.id).toBe('5')
    expect(session?.reaction).toEqual({
      message: { id: '42' },
      emoji: 'tada',
      user: { id: '31' },
    })
    expect(session?.reaction?.message.chat).toBeUndefined()
  })

  it('decodes a reaction-removed event', async () => {
    const { ctx, bot } = await mountZulip()
    contexts.push(ctx)
    const session = await decodeEvent(bot, reactionEvent('remove'))
    expect(session?.type).toBe('reaction-removed')
    expect(session?.reaction?.emoji).toBe('tada')
  })

  it('classifies an illegal emoji name as a certain refusal', async () => {
    const { ctx, bot } = await mountZulip()
    contexts.push(ctx)
    hookApi(
      ctx,
      answering({
        '/api/v1/messages/42/reactions': () =>
          jsonAnswer(
            { result: 'error', msg: 'Invalid emoji', code: 'BAD_REQUEST' },
            { status: 400 },
          ),
      }),
    )
    const error = await createReaction(
      bot,
      { id: '42', chat: { id: 'stream:9/announce', type: 'topic' } },
      ':not_an_emoji:',
    ).catch((failure: unknown) => failure)
    expect(classifyZulipError(error)).toMatchObject({
      kind: 'invalid',
      published: 'no',
    })
  })
})
