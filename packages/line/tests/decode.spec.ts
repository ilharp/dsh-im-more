import type { Context } from '@deepseek-ai/cordis'
import { afterEach, describe, expect, it } from 'vitest'
import { decodeEvent } from '../src/adapter.ts'
import type { EventMessage } from '../src/types/index.ts'
import {
  audioMessage,
  eventBase,
  fileMessage,
  groupSource,
  imageMessage,
  locationMessage,
  messageEvent,
  mountLine,
  postbackEvent,
  roomSource,
  stickerMessage,
  textMessage,
  TIMESTAMP,
  unsendEvent,
  userSource,
  USER_ID,
  videoMessage,
} from './mount.ts'

const contexts: Context[] = []

afterEach(async () => {
  for (const ctx of contexts.splice(0)) await ctx.fiber.dispose()
})

async function mount() {
  const mounted = await mountLine()
  contexts.push(mounted.ctx)
  return mounted
}

describe('inbound messages', () => {
  it('decodes a direct text message', async () => {
    const { bot } = await mount()
    const session = decodeEvent(bot, messageEvent(textMessage('hello')))
    expect(session?.type).toBe('message')
    expect(session?.message).toMatchObject({
      id: 'msg-1',
      chat: { id: `user:${USER_ID}`, type: 'direct' },
      sender: { id: USER_ID },
      time: TIMESTAMP,
    })
    expect(session?.message?.content.children[0]?.children[0]).toMatchObject({
      type: 'text',
      attrs: { content: 'hello' },
    })
  })

  it('prefixes a group conversation and keeps its sender', async () => {
    const { bot } = await mount()
    const session = decodeEvent(
      bot,
      messageEvent(textMessage('hi'), groupSource()),
    )
    expect(session?.message?.chat).toMatchObject({
      id: 'group:C2222222222222222222222222222222',
      type: 'group',
    })
    expect(session?.message?.sender.id).toBe(USER_ID)
  })

  it('treats a multi-person chat as a group', async () => {
    const { bot } = await mount()
    const session = decodeEvent(
      bot,
      messageEvent(textMessage('hi'), roomSource()),
    )
    expect(session?.message?.chat).toMatchObject({
      id: 'room:R3333333333333333333333333333333',
      type: 'group',
    })
  })

  it('turns a LINE emoji span into an emoji element', async () => {
    const { bot } = await mount()
    const session = decodeEvent(
      bot,
      messageEvent(
        textMessage('nice $ work', {
          emojis: [
            {
              index: 5,
              length: 1,
              productId: '5ac1bfd5040ab15980c9b435',
              emojiId: '001',
            },
          ],
        }),
      ),
    )
    expect(session?.message?.content.children[0]?.children).toMatchObject([
      { type: 'text', attrs: { content: 'nice ' } },
      { type: 'emoji', attrs: { id: 'e:5ac1bfd5040ab15980c9b435:001' } },
      { type: 'text', attrs: { content: ' work' } },
    ])
  })

  it('turns a user mention into an at element with its id and name', async () => {
    const { bot } = await mount()
    const session = decodeEvent(
      bot,
      messageEvent(
        textMessage('hi @Alice there', {
          mention: {
            mentionees: [
              { index: 3, length: 6, type: 'user', userId: 'Ualice' },
            ],
          },
        }),
      ),
    )
    expect(session?.message?.content.children[0]?.children).toMatchObject([
      { type: 'text', attrs: { content: 'hi ' } },
      { type: 'at', attrs: { type: 'user', id: 'Ualice', name: 'Alice' } },
      { type: 'text', attrs: { content: ' there' } },
    ])
  })

  it('keeps the quote a message answers', async () => {
    const { bot } = await mount()
    const session = decodeEvent(
      bot,
      messageEvent(
        textMessage('answering', {
          quotedMessageId: 'msg-0',
        }),
      ),
    )
    expect(session?.message?.quote).toEqual({ id: 'msg-0' })
  })

  it('carries the platform quote and reply tokens in the referrer', async () => {
    const { bot } = await mount()
    const session = decodeEvent(
      bot,
      messageEvent(textMessage('answering', { quoteToken: 'quote-token-1' })),
    )
    expect(session?.message?.referrer).toEqual({
      messageId: 'msg-1',
      quoteToken: 'quote-token-1',
      replyToken: 'reply-token-1',
      timestamp: TIMESTAMP,
      mode: 'active',
    })
  })

  it('serves a LINE-hosted image through the internal route', async () => {
    const { bot } = await mount()
    const session = decodeEvent(bot, messageEvent(imageMessage('msg-9')))
    expect(session?.message?.content.children[0]).toMatchObject({
      type: 'img',
      attrs: { src: bot.getInternalUrl('/assets/msg-9') },
    })
  })

  it('keeps the URL of an externally hosted image', async () => {
    const { bot } = await mount()
    const session = decodeEvent(
      bot,
      messageEvent(imageMessage('msg-9', 'https://example.com/a.png')),
    )
    expect(session?.message?.content.children[0]).toMatchObject({
      type: 'img',
      attrs: { src: 'https://example.com/a.png' },
    })
  })

  it('decodes a video with its duration', async () => {
    const { bot } = await mount()
    const session = decodeEvent(
      bot,
      messageEvent(videoMessage('msg-10', undefined, 12_000)),
    )
    expect(session?.message?.content.children[0]).toMatchObject({
      type: 'video',
      attrs: { src: bot.getInternalUrl('/assets/msg-10'), duration: 12_000 },
    })
  })

  it('decodes an audio with its duration', async () => {
    const { bot } = await mount()
    const session = decodeEvent(
      bot,
      messageEvent(audioMessage('msg-11', 3_000)),
    )
    expect(session?.message?.content.children[0]).toMatchObject({
      type: 'audio',
      attrs: { src: bot.getInternalUrl('/assets/msg-11'), duration: 3_000 },
    })
  })

  it('decodes a file with its name and size', async () => {
    const { bot } = await mount()
    const session = decodeEvent(
      bot,
      messageEvent(fileMessage('msg-12', 'report.pdf', '20480')),
    )
    expect(session?.message?.content.children[0]).toMatchObject({
      type: 'file',
      attrs: {
        src: bot.getInternalUrl('/assets/msg-12'),
        name: 'report.pdf',
        size: 20_480,
      },
    })
  })

  it('renders a location as readable text', async () => {
    const { bot } = await mount()
    const session = decodeEvent(bot, messageEvent(locationMessage()))
    const content = session?.message?.content
    expect(content?.children[0]).toMatchObject({ type: 'p' })
    const text = content?.children[0]?.children
      .map((child) => (child.type === 'text' ? child.attrs.content : ''))
      .join('')
    expect(text).toContain('Head office')
    expect(text).toContain('35.681236, 139.767124')
  })

  it('decodes a sticker as an emoji element', async () => {
    const { bot } = await mount()
    const session = decodeEvent(bot, messageEvent(stickerMessage()))
    expect(session?.message?.content.children[0]?.children[0]).toMatchObject({
      type: 'emoji',
      attrs: { id: 's:446:1988' },
    })
  })

  it('keeps an unknown message type in a raw element', async () => {
    const { bot } = await mount()
    const message = JSON.parse(
      '{"type":"imagemap","id":"msg-13"}',
    ) as EventMessage
    const session = decodeEvent(bot, messageEvent(message))
    expect(session?.message?.content.children[0]).toMatchObject({
      type: 'raw',
      attrs: { platform: 'line', type: 'message' },
    })
  })

  it('decodes an unsend as a message deletion', async () => {
    const { bot } = await mount()
    const session = decodeEvent(bot, unsendEvent('msg-1', groupSource()))
    expect(session?.type).toBe('message-deleted')
    expect(session?.event).toMatchObject({
      id: 'evt-1',
      deleted: {
        id: 'msg-1',
        chat: { id: 'group:C2222222222222222222222222222222' },
      },
    })
  })

  it('decodes a postback as a button interaction', async () => {
    const { bot } = await mount()
    const session = decodeEvent(bot, postbackEvent('btn-stop'))
    expect(session?.type).toBe('interaction/button')
    expect(session?.event.id).toBe('evt-1')
    expect(session?.event.button).toMatchObject({
      id: 'btn-stop',
      data: 'btn-stop',
      chat: { id: `user:${USER_ID}`, type: 'direct' },
      referrer: { replyToken: 'reply-token-2', mode: 'active' },
    })
  })

  it('skips a standby event and an ignored event family', async () => {
    const { bot } = await mount()
    expect(
      decodeEvent(
        bot,
        messageEvent(textMessage('hi'), undefined, { mode: 'standby' }),
      ),
    ).toBeUndefined()
    expect(
      decodeEvent(bot, {
        type: 'follow',
        replyToken: 'reply-token-3',
        ...eventBase(userSource(), { webhookEventId: 'evt-2' }),
      }),
    ).toBeUndefined()
  })
})
