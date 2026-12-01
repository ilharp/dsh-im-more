/**
 * Public surface of the Discord adapter: the plugin class, its configuration, the REST transport, the Gateway client,
 * the mode, the error types, and the whole generated Discord API type tree.
 */

export { DiscordBot, DiscordBot as default, type DiscordModes } from './bot.ts'
export {
  Config,
  defaultIntents,
  type Config as DiscordConfig,
  type DiscordStreamConfig,
  type DiscordWsConfig,
} from './config.ts'
export {
  chatOf,
  decodeDispatch,
  decodeMessage,
  encodeEmoji,
  type DiscordReferrer,
} from './decode.ts'
export {
  DiscordApiError,
  DiscordConfigError,
  DiscordIdentityError,
  classifyDiscordError,
  type DiscordApiErrorInit,
} from './errors.ts'
export { DiscordGateway } from './gateway.ts'
export { decodeSelf, verifyIdentity } from './identity.ts'
export {
  createMarkdownMode,
  type MarkdownModeOptions,
} from './modes/markdown.ts'
export {
  CONTENT_LIMIT,
  assembleDrafts,
  checkDraft,
  sanitize,
  sanitizeCode,
  serializeDraft,
  splitContent,
  type DiscordDraft,
  type DiscordModeTypes,
  type DiscordNode,
  type DiscordPayload,
} from './modes/shared.ts'
export {
  createDiscordRequest,
  endpointUrl,
  fetchCdn,
  invoke,
  normalizeApiBaseUrl,
  type DiscordRequest,
  type DiscordRequestConfig,
} from './request.ts'
export {
  createReaction,
  deletePart,
  deleteReaction,
  editPayload,
  getMessage,
  members,
  sendPayload,
  type DiscordSendDeps,
} from './send.ts'
export * as Discord from './types/index.ts'
export { Internal } from './types/internal.ts'
