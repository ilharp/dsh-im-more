/**
 * Inbound decoding: one parsed message becomes one {@link InboundMessage}.
 *
 * The message is addressed to the sender's own mailbox (`chat.id = private:<address>`), the `Message-ID` is the
 * message identity (and the intake dedupe key), `In-Reply-To`/`References` become `quote`/`referrer`, and attachments
 * become media elements whose `src` is the bot's `satori:` attachment route. Messages sent by the bot itself are
 * skipped, because a copy arriving back in the mailbox would otherwise answer itself.
 */

import type {
  ChatRef,
  InboundMessage,
  UserRef,
} from '@deepseek-ai/cordis-plugin-im-core'
import { h } from '@deepseek-ai/satori-element'
import type { Element } from '@deepseek-ai/satori-element'
import type { AddressObject, EmailAddress, ParsedMail } from 'mailparser'
import type { Config } from './config.ts'
import { htmlToElements } from './html.ts'

/** Where one message was read from; the attachment route re-fetches by the same coordinates. */
export interface MailSource {
  uid: number
  mailbox: string
  size: number
}

/** Adapter-private context carried through `Target.referrer`. */
export interface MailReferrer {
  /** The sender's address (the `From:` mailbox), the chat this message belongs to. */
  address: string
  /** The message this one is, as delivered. */
  messageId: string
  subject?: string
  /** `Reply-To:`, when the message names another answer address. */
  replyTo?: string
  /** `References:`, oldest first, as `<…>` values. */
  references?: string[]
  /** IMAP UID this message was read at (attachment route). */
  uid: number
  /** Mailbox this message was read from. */
  mailbox: string
}

/** The part of the bot inbound decoding uses. */
export interface MailDecoder {
  readonly selfId: string
  readonly config: Config
  getInternalUrl(path: string, init?: Record<string, string>): string
  /** Reports a dropped `<sub>`/`<sup>`; optional so decoding needs no logger. */
  readonly log?: (message: string) => void
}

/** Which media element an attachment's MIME type maps to. */
export type AttachmentKind = 'img' | 'audio' | 'video' | 'file'

/**
 * The element kind of one attachment.
 * @param mime - the attachment's MIME type.
 * @returns the vocabulary tag the attachment is shown as.
 */
export function attachmentKind(mime: string): AttachmentKind {
  const type = mime.split(';')[0]?.trim().toLowerCase() ?? ''
  if (type.startsWith('image/')) return 'img'
  if (type.startsWith('audio/')) return 'audio'
  if (type.startsWith('video/')) return 'video'
  return 'file'
}

/** Every address of the given headers, groups expanded; entries without an address are dropped. */
function addressesOf(
  ...headers: (AddressObject | AddressObject[] | undefined)[]
): EmailAddress[] {
  const out: EmailAddress[] = []
  for (const header of headers) {
    if (header === undefined) continue
    for (const object of Array.isArray(header) ? header : [header]) {
      for (const item of object.value) {
        const list = item.group ?? [item]
        for (const address of list) {
          if (address.address) out.push(address)
        }
      }
    }
  }
  return out
}

/** `References:` as a list of `<…>` values (mailparser gives a string for a single reference). */
function referencesOf(mail: ParsedMail): string[] {
  if (mail.references === undefined) return []
  return Array.isArray(mail.references)
    ? [...mail.references]
    : [mail.references]
}

/** A stable id for a message that carries no `Message-ID`. */
function synthesizedId(uid: number, selfId: string): string {
  const at = selfId.lastIndexOf('@')
  return `<${uid}@${at < 0 ? selfId : selfId.slice(at + 1)}>`
}

/** The display name of an address, when it has one. */
function nameOf(address: EmailAddress): string | undefined {
  const name = address.name.trim()
  return name === '' ? undefined : name
}

/** Media elements of the message's attachments, in MIME order, served by the attachment route. */
function attachmentElements(
  bot: MailDecoder,
  mail: ParsedMail,
  source: MailSource,
): Element[] {
  return mail.attachments.map((attachment, index) => {
    const kind = attachmentKind(attachment.contentType)
    const filename = attachment.filename ?? `attachment-${index + 1}`
    const src = bot.getInternalUrl(
      `/messages/${source.uid}/attachments/${index}`,
      { box: source.mailbox },
    )
    switch (kind) {
      case 'img':
        return h('img', {
          src,
          ...(attachment.filename === undefined
            ? {}
            : { alt: attachment.filename }),
        })
      case 'audio':
        return h('audio', { src, name: filename })
      case 'video':
        return h('video', { src, name: filename })
      case 'file':
        return h('file', { src, name: filename })
    }
  })
}

