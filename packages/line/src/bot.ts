import type { Context } from '@deepseek-ai/cordis'
import { Adapter, PlatformError } from '@deepseek-ai/cordis-plugin-im-core'
import type {
  ChatRef,
  MembersPage,
  Mode,
  PrepareContext,
  ResolvedResource,
  ResourceKind,
  ResourceRef,
  SendContext,
  SentPart,
  Target,
} from '@deepseek-ai/cordis-plugin-im-core'
import { Config, configError, publicBase, routePath } from './config.ts'
import { classifyLineError } from './errors.ts'
import { verifyIdentity } from './identity.ts'
import { serveMessageContent } from './media.ts'
import type { LineModeTypes, LinePayload } from './modes/shared.ts'
import { refuseThreadChat } from './modes/shared.ts'
import { createTextMode } from './modes/text.ts'
import type { LineRequest } from './request.ts'
import { members, sendPayload } from './send.ts'
import { LineMediaRoute, MediaStaging } from './transport/media.ts'
import { LineWebhook } from './transport/webhook.ts'
import type { WebServerLike } from './transport/webhook.ts'
// The migrated declarations register their typed methods on `Internal` when they are imported.
import './types/index.ts'
import type { BotInfoResponse } from './types/index.ts'
import { Internal } from './types/internal.ts'

/** The single mode this adapter always registers. */
export interface LineModes {
  [mode: string]: Mode<LineModeTypes>
  text: Mode<LineModeTypes>
}

/** Message of any caught value, for a log line. */
function messageOf(error: unknown): string {
  return error instanceof Error ? error.message : String(error)
}

/** Whether a resource source is a public HTTPS URL LINE can fetch itself. */
function isHttpsSource(src: string): boolean {
  try {
    return new URL(src).protocol === 'https:'
  } catch {
    // Not a URL at all (`data:`, `file:`, a bare path): those forms are fetched and staged instead.
    return false
  }
}

/**
 * LINE Messaging API adapter.
 *
 * The channel is identified by configuration (`selfId`), confirmed with `getBotInfo` on connect. The webhook is the
 * only transport, `text` is the only mode, and every send is a push: a reply token lives one minute and is single-use,
 * while a turn may run for minutes. Outbound media is staged in memory and served from a public route, because the
 * platform accepts media only as HTTPS URLs it fetches itself.
 */
export class LineBot extends Adapter<Config, LineModes> {
  /** The adapter needs the Satori service and the isolated `http` service. */
  static override inject = ['satori', 'http']
  /** The Loader applies this schema to a profile row's `config` before the constructor runs. */
  static readonly Config = Config

  readonly modes: LineModes = { text: createTextMode() }
  readonly modeOrder = ['text'] as const

  /** Endpoints shared by the API client and the content download. */
  readonly request: LineRequest
  /** Full typed Messaging API surface registered by the vendored declarations. */
  override readonly internal: Internal
  /** Outbound media bytes, served from the public media route. */
  readonly staging: MediaStaging

  private webhook: LineWebhook | undefined
  private mediaRoute: LineMediaRoute | undefined

  constructor(ctx: Context, config: Config) {
    super(ctx, config, {
      id: `line:${config.selfId}`,
      platform: 'line',
      adapter: 'line',
    })
    // `bot.id` has to be fixed at construction, so the channel is configured rather than discovered; `connect` proves
    // the token belongs to it.
    this.selfId = config.selfId
    this.request = { ctx, config }
    this.internal = new Internal(this.request)
    this.staging = new MediaStaging(
      publicBase(config.publicUrl),
      routePath(config.media.path),
    )
    this.defineInternalRoute('/assets/:messageId', async ({ params }) =>
      serveMessageContent(this, params.messageId),
    )
  }

  override async connect(): Promise<void> {
    const invalid = configError(this.config)
    if (invalid !== undefined) {
      this.ctx.logger.error('line: connect failed: %s', invalid.message)
      throw invalid
    }
    const webServer = this.ctx.get('webServer') as WebServerLike | undefined
    if (webServer === undefined) {
      const error = new Error(
        'line: this adapter needs a profile-provided webServer; LINE has only the webhook transport, so add a webServer row to the profile and make publicUrl reachable from the internet',
      )
      this.ctx.logger.error(error.message)
      throw error
    }
    try {
      const info: BotInfoResponse = await this.internal.getBotInfo()
      this.selfId = verifyIdentity(this.config.selfId, info)
      this.user = { id: info.userId, name: info.displayName, isBot: true }
      const webhook = new LineWebhook(this, webServer)
      const mediaRoute = new LineMediaRoute(this, webServer)
      webhook.start()
      try {
        mediaRoute.start()
      } catch (error) {
        webhook.stop()
        throw error
      }
      try {
        await webhook.announce()
      } catch (error) {
        mediaRoute.stop()
        throw error
      }
      this.webhook = webhook
      this.mediaRoute = mediaRoute
      this.online()
    } catch (error) {
      // `Bot.start` only stores a connect failure on `bot.error`, so log it here.
      this.ctx.logger.error('line: connect failed: %s', messageOf(error))
      throw error
    }
  }

  override async disconnect(): Promise<void> {
    const webhook = this.webhook
    const mediaRoute = this.mediaRoute
    this.webhook = undefined
    this.mediaRoute = undefined
    webhook?.stop()
    mediaRoute?.stop()
  }

  /**
   * Turn one outbound attachment into the key a message object carries.
   *
   * A public HTTPS source is passed through untouched: LINE fetches it, so the bytes never enter this process. Every
   * other source (`data:`, `base64:`, `satori:`, `file:`, plain HTTP) is fetched and staged on the public media route.
   */
  override async upload(
    ref: ResourceRef,
    _scope: string,
    ctx: PrepareContext,
  ): Promise<ResolvedResource> {
    if (isHttpsSource(ref.src)) {
      return {
        key: ref.src,
        extra: { name: ref.meta.name, mime: ref.meta.mime },
      }
    }
    let fetched: Awaited<ReturnType<PrepareContext['fetch']>>
    try {
      fetched = await ctx.fetch(ref.src, ctx.signal)
    } catch (error) {
      // The bytes never reached a request: a source that cannot be read is a request-level failure, published: no.
      if (ctx.signal.aborted) throw error
      throw new PlatformError(
        'invalid',
        `line: media source ${ref.src} could not be read: ${messageOf(error)}`,
        { published: 'no', cause: error },
      )
    }
    const mime = ref.meta.mime ?? fetched.mime
    const name = ref.meta.name ?? fetched.name
    const key = this.staging.stage({
      data: fetched.data,
      ...(mime === undefined ? {} : { mime }),
      ...(name === undefined ? {} : { name }),
    })
    return {
      key,
      extra: {
        ...(name === undefined ? {} : { name }),
        ...(mime === undefined ? {} : { mime }),
        size: fetched.data.byteLength,
      },
    }
  }

  override resourceScope(target: Target, _kind: ResourceKind): string {
    refuseThreadChat(target)
    return this.id
  }

  override async sendPayload(
    payload: unknown,
    target: Target,
    ctx: SendContext,
  ): Promise<SentPart> {
    return await sendPayload(
      { internal: this.internal },
      payload as LinePayload,
      target,
      ctx,
    )
  }

  override async members(
    chat: ChatRef,
    cursor?: string,
    limit?: number,
  ): Promise<MembersPage> {
    return await members({ internal: this.internal }, chat, cursor, limit)
  }

  override classify(error: unknown) {
    return classifyLineError(error)
  }
}

export { Config }

export default LineBot
