/** The Slack adapter's barrel (not exported); the package root is the platform plugin. */
export {
  Config,
  configError,
  routePath,
  type Config as SlackConfig,
  type SlackProtocol,
} from './config.ts'
export { SlackBot, SlackBot as default, type SlackModes } from './bot.ts'
export {
  classifyCode,
  classifySlackError,
  SlackApiError,
  SlackFatalError,
  type SlackApiErrorInit,
} from './errors.ts'
export {
  SlackIdentityError,
  verifyIdentity,
  type SlackIdentity,
} from './identity.ts'
export { escape, parseMrkdwn, unescape } from './mrkdwn.ts'
export {
  decodeEvent,
  decodeMessage,
  type SlackEnvelopeLike,
  type SlackFile,
  type SlackMessageLike,
  type SlackReferrer,
} from './decode.ts'
export {
  callApi,
  createSlackApi,
  downloadFile,
  ensureOk,
  finishUpload,
  isSlackFileUrl,
  putUploadBytes,
  retryAfterOf,
  startUpload,
  type SlackApi,
  type SlackEnvelope,
  type SlackMethod,
  type SlackParams,
  type SlackUploadedFile,
  type SlackUploadTicket,
} from './request.ts'
export {
  SLACK_LIMITS,
  type SlackDraft,
  type SlackMark,
  type SlackModeTypes,
  type SlackNode,
  type SlackPayload,
  type SlackRun,
} from './modes/shared.ts'
export { createMrkdwnMode } from './modes/mrkdwn.ts'
export { SlackSocketMode } from './transport/socket.ts'
export {
  SlackWebhook,
  matchesSignature,
  signatureOf,
} from './transport/webhook.ts'
export { Internal } from './types/internal.ts'
export * as Slack from './types/index.ts'
