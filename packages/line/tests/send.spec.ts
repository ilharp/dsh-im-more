import type { Context } from '@deepseek-ai/cordis'
import type { SendContext, Target } from '@deepseek-ai/cordis-plugin-im-core'
import { h } from '@deepseek-ai/satori-element'
import { afterEach, describe, expect, it } from 'vitest'
import type { LinePayload } from '../src/adapter.ts'
import type { PushMessageRequest } from '../src/types/index.ts'
import { mountLine, TARGET } from './mount.ts'

const contexts: Context[] = []

afterEach(async () => {
  for (const ctx of contexts.splice(0)) await ctx.fiber.dispose()
})

/** One core send context of the first part. */
const SEND: SendContext = { index: 0, options: {}, previous: [] }

/** One payload of text message objects. */
function textPayload(to = 'U1', texts = ['hello']): LinePayload {
  return { to, messages: texts.map((text) => ({ type: 'text', text })) }
}

/** Record every push and answer with the given sent messages. */
function stubPush(
  bot: Awaited<ReturnType<typeof mountLine>>['bot'],
  sentMessages: { id: string; quoteToken?: string }[] = [{ id: 'sent-1' }],
) {
  const pushes: PushMessageRequest[] = []
  bot.internal.pushMessage = async (body) => {
    pushes.push(body)
    return { sentMessages }
  }
  return pushes
}

