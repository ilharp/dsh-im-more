import { Context } from '@deepseek-ai/cordis'
import { Satori } from '@deepseek-ai/cordis-plugin-im-core'
import { renderContent } from '@deepseek-ai/cordis-plugin-im-core/testing'
import type { RenderedContent } from '@deepseek-ai/cordis-plugin-im-core/testing'
import type { Fragment } from '@deepseek-ai/satori-element'
import { Config, MailBot } from '../src/adapter.ts'
import type { MailConfig } from '../src/adapter.ts'

/** The smallest valid configuration; schemastery fills the rest. */
export const BASE_CONFIG = {
  username: 'bot@example.com',
  password: 'secret',
  imap: { host: 'imap.example.com' },
  smtp: { host: 'smtp.example.com' },
} as MailConfig

/** A direct chat with a real address, so payloads show the recipient a release would. */
export const DIRECT_TARGET = {
  chat: { id: 'private:alice@example.org', type: 'direct' as const },
}

/**
 * Mount one adapter on a fresh context without a transport (no network).
 * @param overrides - configuration fields to replace.
 * @param options - `deterministicUpload: false` keeps the real `upload` (staging) instead of offline keys.
 * @returns the context, the bot and its validated configuration.
 */
export async function mountMail(
  overrides: Partial<MailConfig> = {},
  options: { deterministicUpload?: boolean } = {},
) {
  const ctx = new Context()
  await ctx.plugin(Satori)
  const config = Config({ ...BASE_CONFIG, ...overrides })
  const bot = new MailBot(ctx, config)
  // Deterministic keys so corpus goldens and conformance render the same payloads every run.
  if (options.deterministicUpload !== false) {
    bot.upload = async (ref) => ({ key: `mail-media:${ref.kind}:${ref.src}` })
  }
  return { ctx, bot, config }
}

/**
 * Render content through the `html` mode without publishing it.
 * @param bot - the adapter to render for.
 * @param content - the content tree.
 * @returns the payloads, the draft and the render report.
 */
export function renderWith(
  bot: MailBot,
  content: Fragment,
): Promise<RenderedContent> {
  return renderContent(bot, content, {
    target: DIRECT_TARGET,
    mode: bot.modes.html,
  })
}