/** The body elements of one message: the HTML traversal, or the plain text part, plus the attachments. */
function bodyElements(
  bot: MailDecoder,
  mail: ParsedMail,
  source: MailSource,
): Element[] {
  const body: Element[] = []
  if (!mail.html) {
    const text = mail.text ?? ''
    if (text !== '') body.push(h.text(text))
  } else {
    const log = bot.log
    body.push(
      ...htmlToElements(
        mail.html,
        log === undefined
          ? {}
          : {
              onSubscript: () => {
                log(
                  'mail: dropped <sub>/<sup>, the vocabulary has no subscript',
                )
              },
            },
      ),
    )
  }
  body.push(...attachmentElements(bot, mail, source))
  return body
}

/**
 * Decode one parsed message.
 *
 * @param bot - the adapter the message arrived for (identity, mailbox, `satori:` route base).
 * @param mail - the parsed MIME message.
 * @param source - the IMAP coordinates the message was read at.
 * @returns the inbound message, or `undefined` when the message cannot be routed (no sender address, or the bot's
 * own message).
 */
export function decodeMessage(
  bot: MailDecoder,
  mail: ParsedMail,
  source: MailSource,
): InboundMessage | undefined {
  const from = mail.from?.value[0]
  if (from?.address === undefined || from.address === '') {
    bot.log?.('mail: dropped a message without a sender address')
    return undefined
  }
  if (from.address.toLowerCase() === bot.selfId.toLowerCase()) {
    bot.log?.(
      `mail: dropped a message from the bot's own address (${from.address})`,
    )
    return undefined
  }

  const address = from.address
  const name = nameOf(from)
  const messageId = mail.messageId ?? synthesizedId(source.uid, bot.selfId)
  const replyTo = mail.replyTo?.value[0]?.address
  const references = referencesOf(mail)
  const body = bodyElements(bot, mail, source)
  // Content must never be empty; a structural-only message becomes one `<raw>` child.
  const content = h(
    'message',
    {},
    ...(body.length === 0
      ? [
          h(
            'raw',
            {
              platform: 'mail',
              type: 'message',
              data: {
                messageId,
                contentType: mail.headers.get('content-type'),
              },
            },
            h.text(''),
          ),
        ]
      : body),
  )

  const recipients = addressesOf(mail.to, mail.cc)
  const seen = new Set<string>()
  const users: UserRef[] = []
  let mentionsSelf = false
  for (const recipient of recipients) {
    if (recipient.address === undefined) continue
    const lower = recipient.address.toLowerCase()
    if (lower === bot.selfId.toLowerCase()) {
      mentionsSelf = true
      continue
    }
    if (seen.has(lower)) continue
    seen.add(lower)
    const recipientName = nameOf(recipient)
    users.push({
      id: recipient.address,
      ...(recipientName === undefined ? {} : { name: recipientName }),
    })
  }

  const chat: ChatRef = {
    id: `private:${address}`,
    type: 'direct',
    ...(name === undefined ? {} : { name }),
  }
  const sender: UserRef = {
    id: address,
    ...(name === undefined ? {} : { name }),
  }
  const referrer: MailReferrer = {
    address,
    messageId,
    ...(mail.subject === undefined ? {} : { subject: mail.subject }),
    ...(replyTo === undefined ? {} : { replyTo }),
    ...(references.length === 0 ? {} : { references }),
    uid: source.uid,
    mailbox: source.mailbox,
  }

  return {
    id: messageId,
    chat,
    sender,
    content,
    ...(mail.inReplyTo === undefined ? {} : { quote: { id: mail.inReplyTo } }),
    mentions: { self: mentionsSelf, all: false, users },
    time: mail.date === undefined ? Date.now() : +mail.date,
    referrer,
    raw: { uid: source.uid, mailbox: source.mailbox, size: source.size },
  }
}
