import { type Context } from '@deepseek-ai/cordis'
import {
  Adapter,
  createEditDriver,
  createThreadChat,
  type ChatRef,
  type Mode,
  type PrepareContext,
  type ResolvedResource,
  type ResourceKind,
  type ResourceRef,
  type SendContext,
  type SentPart,
  type StreamDriver,
  type Target,
} from '@deepseek-ai/cordis-plugin-im-core'
import { readFile } from 'node:fs/promises'
import { extname } from 'node:path'
import { Config } from './config.ts'
import { classifyTelegramError } from './errors.ts'
import { botIdFromToken, verifyIdentity } from './identity.ts'
import { MediaStaging } from './media.ts'
import {
  createTelegramRequest,
  downloadFile,
  sendMedia,
  sendMediaGroup,
  type TelegramRequest,
} from './request.ts'
// The declaration files register their typed methods on `Internal` at import time.
import { createHtmlMode } from './modes/html.ts'
import { createPlainMode } from './modes/plain.ts'
import type { TelegramModeTypes } from './modes/shared.ts'
import { TelegramPolling } from './polling.ts'
import {
  deletePart,
  editPayload,
  sendPayload,
  type TelegramSendDeps,
} from './send.ts'
import { parsePeerId, parseTopicId, threadIdOf } from './thread.ts'
import './types/index.ts'
import type { Message } from './types/index.ts'
import { Internal } from './types/internal.ts'
import { TelegramWebhook } from './webhook.ts'

/** The two modes this adapter always registers. */
export interface TelegramModes {
  [mode: string]: Mode<TelegramModeTypes>
  html: Mode<TelegramModeTypes>
  plain: Mode<TelegramModeTypes>
}

/** A transport `connect` starts and `disconnect` stops. */
interface TelegramTransport {
  start(): Promise<void>
  stop(): Promise<void>
}

/** File extension of a MIME type, for the multipart part name. */
function extensionOf(mime: string | undefined): string {
  switch (mime) {
    case 'image/png':
      return '.png'
    case 'image/jpeg':
      return '.jpg'
    case 'image/webp':
      return '.webp'
    case 'image/gif':
      return '.gif'
    case 'video/mp4':
      return '.mp4'
    case 'video/webm':
      return '.webm'
    case 'audio/mpeg':
      return '.mp3'
    case 'audio/ogg':
      return '.ogg'
    case 'application/pdf':
      return '.pdf'
    default:
      return ''
  }
}

/** MIME type by file extension for `files.local` reads; unknown extensions are binary. */
const LOCAL_MIME_TYPES: Record<string, string> = {
  '.gif': 'image/gif',
  '.jpeg': 'image/jpeg',
  '.jpg': 'image/jpeg',
  '.json': 'application/json',
  '.m4a': 'audio/mp4',
  '.mp3': 'audio/mpeg',
  '.mp4': 'video/mp4',
  '.oga': 'audio/ogg',
  '.ogg': 'audio/ogg',
  '.pdf': 'application/pdf',
  '.png': 'image/png',
  '.txt': 'text/plain',
  '.wav': 'audio/wav',
  '.webm': 'video/webm',
  '.webp': 'image/webp',
}

/** Content type of a locally stored Bot API file. */
function localMimeType(filePath: string): string {
  return (
    LOCAL_MIME_TYPES[extname(filePath).toLowerCase()] ??
    'application/octet-stream'
  )
}

/** Whether a filesystem failure means the file does not exist. */
function isMissingFile(error: unknown): boolean {
  return (
    error instanceof Error && (error as NodeJS.ErrnoException).code === 'ENOENT'
  )
}

/**
 * Telegram Bot API adapter.
 *
 * Identity comes from `getMe`; polling and webhook are the two transports;
 * `html` and `plain` are the two modes; outbound media is staged in memory and
 * sent as multipart, because Telegram has no standalone upload endpoint.
 */
export class TelegramBot extends Adapter<Config, TelegramModes> {
  /** The adapter needs the Satori service and the isolated `http` service (official adapters declare `http` with `@Inject('http')`). */
  static override inject = ['satori', 'http']
  /** The Loader applies this schema to a profile row's `config` before the constructor runs. */
  static readonly Config = Config

  readonly modes: TelegramModes = {
    html: createHtmlMode(),
    plain: createPlainMode(),
  }
  readonly modeOrder = ['html', 'plain'] as const

  /** Endpoints shared by the Bot API client and file downloads. */
  readonly request: TelegramRequest
  /** Full typed Bot API surface registered by the vendored type declarations. */
  override readonly internal: Internal
  /** Outbound media bytes between `prepare` and `sendPayload`. */
  readonly staging: MediaStaging
  /** `@username` of the bot, once `getMe` answered. */
  username: string | undefined

  private transport: TelegramTransport | undefined

  constructor(ctx: Context, config: Config) {
    super(ctx, config, {
      id: `telegram:${botIdFromToken(config.token)}`,
      platform: 'telegram',
      adapter: 'telegram',
    })
    this.request = createTelegramRequest(
      ctx,
      config.token,
      config.apiBaseUrl,
      config.files.baseUrl ?? config.apiBaseUrl,
    )
    this.internal = new Internal(this.request)
    this.staging = new MediaStaging(
      config.media.stagingTtlMs,
      config.media.maxStagedBytes,
    )
    this.defineInternalRoute('/files/:fileId', async ({ params }) =>
      this.serveFile(params.fileId),
    )
  }

