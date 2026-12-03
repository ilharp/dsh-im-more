import * as Wecom from './types.ts'

export { WecomBot, WecomBot as default, type WecomModes } from './bot.ts'
export {
  AES_KEY_CHARS,
  Config,
  configError,
  routePath,
  TOKEN_MAX_CHARS,
  type Config as WecomConfig,
} from './config.ts'
export {
  aesKeyOf,
  decryptPayload,
  matchesSignature,
  PKCS7_BLOCK_BYTES,
  signatureOf,
  WecomCryptoError,
  type DecryptedPayload,
} from './crypto.ts'
export {
  chatOf,
  decodeMessage,
  decodeTemplateCardEvent,
  locationText,
  mediaSource,
  senderOf,
  type WecomCardReferrer,
  type WecomReferrer,
} from './decode.ts'
export {
  classifyWecomError,
  isTokenFailure,
  isTokenFailureCode,
  verdictOfCode,
  WecomApiError,
  type WecomApiErrorInit,
} from './errors.ts'
export { verifyIdentity, WecomIdentityError } from './identity.ts'
export {
  Internal,
  type AgentGetAnswer,
  type AppchatSendInput,
  type MediaUploadAnswer,
  type MessageSendAnswer,
  type UpdateTemplateCardInput,
  type UserGetAnswer,
  type WecomStatusAnswer,
  type WecomTokenAnswer,
} from './internal.ts'
export {
  MEDIA_LIFETIME_MS,
  mediaTypeOf,
  serveMedia,
  uploadMedia,
} from './media.ts'
export type {
  TemplateCard,
  TemplateCardButton,
  WecomCardButton,
  WecomDraft,
  WecomMediaKind,
  WecomModeTypes,
  WecomNode,
  WecomPayload,
} from './modes/shared.ts'
export {
  assembleDraft,
  CARD_TITLE_FALLBACK,
  checkDraft,
  flattenNodes,
  hardCutBytes,
  nextTaskId,
  reportMovedMedia,
  serializeDraft,
  splitMarkdownBytes,
  WECOM_LIMITS,
} from './modes/shared.ts'
export { createMarkdownMode } from './modes/markdown.ts'
export {
  download,
  endpointOf,
  invoke,
  type WecomRequestConfig,
  type WecomRequestEndpoint,
} from './request.ts'
export { deletePart, members, sendPayload, type WecomSendDeps } from './send.ts'
export { AccessTokenCache } from './token.ts'
export {
  WecomWebhook,
  type WebHandlerRoute,
  type WebServerLike,
} from './transport/webhook.ts'
export {
  fieldsOf,
  parseMessageXml,
  parseXml,
  WecomXmlError,
  type XmlFields,
} from './xml.ts'
export { Wecom }
