import type { Context } from '@deepseek-ai/cordis'
import type { Element } from '@deepseek-ai/cordis-plugin-im-core'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { decodeEvent, decodeInboundMessage } from '../src/adapter.ts'
import {
  author,
  messageEvent,
  mountKook,
  privateMessageEvent,
} from './mount.ts'

const contexts: Context[] = []

afterEach(async () => {
  for (const ctx of contexts.splice(0)) await ctx.fiber.dispose()
})

/** Decode one event message, mounting a bot for it. */
async function decode(overrides: Record<string, unknown> = {}) {
  const { ctx, bot } = await mountKook()
  contexts.push(ctx)
  return decodeInboundMessage(bot, messageEvent(overrides))
}

/** The decoded content children. */
function childrenOf(content: Element<'message'>): Element[] {
  return content.children
}

/** The inline nodes of one message: `normalize` wraps a run of phrasing content in a paragraph. */
function inlineOf(content: Element<'message'>): Element[] {
  const first = content.children[0]
  return first?.type === 'p' ? first.children : content.children
}

describe('message content by platform type', () => {
  it('decodes kmarkdown text', async () => {
    const message = await decode({ type: 9, content: 'hello **world**' })
    expect(message.content).toMatchObject({ type: 'message' })
    expect(inlineOf(message.content)).toMatchObject([
      { type: 'text', attrs: { content: 'hello **world**' } },
    ])
  })

  it('decodes a plain-text message', async () => {
    const message = await decode({ type: 1, content: 'hello' })
    expect(inlineOf(message.content)).toMatchObject([
      { type: 'text', attrs: { content: 'hello' } },
    ])
  })

  it('decodes every mention of a plain-text message, not only the first', async () => {
    const message = await decode({
      type: 1,
      content: 'hi @Ann#0001 and @Bob#0002',
      extra: { author: author(), mention: ['1', '2'] },
    })
    expect(inlineOf(message.content)).toMatchObject([
      { type: 'text', attrs: { content: 'hi ' } },
      { type: 'at', attrs: { type: 'user', id: '0001', name: 'Ann' } },
      { type: 'text', attrs: { content: ' and ' } },
      { type: 'at', attrs: { type: 'user', id: '0002', name: 'Bob' } },
    ])
  })

  it('decodes a mention whose display name contains a space', async () => {
    const message = await decode({ type: 1, content: 'hi @Ann Lee#0001' })
    expect(inlineOf(message.content)).toMatchObject([
      { type: 'text', attrs: { content: 'hi ' } },
      { type: 'at', attrs: { type: 'user', id: '0001', name: 'Ann Lee' } },
    ])
  })

  it('decodes all, here, role and channel markers of a plain-text message', async () => {
    const message = await decode({
      type: 1,
      content: '@全体成员 @在线成员 @role:17; #channel:99;',
    })
    expect(inlineOf(message.content)).toMatchObject([
      { type: 'at', attrs: { type: 'all' } },
      { type: 'text', attrs: { content: ' ' } },
      { type: 'at', attrs: { type: 'here' } },
      { type: 'text', attrs: { content: ' ' } },
      { type: 'at', attrs: { type: 'role', id: '17' } },
      { type: 'text', attrs: { content: ' ' } },
      { type: 'channel', attrs: { id: '99' } },
    ])
  })

  it('decodes an image with its attachment metadata', async () => {
    const message = await decode({
      type: 2,
      content: 'https://example.com/pic.png',
      extra: {
        author: author(),
        attachments: { name: 'pic.png', width: 320, height: 200 },
      },
    })
    expect(childrenOf(message.content)).toMatchObject([
      {
        type: 'img',
        attrs: {
          src: 'https://example.com/pic.png',
          alt: 'pic.png',
          width: 320,
          height: 200,
        },
      },
    ])
  })

  it('decodes a video attachment', async () => {
    const message = await decode({
      type: 3,
      content: 'https://example.com/clip.mp4',
      extra: {
        author: author(),
        attachments: { name: 'clip.mp4', duration: 12000 },
      },
    })
    expect(childrenOf(message.content)).toMatchObject([
      {
        type: 'video',
        attrs: {
          src: 'https://example.com/clip.mp4',
          name: 'clip.mp4',
          duration: 12000,
        },
      },
    ])
  })

  it('decodes a file attachment', async () => {
    const message = await decode({
      type: 4,
      content: 'https://example.com/report.pdf',
      extra: {
        author: author(),
        attachments: { name: 'report.pdf', size: 20480 },
      },
    })
    expect(childrenOf(message.content)).toMatchObject([
      {
        type: 'file',
        attrs: {
          src: 'https://example.com/report.pdf',
          name: 'report.pdf',
          size: 20480,
        },
      },
    ])
  })

  it('decodes an audio attachment', async () => {
    const message = await decode({
      type: 8,
      content: 'https://example.com/voice.opus',
      extra: {
        author: author(),
        attachments: { name: 'voice.opus', duration: 3000 },
      },
    })
    expect(childrenOf(message.content)).toMatchObject([
      {
        type: 'audio',
        attrs: {
          src: 'https://example.com/voice.opus',
          name: 'voice.opus',
          duration: 3000,
        },
      },
    ])
  })

  it('decodes a card message section by section', async () => {
    const card = [
      {
        type: 'card',
        modules: [
          {
            type: 'section',
            text: { type: 'kmarkdown', content: 'from a card' },
          },
        ],
      },
    ]
    const message = await decode({ type: 10, content: JSON.stringify(card) })
    expect(inlineOf(message.content)).toMatchObject([
      { type: 'text', attrs: { content: 'from a card' } },
    ])
  })

  it('keeps the text of an unknown message type', async () => {
    const message = await decode({ type: 7, content: 'unknown body' })
    expect(inlineOf(message.content)).toMatchObject([
      { type: 'text', attrs: { content: 'unknown body' } },
    ])
  })

  it('falls back to <raw> when a message decodes to no content', async () => {
    const message = await decode({ type: 7, content: '' })
    expect(childrenOf(message.content)[0]).toMatchObject({
      type: 'raw',
      attrs: { platform: 'kook', type: '7' },
    })
  })
})

