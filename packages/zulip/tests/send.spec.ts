import type { Context } from '@deepseek-ai/cordis'
import { h, PlatformError } from '@deepseek-ai/cordis-plugin-im-core'
import { afterEach, describe, expect, it } from 'vitest'
import {
  answering,
  formOf,
  hookApi,
  jsonAnswer,
  mountZulip,
  TARGET,
} from './mount.ts'
import type { ApiCall } from './mount.ts'

const contexts: Context[] = []

afterEach(async () => {
  for (const ctx of contexts.splice(0)) await ctx.fiber.dispose()
})

/** Answer every send with a fresh message id. */
function sendAnswers() {
  let next = 100
  return answering({
    '/api/v1/messages': () => jsonAnswer({ result: 'success', id: next++ }),
  })
}

/** Mount and let every call through the recorded fake. */
async function mountSending() {
  const mounted = await mountZulip()
  contexts.push(mounted.ctx)
  const calls = hookApi(mounted.ctx, sendAnswers())
  return { ...mounted, calls }
}

/** The payload of one send call, decoded from the form body. */
function sent(call: ApiCall): Record<string, string> {
  return formOf(call)
}

describe('sending messages', () => {
  it('sends a stream message with its four fields', async () => {
    const { bot, calls } = await mountSending()
    await bot.send(TARGET, h('p', 'hello', h('b', 'bold')))
    expect(calls.length).toBe(1)
    expect(calls[0]!.method).toBe('POST')
    expect(calls[0]!.path).toBe('/api/v1/messages')
    expect(sent(calls[0]!)).toEqual({
      type: 'stream',
      to: '9',
      topic: 'announce',
      content: 'hello**bold**',
    })
  })

  it('sends a direct message with its recipients as a JSON array', async () => {
    const { bot, calls } = await mountSending()
    await bot.send({ chat: { id: 'dm:4,7', type: 'direct' } }, h('p', 'hi'))
    expect(sent(calls[0]!)).toEqual({
      type: 'private',
      to: '["4","7"]',
      content: 'hi',
    })
    expect(sent(calls[0]!).topic).toBeUndefined()
  })

  it('takes the topic from the chat id, keeping slashes inside it', async () => {
    const { bot, calls } = await mountSending()
    await bot.send(
      { chat: { id: 'stream:9/release/1.2', type: 'topic' } },
      h('p', 'notes'),
    )
    expect(sent(calls[0]!).topic).toBe('release/1.2')
  })

  it('reports the published part with a referrer for later replies', async () => {
    const { bot } = await mountSending()
    const result = await bot.send(TARGET, h('p', 'hi'))
    expect(result.handle.parts).toHaveLength(1)
    expect(result.handle.parts[0]).toMatchObject({
      id: '100',
      kind: 'message',
      referrer: {
        type: 'stream',
        messageId: '100',
        streamId: 9,
        topic: 'announce',
      },
    })
    expect(typeof result.handle.parts[0]!.time).toBe('number')
  })

  it('reports an answer without a message id as an unknown outcome', async () => {
    const { ctx, bot } = await mountZulip()
    contexts.push(ctx)
    hookApi(
      ctx,
      answering({
        '/api/v1/messages': () => jsonAnswer({ result: 'success' }),
      }),
    )
    const error = await bot
      .send(TARGET, h('p', 'hi'))
      .catch((failure: unknown) => failure)
    expect(error).toBeInstanceOf(PlatformError)
    expect(error).toMatchObject({ kind: 'invalid', published: 'unknown' })
  })

  it('sends the drafts of a split message in order', async () => {
    const { bot, calls } = await mountSending()
    bot.maxMessageChars = 40
    const result = await bot.send(TARGET, h('p', 'word '.repeat(20)))
    expect(result.handle.parts.length).toBeGreaterThan(1)
    expect(calls.length).toBe(result.handle.parts.length)
    const ids = calls.map((call) => sent(call).content!.length)
    expect(ids.every((length) => length <= 40)).toBe(true)
    expect(result.handle.parts.map((part) => part.id)).toEqual(
      calls.map((_, index) => String(100 + index)),
    )
  })

  it('publishes an empty body rather than dropping the message', async () => {
    const { bot, calls } = await mountSending()
    const result = await bot.send(TARGET, [])
    expect(result.handle.parts).toHaveLength(1)
    expect(sent(calls[0]!).content).toBe('')
  })

  it('refuses a thread-chat target without a request', async () => {
    const { bot, calls } = await mountSending()
    const error = await bot
      .send(
        { chat: { id: 'stream:9/announce', type: 'thread' } },
        h('p', 'hi'),
      )
      .catch((failure: unknown) => failure)
    expect(error).toMatchObject({ kind: 'invalid', published: 'no' })
    expect(calls.length).toBe(0)
    expect(bot.threadChat).toBeUndefined()
  })

  it('refuses content whose final link pushes it over max_message_length', async () => {
    const { bot, calls } = await mountSending()
    bot.maxMessageChars = 20
    const error = await bot
      .send(
        TARGET,
        h('img', { src: 'https://example.com/media/x.png', alt: 'x' }),
      )
      .catch((failure: unknown) => failure)
    expect(error).toMatchObject({ kind: 'limit', published: 'no' })
    expect(calls.length).toBe(0)
  })

  it('does not split or check the length when the server reported no bound', async () => {
    const { ctx, bot } = await mountZulip({}, { limit: undefined })
    contexts.push(ctx)
    const calls = hookApi(ctx, sendAnswers())
    expect(bot.maxMessageChars).toBeUndefined()
    await bot.send(TARGET, h('p', 'word '.repeat(200)))
    expect(calls.length).toBe(1)
  })
})
