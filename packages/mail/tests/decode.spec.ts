import type { Context } from '@deepseek-ai/cordis'
import type { InboundMessage } from '@deepseek-ai/cordis-plugin-im-core'
import { toText } from '@deepseek-ai/satori-element'
import type { Element, Tag } from '@deepseek-ai/satori-element'
import { simpleParser } from 'mailparser'
import { afterEach, describe, expect, it } from 'vitest'
import { decodeMessage } from '../src/decode.ts'
import type { MailReferrer } from '../src/decode.ts'
import type { MailBot } from '../src/adapter.ts'
import * as fixtures from './fixtures.ts'
import { mountMail } from './mount.ts'

const contexts: Context[] = []

afterEach(async () => {
  for (const ctx of contexts.splice(0)) await ctx.fiber.dispose()
})

interface Decoded {
  bot: MailBot
  message: InboundMessage | undefined
  ctx: Context
}

/** Parse a raw message with the real mailparser and decode it. */
async function decode(raw: string, uid = 7): Promise<Decoded> {
  const { ctx, bot } = await mountMail()
  contexts.push(ctx)
  const mail = await simpleParser(raw)
  const message = decodeMessage(bot, mail, {
    uid,
    mailbox: bot.config.mailbox,
    size: Buffer.byteLength(raw),
  })
  return { ctx, bot, message }
}

/** Every element of a given tag, depth first. */
function elementsOf(root: Element, type: Tag): Element[] {
  const out: Element[] = []
  const walk = (element: Element) => {
    if (element.type === type) out.push(element)
    for (const child of element.children) walk(child)
  }
  walk(root)
  return out
}

/** The decoded message, asserting it was not dropped. */
function decoded(result: Decoded): InboundMessage {
  expect(result.message).toBeDefined()
  return result.message!
}

