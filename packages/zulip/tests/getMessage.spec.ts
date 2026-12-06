import type { Context } from '@deepseek-ai/cordis'
import { toText } from '@deepseek-ai/cordis-plugin-im-core'
import { afterEach, describe, expect, it } from 'vitest'
import { getMessage } from '../src/adapter.ts'
import {
  answering,
  hookApi,
  jsonAnswer,
  mountZulip,
  streamMessage,
  TARGET,
} from './mount.ts'
import type { GetMessageResponse } from '../src/types/api.ts'

const contexts: Context[] = []

afterEach(async () => {
  for (const ctx of contexts.splice(0)) await ctx.fiber.dispose()
})

/** Mount and answer GET /messages/42 with one message. */
async function mountReading(
  answer: Partial<GetMessageResponse> & { message?: unknown } = {},
) {
  const mounted = await mountZulip()
  contexts.push(mounted.ctx)
  mounted.bot.selfId = '31'
  const calls = hookApi(
    mounted.ctx,
    answering({
      '/api/v1/messages/42': () =>
        jsonAnswer({
          result: 'success',
          raw_content: 'WRONG raw content',
          message: streamMessage(42, { content: 'from the message field' }),
          ...answer,
        }),
    }),
  )
  return { ...mounted, calls }
}

describe('reading one message', () => {
  it('reads it without markdown rendering', async () => {
    const { bot, calls } = await mountReading()
    await getMessage(bot, TARGET.chat, '42')
    expect(calls[0]).toMatchObject({
      method: 'GET',
      path: '/api/v1/messages/42',
    })
    expect(Object.fromEntries(calls[0]!.query)).toEqual({
      apply_markdown: 'false',
    })
  })

  it('reports the chat the caller asked about, even after a topic rename', async () => {
    const { bot } = await mountReading({
      message: streamMessage(42, { subject: 'renamed topic', content: 'hi' }),
    })
    const message = await getMessage(bot, TARGET.chat, '42')
    expect(message.chat).toEqual(TARGET.chat)
  })

  it('decodes the message content and ignores raw_content', async () => {
    const { bot } = await mountReading({
      message: streamMessage(42, { content: 'from the message field' }),
      raw_content: 'WRONG raw content',
    })
    const message = await getMessage(bot, TARGET.chat, '42')
    expect(toText(message.content)).toBe('from the message field')
  })

  it('refuses a deleted message as not-found', async () => {
    const { ctx, bot } = await mountZulip()
    contexts.push(ctx)
    hookApi(
      ctx,
      answering({
        '/api/v1/messages/42': () =>
          jsonAnswer(
            { result: 'error', msg: 'Invalid message(s)', code: 'BAD_REQUEST' },
            { status: 400 },
          ),
      }),
    )
    const error = await getMessage(bot, TARGET.chat, '42').catch(
      (failure: unknown) => failure,
    )
    expect(error).toMatchObject({ kind: 'not-found', published: 'no' })
  })

  it('builds the quote and the mentions from the message itself', async () => {
    const content =
      '@_**Alice|31** [Said](https://org.zulip.test/#narrow/channel/9-general/topic/announce/near/214):\n' +
      '```quote\nquoted body\n```\n\nhi @**Alice|31**'
    const { bot } = await mountReading({
      message: streamMessage(42, { content }),
    })
    const message = await getMessage(bot, TARGET.chat, '42')
    expect(message.quote).toEqual({ id: '214' })
    expect(message.mentions.self).toBe(true)
    expect(toText(message.content)).toBe('hi @Alice')
  })
})
