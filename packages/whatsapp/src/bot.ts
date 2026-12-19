import { Adapter, PlatformError } from '@deepseek-ai/cordis-plugin-im-core'
import type {
  MessageRef,
  Mode,
  PrepareContext,
  ResolvedResource,
  ResourceKind,
  ResourceRef,
  SendContext,
  SentPart,
  Target,
} from '@deepseek-ai/cordis-plugin-im-core'
import type { Context } from '@deepseek-ai/cordis'
import { Config, configError } from './config.ts'
import { classifyWhatsappError, WhatsappApiError } from './errors.ts'
import { fetchPhoneNumber, userOf, verifyIdentity } from './identity.ts'
import { Internal } from './internal.ts'
import { serveMedia } from './media.ts'
import { refuseThreadChat, SUPPORTED_MEDIA } from './modes/shared.ts'
import type { WhatsappModeTypes } from './modes/shared.ts'
import { createTextMode } from './modes/text.ts'
import { WhatsAppRequest } from './request.ts'
import { createReaction, deleteReaction, sendPayload } from './send.ts'
import type { WhatsappSendDeps } from './send.ts'
import { WhatsappWebhook } from './transport/webhook.ts'
import type { WebServerLike } from './transport/webhook.ts'
import type { SendMessage } from './types.ts'

/** The single mode this adapter always registers. */
export interface WhatsappModes {
  [mode: string]: Mode<WhatsappModeTypes>
  text: Mode<WhatsappModeTypes>
}

/** Message of any caught value, for a log line. */
function messageOf(error: unknown): string {
  return error instanceof Error ? error.message : String(error)
}

/**
 * WhatsApp Cloud API adapter for one business phone number.
 *
 * The number is identified by configuration (`phoneNumberId`), confirmed with `GET /{phoneNumberId}` on connect. The
 * webhook is the only transport, `text` is the only mode, and every send is its own request: the platform has no
 * request that publishes several messages, no edit, no delete and no stream.
 *
 * The 24-hour customer service window is not tracked locally. A free-form message outside it is refused by the
 * platform (`131047`), which this adapter reports as an `invalid`, unpublished failure naming the template
 * requirement; no template message is sent by this version.
 */
export class WhatsappBot extends Adapter<Config, WhatsappModes> {
  /** The adapter needs the Satori service and the isolated `http` service. */
  static override inject = ['satori', 'http']
  /** The Loader applies this schema to a profile row's `config` before the constructor runs. */
  static readonly Config = Config

  readonly modes: WhatsappModes
  readonly modeOrder = ['text'] as const

  /** The Graph client every call goes through. */
  readonly request: WhatsAppRequest
  /** The platform API map, exposed through `bot.internal`. */
  override readonly internal: Internal

  private webhook: WhatsappWebhook | undefined

  constructor(ctx: Context, config: Config) {
    super(ctx, config, {
      id: `whatsapp:${config.phoneNumberId}`,
      platform: 'whatsapp',
      adapter: 'whatsapp',
    })
    // `bot.id` has to be fixed at construction, so the number is configured rather than discovered; `connect` proves
    // the token reaches it.
    this.selfId = config.phoneNumberId
    this.request = new WhatsAppRequest(ctx, config)
    this.internal = new Internal(this.request)
    this.modes = { text: createTextMode(config) }
    this.defineInternalRoute('/assets/:mediaId', async ({ params }) =>
      serveMedia(this, params.mediaId),
    )
  }

  override async connect(): Promise<void> {
    const invalid = configError(this.config)
    if (invalid !== undefined) {
      this.ctx.logger.error('whatsapp: connect failed: %s', invalid.message)
      throw invalid
    }
    const webServer = this.ctx.get('webServer') as WebServerLike | undefined
    if (webServer === undefined) {
      const error = new Error(
        'whatsapp: this adapter needs a profile-provided webServer; WhatsApp has only the webhook transport, so add a webServer row to the profile and expose its callback path over public HTTPS',
      )
      this.ctx.logger.error(error.message)
      throw error
    }
    try {
      const info = await fetchPhoneNumber(
        this.request,
        this.config.phoneNumberId,
      )
      this.selfId = verifyIdentity(this.config.phoneNumberId, info)
      this.user = userOf(info)
      const webhook = new WhatsappWebhook(this, webServer)
      webhook.start()
      this.webhook = webhook
      this.online()
    } catch (error) {
      // `Bot.start` only stores a connect failure on `bot.error`, so log it here.
      this.ctx.logger.error('whatsapp: connect failed: %s', messageOf(error))
      throw error
    }
  }

