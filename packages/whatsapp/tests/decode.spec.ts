import type { Context } from '@deepseek-ai/cordis'
import type { Session } from '@deepseek-ai/cordis-plugin-im-core'
import { toText } from '@deepseek-ai/satori-element'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { decodeChange } from '../src/adapter.ts'
import type { MessageBody, MessageValue } from '../src/adapter.ts'
import {
  changeOf,
  contactsMessage,
  locationMessage,
  mediaMessage,
  mountWhatsapp,
  PHONE_NUMBER_ID,
  reactionMessage,
  receivedMedia,
  stickerMessage,
  systemMessage,
  textMessage,
  TIMESTAMP,
  untypedMessage,
  valueOf,
  WA_ID,
  WA_NAME,
} from './mount.ts'

const contexts: Context[] = []

afterEach(async () => {
  for (const ctx of contexts.splice(0)) await ctx.fiber.dispose()
})

/** Decode one change holding the given messages. */
async function decode(
  messages: MessageBody[],
  overrides: Partial<MessageValue> = {},
) {
  const mounted = await mountWhatsapp()
  contexts.push(mounted.ctx)
  const sessions = decodeChange(
    mounted.bot,
    changeOf(valueOf(messages, overrides)),
  )
  return { ...mounted, sessions }
}

/** The one session of a fixture, failing when the adapter decoded none. */
function only(sessions: Session[]): Session {
  expect(sessions).toHaveLength(1)
  return sessions[0]!
}

/** The children of the content tree of one session. */
function childrenOf(session: Session) {
  return session.message!.content.children
}

/** The visible text of the content tree of one session. */
function textOf(session: Session): string {
  return toText(session.message!.content)
}

