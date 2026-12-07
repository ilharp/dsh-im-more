import * as Wecom from './types.ts'

export { WecomBot, WecomBot as default, type WecomModes } from './bot.ts'
export {
  AES_KEY_CHARS,
  Config,
  TOKEN_MAX_CHARS,
  configError,
  routePath,
  type Config as WecomConfig,
} from './config.ts'
export {
  PKCS7_BLOCK_BYTES,
  WecomCryptoError,
  aesKeyOf,
  decryptPayload,
  matchesSignature,
  signatureOf,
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
  WecomApiError,
  classifyWecomError,
  isTokenFailure,
  isTokenFailureCode,
  verdictOfCode,
  type WecomApiErrorInit,
} from './errors.ts'
export { WecomIdentityError, verifyIdentity } from './identity.ts'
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
export { createMarkdownMode } from './modes/markdown.ts'
export {
  CARD_TITLE_FALLBACK,
  WECOM_LIMITS,
  assembleDraft,
  checkDraft,
  flattenNodes,
  hardCutBytes,
  nextTaskId,
  reportMovedMedia,
  serializeDraft,
  splitMarkdownBytes,
} from './modes/shared.ts'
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
  WecomXmlError,
  fieldsOf,
  parseMessageXml,
  parseXml,
  type XmlFields,
} from './xml.ts'
export { Wecom }
