/** Public surface of the Milky adapter: the plugin class, its configuration, the API client and the error types. */

export { MilkyBot, MilkyBot as default, type MilkyModes } from './bot.ts'
export {
  Config,
  type Config as MilkyConfig,
  type MilkyWsConfig,
} from './config.ts'
export type { MilkyReferrer } from './decode.ts'
export {
  MilkyApiError,
  MilkyConfigError,
  MilkyIdentityError,
  classifyMilkyError,
} from './errors.ts'
export {
  chatIdOf,
  chatRefOf,
  decodeChatId,
  decodeFilePartId,
  decodeMessageId,
  filePartIdOf,
  messageIdOf,
  type MilkyChatId,
  type MilkyFilePartId,
  type MilkyMessageId,
  type MilkyScene,
} from './ids.ts'
export { Internal } from './internal.ts'
export {
  createMilkyTextMode,
  type MilkyDraft,
  type MilkyMediaKind,
  type MilkyMessageDraft,
  type MilkyModeTypes,
  type MilkyNode,
  type MilkyPayload,
} from './modes/text.ts'
export {
  eventUrl,
  milkyOrigin,
  normalizeEndpoint,
  type MilkyRequest,
} from './request.ts'
