import type { Context } from '@deepseek-ai/cordis'
import { Adapter } from '@deepseek-ai/cordis-plugin-im-core'
import type {
  ChatRef,
  MembersPage,
  MessageHandle,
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
import { classifyWecomError } from './errors.ts'
import { verifyIdentity } from './identity.ts'
import { Internal } from './internal.ts'
import { serveMedia, uploadMedia } from './media.ts'
import { createMarkdownMode } from './modes/markdown.ts'
import type { WecomModeTypes, WecomPayload } from './modes/shared.ts'
import { refuseThreadChat } from './modes/shared.ts'
import { deletePart, members, sendPayload } from './send.ts'
import { AccessTokenCache } from './token.ts'
import { WecomWebhook } from './transport/webhook.ts'
import type { WebServerLike } from './transport/webhook.ts'

/** The single mode this adapter always registers. */
export interface WecomModes {
  [mode: string]: Mode<WecomModeTypes>
  markdown: Mode<WecomModeTypes>
}

/** Message of any caught value, for a log line. */
function messageOf(error: unknown): string {
  return error instanceof Error ? error.message : String(error)
}

/** One internal-route path segment back as the value it names. */
function decodeSegment(segment: string): string {
  try {
    return decodeURIComponent(segment)
  } catch {
    // The segment was written unencoded: it names itself rather than a malformed escape.
    return segment
  }
}

/**
 * WeCom self-built application adapter.
 *
 * The application is identified by configuration (`agentId`), confirmed with `agent/get` on connect. The encrypted XML
 * callback is the only transport, `markdown` is the only mode, and every reply is a proactive `message/send`: a passive
 * reply would have to answer inside the platform's five-second window, while a turn takes minutes. Media uploads to
 * `media/upload` and carries a three-day `media_id`; inbound media is read from the bot's own `satori:` route.
 */
export class WecomBot extends Adapter<Config, WecomModes> {
  /** The adapter needs the Satori service and the isolated `http` service. */
  static override inject = ['satori', 'http']
  /** The Loader applies this schema to a profile row's `config` before the constructor runs. */
  static readonly Config = Config

  readonly modes: WecomModes
  readonly modeOrder = ['markdown'] as const

  /** The mapped platform API surface. */
  override readonly internal: Internal
  /** The application `access_token` every `cgi-bin` call carries. */
  readonly tokens: AccessTokenCache

  private webhook: WecomWebhook | undefined

  constructor(ctx: Context, config: Config) {
    super(ctx, config, {
      id: `wecom:${config.agentId}`,
      platform: 'wecom',
      adapter: 'wecom',
    })
    // `bot.id` has to be fixed at construction, so the application is configured rather than discovered; `connect`
    // proves the credentials belong to it.
    this.selfId = config.agentId
    this.internal = new Internal(this)
    this.tokens = new AccessTokenCache(async () => {
      return await this.internal.getToken({
        corpid: config.corpId,
        corpsecret: config.secret,
      })
    })
    this.modes = { markdown: createMarkdownMode(config) }
    this.defineInternalRoute('/assets/:mediaId', async ({ params }) =>
      serveMedia(this, decodeSegment(params.mediaId)),
    )
  }

  override async connect(): Promise<void> {
    const invalid = configError(this.config)
    if (invalid !== undefined) {
      // `Bot.start` only stores a connect failure on `bot.error`, so log it here.
      this.ctx.logger.error('wecom: connect failed: %s', invalid.message)
      throw invalid
    }
    const webServer = this.ctx.get('webServer') as WebServerLike | undefined
    if (webServer === undefined) {
      const error = new Error(
        'wecom: this adapter needs a profile-provided webServer; WeCom has only the callback transport, so add a ' +
          'webServer row to the profile and make the callback path reachable from the enterprise network',
      )
      this.ctx.logger.error(error.message)
      throw error
    }
    try {
      // A profile that cannot mint a token cannot answer a callback either, so the failure surfaces here.
      await this.tokens.get()
      const answer = await this.internal.agentGet({
        agentid: Number(this.config.agentId),
      })
      this.user = verifyIdentity(this.config.agentId, answer)
      const webhook = new WecomWebhook(this, webServer)
      webhook.start()
      this.webhook = webhook
      this.online()
    } catch (error) {
      this.ctx.logger.error('wecom: connect failed: %s', messageOf(error))
      throw error
    }
  }

  override async disconnect(): Promise<void> {
    const webhook = this.webhook
    this.webhook = undefined
    webhook?.stop()
  }

  /**
   * Upload one outbound attachment to the platform's media endpoint.
   *
   * A `media_id` is an application-level resource, so the scope is the bot rather than the chat.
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
      payload as WecomPayload,
      target,
      ctx,
    )
  }

  override async deletePart(
    part: SentPart,
    handle: MessageHandle,
  ): Promise<void> {
    await deletePart(
      { internal: this.internal, config: this.config },
      part,
      handle,
    )
  }

  override async members(
    chat: ChatRef,
    cursor?: string,
    limit?: number,
  ): Promise<MembersPage> {
    return await members(
      { internal: this.internal, config: this.config },
      chat,
      cursor,
      limit,
    )
  }

  override classify(error: unknown) {
    return classifyWecomError(error)
  }
}

export { Config }

export default WecomBot