  override async connect(): Promise<void> {
    try {
      const me = await this.internal.getMe()
      this.selfId = verifyIdentity(this.config.token, me)
      this.username = me.username
      this.user = {
        id: this.selfId,
        name: me.username ?? me.first_name!,
        isBot: true,
      }
    } catch (error) {
      // `Bot.start` only stores a connect failure on `bot.error`, so log it
      // here; transports log their own start failures at their start sites.
      this.ctx.logger.error(
        'telegram: connect failed: %s',
        error instanceof Error ? error.message : String(error),
      )
      throw error
    }
    this.transport =
      this.config.transport === 'webhook'
        ? new TelegramWebhook(this)
        : new TelegramPolling(this)
    await this.transport.start()
  }

  override async disconnect(): Promise<void> {
    const transport = this.transport
    this.transport = undefined
    await transport?.stop()
  }

  override async upload(
    ref: ResourceRef,
    _scope: string,
    ctx: PrepareContext,
  ): Promise<ResolvedResource> {
    const fetched = await ctx.fetch(ref.src, ctx.signal)
    const mime = ref.meta.mime ?? fetched.mime
    const name =
      ref.meta.name ??
      fetched.name ??
      `telegram-${ref.kind}${extensionOf(mime)}`
    return this.staging.stage({
      data: fetched.data,
      name,
      ...(mime === undefined ? {} : { mime }),
    })
  }

  override resourceScope(target: Target, _kind: ResourceKind): string {
    threadIdOf(this.config.threadScope, target)
    return this.id
  }

  /**
   * Derive a thread chat from a parent chat and topic id.
   *
   * A group chat always supports topics (a forum topic is its own chat in both
   * `threadScope` modes); a direct chat only in `thread` mode.
   *
   * @param parent - the parent chat.
   * @param rootMessageId - positive decimal topic id.
   * @param name - optional display name for the topic.
   * @returns the derived thread chat, or `undefined` when unsupported.
   */
  override threadChat(
    parent: ChatRef,
    rootMessageId: string,
    name?: string,
  ): ChatRef | undefined {
    if (parent.type !== 'group' && parent.type !== 'direct') return undefined
    if (parent.type === 'direct' && this.config.threadScope !== 'thread')
      return undefined
    if (parsePeerId(parent.id) === undefined) return undefined
    if (parseTopicId(rootMessageId) === undefined) return undefined
    return createThreadChat(parent, rootMessageId, name)
  }

  override async sendPayload(
    payload: unknown,
    target: Target,
    ctx: SendContext,
  ): Promise<SentPart> {
    return await sendPayload(
      this.sendDeps(),
      payload as Parameters<typeof sendPayload>[1],
      target,
      ctx,
    )
  }

  override async editPayload(
    part: SentPart,
    payload: unknown,
    handle: Parameters<typeof editPayload>[3],
    signal?: AbortSignal,
  ): Promise<void> {
    await editPayload(
      this.sendDeps(),
      part,
      payload as Parameters<typeof editPayload>[2],
      handle,
      signal,
    )
  }

  override async deletePart(
    part: SentPart,
    handle: Parameters<typeof deletePart>[2],
  ): Promise<void> {
    await deletePart(this.sendDeps(), part, handle)
  }

  override streamDriver(
    _mode: string,
    _target: Target,
  ): StreamDriver | undefined {
    return createEditDriver<TelegramModeTypes>(this)
  }

  override classify(error: unknown) {
    return classifyTelegramError(error)
  }

  /**
   * Resolve one `satori:` file route.
   *
   * `files.local` reads the Bot API server's host filesystem; otherwise the
   * file is downloaded from the configured file endpoint.
   */
  private async serveFile(fileId: string): Promise<Response> {
    if (this.config.files.local) return await this.serveLocalFile(fileId)
    try {
      const file = await this.internal.getFile({ file_id: fileId })
      if (file.file_path === undefined)
        return new Response(null, { status: 404 })
      const response = await downloadFile(this.request, file.file_path)
      const headers = new Headers()
      const mime = response.headers.get('content-type')
      if (mime !== null) headers.set('content-type', mime)
      return new Response(response.body, { status: response.status, headers })
    } catch (error) {
      this.ctx.logger.warn(
        'telegram: file %s could not be served: %s',
        fileId,
        error instanceof Error ? error.message : String(error),
      )
      return new Response(null, { status: 502 })
    }
  }

  /**
   * Serve one file from the local Bot API server's filesystem, where
   * `file_path` is an absolute host path instead of a URL segment.
   */
  private async serveLocalFile(fileId: string): Promise<Response> {
    try {
      const file = await this.internal.getFile({ file_id: fileId })
      if (file.file_path === undefined)
        return new Response(null, { status: 404 })
      const data = await readFile(file.file_path)
      return new Response(data, {
        status: 200,
        headers: { 'content-type': localMimeType(file.file_path) },
      })
    } catch (error) {
      if (isMissingFile(error)) return new Response(null, { status: 404 })
      this.ctx.logger.warn(
        'telegram: file %s could not be served: %s',
        fileId,
        error instanceof Error ? error.message : String(error),
      )
      return new Response(null, { status: 502 })
    }
  }

  private sendDeps(): TelegramSendDeps {
    return {
      internal: this.internal,
      config: this.config,
      staging: this.staging,
      sendMedia: (method, form, signal) =>
        this.sendMediaForm(method, form, signal),
      sendMediaGroup: (form, signal) => this.sendMediaGroupForm(form, signal),
    }
  }

  /** Send one multipart media form; overridable so send tests never touch the network. */
  sendMediaForm(
    method: string,
    form: FormData,
    signal?: AbortSignal,
  ): Promise<Message> {
    return sendMedia(this.request, method, form, signal)
  }

  /** Send one `sendMediaGroup` multipart form. */
  sendMediaGroupForm(form: FormData, signal?: AbortSignal): Promise<Message[]> {
    return sendMediaGroup(this.request, form, signal)
  }
}

export { Config }

export default TelegramBot
