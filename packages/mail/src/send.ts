import { PlatformError } from '@deepseek-ai/cordis-plugin-im-core'
import type {
  SendContext,
  SentPart,
  Target,
} from '@deepseek-ai/cordis-plugin-im-core'
import type { Config } from './config.ts'
import type { MediaStaging } from './media.ts'
import { refuseThreadChat, type MailPayload } from './modes/shared.ts'
import type { Attachment, SendOptions, SMTP } from './mail.ts'

/** Everything `sendPayload` needs from the adapter. */
export interface MailSendDeps {
  readonly config: Config
  readonly staging: MediaStaging
  readonly smtp: SMTP
}

/**
 * Publish one logical message as one SMTP transaction.
 *
 * The staged bytes are read before sending and released only after the server accepted the message, so a failed or
 * retried send still finds them. `confirmed` means the server answered `2xx` to `DATA` — the message left this host,
 * not that its recipient ever receives it.
 *
 * @param deps - staging and the SMTP transport.
 * @param payload - the serialized message.
 * @param _target - the chat being published to (the payload already names its recipient).
 * @param _ctx - send context (the quote is already part of the payload).
 * @returns the published part; `id` is nodemailer's generated `Message-ID`.
 */
export async function sendPayload(
  deps: MailSendDeps,
  payload: MailPayload,
  target: Target,
  _ctx: SendContext,
): Promise<SentPart> {
  refuseThreadChat(target)
  const attachments: Attachment[] = []
  for (const attachment of payload.attachments) {
    const staged = deps.staging.get(attachment.key)
    if (staged === undefined) {
      throw new PlatformError(
        'invalid',
        `mail: the attachment "${attachment.filename}" is no longer staged, nothing was sent`,
        { published: 'no' },
      )
    }
    attachments.push({
      filename: attachment.filename,
      content: Buffer.from(staged.data),
      contentType: attachment.contentType,
      ...(attachment.cid === undefined ? {} : { cid: attachment.cid }),
    })
  }
  const options: SendOptions = {
    to: payload.to,
    subject: payload.subject,
    html: payload.html,
    text: payload.text,
    ...(payload.inReplyTo === undefined
      ? {}
      : { inReplyTo: payload.inReplyTo }),
    ...(payload.references === undefined
      ? {}
      : { references: payload.references }),
    ...(attachments.length === 0 ? {} : { attachments }),
  }
  const id = await deps.smtp.send(options)
  // The server already accepted the body, so an answer without a Message-ID is a published outcome, not a refusal.
  if (!id) {
    throw new PlatformError(
      'invalid',
      'mail: the server accepted the message without a Message-ID',
      {
        published: 'unknown',
      },
    )
  }
  for (const attachment of payload.attachments)
    deps.staging.take(attachment.key)
  return {
    id,
    kind: 'message',
    time: Date.now(),
    referrer: { address: payload.to, messageId: id, subject: payload.subject },
  }
}
