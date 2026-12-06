import { toText } from '@deepseek-ai/cordis-plugin-im-core'
import type { Element } from '@deepseek-ai/cordis-plugin-im-core'
import { describe, expect, it } from 'vitest'
import { decodeMessage, decodePayload } from '../src/decode.ts'
import type { Payload } from '../src/types.ts'
import { mountOneBot } from './mount.ts'

/** One inbound event; the wire payload carries more fields than decoding reads. */
function event(fields: Record<string, unknown>): Payload {
  return fields as unknown as Payload
}

/** A group message event with text content. */
function groupMessage(overrides: Record<string, unknown> = {}): Payload {
  return event({
    post_type: 'message',
    message_type: 'group',
    group_id: 200,
    message_id: 7,
    time: 1_700_000_000,
    sender: { user_id: 300, nickname: 'Ann', card: 'Annie', role: 'admin' },
    message: [{ type: 'text', data: { text: 'hello' } }],
    ...overrides,
  })
}

/** Every element of a content tree, depth first. */
function descendants(content: Element): Element[] {
  const out: Element[] = []
  const walk = (element: Element): void => {
    out.push(element)
    for (const child of element.children) walk(child)
  }
  walk(content)
  return out
}

/** The text runs of a content tree, in order. */
function texts(content: Element): string[] {
  return descendants(content)
    .filter((element) => element.type === 'text')
    .map((element) => String(element.attrs.content))
}

/** The elements of one tag, in order. */
function ofType(content: Element, type: string): Element[] {
  return descendants(content).filter((element) => element.type === type)
}

