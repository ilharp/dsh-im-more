import { h } from '@deepseek-ai/cordis-plugin-im-core'
import type { Target } from '@deepseek-ai/cordis-plugin-im-core'
import { describe, expect, it } from 'vitest'
import {
  answering,
  bodyOf,
  hookApi,
  jsonAnswer,
  mountDingtalk,
} from './mount.ts'

const target: Target = { chat: { id: 'cid-1', type: 'group' } }
const direct: Target = { chat: { id: 'staff-1', type: 'direct' } }

/** The path of the group send endpoint. */
const GROUP_SEND = '/v1.0/robot/groupMessages/send'
/** The path of the single-chat send endpoint. */
const DIRECT_SEND = '/v1.0/robot/oToMessages/batchSend'

describe('group messages', () => {
  it('posts the markdown body with the open conversation id', async () => {
    const { ctx, bot } = await mountDingtalk()
    const calls = hookApi(
      ctx,
      answering({
        [GROUP_SEND]: () => jsonAnswer({ processQueryKey: 'pq-1' }),
      }),
    )
    const result = await bot.send(target, h('p', 'hello'))
    expect(bodyOf(calls[1]!)).toEqual({
      robotCode: 'dingtest',
      openConversationId: 'cid-1',
      msgKey: 'sampleMarkdown',
      msgParam: JSON.stringify({ title: 'hello', text: 'hello' }),
    })
    expect(result.handle.parts[0]).toMatchObject({
      id: 'pq-1',
      kind: 'message',
      referrer: { conversationType: '2', openConversationId: 'cid-1' },
    })
    await ctx.fiber.dispose()
  })

  it('sends the msgParam as a JSON string', async () => {
    const { ctx, bot } = await mountDingtalk()
    const calls = hookApi(
      ctx,
      answering({
        [GROUP_SEND]: () => jsonAnswer({ processQueryKey: 'pq-1' }),
      }),
    )
    await bot.send(target, h('p', 'hi'))
    const param = bodyOf(calls[1]!).msgParam
    expect(typeof param).toBe('string')
    expect(JSON.parse(String(param))).toEqual({ title: 'hi', text: 'hi' })
    await ctx.fiber.dispose()
  })

  it('treats a topic chat as a group chat', async () => {
    const { ctx, bot } = await mountDingtalk()
    const calls = hookApi(
      ctx,
      answering({
        [GROUP_SEND]: () => jsonAnswer({ processQueryKey: 'pq-1' }),
      }),
    )
    await bot.send({ chat: { id: 'cid-1', type: 'topic' } }, h('p', 'hello'))
    expect(calls[1]!.path).toBe(GROUP_SEND)
    await ctx.fiber.dispose()
  })
})

describe('single chats', () => {
  it('posts to the single-chat endpoint with the staff id', async () => {
    const { ctx, bot } = await mountDingtalk()
    const calls = hookApi(
      ctx,
      answering({
        [DIRECT_SEND]: () => jsonAnswer({ processQueryKey: 'pq-2' }),
      }),
    )
    const result = await bot.send(direct, h('p', 'hello'))
    expect(bodyOf(calls[1]!)).toEqual({
      robotCode: 'dingtest',
      userIds: ['staff-1'],
      msgKey: 'sampleMarkdown',
      msgParam: JSON.stringify({ title: 'hello', text: 'hello' }),
    })
    expect(result.handle.parts[0]!.referrer).toEqual({
      conversationType: '1',
      userId: 'staff-1',
    })
    await ctx.fiber.dispose()
  })

  it('reports an invalid recipient as an unpublished refusal', async () => {
    const { ctx, bot } = await mountDingtalk()
    hookApi(
      ctx,
      answering({
        [DIRECT_SEND]: () => jsonAnswer({ invalidStaffIdList: ['staff-1'] }),
      }),
    )
    await expect(bot.send(direct, h('p', 'hello'))).rejects.toMatchObject({
      kind: 'invalid',
      published: 'no',
    })
    await ctx.fiber.dispose()
  })

  it('reports a flow-controlled recipient as a rate limit', async () => {
    const { ctx, bot } = await mountDingtalk()
    hookApi(
      ctx,
      answering({
        [DIRECT_SEND]: () =>
          jsonAnswer({ flowControlledStaffIdList: ['staff-1'] }),
      }),
    )
    await expect(bot.send(direct, h('p', 'hello'))).rejects.toMatchObject({
      kind: 'rate-limit',
      published: 'no',
    })
    await ctx.fiber.dispose()
  })

  it('reports an answer without a process key as an unknown outcome', async () => {
    const { ctx, bot } = await mountDingtalk()
    hookApi(
      ctx,
      answering({
        [DIRECT_SEND]: () => jsonAnswer({}),
      }),
    )
    await expect(bot.send(direct, h('p', 'hello'))).rejects.toMatchObject({
      kind: 'invalid',
      published: 'unknown',
    })
    await ctx.fiber.dispose()
  })
})

