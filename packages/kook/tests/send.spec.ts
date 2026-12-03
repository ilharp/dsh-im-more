import type { Context } from '@deepseek-ai/cordis'
import { h } from '@deepseek-ai/cordis-plugin-im-core'
import type { Target } from '@deepseek-ai/cordis-plugin-im-core'
import { afterEach, describe, expect, it } from 'vitest'
import { mountKook, answering, bodyOf, envelope, hookApi } from './mount.ts'

const contexts: Context[] = []

afterEach(async () => {
  for (const ctx of contexts.splice(0)) await ctx.fiber.dispose()
})

const group: Target = { chat: { id: 'channel-1', type: 'group' } }
const direct: Target = { chat: { id: 'a'.repeat(32), type: 'direct' } }

/** The create answer of one sent message. */
function receipt(messageId: string, timestamp = 1_700_000_000_000) {
  return envelope({ msg_id: messageId, msg_timestamp: timestamp, nonce: '' })
}

describe('sendPayload', () => {
  it('posts a channel message to /message/create with target_id', async () => {
    const { ctx, bot } = await mountKook()
    contexts.push(ctx)
    const calls = hookApi(
      ctx,
      answering({
        '/api/v3/message/create': () => receipt('m1'),
      }),
    )
    const result = await bot.send(group, h('p', 'hello'))
    expect(calls[0]!.path).toBe('/api/v3/message/create')
    expect(calls[0]!.headers.get('authorization')).toBe('Bot kook-token')
    expect(bodyOf(calls[0]!)).toEqual({
      type: 9,
      content: 'hello',
      target_id: 'channel-1',
    })
    expect(result.handle.parts).toHaveLength(1)
  })

  it('posts a direct message to /user-chat/create-msg with chat_code', async () => {
    const { ctx, bot } = await mountKook()
    contexts.push(ctx)
    const calls = hookApi(
      ctx,
      answering({
        '/api/v3/user-chat/create-msg': () => receipt('m2'),
      }),
    )
    await bot.send(direct, h('p', 'hi'))
    expect(calls[0]!.path).toBe('/api/v3/user-chat/create-msg')
    expect(bodyOf(calls[0]!)).toEqual({
      type: 9,
      content: 'hi',
      chat_code: 'a'.repeat(32),
    })
  })

  it('sends a card as type 10 with serialized JSON', async () => {
    const { ctx, bot } = await mountKook()
    contexts.push(ctx)
    const calls = hookApi(
      ctx,
      answering({
        '/api/v3/message/create': () => receipt('m3'),
      }),
    )
    await bot.send(group, [h('p', 'above'), h('hr'), h('p', 'below')])
    const body = bodyOf(calls[0]!)
    expect(body.type).toBe(10)
    const [card] = JSON.parse(body.content as string) as {
      modules: { type: string }[]
    }[]
    expect(card!.modules.map((module) => module.type)).toEqual([
      'section',
      'divider',
      'section',
    ])
  })

  it('reports the published part with its id, kind, time and referrer', async () => {
    const { ctx, bot } = await mountKook()
    contexts.push(ctx)
    hookApi(
      ctx,
      answering({
        '/api/v3/message/create': () => receipt('m4', 1_700_000_000_500),
      }),
    )
    const result = await bot.send(group, h('p', 'hello'))
    expect(result.handle.parts[0]).toEqual({
      id: 'm4',
      kind: 'text',
      time: 1_700_000_000_500,
      referrer: { chatId: 'channel-1', channelType: 'GROUP', messageId: 'm4' },
    })
  })

  it('puts the quote on the first part only', async () => {
    const { ctx, bot } = await mountKook()
    contexts.push(ctx)
    const calls = hookApi(
      ctx,
      answering({
        '/api/v3/message/create': () => receipt(`m${callsSeen(calls)}`),
      }),
    )
    await bot.send(group, [h('quote', { id: 'q1' }), h('p', 'a'.repeat(8_001))])
    expect(calls).toHaveLength(2)
    expect(bodyOf(calls[0]!).quote).toBe('q1')
    expect(bodyOf(calls[1]!)).not.toHaveProperty('quote')
  })

  it('sends the parts of a split message in order', async () => {
    const { ctx, bot } = await mountKook()
    contexts.push(ctx)
    const calls = hookApi(
      ctx,
      answering({
        '/api/v3/message/create': () => receipt('m5'),
      }),
    )
    const result = await bot.send(group, h('p', 'b'.repeat(8_001)))
    expect(calls).toHaveLength(2)
    expect(result.handle.parts.map((part) => part.id)).toEqual(['m5', 'm5'])
  })

  it('reports an answer without msg_id as a published outcome', async () => {
    const { ctx, bot } = await mountKook()
    contexts.push(ctx)
    hookApi(
      ctx,
      answering({
        '/api/v3/message/create': () => envelope({ nonce: '' }),
      }),
    )
    await expect(bot.send(group, h('p', 'hello'))).rejects.toMatchObject({
      kind: 'invalid',
      published: 'unknown',
    })
  })

  it('ignores thread: true and refuses an explicit thread id', async () => {
    const { ctx, bot } = await mountKook()
    contexts.push(ctx)
    const calls = hookApi(
      ctx,
      answering({
        '/api/v3/message/create': () => receipt('m6'),
      }),
    )
    await bot.send({ ...group, thread: true }, h('p', 'hello'))
    expect(calls).toHaveLength(1)
    await expect(
      bot.send({ ...group, thread: 't1' }, h('p', 'hello')),
    ).rejects.toMatchObject({
      kind: 'invalid',
      published: 'no',
    })
  })

  it('degrades an edit to a recall and a resend', async () => {
    const { ctx, bot } = await mountKook()
    contexts.push(ctx)
    const calls = hookApi(
      ctx,
      answering({
        '/api/v3/message/create': () => receipt('m7'),
        '/api/v3/message/delete': () => envelope({}),
      }),
    )
    const sent = await bot.send(group, h('p', 'first'))
    await bot.edit(sent.handle, h('p', 'second'))
    expect(calls.map((call) => call.path)).toEqual([
      '/api/v3/message/create',
      '/api/v3/message/delete',
      '/api/v3/message/create',
    ])
    expect(bodyOf(calls[1]!).msg_id).toBe('m7')
  })
})

/** How many requests the hook has recorded so far, for a per-call message id. */
function callsSeen(calls: readonly unknown[]): number {
  return calls.length
}