describe('outbound pushes', () => {
  it('addresses a user conversation directly', async () => {
    const { ctx, bot } = await mountLine()
    contexts.push(ctx)
    const pushes = stubPush(bot)
    await bot.send({ chat: { id: 'user:U111', type: 'direct' } }, h('p', 'hi'))
    expect(pushes[0]!.to).toBe('U111')
  })

  it('addresses a group conversation directly', async () => {
    const { ctx, bot } = await mountLine()
    contexts.push(ctx)
    const pushes = stubPush(bot)
    await bot.send({ chat: { id: 'group:C111', type: 'group' } }, h('p', 'hi'))
    expect(pushes[0]!.to).toBe('C111')
  })

  it('addresses a multi-person conversation directly', async () => {
    const { ctx, bot } = await mountLine()
    contexts.push(ctx)
    const pushes = stubPush(bot)
    await bot.send({ chat: { id: 'room:R111', type: 'group' } }, h('p', 'hi'))
    expect(pushes[0]!.to).toBe('R111')
  })

  it('keeps the message object order of one request', async () => {
    const { ctx, bot } = await mountLine()
    contexts.push(ctx)
    const pushes = stubPush(bot)
    await bot.sendPayload(textPayload('U1', ['one', 'two']), TARGET, SEND)
    expect(pushes[0]!.messages).toEqual([
      { type: 'text', text: 'one' },
      { type: 'text', text: 'two' },
    ])
  })

  it('reports the first sent message as the part and the rest as aliases', async () => {
    const { ctx, bot } = await mountLine()
    contexts.push(ctx)
    stubPush(bot, [
      { id: 'sent-1', quoteToken: 'quote-1' },
      { id: 'sent-2', quoteToken: 'quote-2' },
    ])
    const part = await bot.sendPayload(textPayload(), TARGET, SEND)
    expect(part).toMatchObject({
      id: 'sent-1',
      kind: 'message',
      aliases: ['sent-2'],
      raw: { ids: ['sent-1', 'sent-2'], quoteTokens: ['quote-1', 'quote-2'] },
    })
    expect(typeof part.time).toBe('number')
  })

  it('reports an unknown outcome when the answer carries no sent messages', async () => {
    const { ctx, bot } = await mountLine()
    contexts.push(ctx)
    bot.internal.pushMessage = async () =>
      JSON.parse('{}') as Awaited<ReturnType<typeof bot.internal.pushMessage>>
    await expect(
      bot.sendPayload(textPayload(), TARGET, SEND),
    ).rejects.toMatchObject({
      kind: 'invalid',
      published: 'unknown',
    })
  })

  it('reports an unknown outcome for an empty sent message array', async () => {
    const { ctx, bot } = await mountLine()
    contexts.push(ctx)
    stubPush(bot, [])
    await expect(
      bot.sendPayload(textPayload(), TARGET, SEND),
    ).rejects.toMatchObject({
      kind: 'invalid',
      published: 'unknown',
    })
  })

  it('sends one request per draft when the content needs more than five objects', async () => {
    const { ctx, bot } = await mountLine()
    contexts.push(ctx)
    const pushes = stubPush(bot)
    const images = [1, 2, 3, 4, 5, 6].map((index) =>
      h('img', { src: `https://example.com/${index}.png` }),
    )
    const result = await bot.send(TARGET, images)
    expect(pushes).toHaveLength(2)
    expect(result.handle.parts).toHaveLength(2)
  })

  it('refuses an unknown chat prefix without sending anything', async () => {
    const { ctx, bot } = await mountLine()
    contexts.push(ctx)
    const pushes = stubPush(bot)
    await expect(
      bot.send({ chat: { id: 'line:U1', type: 'direct' } }, h('p', 'hi')),
    ).rejects.toMatchObject({ kind: 'invalid', published: 'no' })
    expect(pushes).toHaveLength(0)
  })

  it('does not disable notifications', async () => {
    const { ctx, bot } = await mountLine()
    contexts.push(ctx)
    const pushes = stubPush(bot)
    await bot.sendPayload(textPayload(), TARGET, SEND)
    expect(pushes[0]).not.toHaveProperty('notificationDisabled')
  })

  it('declares no idempotent send', async () => {
    const { ctx, bot } = await mountLine()
    contexts.push(ctx)
    const target: Target = TARGET
    expect(bot.idempotentSend?.(target, SEND)).toBeUndefined()
  })

  it('quotes the inbound message its referrer names', async () => {
    const { ctx, bot } = await mountLine()
    contexts.push(ctx)
    const pushes = stubPush(bot)
    const referrer = {
      messageId: 'm1',
      quoteToken: 'quote-1',
      timestamp: 1,
      mode: 'active',
    }
    await bot.send({ chat: TARGET.chat, referrer }, [
      h('quote', { id: 'm1' }),
      h('p', 'answer'),
    ])
    expect(pushes[0]!.messages[0]).toMatchObject({
      type: 'text',
      text: 'answer',
      quoteToken: 'quote-1',
    })
  })

  it('omits the quote when it answers another message', async () => {
    const { ctx, bot } = await mountLine()
    contexts.push(ctx)
    const pushes = stubPush(bot)
    const referrer = {
      messageId: 'm2',
      quoteToken: 'quote-1',
      timestamp: 1,
      mode: 'active',
    }
    await bot.send({ chat: TARGET.chat, referrer }, [
      h('quote', { id: 'm1' }),
      h('p', 'answer'),
    ])
    expect(pushes[0]!.messages[0]).not.toHaveProperty('quoteToken')
  })

  it('omits the quote when the first message object cannot carry one', async () => {
    const { ctx, bot } = await mountLine()
    contexts.push(ctx)
    const pushes = stubPush(bot)
    const referrer = {
      messageId: 'm1',
      quoteToken: 'quote-1',
      timestamp: 1,
      mode: 'active',
    }
    await bot.send({ chat: TARGET.chat, referrer }, [
      h('quote', { id: 'm1' }),
      h('audio', {
        src: 'https://example.com/voice.opus',
        duration: 3_000,
      }),
    ])
    expect(pushes[0]!.messages[0]).toMatchObject({ type: 'audio' })
    expect(pushes[0]!.messages[0]).not.toHaveProperty('quoteToken')
  })

  it('refuses a thread-chat target before any push', async () => {
    const { ctx, bot } = await mountLine()
    contexts.push(ctx)
    const pushes = stubPush(bot)
    await expect(
      bot.send({ chat: { id: 'user:U111', type: 'thread' } }, h('p', 'hi')),
    ).rejects.toMatchObject({ kind: 'invalid', published: 'no' })
    expect(pushes).toHaveLength(0)
    expect(bot.threadChat).toBeUndefined()
  })
})
