/**
 * `@im-more/dsh-dingtalk`: a DingTalk internal-application robot for the DeepSeek Harness IM subsystem.
 *
 * Mounting this plugin adds one `satori` bot (`dingtalk:<appkey>`) with a Stream Mode or HTTP-callback transport and the
 * single `markdown` mode. See `docs/platforms/dingtalk.md` for the application setup and the platform's limits.
 */

import * as Dingtalk from './types/index.ts'

export {
  Config,
  configError,
  routePath,
  type Config as DingtalkConfig,
  type DingtalkProtocol,
} from './config.ts'
export {
  DingtalkBot,
  DingtalkBot as default,
  type DingtalkModes,
} from './bot.ts'
export { decodeMessage, type DingtalkReferrer } from './decode.ts'
export {
  classifyDingtalkError,
  DingtalkApiError,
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
export {
  assembleDraft,
  checkDraft,
  DINGTALK_LIMITS,
  escape,
  fileTypeOf,
  mediaNode,
  serializeDraft,
  titleOf,
  unescape,
  ZERO_WIDTH,
  type DingtalkDraft,
  type DingtalkMedia,
  type DingtalkMediaKind,
  type DingtalkModeTypes,
  type DingtalkNode,
  type DingtalkPayload,
} from './modes/shared.ts'
export { createMarkdownMode } from './modes/markdown.ts'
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
  matchesSign,
  signOf,
  TIMESTAMP_WINDOW_MS,
} from './transport/webhook.ts'
export { Dingtalk }
