import type { Context } from '@deepseek-ai/cordis'
import { h, normalize } from '@deepseek-ai/cordis-plugin-im-core'
import { describe, expect, it, vi } from 'vitest'
import { decodeMessage } from '../src/adapter.ts'
import { directBody, groupBody, mountDingtalk, wire } from './mount.ts'

const contexts: Context[] = []

/** The `satori:` source an element of one message media resolves to; the code rides the query. */
function srcOf(messageId: string, index: number, code: string): string {
  return `satori:dingtalk/dingtest/messages/${messageId}/resources/${index}?code=${encodeURIComponent(code)}`
}

/** Decode one body on a fresh context. */
async function decode(body: Record<string, unknown>) {
  const mounted = await mountDingtalk()
  contexts.push(mounted.ctx)
  const session = decodeMessage(mounted.bot, wire(body))
  return { ...mounted, session, message: session?.message }
}

describe('message bodies', () => {
  it('decodes a text message into one text element', async () => {
    const { message } = await decode(groupBody())
    expect(message?.content).toEqual(normalize([h.text('hello')]))
  })

  it('takes the group chat from the open conversation id', async () => {
    const { message } = await decode(groupBody())
    expect(message?.chat).toEqual({
      id: 'cid-1',
      type: 'group',
      name: 'A group',
    })
  })

  it('takes a single chat from the sender staff id', async () => {
    const { message } = await decode(directBody())
    expect(message?.chat).toEqual({ id: 'staff-1', type: 'direct' })
  })

  it('falls back to the encrypted sender id when no staff id came', async () => {
    const { message } = await decode(directBody({ senderStaffId: undefined }))
    expect(message?.sender.id).toBe('sender-encrypted')
    expect(message?.chat.id).toBe('sender-encrypted')
  })

  it('reads the sender name and marks the sender as a member', async () => {
    const { message } = await decode(groupBody())
    expect(message?.sender).toEqual({
      id: 'staff-1',
      name: 'Alice',
      isBot: false,
      role: 'member',
    })
  })

  it('marks an administrator sender as admin', async () => {
    const { message } = await decode(groupBody({ isAdmin: true }))
    expect(message?.sender.role).toBe('admin')
  })

  it('reads the timestamp from a string createAt', async () => {
    const { message } = await decode(groupBody())
    expect(message?.time).toBe(1_750_000_000_000)
  })

  it('reads the timestamp from a numeric createAt', async () => {
    const { message } = await decode(groupBody({ createAt: 1_750_000_000_001 }))
    expect(message?.time).toBe(1_750_000_000_001)
  })

  it('decodes interleaved rich text and pictures', async () => {
    const { message } = await decode(
      groupBody({
        msgtype: 'richText',
        content: {
          richText: [
            { text: 'before ' },
            { downloadCode: 'code-1', type: 'picture' },
            { text: ' after' },
          ],
        },
      }),
    )
    expect(message?.content).toEqual(
      normalize([
        h.text('before '),
        h('img', { src: srcOf('msg-1', 0, 'code-1') }),
        h.text(' after'),
      ]),
    )
  })

  it('accepts pictureDownloadCode as the rich-text picture field', async () => {
    const { message } = await decode(
      groupBody({
        msgtype: 'richText',
        content: {
          richText: [{ pictureDownloadCode: 'code-2', type: 'picture' }],
        },
      }),
    )
    expect(message?.content.children[0]).toMatchObject({ type: 'img' })
  })

  it('decodes a picture into an image element', async () => {
    const { message } = await decode(
      groupBody({
        msgtype: 'picture',
        content: { downloadCode: 'code-pic' },
      }),
    )
    expect(message?.content).toEqual(
      normalize([h('img', { src: srcOf('msg-1', 0, 'code-pic') })]),
    )
  })

  it('decodes a file with its name', async () => {
    const { message } = await decode(
      groupBody({
        msgtype: 'file',
        content: {
          downloadCode: 'code-file',
          fileName: 'report.pdf',
          fileId: 'f1',
          spaceId: 's1',
        },
      }),
    )
    expect(message?.content).toEqual(
      normalize([
        h('file', {
          src: srcOf('msg-1', 0, 'code-file'),
          name: 'report.pdf',
        }),
      ]),
    )
  })

  it('decodes a voice message with its transcription as body text', async () => {
    const { message } = await decode(
      groupBody({
        msgtype: 'audio',
        content: {
          downloadCode: 'code-audio',
          duration: 3000,
          recognition: 'hello from voice',
        },
      }),
    )
    expect(message?.content).toEqual(
      normalize([
        h('audio', {
          src: srcOf('msg-1', 0, 'code-audio'),
          duration: 3000,
        }),
        h.text('hello from voice'),
      ]),
    )
  })

  it('decodes a video message with its duration', async () => {
    const { message } = await decode(
      groupBody({
        msgtype: 'video',
        content: {
          downloadCode: 'code-video',
          duration: 12_000,
          videoType: 'mp4',
        },
      }),
    )
    expect(message?.content).toEqual(
      normalize([
        h('video', {
          src: srcOf('msg-1', 0, 'code-video'),
          duration: 12_000,
        }),
      ]),
    )
  })
})

