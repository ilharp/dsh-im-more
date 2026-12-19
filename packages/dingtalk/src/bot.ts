import type { Context } from '@deepseek-ai/cordis'
import { Adapter } from '@deepseek-ai/cordis-plugin-im-core'
import type {
  Mode,
  PrepareContext,
  ResolvedResource,
  ResourceKind,
  ResourceRef,
  SendContext,
  SentPart,
  Target,
} from '@deepseek-ai/cordis-plugin-im-core'
import { Config, configError } from './config.ts'
import { classifyDingtalkError } from './errors.ts'
import { Internal } from './internal.ts'
import { downloadUrlOf, uploadMedia } from './media.ts'
import { createMarkdownMode } from './modes/markdown.ts'
import type { DingtalkModeTypes } from './modes/shared.ts'
import { refuseThreadChat } from './modes/shared.ts'
import { deletePart, sendPayload } from './send.ts'
import { AccessTokenCache } from './token.ts'
import { DingtalkStream } from './transport/stream.ts'
import { DingtalkWebhook } from './transport/webhook.ts'
// The migrated declarations register their typed methods on `Internal` when they are imported.
import './types/index.ts'

/** The single mode this adapter always registers. */
export interface DingtalkModes {
  [mode: string]: Mode<DingtalkModeTypes>
  markdown: Mode<DingtalkModeTypes>
}

/** A transport `connect` starts and `disconnect` stops. */
interface DingtalkTransport {
  start(): Promise<void>
  stop(): Promise<void>
}

/** Message of any caught value, for a log line. */
function messageOf(error: unknown): string {
  return error instanceof Error ? error.message : String(error)
}

/**
 * DingTalk robot adapter.
 *
 * Identity is the configured `appkey` (DingTalk exposes no robot user id to look up), Stream Mode and the HTTP callback
 * are the two transports, and `markdown` is the only mode: `sampleMarkdown` is the one body template the upstream adapter
 * ever produced, and an ActionCard's buttons are all jump links. Media goes out as its own message, because a DingTalk
 * message carries one media item.
 */
export class DingtalkBot extends Adapter<Config, DingtalkModes> {
  /** The adapter needs the Satori service and the isolated `http` service. */
  static override inject = ['satori', 'http']
  /** The Loader applies this schema to a profile row's `config` before the constructor runs. */
  static readonly Config = Config

  readonly modes: DingtalkModes
  readonly modeOrder = ['markdown'] as const

  /** Full typed REST surface registered by the migrated declarations. */
  override readonly internal: Internal
  /** The application `accessToken` every `/v1.0/*` request carries. */
  readonly tokens: AccessTokenCache

  private transport: DingtalkTransport | undefined

  constructor(ctx: Context, config: Config) {
    super(ctx, config, {
      id: `dingtalk:${config.appkey}`,
      platform: 'dingtalk',
      adapter: 'dingtalk',
    })
    this.selfId = config.appkey
    this.user = { id: config.appkey, isBot: true }
    this.internal = new Internal(this)
    this.tokens = new AccessTokenCache(async () => {
      return await this.internal.getAccessToken({
        appKey: config.appkey,
        appSecret: config.secret,
      })
    })
    this.modes = { markdown: createMarkdownMode() }
    this.defineInternalRoute(
      '/messages/:messageId/resources/:index',
      async ({ params, query }) => {
        const code = query.get('code')
        if (code === null || code === '') {
          // Only a source this adapter wrote carries a code; a hand-written path names no readable resource.
          this.ctx.logger.debug(
            'dingtalk: media %s/%s has no download code',
            params.messageId,
            params.index,
          )
          return new Response(null, { status: 404 })
        }
        return await this.serveMessageFile(params.messageId, params.index, code)
      },
    )
  }

  override async connect(): Promise<void> {
    const invalid = configError(this.config)
    if (invalid !== undefined) {
      // `Bot.start` only stores a connect failure on `bot.error`, so log it here.
      this.ctx.logger.error('dingtalk: connect failed: %s', invalid.message)
      throw invalid
    }
    this.transport =
      this.config.protocol === 'http'
        ? new DingtalkWebhook(this)
        : new DingtalkStream(this)
    await this.transport.start()
  }

  override async disconnect(): Promise<void> {
    const transport = this.transport
    this.transport = undefined
    await transport?.stop()
  }

  /**
   * Upload one outbound attachment to the platform's media endpoint.
   *
   * `media_id` is application-wide and reusable, so the scope is the bot rather than the chat.
   */
  override async upload(
    ref: ResourceRef,
    _scope: string,
    ctx: PrepareContext,
  ): Promise<ResolvedResource> {
    return await uploadMedia(this, ref, ctx)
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
      { internal: this.internal, config: this.config },
      payload as Parameters<typeof sendPayload>[1],
      target,
      ctx,
    )
  }

  override async deletePart(
    part: SentPart,
    handle: Parameters<typeof deletePart>[2],
  ): Promise<void> {
    await deletePart(
      { internal: this.internal, config: this.config },
      part,
      handle,
    )
  }

  override classify(error: unknown) {
    return classifyDingtalkError(error)
  }

  /**
   * Resolve one message-media route.
   *
   * The `downloadCode` from the query is exchanged for a signed URL per read and never cached, because the URL is
   * short-lived while a stored message is not. A code or URL the platform no longer accepts answers `502`.
   *
   * @param messageId - platform message id, for the log line only.
   * @param index - media position in the message, for the log line only.
   * @param code - the platform `downloadCode` the source carried.
   * @returns the bytes, or the refusal status.
   */
  private async serveMessageFile(
    messageId: string,
    index: string,
    code: string,
  ): Promise<Response> {
    try {
      const url = await downloadUrlOf(this, code)
      const response = await this.ctx.http(url)
      if (!response.ok) {
        // The signed URL outlived its lifetime, or the file was removed: the stored element cannot be read.
        this.ctx.logger.warn(
          'dingtalk: media %s/%s answered %s at its signed URL',
          messageId,
          index,
          String(response.status),
        )
        return new Response(null, { status: 502 })
      }
      const headers = new Headers()
      const mime = response.headers.get('content-type')
      if (mime !== null) headers.set('content-type', mime)
      return new Response(response.body, { status: response.status, headers })
    } catch (error) {
      this.ctx.logger.warn(
        'dingtalk: media %s/%s could not be served: %s',
        messageId,
        index,
        messageOf(error),
      )
      return new Response(null, { status: 502 })
    }
  }
}

export default DingtalkBot