  override async disconnect(): Promise<void> {
    const webhook = this.webhook
    this.webhook = undefined
    webhook?.stop()
  }

  /**
   * Turn one outbound attachment into the media id a message carries.
   *
   * The Cloud API uploads the bytes first and sends the message by id afterwards, so no staging is involved. A type
   * outside the platform's documented list is refused here instead of being dropped silently: the receipt has to say
   * that this attachment was not sent.
   */
  override async upload(
    ref: ResourceRef,
    _scope: string,
    ctx: PrepareContext,
  ): Promise<ResolvedResource> {
    let fetched: Awaited<ReturnType<PrepareContext['fetch']>>
    try {
      fetched = await ctx.fetch(ref.src, ctx.signal)
    } catch (error) {
      // The bytes never reached a request: a source that cannot be read is a request-level failure, published: no.
      if (ctx.signal.aborted) throw error
      throw new PlatformError(
        'invalid',
        `whatsapp: media source ${ref.src} could not be read: ${messageOf(error)}`,
        {
          published: 'no',
          cause: error,
        },
      )
    }
    const mime = ref.meta.mime ?? fetched.mime
    const name = ref.meta.name ?? fetched.name ?? 'file'
    if (mime === undefined || !SUPPORTED_MEDIA.includes(mime)) {
      throw new PlatformError(
        'invalid',
        `whatsapp: the platform does not accept ${mime ?? 'an unspecified media type'} ` +
          `(${ref.src}); supported types are ${SUPPORTED_MEDIA.join(', ')}`,
        { code: 'whatsapp-unsupported-media-type', published: 'no' },
      )
    }
    const form = new FormData()
    form.append('file', new Blob([fetched.data], { type: mime }), name)
    form.append('type', mime)
    form.append('messaging_product', 'whatsapp')
    const answer = await this.internal.uploadMedia(this.selfId, form)
    return {
      key: answer.id,
      extra: { name, mime, size: fetched.data.byteLength },
    }
  }

  override resourceScope(target: Target, _kind: ResourceKind): string {
    refuseThreadChat(target)
    // A media id belongs to the number and is reusable from any chat.
    return this.id
  }

  override async sendPayload(
    payload: unknown,
    target: Target,
    ctx: SendContext,
  ): Promise<SentPart> {
    return await this.call(() =>
      sendPayload(this.deps(), payload as SendMessage, target, ctx),
    )
  }

  override async createReaction(
    message: MessageRef,
    emoji: string,
  ): Promise<void> {
    await this.call(() => createReaction(this.deps(), message, emoji))
  }

  override async deleteReaction(
    message: MessageRef,
    emoji: string,
  ): Promise<void> {
    await this.call(() => deleteReaction(this.deps(), message, emoji))
  }

  override classify(error: unknown) {
    return classifyWhatsappError(error)
  }

  private deps(): WhatsappSendDeps {
    return { selfId: this.selfId, internal: this.internal }
  }

  /**
   * Run one outbound call, naming a revoked token in the log.
   *
   * A token rejected at runtime (`190`) leaves the webhook working while every send fails, and nothing else surfaces
   * that state: the request itself only reaches the caller of this send.
   *
   * @param operation - the outbound call.
   * @returns what the call answered.
   */
  private async call<T>(operation: () => Promise<T>): Promise<T> {
    try {
      return await operation()
    } catch (error) {
      if (error instanceof WhatsappApiError && error.code === 190) {
        this.ctx.logger.error(
          'whatsapp: the system user token was rejected; webhook intake continues but every send fails: %s',
          error.message,
        )
      }
      throw error
    }
  }
}

export { Config }

export default WhatsappBot