describe('mentions and addressing', () => {
  it('marks a group message as addressed to the robot', async () => {
    const { message } = await decode(groupBody())
    expect(message?.mentions).toEqual({
      self: true,
      all: false,
      users: [{ id: 'chatbot-1' }],
    })
  })

  it('does not mark a single chat as a self mention', async () => {
    const { message } = await decode(directBody())
    expect(message?.mentions.self).toBe(false)
  })

  it('lists the mentioned users by staff id, falling back to the encrypted id', async () => {
    const { message } = await decode(
      groupBody({
        atUsers: [
          { dingtalkId: 'chatbot-1' },
          { dingtalkId: 'enc-2', staffId: 'staff-2' },
          { dingtalkId: 'enc-3' },
        ],
      }),
    )
    expect(message?.mentions.users).toEqual([
      { id: 'chatbot-1' },
      { id: 'staff-2' },
      { id: 'enc-3' },
    ])
  })
})

describe('session envelope', () => {
  it('uses the message id for both the event id and the message id', async () => {
    const { session, message } = await decode(groupBody({ msgId: 'msg-42' }))
    expect(session?.event.id).toBe('msg-42')
    expect(message?.id).toBe('msg-42')
  })

  it('carries the adapter context as referrer and the body as raw', async () => {
    const { session, message } = await decode(groupBody())
    expect(message?.referrer).toMatchObject({
      conversationId: 'cid-1',
      conversationType: '2',
      msgId: 'msg-1',
      chatbotUserId: 'chatbot-1',
      sessionWebhookExpiredTime: 1_750_003_600_000,
    })
    expect(session?.event.referrer).toBe(message?.referrer)
    expect(message?.raw).toMatchObject({ msgId: 'msg-1' })
  })

  it('warns once when the callback names a different robot code', async () => {
    const { ctx, bot } = await mountDingtalk()
    contexts.push(ctx)
    const warn = vi.spyOn(ctx.logger, 'warn')
    decodeMessage(bot, wire(groupBody({ robotCode: 'other' })))
    expect(warn.mock.calls[0]?.[0]).toContain('robotCode')
  })
})

describe('bodies without a message', () => {
  it('does not produce a session for a quota failure', async () => {
    const { ctx, bot } = await mountDingtalk()
    contexts.push(ctx)
    const error = vi.spyOn(ctx.logger, 'error')
    const session = decodeMessage(
      bot,
      wire({ errorCode: 20001, errorMessage: 'quota exhausted' }),
    )
    expect(session).toBeUndefined()
    expect(error.mock.calls[0]?.[0]).toContain('quota')
  })

  it('keeps an unknown msgtype as a raw element', async () => {
    const { message } = await decode(groupBody({ msgtype: 'markdown' }))
    expect(message?.content.children[0]).toMatchObject({
      type: 'raw',
      attrs: { platform: 'dingtalk', type: 'markdown' },
    })
  })

  it('keeps an empty rich text as a raw element', async () => {
    const { message } = await decode(
      groupBody({
        msgtype: 'richText',
        content: { richText: [] },
      }),
    )
    expect(message?.content.children[0]).toMatchObject({ type: 'raw' })
  })
})

describe('media sources', () => {
  it('carries each media code in its own source, in content order', async () => {
    const { message } = await decode(
      groupBody({
        msgtype: 'richText',
        content: {
          richText: [
            { text: 'one' },
            { downloadCode: 'code-a', type: 'picture' },
            { downloadCode: 'code-b', type: 'picture' },
          ],
        },
      }),
    )
    const sources = JSON.stringify(message?.content)
    expect(sources).toContain(srcOf('msg-1', 0, 'code-a'))
    expect(sources).toContain(srcOf('msg-1', 1, 'code-b'))
  })

  it('encodes a code that carries characters a query would split', async () => {
    const { message } = await decode(
      groupBody({
        msgtype: 'picture',
        content: { downloadCode: 'code/a+b=' },
      }),
    )
    expect(JSON.stringify(message?.content)).toContain('?code=code%2Fa%2Bb%3D')
  })
})