describe('inbound message decoding', () => {
  it('decodes a text message into a direct chat', async () => {
    const { sessions } = await decode([textMessage('hello there')])
    const session = only(sessions)
    expect(session.type).toBe('message')
    expect(session.event.id).toBe('wamid.1')
    expect(session.message).toMatchObject({
      id: 'wamid.1',
      chat: { id: WA_ID, type: 'direct' },
      sender: { id: WA_ID, name: WA_NAME, isBot: false },
      mentions: { self: false, all: false, users: [] },
      time: TIMESTAMP * 1_000,
      referrer: {
        waId: WA_ID,
        messageId: 'wamid.1',
        phoneNumberId: PHONE_NUMBER_ID,
        timestamp: TIMESTAMP * 1_000,
      },
    })
    // A run of inline text is normalized into a paragraph, as every inbound tree is.
    expect(textOf(session)).toBe('hello there')
  })

  it('decodes an image into the bot internal route', async () => {
    const { sessions } = await decode([mediaMessage('image')])
    expect(childrenOf(only(sessions))[0]).toMatchObject({
      type: 'img',
      attrs: { src: `satori:whatsapp/${PHONE_NUMBER_ID}/assets/media-1` },
    })
  })

  it('decodes an audio message', async () => {
    const { sessions } = await decode([
      mediaMessage(
        'audio',
        receivedMedia('audio-1', { mime_type: 'audio/ogg' }),
      ),
    ])
    expect(childrenOf(only(sessions))[0]).toMatchObject({
      type: 'audio',
      attrs: { src: `satori:whatsapp/${PHONE_NUMBER_ID}/assets/audio-1` },
    })
  })

  it('decodes a video message', async () => {
    const { sessions } = await decode([
      mediaMessage(
        'video',
        receivedMedia('video-1', { mime_type: 'video/mp4' }),
      ),
    ])
    expect(childrenOf(only(sessions))[0]).toMatchObject({
      type: 'video',
      attrs: { src: `satori:whatsapp/${PHONE_NUMBER_ID}/assets/video-1` },
    })
  })

  it('decodes a document into a file element', async () => {
    const { sessions } = await decode([
      mediaMessage(
        'document',
        receivedMedia('doc-1', {
          mime_type: 'application/pdf',
          filename: 'report.pdf',
        }),
      ),
    ])
    expect(childrenOf(only(sessions))[0]).toMatchObject({
      type: 'file',
      attrs: {
        src: `satori:whatsapp/${PHONE_NUMBER_ID}/assets/doc-1`,
        name: 'report.pdf',
      },
    })
  })

  it('decodes a sticker as an image labelled a sticker', async () => {
    const { sessions } = await decode([stickerMessage()])
    expect(childrenOf(only(sessions))[0]).toMatchObject({
      type: 'img',
      attrs: {
        src: `satori:whatsapp/${PHONE_NUMBER_ID}/assets/sticker-1`,
        alt: '[贴纸]',
      },
    })
  })

  it('decodes a location as its coordinates', async () => {
    const { sessions } = await decode([locationMessage(51.5, -0.12)])
    expect(textOf(only(sessions))).toBe('📍 51.5, -0.12')
  })

  it('decodes shared contacts as a summary plus the payload', async () => {
    const { sessions } = await decode([contactsMessage()])
    const children = childrenOf(only(sessions))
    expect(textOf(only(sessions))).toContain('联系人：Grace Hopper')
    expect(children[children.length - 1]).toMatchObject({
      type: 'raw',
      attrs: { platform: 'whatsapp', type: 'contacts' },
    })
  })

  it('decodes a reaction as a reaction event, not as a message', async () => {
    const { sessions } = await decode([reactionMessage('wamid.earlier', '👍')])
    const session = only(sessions)
    expect(session.type).toBe('reaction-added')
    expect(session.message).toBeUndefined()
    expect(session.reaction).toMatchObject({
      message: { id: 'wamid.earlier', chat: { id: WA_ID, type: 'direct' } },
      emoji: '👍',
      user: { id: WA_ID },
    })
  })

  it('decodes a system notice as its text', async () => {
    const { sessions } = await decode([
      systemMessage('Ada changed their phone number'),
    ])
    expect(textOf(only(sessions))).toBe('Ada changed their phone number')
  })

  it('keeps an order message as its raw payload', async () => {
    const { sessions } = await decode([untypedMessage('order')])
    expect(childrenOf(only(sessions))[0]).toMatchObject({
      type: 'raw',
      attrs: { platform: 'whatsapp', type: 'order' },
    })
  })

  it('keeps an unknown message type as its raw payload', async () => {
    const { sessions } = await decode([untypedMessage('poll')])
    expect(childrenOf(only(sessions))[0]).toMatchObject({
      type: 'raw',
      attrs: { platform: 'whatsapp', type: 'poll' },
    })
  })

  it('puts a caption in front of the media', async () => {
    const { sessions } = await decode([imageMessageWithCaption()])
    const children = childrenOf(only(sessions))
    expect(toText(children[0])).toBe('look at this')
    expect(children[children.length - 1]).toMatchObject({ type: 'img' })
  })

  it('keeps the original filename of a document', async () => {
    const { sessions } = await decode([
      mediaMessage(
        'document',
        receivedMedia('doc-2', { filename: 'quarterly report.xlsx' }),
      ),
    ])
    const child = childrenOf(only(sessions))[0]
    expect(child?.type === 'file' ? child.attrs.name : undefined).toBe(
      'quarterly report.xlsx',
    )
  })

  it('does not distinguish a voice note from an audio message', async () => {
    const voice = mediaMessage(
      'audio',
      receivedMedia('voice-1', { mime_type: 'audio/ogg', voice: true }),
    )
    const { sessions } = await decode([voice])
    const children = childrenOf(only(sessions))
    expect(children).toHaveLength(1)
    expect(children[0]).toMatchObject({ type: 'audio' })
  })

  it('falls back to the raw payload when the content would be empty', async () => {
    const { sessions } = await decode([textMessage('')])
    expect(childrenOf(only(sessions))[0]).toMatchObject({
      type: 'raw',
      attrs: { platform: 'whatsapp', type: 'text' },
    })
  })

  it('drops a group message without a session or a log line', async () => {
    const { ctx, sessions } = await decode([
      textMessage('group hello', { group_id: '120363000000000000' }),
    ])
    const debug = vi.spyOn(ctx.logger, 'debug')
    const warn = vi.spyOn(ctx.logger, 'warn')
    expect(sessions).toHaveLength(0)
    expect(debug).not.toHaveBeenCalled()
    expect(warn).not.toHaveBeenCalled()
  })
})

/** One image message carrying a caption. */
function imageMessageWithCaption() {
  return mediaMessage(
    'image',
    receivedMedia('media-2', { caption: 'look at this' }),
  )
}
