/**
 * `@im-more/dsh-zulip`: a Zulip bot for the DeepSeek Harness IM subsystem.
 *
 * Mounting this plugin adds one `satori` bot (`zulip:<email>`) that receives the platform's event queue and publishes
 * the single `markdown` mode. See `docs/platforms/zulip.md` for the bot setup and the known limits.
 */

import type { Context } from '@deepseek-ai/cordis'
import { Adapter } from '@deepseek-ai/cordis-plugin-im-core'
import type {
  ChatRef,
  InboundMessage,
  MembersPage,
  MessageRef,
  Mode,
  PlatformError,
  PrepareContext,
  ResolvedResource,
  ResourceKind,
  ResourceRef,
  SendContext,
  SentPart,
  Target,
} from '@deepseek-ai/cordis-plugin-im-core'
import { Config } from './config.ts'
import { classifyZulipError } from './errors.ts'
import { botIdFromEmail, verifyIdentity } from './identity.ts'
import { serveMedia, uploadMedia } from './media.ts'
import type { ZulipMediaDeps } from './media.ts'
import { createMarkdownMode } from './modes/markdown.ts'
import { refuseThreadChat } from './modes/shared.ts'
import type { ZulipModeTypes } from './modes/shared.ts'
import { ZulipQueue } from './queue.ts'
import { createZulipRequest } from './request.ts'
import type { ZulipRequest } from './request.ts'
import {
  createReaction,
  deletePart,
  deleteReaction,
  getMessage,
  members,
  sendPayload,
} from './send.ts'
// The migrated declarations install every documented method on `Internal` when they are imported.
import './types/index.ts'
import { Internal } from './types/internal.ts'

/** The single mode this adapter always registers. */
export interface ZulipModes {
  [mode: string]: Mode<ZulipModeTypes>
  markdown: Mode<ZulipModeTypes>
}

/**
 * Process-local stream names, remembered from the platform's answers.
 *
 * `<channel>` elements may name only an id; a name learned from a send or a stream read lets later renders show the
 * name instead of the number. Nothing expires: a stream's id never changes, and a rename is picked up the next time
 * the adapter reads the stream.
 */
export class StreamDirectory {
  private readonly nameById = new Map<number, string>()
  private readonly idByName = new Map<string, number>()

  /** Record both directions of one stream. */
  rememberStream(streamId: number, name: string): void {
    if (name === '') return
    this.nameById.set(streamId, name)
    this.idByName.set(name, streamId)
  }

  /**
   * Name of a stream by its platform id.
   *
   * @param id - the stream id as an attribute string.
   * @returns the name, or undefined when the stream was never seen.
   */
  nameOf(id: string): string | undefined {
    const value = Number(id)
    return Number.isInteger(value) ? this.nameById.get(value) : undefined
  }
}

/**
 * Zulip adapter.
 *
 * The event queue is the only transport; identity comes from `GET /users/me`; inbound uploads are served from the
 * bot's own `satori:` route because reading them needs the bot's credentials, and outbound attachments are uploaded
 * with `POST /user_uploads` and linked inline.
 */
export class ZulipBot extends Adapter<Config, ZulipModes> {
  /** The adapter needs the Satori service and the isolated `http` service. */
  static override inject = ['satori', 'http']
  /** The Loader applies this schema to a profile row's `config` before the constructor runs. */
  static readonly Config = Config

  readonly modes: ZulipModes
  readonly modeOrder = ['markdown'] as const

  /** Endpoints and credentials shared by every API call of this bot. */
  readonly request: ZulipRequest
  /** Full typed Zulip API surface registered by the migrated declarations. */
  override readonly internal: Internal
  /** Stream names seen so far, for `<channel>` elements that carry only an id. */
  readonly streams = new StreamDirectory()
  /** `POST /register`'s `max_message_length`; undefined until (or unless) the server reported one. */
  maxMessageChars: number | undefined

  private queue: ZulipQueue | undefined

  constructor(ctx: Context, config: Config) {
    super(ctx, config, {
      id: botIdFromEmail(config.email),
      platform: 'zulip',
      adapter: 'zulip',
    })
    this.request = createZulipRequest(ctx, config)
    this.internal = new Internal(this.request)
    this.modes = {
      markdown: createMarkdownMode({
        limit: () => this.maxMessageChars,
        streams: this.streams,
      }),
    }
    this.defineInternalRoute('/media', ({ query }) =>
      serveMedia(this.mediaDeps(), query.get('path')),
    )
  }

  override async connect(): Promise<void> {
    try {
      const identity = await verifyIdentity(this.internal)
      this.selfId = identity.userId
      this.user = {
        id: identity.userId,
        name: identity.name,
        isBot: identity.isBot,
      }
    } catch (error) {
      // `Bot.start` only stores a connect failure on `bot.error`, so log it here.
      this.ctx.logger.error(
        'zulip: connect failed: %s',
        error instanceof Error ? error.message : String(error),
      )
      throw error
    }
    this.queue = new ZulipQueue(this)
    await this.queue.start()
  }

  override async disconnect(): Promise<void> {
    const queue = this.queue
    this.queue = undefined
    await queue?.stop()
  }

  override async upload(
    ref: ResourceRef,
    _scope: string,
    ctx: PrepareContext,
  ): Promise<ResolvedResource> {
    return await uploadMedia({ request: this.request }, ref, ctx)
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
      this,
      payload as Parameters<typeof sendPayload>[1],
      target,
      ctx,
    )
  }

  override async deletePart(
    part: SentPart,
    handle: Parameters<typeof deletePart>[2],
  ): Promise<void> {
    await deletePart(this, part, handle)
  }

  override async members(
    chat: ChatRef,
    cursor?: string,
    limit?: number,
  ): Promise<MembersPage> {
    return await members(this, chat, cursor, limit)
  }

  override async getMessage(
    chat: ChatRef,
    id: string,
  ): Promise<InboundMessage> {
    return await getMessage(this, chat, id)
  }

  override async createReaction(
    message: MessageRef,
    emoji: string,
  ): Promise<void> {
    await createReaction(this, message, emoji)
  }

  override async deleteReaction(
    message: MessageRef,
    emoji: string,
  ): Promise<void> {
    await deleteReaction(this, message, emoji)
  }

  override classify(error: unknown): PlatformError {
    return classifyZulipError(error)
  }

  /**
   * Name of one stream, fetched once and remembered.
   *
   * @param streamId - the stream's platform id.
   * @returns the name, or undefined when it cannot be read (the caller falls back to `unknown`).
   */
  async resolveStreamName(streamId: number): Promise<string | undefined> {
    const cached = this.streams.nameOf(String(streamId))
    if (cached !== undefined) return cached
    try {
      const answer = await this.internal.getStreamById(String(streamId))
      const name = answer.stream?.name
      if (name === undefined || name === '') return undefined
      this.streams.rememberStream(streamId, name)
      return name
    } catch (error) {
      this.ctx.logger.warn(
        'zulip: stream %s could not be read: %s',
        streamId,
        error instanceof Error ? error.message : String(error),
      )
      return undefined
    }
  }

  private mediaDeps(): ZulipMediaDeps {
    return {
      request: this.request,
      internal: this.internal,
      baseUrl: this.config.baseUrl.replace(/\/+$/, ''),
      warn: (message) => {
        this.ctx.logger.warn(message)
      },
    }
  }
}

export { Config }

export default ZulipBot