describe('inbound decoding', () => {
  it('decodes text and face segments', async () => {
    const { ctx, bot } = await mountOneBot()
    const message = decodeMessage(
      bot,
      groupMessage({
        message: [
          { type: 'text', data: { text: 'hi ' } },
          { type: 'face', data: { id: '14' } },
        ],
      }),
    )
    expect(ofType(message.content, 'emoji')[0]?.attrs).toEqual({ id: '14' })
    expect(texts(message.content)).toEqual(['hi '])
    await ctx.fiber.dispose()
  })

  it('decodes the array message format by value', async () => {
    const { ctx, bot } = await mountOneBot()
    const message = decodeMessage(bot, groupMessage())
    expect(texts(message.content)).toEqual(['hello'])
    await ctx.fiber.dispose()
  })

  it('decodes the string message format by value too', async () => {
    const { ctx, bot } = await mountOneBot()
    const message = decodeMessage(
      bot,
      groupMessage({ message: 'a [CQ:face,id=1] b' }),
    )
    expect(texts(message.content)).toEqual(['a ', ' b'])
    expect(ofType(message.content, 'emoji')).toHaveLength(1)
    await ctx.fiber.dispose()
  })

  it('falls back to raw_message when message is missing', async () => {
    const { ctx, bot } = await mountOneBot()
    const message = decodeMessage(
      bot,
      groupMessage({ message: undefined, raw_message: '[CQ:face,id=1]' }),
    )
    expect(ofType(message.content, 'emoji')).toHaveLength(1)
    await ctx.fiber.dispose()
  })

  it('records every mention and marks a mention of the bot', async () => {
    const { ctx, bot } = await mountOneBot()
    const message = decodeMessage(
      bot,
      groupMessage({
        message: [
          { type: 'at', data: { qq: '10000', name: 'Bot' } },
          { type: 'at', data: { qq: '300', name: 'Ann' } },
          { type: 'text', data: { text: ' look' } },
          { type: 'at', data: { qq: 'all' } },
        ],
      }),
    )
    expect(message.mentions.self).toBe(true)
    expect(message.mentions.all).toBe(true)
    expect(message.mentions.users.map((user) => user.id)).toEqual([
      '10000',
      '300',
    ])
    await ctx.fiber.dispose()
  })

  it('leaves mentions.self false for another user', async () => {
    const { ctx, bot } = await mountOneBot()
    const message = decodeMessage(
      bot,
      groupMessage({ message: [{ type: 'at', data: { qq: '300' } }] }),
    )
    expect(message.mentions).toMatchObject({ self: false, all: false })
    await ctx.fiber.dispose()
  })

  it('marks at-all without adding a user mention', async () => {
    const { ctx, bot } = await mountOneBot()
    const message = decodeMessage(
      bot,
      groupMessage({ message: [{ type: 'at', data: { qq: 'all' } }] }),
    )
    expect(message.mentions).toEqual({ self: false, all: true, users: [] })
    await ctx.fiber.dispose()
  })

  it('addresses a group chat with the group prefix', async () => {
    const { ctx, bot } = await mountOneBot()
    const message = decodeMessage(bot, groupMessage())
    expect(message.chat).toEqual({ id: 'group:200', type: 'group' })
    expect(message.sender).toEqual({ id: '300', name: 'Annie', role: 'admin' })
    expect(message.id).toBe('7')
    await ctx.fiber.dispose()
  })

  it('addresses a private chat with the private prefix', async () => {
    const { ctx, bot } = await mountOneBot()
    const message = decodeMessage(
      bot,
      groupMessage({ message_type: 'private', group_id: undefined }),
    )
    expect(message.chat).toEqual({ id: 'private:300', type: 'direct' })
    await ctx.fiber.dispose()
  })

  it('treats a temporary session as a direct chat', async () => {
    const { ctx, bot } = await mountOneBot()
    const message = decodeMessage(
      bot,
      groupMessage({
        message_type: 'private',
        sub_type: 'group',
        group_id: 200,
        target_id: 200,
      }),
    )
    expect(message.chat.type).toBe('direct')
    await ctx.fiber.dispose()
  })

  it('uses the anonymous id of an anonymous message', async () => {
    const { ctx, bot } = await mountOneBot()
    const message = decodeMessage(
      bot,
      groupMessage({ anonymous: { id: 800, name: 'someone', flag: 'f' } }),
    )
    expect(message.sender).toEqual({ id: '800', name: '匿名用户' })
    await ctx.fiber.dispose()
  })

  it('turns a reply segment into the quote id without content', async () => {
    const { ctx, bot } = await mountOneBot()
    const message = decodeMessage(
      bot,
      groupMessage({
        message: [
          { type: 'reply', data: { id: '5' } },
          { type: 'text', data: { text: 'answer' } },
        ],
      }),
    )
    expect(message.quote).toEqual({ id: '5' })
    expect(texts(message.content)).toEqual(['answer'])
    await ctx.fiber.dispose()
  })

  it('keeps a merged forward as an empty placeholder', async () => {
    const { ctx, bot } = await mountOneBot()
    const message = decodeMessage(
      bot,
      groupMessage({ message: [{ type: 'forward', data: { id: 'fwd-1' } }] }),
    )
    const forward = ofType(message.content, 'forward')[0]
    expect(forward?.attrs).toEqual({ id: 'fwd-1' })
    expect(forward?.children).toEqual([])
    await ctx.fiber.dispose()
  })

  it('never loses the text of an unknown segment', async () => {
    const { ctx, bot } = await mountOneBot()
    const message = decodeMessage(
      bot,
      groupMessage({
        message: [
          { type: 'mystery', data: { text: 'kept text' } },
          { type: 'another', data: {} },
        ],
      }),
    )
    expect(toText(message.content)).toBe('kept text[another]')
    await ctx.fiber.dispose()
  })

  it('renders a card as a placeholder with its title', async () => {
    const { ctx, bot } = await mountOneBot()
    const card = JSON.stringify({ meta: { detail_1: { title: 'invite' } } })
    const message = decodeMessage(
      bot,
      groupMessage({
        message: [
          { type: 'json', data: { data: card } },
          { type: 'xml', data: { data: '<msg/>' } },
        ],
      }),
    )
    expect(toText(message.content)).toBe('[卡片] invite[卡片]')
    await ctx.fiber.dispose()
  })

  it('renders a location and a poke as placeholders', async () => {
    const { ctx, bot } = await mountOneBot()
    const message = decodeMessage(
      bot,
      groupMessage({
        message: [
          { type: 'location', data: { lat: '39.89', lon: '116.31' } },
          { type: 'poke', data: {} },
        ],
      }),
    )
    expect(toText(message.content)).toBe('[位置 39.89,116.31][戳一戳]')
    await ctx.fiber.dispose()
  })

  it('falls back to a raw element when no segment decodes to content', async () => {
    const { ctx, bot } = await mountOneBot()
    const message = decodeMessage(bot, groupMessage({ message: [] }))
    const raw = message.content.children[0]
    expect(raw?.type).toBe('raw')
    expect(raw?.attrs).toMatchObject({ platform: 'onebot' })
    await ctx.fiber.dispose()
  })

  it('synthesizes a stable event id that separates a reused message id', async () => {
    const { ctx, bot } = await mountOneBot()
    const first = decodePayload(bot, groupMessage())
    const again = decodePayload(bot, groupMessage())
    const restarted = decodePayload(bot, groupMessage({ time: 1_700_000_100 }))
    expect(first?.event.id).toBe('message:7:1700000000')
    expect(again?.event.id).toBe(first?.event.id)
    expect(restarted?.event.id).not.toBe(first?.event.id)
    expect(first?.event.type).toBe('message')
    await ctx.fiber.dispose()
  })

  it('decodes a group recall notice into a deletion observation', async () => {
    const { ctx, bot } = await mountOneBot()
    const session = decodePayload(
      bot,
      event({
        post_type: 'notice',
        notice_type: 'group_recall',
        group_id: 200,
        user_id: 300,
        operator_id: 301,
        message_id: 7,
        time: 1_700_000_000,
      }),
    )
    expect(session?.event.type).toBe('message-deleted')
    expect(session?.event.id).toBe('notice:group_recall:1700000000:7')
    expect(session?.event.deleted).toEqual({
      id: '7',
      chat: { id: 'group:200', type: 'group' },
      operator: { id: '301' },
    })
    await ctx.fiber.dispose()
  })

  it('decodes a friend recall notice into a direct deletion observation', async () => {
    const { ctx, bot } = await mountOneBot()
    const session = decodePayload(
      bot,
      event({
        post_type: 'notice',
        notice_type: 'friend_recall',
        user_id: 300,
        message_id: 7,
        time: 1_700_000_000,
      }),
    )
    expect(session?.event.deleted?.chat).toEqual({
      id: 'private:300',
      type: 'direct',
    })
    await ctx.fiber.dispose()
  })

  it('ignores message_sent, meta events, other notices and other requests', async () => {
    const { ctx, bot } = await mountOneBot()
    for (const payload of [
      event({ post_type: 'message_sent', message_type: 'group', time: 1 }),
      event({ post_type: 'meta_event', meta_event_type: 'heartbeat', time: 1 }),
      event({ post_type: 'notice', notice_type: 'group_ban', time: 1 }),
      event({ post_type: 'request', request_type: 'friend', time: 1 }),
      event({ post_type: 'unknown', time: 1 }),
    ]) {
      expect(decodePayload(bot, payload)).toBeUndefined()
    }
    await ctx.fiber.dispose()
  })
})
