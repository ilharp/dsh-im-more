import type { Context } from '@deepseek-ai/cordis'
import { Adapter, PlatformError } from '@deepseek-ai/cordis-plugin-im-core'
import type {
  ChatRef,
  InboundMessage,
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
import { Config, configError } from './config.ts'
import { classifyKookError } from './errors.ts'
import { verifyIdentity } from './identity.ts'
import { createKmarkdownMode } from './modes/kmarkdown.ts'
import { refuseThreadChat } from './modes/shared.ts'
import type { KookModeTypes } from './modes/shared.ts'
import { createKookRequest, invoke } from './request.ts'
import type { KookRequest } from './request.ts'
import { deletePart, getMessage, members, sendPayload } from './send.ts'
import { Internal } from './types.ts'
import type { Self } from './types.ts'
import { KookWebhook } from './webhook.ts'
import { KookWsTransport } from './ws.ts'

/** The single mode this adapter always registers. */
export interface KookModes {
  [mode: string]: Mode<KookModeTypes>
  kmarkdown: Mode<KookModeTypes>
}

/** A transport `connect` starts and `disconnect` stops. */
interface KookTransport {
  start(): Promise<void>
  stop(): Promise<void>
}

/** MIME type by file extension for the multipart part name of an upload. */
const EXTENSIONS: Record<string, string> = {
  'image/png': '.png',
  'image/jpeg': '.jpg',
  'image/gif': '.gif',
  'image/webp': '.webp',
  'video/mp4': '.mp4',
  'video/quicktime': '.mov',
  'audio/mpeg': '.mp3',
  'audio/ogg': '.ogg',
  'audio/wav': '.wav',
  'application/pdf': '.pdf',
  'text/plain': '.txt',
}

/** Message of any caught value, for a log line. */
function messageOf(error: unknown): string {
  return error instanceof Error ? error.message : String(error)
}

/** The file extension a MIME type names, when it has one worth adding to the upload name. */
function extensionOf(mime: string | undefined): string {
  return mime === undefined ? '' : (EXTENSIONS[mime] ?? '')
}

/**
 * KOOK adapter.
 *
 * Identity is the configured `selfId`, checked against `/user/me` on connect; the Gateway WebSocket and the Webhook are
 * the two transports; `kmarkdown` is the only mode, because a KOOK message is either KMarkdown text or a card and the
 * mode chooses between them per message. Outbound media goes through `/asset/create` because card images must be
 * uploaded by this bot.
 */
export class KookBot extends Adapter<Config, KookModes> {
  /** The adapter needs the Satori service and the isolated `http` service. */
  static override inject = ['satori', 'http']
  /** The Loader applies this schema to a profile row's `config` before the constructor runs. */
  static readonly Config = Config

  readonly modes: KookModes = { kmarkdown: createKmarkdownMode() }
  readonly modeOrder = ['kmarkdown'] as const

  /** Endpoints shared by every API call of this bot. */
  readonly request: KookRequest
  /** Full typed KOOK API surface registered by the migrated declarations. */
  override readonly internal: Internal

  private transport: KookTransport | undefined

  constructor(ctx: Context, config: Config) {
    // A profile the selected protocol cannot work from fails at load, not at the first dial or callback.
    const invalid = configError(config)
    if (invalid !== undefined) throw invalid
    super(ctx, config, {
      id: `kook:${config.selfId}`,
      platform: 'kook',
      adapter: 'kook',
    })
    this.selfId = config.selfId
    this.request = createKookRequest(ctx, config.apiBaseUrl, config.token)
    this.internal = new Internal(this.request)
  }

  override async connect(): Promise<void> {
    try {
      const user: Self = await verifyIdentity(this.request, this.config.selfId)
      this.user = {
        id: this.selfId,
        name:
          user.username === undefined || user.username === ''
            ? this.selfId
            : user.username,
        ...(user.avatar === undefined || user.avatar === ''
          ? {}
          : { avatar: user.avatar }),
        isBot: true,
      }
    } catch (error) {
      // `Bot.start` only stores a connect failure on `bot.error`, so log it here.
      this.ctx.logger.error('kook: connect failed: %s', messageOf(error))
      throw error
    }
    this.transport =
      this.config.protocol === 'http'
        ? new KookWebhook(this)
        : new KookWsTransport(this)
    await this.transport.start()
  }

  override async disconnect(): Promise<void> {
    const transport = this.transport
    this.transport = undefined
    await transport?.stop()
  }

  /**
   * Upload one outbound attachment to `/asset/create`.
   *
   * The platform requires card images to be uploaded by the bot itself, so every media element is uploaded and the
   * returned URL is what the card carries; an external link is never used.
   */
  override async upload(
    ref: ResourceRef,
    _scope: string,
    ctx: PrepareContext,
  ): Promise<ResolvedResource> {
    const fetched = await ctx.fetch(ref.src, ctx.signal)
    const mime = ref.meta.mime ?? fetched.mime ?? 'application/octet-stream'
    const name =
      ref.meta.name ?? fetched.name ?? `kook-${ref.kind}${extensionOf(mime)}`
    const form = new FormData()
    form.append('file', new Blob([fetched.data], { type: mime }), name)
    const asset = await invoke<{ url?: string }>(
      this.request,
      'POST',
      '/asset/create',
      form,
    )
    const url = asset?.url
    if (url === undefined || url === '') {
      throw new PlatformError(
        'invalid',
        'kook: /asset/create answered without a url',
        { published: 'no' },
      )
    }
    return { key: url }
  }

  override resourceScope(target: Target, _kind: ResourceKind): string {
    refuseThreadChat(target)
    // An uploaded asset belongs to the bot; the same URL is valid in every channel it posts to.
    return this.id
  }

  override async sendPayload(
    payload: unknown,
    target: Target,
    ctx: SendContext,
  ): Promise<SentPart> {
    return await sendPayload(
      this.request,
      payload as Parameters<typeof sendPayload>[1],
      target,
      ctx,
    )
  }

  override async deletePart(
    part: SentPart,
    handle: Parameters<typeof deletePart>[2],
  ): Promise<void> {
    await deletePart(this.request, part, handle)
  }

  override async members(
    chat: ChatRef,
    cursor?: string,
    limit?: number,
  ): Promise<MembersPage> {
    return await members(this.request, chat, cursor, limit)
  }

  override async getMessage(
    chat: ChatRef,
    id: string,
  ): Promise<InboundMessage> {
    return await getMessage(this.request, this, chat, id)
  }

  override classify(error: unknown) {
    return classifyKookError(error)
  }
}

export { Config }

export default KookBot