describe('multi-part messages', () => {
  it('sends the text first and one message per media item', async () => {
    const { ctx, bot } = await mountDingtalk()
    const calls = hookApi(
      ctx,
      answering({
        [GROUP_SEND]: () =>
          jsonAnswer({ processQueryKey: `pq-${calls.length}` }),
      }),
    )
    const result = await bot.send(target, [
      h('p', 'text before'),
      h('img', { src: 'https://example.com/pic.png' }),
      h('p', 'text after'),
    ])
    const keys = calls
      .filter((call) => call.path === GROUP_SEND)
      .map((call) => bodyOf(call).msgKey)
    expect(keys).toEqual(['sampleMarkdown', 'sampleImageMsg', 'sampleMarkdown'])
    expect(result.handle.parts.map((part) => part.kind)).toEqual([
      'message',
      'message',
      'message',
    ])
    await ctx.fiber.dispose()
  })

  it('does not render a quote reference', async () => {
    const { ctx, bot } = await mountDingtalk()
    const calls = hookApi(
      ctx,
      answering({
        [GROUP_SEND]: () => jsonAnswer({ processQueryKey: 'pq-1' }),
      }),
    )
    const result = await bot.send(target, [
      h('quote', { id: 'msg-0' }),
      h('p', 'answer'),
    ])
    expect(JSON.stringify(bodyOf(calls[1]!))).not.toContain('msg-0')
    // The quoted id is kept for diagnostics on the first part only.
    expect(result.handle.parts[0]!.referrer).toMatchObject({
      quotedMessageId: 'msg-0',
    })
    await ctx.fiber.dispose()
  })

  it('publishes a zero-width body for empty content', async () => {
    const { ctx, bot } = await mountDingtalk()
    const calls = hookApi(
      ctx,
      answering({
        [GROUP_SEND]: () => jsonAnswer({ processQueryKey: 'pq-1' }),
      }),
    )
    await bot.send(target, [])
    expect(JSON.parse(String(bodyOf(calls[1]!).msgParam))).toEqual({
      title: '\u2060',
      text: '\u2060',
    })
    await ctx.fiber.dispose()
  })
})

describe('the sent part', () => {
  it('carries the media id of a media payload', async () => {
    const { ctx, bot } = await mountDingtalk()
    hookApi(
      ctx,
      answering({
        [GROUP_SEND]: () => jsonAnswer({ processQueryKey: 'pq-1' }),
      }),
    )
    const result = await bot.send(
      target,
      h('img', { src: 'https://example.com/pic.png' }),
    )
    expect(result.handle.parts[0]!.raw).toEqual({
      msgKey: 'sampleImageMsg',
      mediaId: 'dingtalk-media:image:https://example.com/pic.png',
    })
    await ctx.fiber.dispose()
  })

  it('fills time from the local clock, because the answer carries none', async () => {
    const { ctx, bot } = await mountDingtalk()
    hookApi(
      ctx,
      answering({
        [GROUP_SEND]: () => jsonAnswer({ processQueryKey: 'pq-1' }),
      }),
    )
    const before = Date.now()
    const result = await bot.send(target, h('p', 'hello'))
    expect(result.handle.parts[0]!.time).toBeGreaterThanOrEqual(before)
    expect(result.handle.parts[0]!.time).toBeLessThanOrEqual(Date.now())
    await ctx.fiber.dispose()
  })
})

describe('the send pipeline', () => {
  it('reports a refused send as unpublished when the platform refused the body', async () => {
    const { ctx, bot } = await mountDingtalk()
    hookApi(
      ctx,
      answering({
        [GROUP_SEND]: () =>
          jsonAnswer(
            {
              code: 'invalidParameter.msgParam.invalid',
              message: 'bad body',
              requestid: 'r1',
            },
            { status: 400 },
          ),
      }),
    )
    await expect(bot.send(target, h('p', 'hello'))).rejects.toMatchObject({
      kind: 'invalid',
      published: 'no',
    })
    await ctx.fiber.dispose()
  })

  it('refuses a thread-chat target before any request', async () => {
    const { ctx, bot } = await mountDingtalk()
    const calls = hookApi(
      ctx,
      answering({
        [GROUP_SEND]: () => jsonAnswer({ processQueryKey: 'pq-1' }),
      }),
    )
    await expect(
      bot.send({ chat: { id: 'cid-1', type: 'thread' } }, h('p', 'hello')),
    ).rejects.toMatchObject({ kind: 'invalid', published: 'no' })
    expect(calls).toHaveLength(0)
    expect(bot.threadChat).toBeUndefined()
    await ctx.fiber.dispose()
  })
})
