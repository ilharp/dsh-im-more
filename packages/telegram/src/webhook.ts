import type { IncomingMessage, ServerResponse } from 'node:http'
import type { TelegramBot } from './bot.ts'
import { decodeUpdate } from './decode.ts'
import { ALLOWED_UPDATES } from './polling.ts'
import { deriveWebhookSecret, matchesWebhookSecret } from './secret.ts'
import type { Update } from './types/index.ts'

/** The part of `ctx.webServer` this adapter uses. */
interface WebServerLike {
  register(route: {
    kind: 'exact'
    path: string
    auth: 'anonymous'
    handler: (
      request: IncomingMessage,
      response: ServerResponse,
    ) => void | Promise<void>
  }): () => void
}

/** Header Telegram echoes the configured secret token in. */
const SECRET_HEADER = 'x-telegram-bot-api-secret-token'

/** Route path Telegram posts to: leading slash, no trailing slash. */
function routePath(path: string): string {
  const withSlash = path.startsWith('/') ? path : `/${path}`
  return withSlash.length > 1 ? withSlash.replace(/\/+$/, '') : withSlash
}

/** One request's bounded body. */
async function readBody(
  request: IncomingMessage,
  limit: number,
): Promise<string | undefined> {
  const chunks: Buffer[] = []
  let size = 0
  for await (const chunk of request) {
    const buffer = Buffer.isBuffer(chunk)
      ? chunk
      : Buffer.from(chunk as Uint8Array)
    size += buffer.byteLength
    if (size > limit) return undefined
    chunks.push(buffer)
  }
  return Buffer.concat(chunks).toString('utf8')
}

/**
 * Webhook transport over the profile's `ctx.webServer`.
 *
 * The route is anonymous at the Web server layer and authenticated by
 * Telegram's secret-token header, whose value the adapter derives from the
 * Bot API token. `connect` registers the route and calls `setWebhook`, so a
 * profile without `webServer` fails with an actionable message instead of
 * silently receiving nothing.
 */
export class TelegramWebhook {
  private dispose: (() => void) | undefined

  constructor(private readonly bot: TelegramBot) {}

  /** Register the route and point Telegram at it. */
  async start(): Promise<void> {
    const webServer = this.bot.ctx.get('webServer') as WebServerLike | undefined
    if (webServer === undefined) {
      throw this.failStart(
        'telegram: the webhook transport needs a profile-provided webServer; use transport "polling" instead',
      )
    }
    const publicUrl = this.bot.config.webhook.publicUrl
    if (publicUrl === undefined || publicUrl === null || publicUrl === '') {
      throw this.failStart(
        'telegram: webhook.publicUrl is required for the webhook transport',
      )
    }
    const url = new URL(publicUrl)
    if (url.protocol !== 'https:') {
      throw this.failStart(
        'telegram: webhook.publicUrl must be an https URL (Telegram refuses plain HTTP webhooks)',
      )
    }
    const path = routePath(this.bot.config.webhook.path)
    this.dispose = webServer.register({
      kind: 'exact',
      path,
      auth: 'anonymous',
      handler: (request, response) => this.handle(request, response),
    })
    try {
      await this.bot.internal.setWebhook({
        url: `${publicUrl.replace(/\/+$/, '')}${path}`,
        secret_token: deriveWebhookSecret(this.bot.config.token),
        drop_pending_updates: this.bot.config.dropPendingUpdates,
        allowed_updates: [...ALLOWED_UPDATES],
      })
    } catch (error) {
      this.dispose()
      this.dispose = undefined
      this.bot.ctx.logger.error(
        'telegram: setWebhook failed: %s',
        error instanceof Error ? error.message : String(error),
      )
      throw error
    }
    this.bot.online()
  }

  /** Release the route. The webhook itself stays registered so Telegram keeps retrying. */
  async stop(): Promise<void> {
    this.dispose?.()
    this.dispose = undefined
  }

  /**
   * Log a fatal start failure before the caller throws it, because `Bot.start`
   * only stores a connect failure on `bot.error`.
   *
   * @param message - error text that also names the corrective action.
   * @returns the error for the caller to throw.
   */
  private failStart(message: string): Error {
    this.bot.ctx.logger.error(message)
    return new Error(message)
  }

  private async handle(
    request: IncomingMessage,
    response: ServerResponse,
  ): Promise<void> {
    try {
      if (request.method !== 'POST') {
        response.writeHead(405, { allow: 'POST' })
        response.end()
        return
      }
      const expected = deriveWebhookSecret(this.bot.config.token)
      const received = request.headers[SECRET_HEADER]
      if (
        !matchesWebhookSecret(
          expected,
          typeof received === 'string' ? received : undefined,
        )
      ) {
        response.writeHead(401)
        response.end()
        return
      }
      const body = await readBody(request, this.bot.config.webhook.maxBodyBytes)
      if (body === undefined) {
        response.writeHead(413)
        response.end()
        return
      }
      const update = JSON.parse(body) as Update
      const session = decodeUpdate(this.bot, update)
      if (session !== undefined) await this.bot.receive(session)
      response.writeHead(200, { 'content-type': 'text/plain' })
      response.end('OK')
    } catch (error) {
      this.bot.ctx.logger.warn(
        'telegram: webhook delivery failed: %s',
        error instanceof Error ? error.message : String(error),
      )
      if (!response.headersSent) response.writeHead(500)
      response.end()
    }
  }
}
