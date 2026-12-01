import type { Context } from '@deepseek-ai/cordis'
import type { Element, Session } from '@deepseek-ai/cordis-plugin-im-core'
import { afterEach, describe, expect, it } from 'vitest'
import { decodeDispatch } from '../src/decode.ts'
import { messageCreate } from './fixtures.ts'
import { mountDiscord } from './mount.ts'

const contexts: Context[] = []

afterEach(async () => {
  for (const ctx of contexts.splice(0)) await ctx.fiber.dispose()
})

type Bot = Awaited<ReturnType<typeof mountDiscord>>['bot']

async function mounted(): Promise<Bot> {
  const { ctx, bot } = await mountDiscord()
  contexts.push(ctx)
  return bot
}

/** Decode one `MESSAGE_CREATE` frame. */
async function decode(bot: Bot, message: Parameters<typeof messageCreate>[0]) {
  const session = await decodeDispatch(bot, messageCreate(message) as never)
  expect(session?.type).toBe('message')
  return session!.message!
}

/** Every element of a decoded content tree, in document order. */
function collect(root: Element): Element[] {
  const out: Element[] = []
  const visit = (el: Element): void => {
    out.push(el)
    el.children.forEach(visit)
  }
  root.children.forEach(visit)
  return out
}

/** One attribute of an element, read without narrowing its tag. */
function attrOf(el: Element, name: string): unknown {
  for (const [key, value] of Object.entries(el.attrs)) {
    if (key === name) return value
  }
  return undefined
}

/** The text of an element that carries one. */
function textOf(el: Element): string {
  const content = attrOf(el, 'content')
  return typeof content === 'string' ? content : ''
}

/** The tag names of the leaf content of a decoded message, without the paragraphs normalize wraps them in. */
function tags(message: { content: Element }): string[] {
  return collect(message.content)
    .filter(
      (el) => el.type !== 'message' && el.type !== 'p' && el.type !== 'text',
    )
    .map((el) => el.type)
}