describe('inbound decoding', () => {
  it('decodes a plain text body', async () => {
    const message = decoded(await decode(fixtures.TEXT_MAIL))
    expect(toText(message.content)).toBe(
      'Hello from plain text.\nSecond line.\n\n',
    )
    expect(message.content.children[0]?.type).toBe('text')
  })

  it('prefers the HTML part of multipart/alternative', async () => {
    const message = decoded(await decode(fixtures.HTML_MAIL))
    expect(elementsOf(message.content, 'p')).toHaveLength(1)
    expect(elementsOf(message.content, 'i')).toHaveLength(1)
  })

  it('decodes an ISO-8859-1 body', async () => {
    const message = decoded(await decode(fixtures.LATIN1_MAIL))
    expect(toText(message.content).trim()).toBe('café crème')
  })

  it('decodes a GBK body', async () => {
    const message = decoded(await decode(fixtures.GBK_MAIL))
    expect(toText(message.content).trim()).toBe('你好 世界')
  })

  it('decodes a UTF-8 body', async () => {
    const message = decoded(await decode(fixtures.TEXT_MAIL))
    expect(toText(message.content)).toContain('Hello from plain text.')
  })

  it('decodes a quoted-printable body', async () => {
    const message = decoded(await decode(fixtures.QP_MAIL))
    expect(toText(message.content).trim()).toBe('naïve résumé')
  })

  it('decodes a base64 body', async () => {
    const message = decoded(await decode(fixtures.BASE64_MAIL))
    expect(toText(message.content).trim()).toBe('Base64 body ✓')
  })

  it('decodes RFC 2047 headers', async () => {
    const message = decoded(await decode(fixtures.RFC2047_MAIL))
    expect(message.sender.name).toBe('小明')
    expect((message.referrer as MailReferrer).subject).toBe('Hello 世界 测试')
  })

  it('collects multiple and group recipients as mentions', async () => {
    const message = decoded(await decode(fixtures.RECIPIENTS_MAIL))
    expect(message.mentions.users.map((user) => user.id)).toEqual([
      'bob@example.org',
      'carol@example.org',
      'dave@example.org',
      'erin@example.org',
    ])
    expect(message.mentions.self).toBe(true)
  })

  it('drops a message without a sender address', async () => {
    expect((await decode(fixtures.NO_FROM_MAIL)).message).toBeUndefined()
  })

  it('drops a message from the bot itself', async () => {
    expect((await decode(fixtures.SELF_MAIL)).message).toBeUndefined()
  })

  it('synthesizes an id when Message-ID is missing', async () => {
    const message = decoded(await decode(fixtures.NO_ID_MAIL, 42))
    expect(message.id).toBe('<42@example.com>')
  })

  it('carries In-Reply-To as the quote', async () => {
    const message = decoded(await decode(fixtures.REPLY_MAIL))
    expect(message.quote).toEqual({ id: '<orig@example.org>' })
  })

  it('carries References in the referrer', async () => {
    const message = decoded(await decode(fixtures.REPLY_MAIL))
    expect((message.referrer as MailReferrer).references).toEqual([
      '<root@example.org>',
      '<orig@example.org>',
    ])
  })

  it('uses Date as the message time and falls back to now when it is invalid', async () => {
    const valid = decoded(await decode(fixtures.TEXT_MAIL))
    expect(valid.time).toBe(Date.parse('2030-01-01T10:00:00Z'))
    const before = Date.now()
    const invalid = decoded(await decode(fixtures.BAD_DATE_MAIL))
    expect(invalid.time).toBeGreaterThanOrEqual(before)
    expect(invalid.time).toBeLessThanOrEqual(Date.now())
  })

  it('decodes a single attachment as a media element', async () => {
    const message = decoded(await decode(fixtures.ATTACH_ONLY_MAIL, 9))
    const files = elementsOf(message.content, 'file')
    expect(files).toHaveLength(1)
    if (files[0]?.type !== 'file') throw new Error('unreachable')
    expect(files[0].attrs.src).toBe(
      'satori:mail/bot@example.com/messages/9/attachments/0?box=INBOX',
    )
    expect(files[0].attrs.name).toBe('only.pdf')
  })

  it('decodes several attachments in MIME order', async () => {
    const message = decoded(await decode(fixtures.ATTACH_MAIL, 3))
    expect(elementsOf(message.content, 'img')).toHaveLength(1)
    const files = elementsOf(message.content, 'file')
    expect(files).toHaveLength(1)
    if (files[0]?.type !== 'file') throw new Error('unreachable')
    expect(files[0].attrs.name).toBe('report.pdf')
    expect(files[0].attrs.src).toContain('/attachments/1')
  })

  it('shows an inline related image both in HTML and as an attachment', async () => {
    const message = decoded(await decode(fixtures.RELATED_MAIL, 5))
    const images = elementsOf(message.content, 'img')
    expect(images).toHaveLength(2)
    const [inline, attachment] = images
    if (inline?.type !== 'img' || attachment?.type !== 'img')
      throw new Error('unreachable')
    expect(inline.attrs.src.startsWith('data:')).toBe(true)
    expect(attachment.attrs.src).toContain('/attachments/0')
  })

  it('decodes a nested message/rfc822 attachment as a file', async () => {
    const message = decoded(await decode(fixtures.NESTED_MAIL, 11))
    const files = elementsOf(message.content, 'file')
    expect(files).toHaveLength(1)
    if (files[0]?.type !== 'file') throw new Error('unreachable')
    expect(files[0].attrs.name).toBe('forwarded.eml')
  })

  it('delivers a bounce report as an ordinary message', async () => {
    const message = decoded(await decode(fixtures.REPORT_MAIL))
    expect(message.sender.id).toBe('MAILER-DAEMON@example.org')
    expect(message.chat.id).toBe('private:MAILER-DAEMON@example.org')
    expect(toText(message.content)).toContain('Status: 5.1.1')
  })

  it('falls back to a raw element when body and attachments are empty', async () => {
    const message = decoded(await decode(fixtures.NO_BODY_MAIL))
    expect(message.content.children).toHaveLength(1)
    expect(message.content.children[0]?.type).toBe('raw')
  })

  it('reports mentions.self from To, from Cc, and not at all', async () => {
    expect(decoded(await decode(fixtures.TEXT_MAIL)).mentions.self).toBe(true)
    expect(decoded(await decode(fixtures.RECIPIENTS_MAIL)).mentions.self).toBe(
      true,
    )
    expect(
      decoded(await decode(fixtures.UNRELATED_RECIPIENTS_MAIL)).mentions.self,
    ).toBe(false)
  })

  it('deduplicates mentions.users case-insensitively', async () => {
    const duplicate = fixtures.TEXT_MAIL.replace(
      'To: Bot <bot@example.com>',
      'To: Bob <bob@example.org>, ROBERT <BOB@example.org>, carol@example.org, bot@example.com',
    )
    const message = decoded(await decode(duplicate))
    expect(message.mentions.users.map((user) => user.id)).toEqual([
      'bob@example.org',
      'carol@example.org',
    ])
  })

  it('decodes chat, sender, referrer and raw coordinates', async () => {
    const message = decoded(await decode(fixtures.REPLY_TO_MAIL, 13))
    expect(message.chat).toEqual({
      id: 'private:list@example.org',
      type: 'direct',
      name: 'List',
    })
    expect(message.sender).toEqual({ id: 'list@example.org', name: 'List' })
    expect(message.id).toBe('<list@example.org>')
    expect(message.raw).toEqual({
      uid: 13,
      mailbox: 'INBOX',
      size: Buffer.byteLength(fixtures.REPLY_TO_MAIL),
    })
    expect(message.referrer).toMatchObject({
      address: 'list@example.org',
      messageId: '<list@example.org>',
      subject: 'A list message',
      replyTo: 'noreply@example.org',
      uid: 13,
      mailbox: 'INBOX',
    })
    expect(message.mentions.all).toBe(false)
  })
})
