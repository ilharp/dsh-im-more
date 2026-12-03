export { MailBot, MailBot as default, type MailModes } from './bot.ts'
export { addressOf, Config, type Config as MailConfig } from './config.ts'
export {
  attachmentKind,
  decodeMessage,
  type AttachmentKind,
  type MailDecoder,
  type MailReferrer,
  type MailSource,
} from './decode.ts'
export { classifyMailError, type SmtpFailure } from './errors.ts'
export {
  MediaStaging,
  type StagedMedia,
  type StagedMediaExtra,
} from './media.ts'
export { createHtmlMode } from './modes/html.ts'
export type {
  MailDraft,
  MailModeTypes,
  MailNode,
  MailPayload,
  MailPayloadAttachment,
} from './modes/shared.ts'
export { sendPayload, type MailSendDeps } from './send.ts'
export {
  ImapTransport,
  type ImapError,
  type ImapTransportOptions,
  type MailLogger,
} from './transport/imap.ts'
export { SMTP, type Attachment, type SendOptions } from './mail.ts'
