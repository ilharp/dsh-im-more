/**
 * The Telegram adapter's barrel (not exported).
 * The package root is the platform plugin; this module is the adapter code the
 * platform plugin runs per bot, re-exported here for the tests.
 */
import * as Telegram from './types/index.ts'

export {
  TelegramBot,
  TelegramBot as default,
  type TelegramModes,
} from './bot.ts'
export { Config, type Config as TelegramConfig } from './config.ts'
export { TelegramApiError, classifyTelegramError } from './errors.ts'
export type { TelegramModeTypes } from './modes/shared.ts'
export type { TelegramRequestBody } from './request.ts'
export { deriveWebhookSecret, matchesWebhookSecret } from './secret.ts'
export { Internal } from './types/internal.ts'
export { Telegram }
