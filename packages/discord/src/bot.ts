/**
 * The Discord adapter: one bot application, one Gateway connection, one `markdown` mode.
 *
 * Discord reaches the adapter only through the Gateway WebSocket; every write is a REST call. The adapter defines the
 * `satori:` media route the host reads to fetch an attachment, whose signed CDN URL expires and is re-read on demand.
 */

import {
  Adapter,
  createEditDriver,
  type ChatRef,
  type Context,
  type InboundMessage,
  type MembersPage,
  type MessageHandle,
  type MessageRef,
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
import { createHash } from 'node:crypto'
import { Config } from './config.ts'
import {
  classifyDiscordError,
  DiscordConfigError,
  DiscordIdentityError,
} from './errors.ts'
import { DiscordGateway } from './gateway.ts'
import { decodeSelf, verifyIdentity } from './identity.ts'
import {
  createMarkdownMode,
  type MarkdownModeOptions,
} from './modes/markdown.ts'
import { refuseThreadChat, type DiscordModeTypes } from './modes/shared.ts'
import {
  createDiscordRequest,
  fetchCdn,
  normalizeApiBaseUrl,
  type DiscordRequest,
} from './request.ts'
import {
  createReaction,
  deletePart,
  deleteReaction,
  editPayload,
  getMessage,
  members,
  sendPayload,
  type DiscordSendDeps,
} from './send.ts'
import type { User as DiscordUser } from './types/index.ts'
import { Internal } from './types/internal.ts'

/** The modes this adapter always registers. */
export interface DiscordModes {
  [mode: string]: Mode<DiscordModeTypes>
  markdown: Mode<DiscordModeTypes>
}

/** File extensions of the media types Discord serves, for the name of an unnamed upload. */
const EXTENSIONS: Readonly<Record<string, string>> = {
  'image/png': '.png',
  'image/jpeg': '.jpg',
  'image/webp': '.webp',
  'image/gif': '.gif',
  'video/mp4': '.mp4',
  'video/webm': '.webm',
  'audio/mpeg': '.mp3',
  'audio/ogg': '.ogg',
  'application/pdf': '.pdf',
}

/**
 * Discord adapter for one bot application.
 *
 * Identity comes from the required `selfId`, verified against `/users/@me` before the loop starts and against `Ready`
 * on every connection. Events arrive over the Gateway; the adapter never serves an inbound HTTP route.
 */
export class DiscordBot extends Adapter<Config, DiscordModes> {
  /** The adapter waits for the Satori service; the Loader row isolates `http` for this adapter. */
  static override inject = ['satori', 'http']
  /** The Loader applies this schema to a profile row's `config` before the constructor runs. */
  static readonly Config = Config

  readonly modes: DiscordModes
  readonly modeOrder = ['markdown'] as const

  /** REST endpoints shared by every platform call. */
  readonly request: DiscordRequest
  /** The whole Discord API surface, including the routes the DSH host does not call. */
  override readonly internal: Internal

  private gateway: DiscordGateway | undefined

  /**
   * @param ctx - plugin context.
   * @param config - validated configuration; the console may hand over a row that bypassed the schema, so `connect()`
   *   still checks the three values no retry can fix.
   */
  constructor(ctx: Context, config: Config) {
    super(ctx, config, {
      id: `discord:${config.selfId}`,
      platform: 'discord',
      adapter: 'discord',
    })
    this.selfId = config.selfId
    // The trailing slash is dropped here rather than validated: an unusable value is a `connect()` failure, and the id
    // of the bot must stay constructible before it (a profile row may still be corrected and reloaded).
    this.request = createDiscordRequest(
      ctx,
      config.token,
      config.apiBaseUrl.replace(/\/+$/, ''),
    )
    this.internal = new Internal(this.request)
    const options: MarkdownModeOptions = {
      linkPreview: config.linkPreview,
      streamIntervalMs: config.stream.intervalMs,
    }
    this.modes = { markdown: createMarkdownMode(options) }
    // Inbound media becomes a `satori:` route: the host fetches the bytes only when it needs them, and the signed URL
    // is re-read from the message at that moment.
    this.defineInternalRoute(
      '/attachments/:channelId/:messageId/:attachmentId',
      async ({ params }) =>
        await this.serveAttachment(
          params.channelId,
          params.messageId,
          params.attachmentId,
        ),
    )
  }

  /**
   * Verify the credentials and start the Gateway loop. Returns before the first connection: the loop dials in the
   * background, so a Discord hiccup does not hold up the plugin row.
   *
   * @throws DiscordConfigError for a value no retry can fix (empty token, a `selfId` that is not a snowflake, an API
   *   base URL that is not http(s)).
   * @throws DiscordIdentityError when the token belongs to another account.
   */
  override async connect(): Promise<void> {
    const invalid = this.configError()
    if (invalid !== undefined) {
      this.ctx.logger.error('discord: %s', invalid.message)
      throw invalid
    }
    try {
      const me: DiscordUser = await this.internal.getCurrentUser()
      verifyIdentity(this.selfId, me)
      this.user = decodeSelf(me)
    } catch (error) {
      // A token Discord refuses is permanent; a transport failure is retried by the loop, which verifies `Ready`.
      const classified = classifyDiscordError(error)
      if (classified.kind !== 'retryable' && classified.kind !== 'rate-limit')
        throw error
      this.ctx.logger.warn(
        'discord: the identity read failed, starting the gateway anyway: %s',
        classified.message,
      )
    }
    const gateway = new DiscordGateway(this)
    this.gateway = gateway
    gateway.start()
  }

  /** Stop the event stream and wait for the dispatch being handled. */
  override async disconnect(): Promise<void> {
    const gateway = this.gateway
    this.gateway = undefined
    await gateway?.stop()
  }

  /**
   * Fetch one media source into the bytes of an attachment.
   *
   * Discord has no upload endpoint: the bytes travel inside the multipart body of the message that carries them, so
   * they are returned as the resource's `extra` instead of a staging table (and no size policy of our own applies).
   *
   * @param ref - the resource placeholder produced by the mode.
   * @param _scope - cache scope from {@link resourceScope} (unused: the key is the file name).
   * @param ctx - prepare context (the byte fetch of every source form).
   * @returns the file name and the bytes to attach.
   */
  override async upload(
    ref: ResourceRef,
    _scope: string,
    ctx: PrepareContext,
  ): Promise<ResolvedResource> {
    const fetched = await ctx.fetch(ref.src, ctx.signal)
    const mime = ref.meta.mime ?? fetched.mime
    const name = ref.meta.name ?? fetched.name ?? fallbackName(ref, mime)
    return {
      key: name,
      extra: {
        data: fetched.data,
        ...(mime === undefined || mime === '' ? {} : { mime }),
      },
    }
  }

  /** No platform-side resource is reused; the scope only separates bots in the prepare cache. */
  override resourceScope(target: Target, _kind: ResourceKind): string {
    refuseThreadChat(target)
    return this.id
  }

  /**
   * Publish one serialized payload.
   * @param payload - the payload `serialize` produced.
   * @param target - destination chat.
   * @param ctx - core send context.
   * @returns the published part.
   */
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

  /**
   * Edit one published part in place, sending only `content` and `components`.
   * @param part - the published part.
   * @param payload - the new serialized state.
   * @param handle - the message handle.
   * @param signal - cancellation of the stream scheduler.
   */
  override async editPayload(
    part: SentPart,
    payload: unknown,
    handle: MessageHandle,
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

  /**
   * Delete one published part.
   * @param part - the published part.
   * @param handle - the message handle.
   */
  override async deletePart(
    part: SentPart,
    handle: MessageHandle,
  ): Promise<void> {
    await deletePart(this.sendDeps(), part, handle)
  }

  /**
   * The `edit` stream driver: Discord can only replace the whole message (`PATCH`), and documents no edit budget, so
   * only the interval of `limit.stream.interval` throttles the states.
   * @returns the driver for the `markdown` mode.
   */
  override streamDriver(): StreamDriver | undefined {
    return createEditDriver<DiscordModeTypes>(this)
  }

  override classify(error: unknown) {
    return classifyDiscordError(error)
  }

  /**
   * List the people a chat lists as its members. A guild channel needs the `GUILD_MEMBERS` privileged intent; without
   * it Discord answers `50001`/`50013` and this rejects with `permission`.
   * @param chat - chat to list.
   * @param cursor - `next` of the previous page.
   * @param limit - page-size hint from the host.
   * @returns one page.
   */
  override async members(
    chat: ChatRef,
    cursor?: string,
    limit?: number,
  ): Promise<MembersPage> {
    return await members(this.sendDeps(), chat, cursor, limit)
  }

  /**
   * Read one message by id.
   * @param chat - chat the caller asks about.
   * @param id - platform message id.
   * @returns the message.
   */
  override async getMessage(
    chat: ChatRef,
    id: string,
  ): Promise<InboundMessage> {
    return await getMessage(this, chat, id)
  }

  /**
   * Add one reaction to a published message.
   * @param message - the reacted message.
   * @param emoji - `name:id` for a custom emoji, `name` for a standard one.
   */
  override async createReaction(
    message: MessageRef,
    emoji: string,
  ): Promise<void> {
    await createReaction(this.sendDeps(), message, emoji)
  }

  /**
   * Remove the bot's own reaction.
   * @param message - the reacted message.
   * @param emoji - `name:id` for a custom emoji, `name` for a standard one.
   */
  override async deleteReaction(
    message: MessageRef,
    emoji: string,
  ): Promise<void> {
    await deleteReaction(this.sendDeps(), message, emoji)
  }

  /** The configuration facts `connect()` refuses before any connection is attempted. */
  private configError(): DiscordConfigError | undefined {
    if (this.config.token === '') {
      return new DiscordConfigError(
        'discord: token is empty; set DSH_DISCORD_TOKEN to the bot token',
      )
    }
    if (!/^\d+$/.test(this.selfId)) {
      return new DiscordConfigError(
        `discord: selfId must be the bot user's snowflake id (digits only), got "${this.selfId}"`,
      )
    }
    try {
      normalizeApiBaseUrl(this.config.apiBaseUrl)
    } catch (error) {
      if (error instanceof DiscordConfigError) return error
      return new DiscordConfigError(
        `discord: apiBaseUrl "${this.config.apiBaseUrl}" is not usable`,
        { cause: error },
      )
    }
    return undefined
  }

  private sendDeps(): DiscordSendDeps {
    return { request: this.request, internal: this.internal }
  }

  /**
   * Serve one attachment of a received message: re-read the message for a fresh signed URL, then proxy the CDN bytes.
   *
   * @param channelId - channel of the message.
   * @param messageId - message that carries the attachment.
   * @param attachmentId - attachment to serve.
   * @returns the CDN answer, or a status-only answer for a message or attachment that is gone.
   */
  private async serveAttachment(
    channelId: string,
    messageId: string,
    attachmentId: string,
  ): Promise<Response> {
    const channel = decodeURIComponentOrUndefined(channelId)
    const message = decodeURIComponentOrUndefined(messageId)
    const attachment = decodeURIComponentOrUndefined(attachmentId)
    if (
      channel === undefined ||
      message === undefined ||
      attachment === undefined
    ) {
      return new Response(null, { status: 400 })
    }
    try {
      const data = await this.internal.getChannelMessage(channel, message)
      const found = data.attachments.find((item) => item.id === attachment)
      if (found === undefined) return new Response(null, { status: 404 })
      const response = await fetchCdn(this.request, found.url)
      const headers = new Headers()
      const contentType = response.headers.get('content-type')
      if (contentType !== null) headers.set('content-type', contentType)
      return new Response(response.body, { status: response.status, headers })
    } catch (error) {
      // The signed URL can carry a token, so only the failure class is logged.
      this.ctx.logger.warn(
        'discord: attachment %s of message %s could not be served (%s)',
        attachment,
        message,
        error instanceof DiscordIdentityError
          ? 'identity'
          : error instanceof Error
            ? error.name
            : 'unknown error',
      )
      return new Response(null, { status: 502 })
    }
  }
}

/** The name of an upload the source did not name: kind, a short digest of the source and the extension of its type. */
function fallbackName(ref: ResourceRef, mime: string | undefined): string {
  const digest = createHash('sha256').update(ref.src).digest('hex').slice(0, 8)
  const extension = mime === undefined ? undefined : EXTENSIONS[mime]
  return `${ref.kind}-${digest}${extension ?? ''}`
}

/** Decode one URL path parameter, or refuse a malformed escape. */
function decodeURIComponentOrUndefined(value: string): string | undefined {
  try {
    return decodeURIComponent(value)
  } catch (error) {
    // A malformed escape cannot name a channel or message; `void` keeps the reason of the refusal local.
    void error
    return undefined
  }
}

export { Config }

export default DiscordBot
