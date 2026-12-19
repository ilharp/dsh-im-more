import { PlatformError } from '@deepseek-ai/cordis-plugin-im-core'
import type { SendContext, Target } from '@deepseek-ai/cordis-plugin-im-core'
import { describe, expect, it } from 'vitest'
import type { TelegramPayload } from '../src/modes/shared.ts'
import type { Message, SendMessagePayload } from '../src/types/index.ts'
import { mountTelegram } from './mount.ts'

const target: Target = { chat: { id: '5', type: 'direct' } }
const ctx: SendContext = { index: 0, options: {}, previous: [] }

function message(id: number): Message {
  return {
    message_id: id,
    date: 1_700_000_000,
    chat: { id: 5, type: 'private' },
  }
}

describe('outbound payloads', () => {
  it('sends text with HTML parse mode and reply context', async () => {
    const { ctx: context, bot } = await mountTelegram()
    const calls: SendMessagePayload[] = []
    bot.internal.sendMessage = async (payload: SendMessagePayload) => {
      calls.push(payload)
      return message(21)
    }
    const payload: TelegramPayload = {
      kind: 'text',
      chatId: '5',
      parseMode: 'HTML',
      text: 'hello',
      replyTo: 3,
      buttons: [[{ text: 'Go', callback_data: 'go' }]],
    }
    const part = await bot.sendPayload(payload, target, ctx)
    expect(part.id).toBe('21')
    expect(part).not.toHaveProperty('thread')
    expect(calls[0]).toMatchObject({
      chat_id: '5',
      text: 'hello',
      parse_mode: 'HTML',
      reply_parameters: { message_id: 3, allow_sending_without_reply: true },
      reply_markup: {
        inline_keyboard: [[{ text: 'Go', callback_data: 'go' }]],
      },
    })
    await context.fiber.dispose()
  })

  it('sends staged media as a multipart single photo', async () => {
    const { ctx: context, bot } = await mountTelegram()
    const staged = bot.staging.stage({
      data: new Uint8Array([1, 2, 3]),
      name: 'a.png',
      mime: 'image/png',
    })
    let method = ''
    let form: FormData | undefined
    bot.sendMediaForm = async (called, body) => {
      method = called
      form = body
      return message(22)
    }
    const payload: TelegramPayload = {
      kind: 'media',
      chatId: '5',
      parseMode: 'HTML',
      caption: 'picture',
      media: [{ kind: 'photo', key: staged.key, name: 'a.png' }],
    }
    const part = await bot.sendPayload(payload, target, ctx)
    expect(part.id).toBe('22')
    expect(part.raw).toEqual({ mediaKeys: [staged.key] })
    expect(method).toBe('sendPhoto')
    expect(form?.get('caption')).toBe('picture')
    expect(form?.get('chat_id')).toBe('5')
    expect(form?.get('photo')).toBeInstanceOf(Blob)
    await context.fiber.dispose()
  })

  it('sends an album with the caption on the first item and a keyboard message answering it', async () => {
    const { ctx: context, bot } = await mountTelegram()
    const first = bot.staging.stage({
      data: new Uint8Array([1]),
      name: 'a.png',
      mime: 'image/png',
    })
    const second = bot.staging.stage({
      data: new Uint8Array([2]),
      name: 'b.mp4',
      mime: 'video/mp4',
    })
    let form: FormData | undefined
    const keyboards: SendMessagePayload[] = []
    bot.sendMediaGroupForm = async (body) => {
      form = body
      return [message(23), message(24)]
    }
    bot.internal.sendMessage = async (payload) => {
      keyboards.push(payload)
      return message(25)
    }
    const payload: TelegramPayload = {
      kind: 'album',
      chatId: '5',
      parseMode: 'HTML',
      threadId: 7,
      caption: 'two items',
      media: [
        { kind: 'photo', key: first.key, name: 'a.png' },
        { kind: 'video', key: second.key, name: 'b.mp4' },
      ],
      buttons: [[{ text: 'Go', callback_data: 'go' }]],
    }
    const part = await bot.sendPayload(payload, target, ctx)
    expect(part).toMatchObject({ id: '23', aliases: ['24', '25'] })
    expect(part.raw).toEqual({ mediaKeys: [first.key, second.key] })
    const media = JSON.parse(String(form?.get('media'))) as {
      type: string
      caption?: string
    }[]
    expect(media.map((item) => item.type)).toEqual(['photo', 'video'])
    expect(media[0]?.caption).toBe('two items')
    expect(media[1]?.caption).toBeUndefined()
    expect(form?.get('reply_markup')).toBeNull()
    expect(form?.get('message_thread_id')).toBe('7')
    // The keyboard rides its own message: zero width (the caption already rides the album), replying to its first item.
    expect(keyboards).toHaveLength(1)
    expect(keyboards[0]).toMatchObject({
      chat_id: '5',
      text: '\u2060',
      parse_mode: 'HTML',
      message_thread_id: 7,
      reply_parameters: { message_id: 23, allow_sending_without_reply: true },
      reply_markup: {
        inline_keyboard: [[{ text: 'Go', callback_data: 'go' }]],
      },
    })
    await context.fiber.dispose()
  })

  it('reports an uncertain outcome when the album keyboard message fails', async () => {
    const { ctx: context, bot } = await mountTelegram()
    const first = bot.staging.stage({
      data: new Uint8Array([1]),
      name: 'a.png',
      mime: 'image/png',
    })
    const second = bot.staging.stage({
      data: new Uint8Array([2]),
      name: 'b.png',
      mime: 'image/png',
    })
    bot.sendMediaGroupForm = async () => [message(23), message(24)]
    bot.internal.sendMessage = async () => {
      throw new PlatformError('permission', 'telegram: keyboard refused', {
        published: 'no',
      })
    }
    const payload: TelegramPayload = {
      chatId: '5',
      kind: 'album',
      media: [
        { kind: 'photo', key: first.key, name: 'a.png' },
        { kind: 'photo', key: second.key, name: 'b.png' },
      ],
      buttons: [[{ text: 'Go', callback_data: 'go' }]],
    }
    // The album is already published, so a refused keyboard cannot be reported as "nothing was published".
    await expect(bot.sendPayload(payload, target, ctx)).rejects.toMatchObject({
      name: 'PlatformError',
      kind: 'permission',
      published: 'unknown',
    })
    await context.fiber.dispose()
  })

  it('refuses a media edit without a caption or a keyboard', async () => {
    const { ctx: context, bot } = await mountTelegram()
    const captions: number[] = []
    bot.internal.editMessageCaption = async (payload) => {
      captions.push(payload.message_id!)
      return message(payload.message_id!)
    }
    const handle = { target } as never
    const part = {
      id: '30',
      kind: 'message',
      time: 1,
      raw: { mediaKeys: ['k'] },
    }
    // Telegram has no empty-caption edit, so the caller withdraws and resends instead of silently editing nothing.
    await expect(
      bot.editPayload(
        part,
        {
          kind: 'media',
          chatId: '5',
          media: [{ kind: 'photo', key: 'k', name: '' }],
        },
        handle,
      ),
    ).rejects.toMatchObject({ kind: 'invalid', published: 'no' })
    expect(captions).toEqual([])
    await context.fiber.dispose()
  })

  it('refuses a media edit that replaces the media', async () => {
    const { ctx: context, bot } = await mountTelegram()
    const captions: number[] = []
    bot.internal.editMessageCaption = async (payload) => {
      captions.push(payload.message_id!)
      return message(payload.message_id!)
    }
    const handle = { target } as never
    const part = {
      id: '30',
      kind: 'message',
      time: 1,
      raw: { mediaKeys: ['old'] },
    }
    await expect(
      bot.editPayload(
        part,
        {
          kind: 'media',
          chatId: '5',
          caption: 'new caption',
          media: [{ kind: 'photo', key: 'new', name: '' }],
        },
        handle,
      ),
    ).rejects.toMatchObject({ kind: 'invalid', published: 'no' })
    expect(captions).toEqual([])
    await context.fiber.dispose()
  })

  it('edits a caption when the handle carries no recorded media', async () => {
    const { ctx: context, bot } = await mountTelegram()
    const captions: string[] = []
    bot.internal.editMessageCaption = async (payload) => {
      captions.push(payload.caption ?? '')
      return message(payload.message_id!)
    }
    const handle = { target } as never
    // A handle rebuilt after a restart has no `raw`, so the adapter cannot know whether the media changed.
    const part = { id: '30', kind: 'message', time: 1 }
    await bot.editPayload(
      part,
      {
        kind: 'media',
        chatId: '5',
        caption: 'edited caption',
        media: [{ kind: 'photo', key: 'unknown', name: '' }],
      },
      handle,
    )
    expect(captions).toEqual(['edited caption'])
    await context.fiber.dispose()
  })

  it('edits text and deletes by message id', async () => {
    const { ctx: context, bot } = await mountTelegram()
    const edits: number[] = []
    const deletes: number[] = []
    bot.internal.editMessageText = async (payload) => {
      edits.push(payload.message_id!)
      return message(payload.message_id!)
    }
    bot.internal.deleteMessage = async (payload) => {
      deletes.push(payload.message_id!)
      return true
    }
    const handle = { target } as never
    const part = { id: '30', kind: 'message', time: 1 }
    await bot.editPayload(
      part,
      {
        kind: 'text',
        chatId: '5',
        text: 'edited',
      },
      handle,
    )
    await bot.deletePart(part, handle)
    expect(edits).toEqual([30])
    expect(deletes).toEqual([30])
    await context.fiber.dispose()
  })
})