describe('kmarkdown mentions', () => {
  it('fills a user mention name from the mention list', async () => {
    const message = await decode({
      type: 9,
      content: '(met)42(met) look',
      extra: {
        author: author(),
        kmarkdown: {
          mention_part: [{ id: '42', username: 'Alice' }],
          mention_role_part: [],
        },
      },
    })
    expect(inlineOf(message.content)[0]).toMatchObject({
      type: 'at',
      attrs: { id: '42', name: 'Alice' },
    })
  })

  it('fills a role mention name from the role list', async () => {
    const message = await decode({
      type: 9,
      content: '(rol)17(rol) review',
      extra: {
        author: author(),
        kmarkdown: {
          mention_part: [],
          mention_role_part: [{ role_id: 17, name: 'Admins' }],
        },
      },
    })
    expect(inlineOf(message.content)[0]).toMatchObject({
      type: 'at',
      attrs: { id: '17', name: 'Admins' },
    })
  })
})

describe('quotes', () => {
  it('decodes the quoted message id and content', async () => {
    const message = await decode({
      type: 9,
      content: 'answer',
      extra: {
        author: author(),
        quote: {
          id: 'q-1',
          type: 9,
          content: 'the question',
          author: author({ id: '2', nickname: 'Bob' }),
        },
      },
    })
    expect(message.quote).toMatchObject({
      id: 'q-1',
      sender: { id: '2', name: 'Bob' },
    })
    const quoted = message.quote?.content
    expect(quoted === undefined ? [] : inlineOf(quoted)).toMatchObject([
      { type: 'text', attrs: { content: 'the question' } },
    ])
  })

  it('falls back to rong_id when the documented quote id is absent', async () => {
    const message = await decode({
      type: 9,
      content: 'answer',
      extra: {
        author: author(),
        quote: { rong_id: 'q-2', type: 9, content: 'old' },
      },
    })
    expect(message.quote?.id).toBe('q-2')
  })
})

describe('mentions', () => {
  it('marks a mention of the bot itself', async () => {
    const message = await decode({
      type: 9,
      content: 'hi',
      extra: { author: author(), mention: ['10000'] },
    })
    expect(message.mentions.self).toBe(true)
    expect(message.mentions.users[0]).toMatchObject({ id: '10000' })
  })

  it('marks an all mention and keeps named users', async () => {
    const message = await decode({
      type: 9,
      content: '(met)all(met)',
      extra: {
        author: author(),
        mention: ['42'],
        mention_all: true,
        kmarkdown: {
          mention_part: [{ id: '42', username: 'Alice' }],
          mention_role_part: [],
        },
      },
    })
    expect(message.mentions.all).toBe(true)
    expect(message.mentions.users[0]).toMatchObject({ id: '42', name: 'Alice' })
  })
})

describe('chat, sender and identity', () => {
  it('names the group chat by its channel', async () => {
    const message = await decode()
    expect(message.chat).toEqual({
      id: 'channel-1',
      type: 'group',
      name: 'general',
    })
  })

  it('names the direct chat by its chat code', async () => {
    const { ctx, bot } = await mountKook()
    contexts.push(ctx)
    const message = decodeInboundMessage(bot, privateMessageEvent())
    expect(message.chat.id).toBe('a'.repeat(32))
    expect(message.chat.type).toBe('direct')
  })

  it('reports the sender, the message id and the millisecond timestamp', async () => {
    const message = await decode({
      msg_id: 'msg-9',
      msg_timestamp: 1_700_000_000_123,
      extra: { author: author({ id: '7', nickname: 'ann', bot: true }) },
    })
    expect(message.id).toBe('msg-9')
    expect(message.time).toBe(1_700_000_000_123)
    expect(message.sender).toEqual({ id: '7', name: 'ann', isBot: true })
  })

  it('treats a broadcast as a group chat', async () => {
    const { ctx, bot } = await mountKook()
    contexts.push(ctx)
    const debug = vi.spyOn(ctx.logger, 'debug')
    const message = decodeInboundMessage(
      bot,
      messageEvent({ channel_type: 'BROADCAST' }),
    )
    expect(message.chat).toMatchObject({ id: 'channel-1', type: 'group' })
    expect(debug).toHaveBeenCalled()
  })
})

describe('event envelope', () => {
  it('publishes a message event keyed by msg_id', async () => {
    const { ctx, bot } = await mountKook()
    contexts.push(ctx)
    const session = decodeEvent(bot, messageEvent())
    expect(session?.type).toBe('message')
    expect(session?.event.id).toBe('msg-1')
    expect(session?.message?.id).toBe('msg-1')
  })
})
