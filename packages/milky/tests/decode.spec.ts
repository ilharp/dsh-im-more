import type { Context } from '@deepseek-ai/cordis'
import { toText } from '@deepseek-ai/cordis-plugin-im-core'
import { afterEach, describe, expect, it } from 'vitest'
import { decodeFrame, decodeMessage } from '../src/decode.ts'
import type { IncomingSegment } from '../src/types/schema.ts'
import {
  event,
  friendMessage,
  groupMessage,
  seg,
  tempMessage,
  unknownSegment,
} from './fixtures.ts'
import { mountMilky } from './mount.ts'

const contexts: Context[] = []

afterEach(async () => {
  for (const ctx of contexts.splice(0)) await ctx.fiber.dispose()
})

async function mount() {
  const mounted = await mountMilky()
  contexts.push(mounted.ctx)
  return mounted
}

describe('inbound chat and sender', () => {
  it('decodes a group message with the chat name, card and role', async () => {
    const { bot } = await mount()
    const message = decodeMessage(
      bot,
      groupMessage([seg.text('hello')], {
        group_member: {
          ...groupMessage([]).group_member,
          card: 'Alice (card)',
        },
      }),
    )
    expect(message.id).toBe('g:123456:7788')
    expect(message.chat).toEqual({
      id: 'group:123456',
      type: 'group',
      name: 'Test Group',
    })
    expect(message.sender).toEqual({
      id: '10002',
      name: 'Alice (card)',
      role: 'member',
    })
    expect(message.time).toBe(1_700_000_000_000)
    expect(message.referrer).toEqual({
      scene: 'group',
      peerId: 123456,
      messageSeq: 7788,
      senderId: 10002,
      time: 1_700_000_000,
    })
    expect(toText(message.content)).toBe('hello')
  })

  it('decodes a direct message with the friend nickname', async () => {
    const { bot } = await mount()
    const message = decodeMessage(bot, friendMessage([seg.text('hi')]))
    expect(message.id).toBe('f:20002:12')
    expect(message.chat).toEqual({
      id: 'private:20002',
      type: 'direct',
      name: 'Bob',
    })
    expect(message.sender).toEqual({ id: '20002', name: 'Bob' })
  })

  it('decodes a temporary message without a chat or sender name', async () => {
    const { bot } = await mount()
    const message = decodeMessage(bot, tempMessage([seg.text('hi')]))
    expect(message.chat).toEqual({ id: 'temporary:30003', type: 'direct' })
    expect(message.sender).toEqual({ id: '30003' })
  })
})

describe('inbound mentions', () => {
  it('marks a self mention and lists every mentioned user', async () => {
    const { bot } = await mount()
    const message = decodeMessage(
      bot,
      groupMessage([
        seg.mention(10001, 'Bot'),
        seg.text(' look'),
        seg.mention(50005, 'Carol'),
      ]),
    )
    expect(message.mentions.self).toBe(true)
    expect(message.mentions.all).toBe(false)
    expect(message.mentions.users).toEqual([
      { id: '10001', name: 'Bot' },
      { id: '50005', name: 'Carol' },
    ])
  })

  it('treats @all as all, never as self', async () => {
    const { bot } = await mount()
    const message = decodeMessage(
      bot,
      groupMessage([seg.mentionAll(), seg.text(' build is green')]),
    )
    expect(message.mentions).toEqual({ self: false, all: true, users: [] })
  })
})

describe('inbound quotes', () => {
  it('decodes the quoted segments without any platform read', async () => {
    const { bot } = await mount()
    const message = decodeMessage(
      bot,
      groupMessage([seg.reply(7000, 50005, 'Carol'), seg.text('answer')]),
    )
    expect(message.quote?.id).toBe('g:123456:7000')
    expect(message.quote?.sender).toEqual({ id: '50005', name: 'Carol' })
    expect(toText(message.quote!.content!)).toBe('quoted text')
    expect(toText(message.content)).toBe('answer')
  })

  it('keeps only the id when the endpoint sends no quoted segments', async () => {
    const { bot } = await mount()
    const reply = seg.reply(7000, 50005) as { data: Record<string, unknown> }
    delete reply.data.segments
    const message = decodeMessage(
      bot,
      groupMessage([reply as unknown as IncomingSegment, seg.text('answer')]),
    )
    expect(message.quote).toEqual({
      id: 'g:123456:7000',
      sender: { id: '50005' },
    })
  })
})

