/**
 * `@im-more/dsh-zulip`: a Zulip bot for the DeepSeek Harness IM subsystem.
 *
 * Mounting this plugin adds one `satori` bot (`zulip:<email>`) with the event-queue transport and the single `markdown`
 * mode. See `docs/platforms/zulip.md` for the bot setup and the platform's limits.
 */

import * as Zulip from './types/index.ts'

export {
  Config,
  type Config as ZulipConfig,
  type ZulipProtocol,
} from './config.ts'
export {
  StreamDirectory,
  ZulipBot,
  ZulipBot as default,
  type ZulipModes,
} from './bot.ts'
export {
  classifyZulipError,
  isPermanentRefusal,
  isQueueExpired,
  verdictOfCode,
  type ZulipVerdict,
} from './errors.ts'
export {
  botIdFromEmail,
  verifyIdentity,
  ZulipIdentityError,
  type ZulipIdentity,
} from './identity.ts'
export {
  chatOf,
  decodeEvent,
  decodeMessage,
  internalMediaSource,
  uploadPathId,
  type ZulipEvent,
  type ZulipReferrer,
} from './decode.ts'
export {
  decodeTokens,
  isImageName,
  splitQuote,
  type MarkdownDecodeOptions,
  type QuoteSplit,
} from './markdown.ts'
export {
  serveMedia,
  splitUploadPath,
  uploadMedia,
  type ZulipMediaDeps,
} from './media.ts'
export {
  assembleDraft,
  BREAK,
  byStreamTopicUrl,
  dmChatId,
  encodeHashComponent,
  escape,
  fenceFor,
  longestBacktickRun,
  mediaLabel,
  mediaNode,
  parseDmChatId,
  parseStreamChatId,
  quoteLines,
  renderUnits,
  serializeDraft,
  splitUnits,
  streamChatId,
  textNode,
  trimUnits,
  unescape,
  unitsOf,
  withMark,
  withoutLeadingBreaks,
  withoutTrailingBreaks,
  type StreamChat,
  type ZulipDraft,
  type ZulipMark,
  type ZulipModeOptions,
  type ZulipModeTypes,
  type ZulipNode,
  type ZulipPayload,
  type ZulipRun,
  type ZulipUnit,
} from './modes/shared.ts'
export { createMarkdownMode } from './modes/markdown.ts'
export {
  createZulipRequest,
  downloadTemporary,
  encodeForm,
  invoke,
  isAbortError,
  retryAfterOf,
  stringField,
  uploadBytes,
  ZulipApiError,
  type ZulipApiErrorInit,
  type ZulipRequest,
  type ZulipRequestConfig,
} from './request.ts'
export { EVENT_TYPES, ZulipQueue } from './queue.ts'
export {
  createReaction,
  deletePart,
  deleteReaction,
  getMessage,
  members,
  sendPayload,
} from './send.ts'
export { Internal } from './types/internal.ts'
export { Zulip }
