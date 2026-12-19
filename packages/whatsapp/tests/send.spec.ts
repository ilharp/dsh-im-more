import type { Context } from '@deepseek-ai/cordis'
import { PartialSendError } from '@deepseek-ai/cordis-plugin-im-core'
import type { SendContext } from '@deepseek-ai/cordis-plugin-im-core'
import { h } from '@deepseek-ai/satori-element'
import { afterEach, describe, expect, it } from 'vitest'
import { WhatsappApiError } from '../src/adapter.ts'
import type { SendMessage } from '../src/adapter.ts'
import { mountWhatsapp, TARGET, WA_ID } from './mount.ts'

const contexts: Context[] = []

afterEach(async () => {
  for (const ctx of contexts.splice(0)) await ctx.fiber.dispose()
})

/** One core send context of the first part. */
const SEND: SendContext = { index: 0, options: {}, previous: [] }

/** Replace the platform send with a recorder answering one message id. */
function stubSend(
  bot: Awaited<ReturnType<typeof mountWhatsapp>>['bot'],
  answer: () => Promise<{ messages: { id: string }[] }> = async () => ({
    messages: [{ id: 'wamid.sent' }],
  }),
) {
  const sent: SendMessage[] = []
  bot.internal.sendMessage = async (_selfId, data) => {
    sent.push(data)
    return await answer()
  }
  return sent
}

/** One text request body sent directly through `sendPayload`. */
function textPayload(to = WA_ID): SendMessage {
  return {
    messaging_product: 'whatsapp',
    recipient_type: 'individual',
    to,
    type: 'text',
    text: { body: 'hello', preview_url: true },
  }
}

describe('sending a text message', () => {
  it('sends the six documented request fields', async () => {
    const { ctx, bot } = await mountWhatsapp()
    contexts.push(ctx)
    const sent = stubSend(bot)
    await bot.send(TARGET, h('p', 'hi'))
    expect(sent).toEqual([
      {
        messaging_product: 'whatsapp',
        recipient_type: 'individual',
        to: WA_ID,
        type: 'text',
        text: { body: 'hi\n\n', preview_url: true },
      },
    ])
  })

  it('follows the link preview switch', async () => {
    const { ctx, bot } = await mountWhatsapp({ linkPreview: false })
    contexts.push(ctx)
    const sent = stubSend(bot)
    await bot.send(TARGET, h('p', 'https://example.com'))
    expect(sent[0]).toMatchObject({
      text: { body: 'https://example.com\n\n', preview_url: false },
    })
  })

  it('carries the quote on the first part only', async () => {
    const { ctx, bot } = await mountWhatsapp()
    contexts.push(ctx)
    const sent = stubSend(bot)
    await bot.send(TARGET, [
      h('quote', { id: 'wamid.quoted' }),
      h('p', 'first'),
      h('img', { src: 'https://example.com/a.png' }),
      h('p', 'second'),
    ])
    expect(sent).toHaveLength(3)
    expect(sent[0]).toMatchObject({ context: { message_id: 'wamid.quoted' } })
    expect(sent[1]).not.toHaveProperty('context')
    expect(sent[2]).not.toHaveProperty('context')
  })
})

describe('sending media and buttons', () => {
  it('carries the media id under the message type', async () => {
    const { ctx, bot } = await mountWhatsapp()
    contexts.push(ctx)
    const sent = stubSend(bot)
    await bot.send(TARGET, h('img', { src: 'https://example.com/a.png' }))
    expect(sent).toEqual([
      {
        messaging_product: 'whatsapp',
        recipient_type: 'individual',
        to: WA_ID,
        type: 'image',
        image: { id: 'whatsapp-media:image:https://example.com/a.png' },
      },
    ])
  })

  it('carries the reply buttons in the action object', async () => {
    const { ctx, bot } = await mountWhatsapp()
    contexts.push(ctx)
    const sent = stubSend(bot)
    await bot.send(TARGET, [
      h('p', 'Choose:'),
      h('button', { type: 'action', id: 'b1' }, 'Yes'),
    ])
    expect(sent[0]).toEqual({
      messaging_product: 'whatsapp',
      recipient_type: 'individual',
      to: WA_ID,
      type: 'button',
      body: { text: 'Choose:\n\n' },
      action: { buttons: [{ type: 'reply', id: 'b1', title: 'Yes' }] },
    })
  })
})

describe('the send result', () => {
  it('reports the returned wamid as the published part', async () => {
    const { ctx, bot } = await mountWhatsapp()
    contexts.push(ctx)
    stubSend(bot, async () => ({ messages: [{ id: 'wamid.abc' }] }))
    const part = await bot.sendPayload(textPayload(), TARGET, SEND)
    expect(part).toMatchObject({
      id: 'wamid.abc',
      kind: 'message',
      raw: { waId: WA_ID },
    })
    expect(typeof part.time).toBe('number')
  })

  it('reports an unknown outcome when the answer carries no message id', async () => {
    const { ctx, bot } = await mountWhatsapp()
    contexts.push(ctx)
    stubSend(
      bot,
      async () => JSON.parse('{}') as { messages: { id: string }[] },
    )
    await expect(
      bot.sendPayload(textPayload(), TARGET, SEND),
    ).rejects.toMatchObject({
      kind: 'invalid',
      published: 'unknown',
    })
  })
})

describe('sending several parts', () => {
  it('sends the drafts in order', async () => {
    const { ctx, bot } = await mountWhatsapp()
    contexts.push(ctx)
    const sent = stubSend(bot)
    const result = await bot.send(TARGET, [
      h('img', { src: 'https://example.com/1.png' }),
      h('img', { src: 'https://example.com/2.png' }),
    ])
    expect(sent.map((payload) => payload.type)).toEqual(['image', 'image'])
    expect(result.handle.parts).toHaveLength(2)
  })

  it('classifies a first-part failure as unpublished', async () => {
    const { ctx, bot } = await mountWhatsapp()
    contexts.push(ctx)
    stubSend(bot, async () => {
      throw new WhatsappApiError('whatsapp: POST /messages answered 400', {
        status: 400,
        code: 100,
        platformMessage: 'Invalid parameter',
      })
    })
    await expect(bot.send(TARGET, h('p', 'hi'))).rejects.toMatchObject({
      kind: 'invalid',
      published: 'no',
    })
  })

  it('reports a later-part failure as a partial send', async () => {
    const { ctx, bot } = await mountWhatsapp()
    contexts.push(ctx)
    let calls = 0
    stubSend(bot, async () => {
      calls += 1
      if (calls > 1) {
        throw new WhatsappApiError('whatsapp: POST /messages answered 400', {
          status: 400,
          code: 100,
        })
      }
      return { messages: [{ id: 'wamid.first' }] }
    })
    const error = await bot
      .send(TARGET, [
        h('img', { src: 'https://example.com/1.png' }),
        h('img', { src: 'https://example.com/2.png' }),
      ])
      .catch((caught: unknown) => caught)
    expect(error).toBeInstanceOf(PartialSendError)
    expect((error as PartialSendError).handle.parts).toHaveLength(1)
  })

  it('refuses a thread-chat target before any send', async () => {
    const { ctx, bot } = await mountWhatsapp()
    contexts.push(ctx)
    const sent = stubSend(bot)
    await expect(
      bot.send({ chat: { id: WA_ID, type: 'thread' } }, h('p', 'hi')),
    ).rejects.toMatchObject({ kind: 'invalid', published: 'no' })
    expect(sent).toHaveLength(0)
    expect(bot.threadChat).toBeUndefined()
  })
})