describe('inbound media', () => {
  it('routes images through the resource route and keeps the sticker subtype as an image', async () => {
    const { bot } = await mount()
    const message = decodeMessage(
      bot,
      groupMessage([seg.image('res-image', 'sticker')]),
    )
    const image = message.content.children[0]!
    expect(image.type).toBe('img')
    expect(image.attrs).toEqual({
      src: 'satori:milky/10001/resources/res-image',
      width: 320,
      height: 200,
    })
  })

  it('routes voice and video through the resource route', async () => {
    const { bot } = await mount()
    const message = decodeMessage(
      bot,
      groupMessage([seg.record('res-voice'), seg.video('res-clip')]),
    )
    expect(message.content.children.map((child) => child.type)).toEqual([
      'audio',
      'video',
    ])
    expect(message.content.children[0]!.attrs).toEqual({
      src: 'satori:milky/10001/resources/res-voice',
      duration: 3,
    })
    expect(message.content.children[1]!.attrs).toEqual({
      src: 'satori:milky/10001/resources/res-clip',
      duration: 12,
    })
  })

  it('routes a private file with its hash and a group file without one', async () => {
    const { bot } = await mount()
    const direct = decodeMessage(
      bot,
      friendMessage([seg.file('file-1', 'report.pdf', 'hash-1')]),
    )
    expect(direct.content.children[0]!.attrs).toEqual({
      src: 'satori:milky/10001/files/private/20002/file-1?hash=hash-1',
      name: 'report.pdf',
    })
    const groupChat = decodeMessage(
      bot,
      groupMessage([seg.file('file-2', 'notes.txt')]),
    )
    expect(groupChat.content.children[0]!.attrs).toEqual({
      src: 'satori:milky/10001/files/group/123456/file-2',
      name: 'notes.txt',
    })
  })

  it('decodes faces, market faces and the empty market-face URL', async () => {
    const { bot } = await mount()
    const message = decodeMessage(
      bot,
      groupMessage([
        seg.face('14'),
        seg.marketFace('https://cdn.example/face.png'),
        seg.marketFace(''),
      ]),
    )
    // The face is inline (one paragraph), the market face is a block image, the empty URL becomes text.
    expect(message.content.children.map((child) => child.type)).toEqual([
      'p',
      'img',
      'p',
    ])
    expect(message.content.children[0]!.children[0]).toMatchObject({
      type: 'emoji',
      attrs: { id: '14', name: '[表情]' },
    })
    expect(message.content.children[1]!.attrs).toEqual({
      src: 'https://cdn.example/face.png',
    })
    expect(toText(message.content.children[2]!)).toBe('[表情]')
  })
})

describe('inbound segments without a native element', () => {
  it('decodes a forward placeholder, an XML payload and a light app as raw', async () => {
    const { bot } = await mount()
    const message = decodeMessage(
      bot,
      groupMessage([seg.forward('fwd-1'), seg.xml(), seg.lightApp('{}')]),
    )
    expect(message.content.children[0]).toMatchObject({
      type: 'forward',
      attrs: { id: 'fwd-1' },
    })
    expect(message.content.children[1]).toMatchObject({
      type: 'raw',
      attrs: { platform: 'milky', type: 'xml' },
    })
    expect(message.content.children[2]).toMatchObject({
      type: 'raw',
      attrs: { platform: 'milky', type: 'light_app' },
    })
  })

  it('keeps inbound markdown as text', async () => {
    const { bot } = await mount()
    const message = decodeMessage(
      bot,
      groupMessage([seg.markdown('**bold** text')]),
    )
    expect(toText(message.content)).toBe('**bold** text')
  })

  it('turns an unknown segment into text instead of dropping the frame', async () => {
    const { bot } = await mount()
    const message = decodeMessage(
      bot,
      groupMessage([unknownSegment('hologram')]),
    )
    expect(toText(message.content)).toBe('[不支持的hologram消息]')
  })

  it('falls back to the raw payload when no segment renders', async () => {
    const { bot } = await mount()
    const message = decodeMessage(bot, groupMessage([]))
    expect(message.content.children).toHaveLength(1)
    expect(message.content.children[0]).toMatchObject({
      type: 'raw',
      attrs: { platform: 'milky', type: 'message' },
    })
  })
})

describe('event frames', () => {
  it('decodes a message_receive frame', async () => {
    const { bot } = await mount()
    const session = decodeFrame(
      bot,
      event('message_receive', groupMessage([seg.text('hello')])),
    )
    expect(session?.type).toBe('message')
    expect(session?.event.id).toBe('g:123456:7788')
    expect(session?.event.timestamp).toBe(1_700_000_000_000)
    expect(session?.message?.id).toBe('g:123456:7788')
  })

  it('decodes a recall as a keyed message-deleted event', async () => {
    const { bot } = await mount()
    const session = decodeFrame(
      bot,
      event('message_recall', {
        message_scene: 'group',
        peer_id: 123456,
        message_seq: 7788,
        sender_id: 10002,
        operator_id: 10001,
        display_suffix: '',
      }),
    )
    expect(session?.type).toBe('message-deleted')
    expect(session?.event.id).toBe('recall:g:123456:7788')
    expect(session?.event.deleted).toEqual({
      id: 'g:123456:7788',
      chat: { id: 'group:123456', type: 'group' },
      operator: { id: '10001' },
    })
  })

  it('decodes both reaction directions with a symmetric emoji key', async () => {
    const { bot } = await mount()
    const data = {
      group_id: 123456,
      user_id: 50005,
      message_seq: 7788,
      face_id: '14',
      reaction_type: 'face',
      is_add: true,
    }
    const added = decodeFrame(bot, event('group_message_reaction', data))
    expect(added?.type).toBe('reaction-added')
    expect(added?.event.id).toBe('reaction:123456:7788:50005:face:14:1')
    expect(added?.event.reaction).toEqual({
      message: {
        id: 'g:123456:7788',
        chat: { id: 'group:123456', type: 'group' },
      },
      emoji: 'face|14',
      user: { id: '50005' },
    })
    const removed = decodeFrame(
      bot,
      event('group_message_reaction', { ...data, is_add: false }),
    )
    expect(removed?.type).toBe('reaction-removed')
    expect(removed?.event.id).toBe('reaction:123456:7788:50005:face:14:0')
  })

  it('leaves events without a host consumer to the transport log', async () => {
    const { bot } = await mount()
    expect(decodeFrame(bot, event('group_member_increase', {}))).toBeUndefined()
    expect(
      decodeFrame(bot, event('bot_offline', { reason: 'bye' })),
    ).toBeUndefined()
  })
})