describe('inbound decoding', () => {
  it('turns a user mention into an at element with the name of the mention list', async () => {
    const bot = await mounted()
    const message = await decode(bot, {
      content: 'hi <@10002> and <@!10003>',
      mentions: [
        { id: '10002', username: 'alice', discriminator: '0' },
        { id: '10003', username: 'bob', discriminator: '0' },
      ],
    })
    const at = collect(message.content).filter((child) => child.type === 'at')
    expect(at.map((child) => child.attrs)).toEqual([
      { type: 'user', id: '10002', name: 'alice' },
      { type: 'user', id: '10003', name: 'bob' },
    ])
  })

  it('turns a role mention into at[type=role] and a channel into a channel element', async () => {
    const bot = await mounted()
    const message = await decode(bot, {
      content: '<@&500> see <#200>',
      mention_roles: ['500'],
      mention_channels: [
        { id: '200', guild_id: '300', type: 0, name: 'general' },
      ],
    })
    const elements = collect(message.content)
    expect(elements.find((child) => child.type === 'at')?.attrs).toEqual({
      type: 'role',
      id: '500',
    })
    const channel = elements.find((child) => child.type === 'channel')
    expect(channel?.attrs).toEqual({ id: '200', name: 'general' })
  })

  it('turns custom emoji into emoji elements and keeps unknown markup as text', async () => {
    const bot = await mounted()
    const message = await decode(bot, {
      content: 'nice <:party:600> and <a:dance:601> at <t:1618953630>',
    })
    const emoji = collect(message.content).filter(
      (child) => child.type === 'emoji',
    )
    expect(emoji.map((child) => child.attrs)).toEqual([
      { id: '600', name: 'party' },
      { id: '601', name: 'dance' },
    ])
    expect(
      collect(message.content).some((child) =>
        textOf(child).includes('<t:1618953630>'),
      ),
    ).toBe(true)
  })

  it('decodes @everyone and @here as their own mentions', async () => {
    const bot = await mounted()
    const message = await decode(bot, {
      content: '@everyone and @here',
      mention_everyone: true,
    })
    const at = collect(message.content).filter((child) => child.type === 'at')
    expect(at.map((child) => child.attrs.type)).toEqual(['all', 'here'])
    expect(message.mentions.all).toBe(true)
  })

  it('reports mentions of the bot, of everyone and the user list', async () => {
    const bot = await mounted()
    const message = await decode(bot, {
      content: 'hello',
      mentions: [{ id: '10001', username: 'dsh-bot', discriminator: '0' }],
    })
    expect(message.mentions).toEqual({
      self: true,
      all: false,
      users: [{ id: '10001', name: 'dsh-bot', isBot: false }],
    })
  })

  it('decodes the four attachment kinds through the internal route', async () => {
    const bot = await mounted()
    const message = await decode(bot, {
      content: '',
      attachments: [
        {
          id: '1',
          filename: 'shot.png',
          content_type: 'image/png',
          size: 10,
          width: 320,
          height: 200,
          url: 'https://cdn.discordapp.com/1',
          proxy_url: 'https://media.discordapp.net/1',
        },
        {
          id: '2',
          filename: 'clip.mp4',
          content_type: 'video/mp4',
          size: 20,
          width: 640,
          height: 360,
          url: 'https://cdn.discordapp.com/2',
          proxy_url: 'https://media.discordapp.net/2',
        },
        {
          id: '3',
          filename: 'voice.opus',
          content_type: 'audio/ogg',
          size: 30,
          url: 'https://cdn.discordapp.com/3',
          proxy_url: 'https://media.discordapp.net/3',
        },
        {
          id: '4',
          filename: 'report.pdf',
          content_type: 'application/pdf',
          size: 40,
          url: 'https://cdn.discordapp.com/4',
          proxy_url: 'https://media.discordapp.net/4',
        },
      ],
    })
    expect(tags(message)).toEqual(['img', 'video', 'audio', 'file'])
    const elements = collect(message.content)
    expect(elements.find((child) => child.type === 'img')?.attrs.src).toBe(
      'satori:discord/10001/attachments/200/900/1',
    )
    expect(
      elements.find((child) => child.type === 'file')?.attrs,
    ).toMatchObject({ name: 'report.pdf', size: 40 })
  })

  it('decodes an image attachment without dimensions as a file', async () => {
    const bot = await mounted()
    const message = await decode(bot, {
      content: '',
      attachments: [
        {
          id: '5',
          filename: 'raw.png',
          content_type: 'image/png',
          size: 10,
          url: 'https://cdn.discordapp.com/5',
          proxy_url: 'https://media.discordapp.net/5',
        },
      ],
    })
    expect(tags(message)).toEqual(['file'])
  })

  it('decodes the text and the pictures of an embed', async () => {
    const bot = await mounted()
    const message = await decode(bot, {
      content: 'card',
      embeds: [
        {
          title: 'Release',
          description: 'notes here',
          fields: [{ name: 'Qty', value: '3' }],
          image: { url: 'https://cdn.discordapp.com/image.png' },
          thumbnail: { url: 'https://cdn.discordapp.com/thumb.png' },
          video: { url: 'https://cdn.discordapp.com/clip.mp4' },
        },
      ],
    })
    const text = collect(message.content)
      .filter((child) => child.type === 'text')
      .map((child) => child.attrs.content)
      .join('')
    expect(text).toContain('Release')
    expect(text).toContain('notes here')
    expect(text).toContain('Qty: 3')
    expect(tags(message).filter((tag) => tag === 'img')).toHaveLength(2)
    expect(tags(message)).toContain('video')
  })

  it('decodes a static sticker as an image and a Lottie sticker as text', async () => {
    const bot = await mounted()
    const message = await decode(bot, {
      content: '',
      sticker_items: [
        { id: '800', name: 'wave', format_type: 1 },
        { id: '801', name: 'loop', format_type: 3 },
      ],
    })
    const elements = collect(message.content)
    expect(elements.find((child) => child.type === 'img')?.attrs.src).toBe(
      'https://media.discordapp.net/stickers/800.webp?size=160',
    )
    expect(
      elements.find((child) => textOf(child) === '[贴纸 loop]'),
    ).toBeDefined()
  })

  it('records the chat type and the referrer of a guild and a direct message', async () => {
    const bot = await mounted()
    const guild = await decode(bot, { content: 'in a guild' })
    expect(guild.chat).toEqual({ id: '200', type: 'group' })
    expect(guild.referrer).toEqual({
      channelId: '200',
      messageId: '900',
      guildId: '300',
    })
    const direct = (await decodeDispatch(bot, {
      op: 0,
      t: 'MESSAGE_CREATE',
      s: 2,
      d: { ...(messageCreate().d as object), guild_id: undefined },
    } as never))!.message!
    expect(direct.chat.type).toBe('direct')
    expect(direct.referrer).toEqual({ channelId: '200', messageId: '900' })
  })

  it('names the thread channel as the chat id', async () => {
    const bot = await mounted()
    const message = await decode(bot, {
      content: 'in a thread',
      channel_id: '555',
    })
    expect(message.chat.id).toBe('555')
    expect(message.thread).toBeUndefined()
  })

  it('prefers the guild nickname over the account name', async () => {
    const bot = await mounted()
    const message = await decode(bot, {
      content: 'hi',
      member: {
        nick: 'Alice (AFK)',
        roles: [],
        joined_at: '2026-01-01T00:00:00.000Z',
        deaf: false,
        mute: false,
      },
    })
    expect(message.sender).toEqual({
      id: '10002',
      name: 'Alice (AFK)',
      isBot: false,
    })
  })

  it('decodes a reaction with the emoji encoding the adapter parses back', async () => {
    const bot = await mounted()
    const added = (await decodeDispatch(bot, {
      op: 0,
      t: 'MESSAGE_REACTION_ADD',
      s: 2,
      d: {
        user_id: '10002',
        channel_id: '200',
        message_id: '900',
        guild_id: '300',
        emoji: { id: '600', name: 'party' },
      },
    } as never))!
    expect(added.type).toBe('reaction-added')
    expect(added.event.id).toBe('reaction:add:200:900:10002:party:600')
    expect(added.event.reaction).toEqual({
      message: { id: '900', chat: { id: '200', type: 'group' } },
      emoji: 'party:600',
      user: { id: '10002' },
    })
    const removed = (await decodeDispatch(bot, {
      op: 0,
      t: 'MESSAGE_REACTION_REMOVE',
      s: 3,
      d: {
        user_id: '10002',
        channel_id: '200',
        message_id: '900',
        emoji: { name: '👍' },
      },
    } as never))!
    expect(removed.type).toBe('reaction-removed')
    expect(removed.event.reaction?.emoji).toBe('👍')
    expect(removed.event.reaction?.message.chat).toEqual({
      id: '200',
      type: 'direct',
    })
  })

  it('decodes a deletion as an observation event', async () => {
    const bot = await mounted()
    const session: Session = (await decodeDispatch(bot, {
      op: 0,
      t: 'MESSAGE_DELETE',
      s: 2,
      d: { id: '900', channel_id: '200', guild_id: '300' },
    } as never))!
    expect(session.type).toBe('message-deleted')
    expect(session.event.id).toBe('delete:200:900')
    expect(session.event.deleted).toEqual({
      id: '900',
      chat: { id: '200', type: 'group' },
    })
  })

  it('drops the dispatches DSH has no consumer for', async () => {
    const bot = await mounted()
    for (const [type, data] of [
      ['MESSAGE_UPDATE', { id: '900', channel_id: '200' }],
      ['MESSAGE_DELETE_BULK', { ids: ['900'], channel_id: '200' }],
      ['MESSAGE_REACTION_REMOVE_ALL', { channel_id: '200', message_id: '900' }],
      [
        'MESSAGE_REACTION_REMOVE_EMOJI',
        { channel_id: '200', message_id: '900', emoji: { name: '👍' } },
      ],
      ['GUILD_CREATE', { id: '300' }],
    ] as const) {
      const session = await decodeDispatch(bot, {
        op: 0,
        t: type,
        s: 2,
        d: data,
      } as never)
      expect(session, type).toBeUndefined()
    }
  })

  it('keeps an empty body readable as raw content while the message content intent is off', async () => {
    const bot = await mounted()
    const message = await decode(bot, {
      content: '',
      attachments: [],
      embeds: [],
    })
    const raw = collect(message.content).find((child) => child.type === 'raw')
    expect(raw?.attrs.platform).toBe('discord')
  })
})
