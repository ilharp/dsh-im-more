import * as Dingtalk from './types/index.ts'

export {
  DingtalkBot,
  DingtalkBot as default,
  type DingtalkModes,
} from './bot.ts'
export {
  Config,
  configError,
  routePath,
  type Config as DingtalkConfig,
  type DingtalkProtocol,
} from './config.ts'
export { decodeMessage, type DingtalkReferrer } from './decode.ts'
export {
  DingtalkApiError,
  classifyDingtalkError,
  isAuthFailure,
  isAuthRefusal,
  isCredentialRefusal,
  verdictOfCode,
  type DingtalkApiErrorInit,
} from './errors.ts'
export { Internal } from './internal.ts'
export {
  downloadUrlOf,
  mediaSource,
  mediaTypeOf,
  uploadMedia,
  type DingtalkMediaUploadAnswer,
} from './media.ts'
export { createMarkdownMode } from './modes/markdown.ts'
export {
  DINGTALK_LIMITS,
  ZERO_WIDTH,
  assembleDraft,
  checkDraft,
  escape,
  fileTypeOf,
  mediaNode,
  serializeDraft,
  titleOf,
  unescape,
  type DingtalkDraft,
  type DingtalkMedia,
  type DingtalkMediaKind,
  type DingtalkModeTypes,
  type DingtalkNode,
  type DingtalkPayload,
} from './modes/shared.ts'
export {
  endpointOf,
  invoke,
  type DingtalkBase,
  type DingtalkRequestBody,
} from './request.ts'
export { deletePart, sendPayload, type DingtalkSendDeps } from './send.ts'
export { AccessTokenCache, type DingtalkAccessToken } from './token.ts'
export {
  CALLBACK_TOPIC,
  CLIENT_USER_AGENT,
  DingtalkStream,
  type AckCode,
  type DingtalkAck,
  type DingtalkConnection,
  type DingtalkFrame,
} from './transport/stream.ts'
export {
  DingtalkWebhook,
  TIMESTAMP_WINDOW_MS,
  matchesSign,
  signOf,
} from './transport/webhook.ts'
export { Dingtalk }
