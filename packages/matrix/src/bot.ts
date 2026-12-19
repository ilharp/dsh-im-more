/**
 * Matrix Application Service adapter.
 *
 * The only transport is the homeserver's transaction push into a profile-provided `webServer`; the bot first registers
 * its virtual user (`m.login.application_service`), then runs one full-state sync to learn its rooms, then registers
 * the transaction route and goes online. There is no `/sync` message loop and no end-to-end encryption: encrypted
 * rooms are unusable, and `m.room.encrypted` events are dropped.
 *
 * The mode is `html` only: Matrix's rich text is `org.matrix.custom.html` plus a plain `body`, and a plain-only mode
 * would be the same payload without the two format fields. Media is uploaded to the media repository; inbound `mxc:`
 * URIs are served through the authenticated download endpoint behind the bot's own `satori:` route.
 */

import type { Context } from '@deepseek-ai/cordis'
import { Adapter, createThreadChat } from '@deepseek-ai/cordis-plugin-im-core'
import type {
  ChatRef,
  InboundMessage,
  MembersPage,
  MessageHandle,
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
import { MatrixAppService } from './as.ts'
import { Config, configError } from './config.ts'
import type { Config as MatrixConfig } from './config.ts'
import { decodeEvent, decodeMessage } from './decode.ts'
import type { MatrixDecoderHost } from './decode.ts'
import { classifyMatrixError, isTokenFailure } from './errors.ts'
import { establishIdentity, matrixUserId } from './identity.ts'
import { mediaResponse, parseMxc, uploadResource } from './media.ts'
import { MatrixClient } from './request.ts'
import { enumerateRooms, RoomCache } from './rooms.ts'
import {
  createReaction,
  deletePart,
  getMessage,
  idempotentSend,
  members,
  sendPayload,
} from './send.ts'
import type { MatrixSendDeps } from './send.ts'
import { threadRootOfTarget } from './thread.ts'
import { createHtmlMode } from './modes/html.ts'
import type { MatrixModeTypes, MatrixPayload } from './modes/shared.ts'
import { Internal } from './types.ts'

/** The one mode this adapter implements. */
export interface MatrixModes {
  [mode: string]: Mode<MatrixModeTypes>
  html: Mode<MatrixModeTypes>
}

/** Message of any caught value, for a log line. */
function messageOf(error: unknown): string {
  return error instanceof Error ? error.message : String(error)
}

/**
 * Matrix Application Service adapter.
 *
 * Identity is the configured virtual user (`@<id>:<host>`), registered or logged in on connect; the inbound route is
 * the Application Service API below `path`; the room cache is filled by the one-shot full-state sync.
 */
export class MatrixBot
  extends Adapter<MatrixConfig, MatrixModes>
  implements MatrixDecoderHost
{
  /** The adapter needs the Satori service and the isolated `http` service. */
  static override inject = ['satori', 'http']
  /** The Loader applies this schema to a profile row's `config` before the constructor runs. */
  static readonly Config = Config

  readonly modes: MatrixModes = { html: createHtmlMode() }
  readonly modeOrder = ['html'] as const

  /** Homeserver root plus `/_matrix`, without a trailing slash. */
  readonly endpoint: string
  /** Client-Server transport shared by `Internal` and the adapter's own calls. */
  readonly request: MatrixClient
  /** The same client under the name the migrated upstream `Internal` uses (`bot.http`). */
  readonly http: MatrixClient
  /** Full typed Client-Server / Application Service surface (the migrated upstream client). */
  override readonly internal: Internal
  /** Names, members, summaries, direct markers and encryption markers per room. */
  readonly rooms = new RoomCache()
  /** Random process base of transaction ids, so a restart cannot collide with an old id. */
  txnBase = Math.round(Math.random() * 1_000)
  /** Monotonic transaction id counter. */
  txnCounter = 0

  private appService: MatrixAppService | undefined

  /** Whether an invitation of the bot itself is joined automatically. */
  get autoJoin(): boolean {
    return this.config.autoJoin
  }

  /** Whether threaded events become their own thread chats. */
  get threadScope(): MatrixConfig['threadScope'] {
    return this.config.threadScope
  }

  constructor(ctx: Context, config: MatrixConfig) {
    const invalid = configError(config)
    if (invalid !== undefined) throw invalid
    const selfId = matrixUserId(config)
    super(ctx, config, {
      id: `matrix:${selfId}`,
      platform: 'matrix',
      adapter: 'matrix',
    })
    this.selfId = selfId
    this.user = { id: selfId, name: config.name ?? config.id, isBot: true }
    this.endpoint = `${config.endpoint}/_matrix`
    this.request = new MatrixClient(ctx, this.endpoint)
    this.http = this.request
    this.internal = new Internal(this)
    this.defineInternalRoute('/media', (request) => this.serveMedia(request))
  }

  override async connect(): Promise<void> {
    try {
      await establishIdentity(this)
      await this.refreshRooms()
      const appService = new MatrixAppService(this)
      await appService.start()
      this.appService = appService
      this.online()
    } catch (error) {
      // `Bot.start` only stores a connect failure on `bot.error`; the log line names the failure for the operator.
      this.ctx.logger.error('matrix: connect failed: %s', messageOf(error))
      await this.appService?.stop()
      this.appService = undefined
      throw error
    }
  }

  override async disconnect(): Promise<void> {
    const appService = this.appService
    this.appService = undefined
    await appService?.stop()
  }

  override async upload(
    ref: ResourceRef,
    _scope: string,
    ctx: PrepareContext,
  ): Promise<ResolvedResource> {
    return await this.withApi(() => uploadResource(this.request, ref, ctx))
  }

  override resourceScope(target: Target, _kind: ResourceKind): string {
    threadRootOfTarget(this.config.threadScope, target)
    // An uploaded media item belongs to the bot user and is valid in every room it sends to.
    return this.id
  }

  /**
   * Derive a thread chat from a parent chat and thread root event id. Only
   * available while `threadScope` is `thread`.
   *
   * @param parent - the parent chat (any non-thread chat).
   * @param rootMessageId - event id of the thread root message.
   * @param name - optional display name for the thread.
   * @returns the derived thread chat, or `undefined` when unsupported.
   */
  override threadChat(
    parent: ChatRef,
    rootMessageId: string,
    name?: string,
  ): ChatRef | undefined {
    if (this.config.threadScope !== 'thread') return undefined
    if (parent.type === 'thread') return undefined
    if (parent.id.trim() === '') return undefined
    if (rootMessageId.trim() === '') return undefined
    return createThreadChat(parent, rootMessageId, name)
  }

  override async sendPayload(
    payload: unknown,
    target: Target,
    ctx: SendContext,
  ): Promise<SentPart> {
    try {
      return await this.withApi(() =>
        sendPayload(this.sendDeps(), payload as MatrixPayload, target, ctx),
      )
    } catch (error) {
      // The upload already succeeded; a later failure leaves the media in the repository with no event referencing it.
      const value = payload as MatrixPayload
      if (value.kind === 'media') {
        this.ctx.logger.warn(
          'matrix: a send attempt for uploaded media %s failed: %s',
          value.url,
          messageOf(error),
        )
      }
      throw error
    }
  }

  override idempotentSend(target: Target, ctx: SendContext): boolean {
    return idempotentSend(target, ctx)
  }

  override async deletePart(
    part: SentPart,
    handle: MessageHandle,
  ): Promise<void> {
    await this.withApi(() => deletePart(this.sendDeps(), part, handle))
  }

  override async createReaction(
    message: MessageRef,
    emoji: string,
  ): Promise<void> {
    await this.withApi(() => createReaction(this.sendDeps(), message, emoji))
  }

  override async members(
    chat: ChatRef,
    cursor?: string,
    limit?: number,
  ): Promise<MembersPage> {
    return await this.withApi(() =>
      members(this.sendDeps(), chat, cursor, limit),
    )
  }

  override async getMessage(
    chat: ChatRef,
    id: string,
  ): Promise<InboundMessage> {
    return await this.withApi(() => getMessage(this.sendDeps(), chat, id))
  }

  override classify(error: unknown) {
    return classifyMatrixError(error)
  }

  /** Decode one Application Service event into the session the transport publishes. */
  async decode(event: Parameters<typeof decodeEvent>[1]) {
    return await decodeEvent(this, event)
  }

  /** Debug log of one dropped inbound event. */
  log(message: string): void {
    this.ctx.logger.debug(message)
  }

  /** Warning log of an unreadable room or a failed state refresh. */
  warn(message: string): void {
    this.ctx.logger.warn(message)
  }

  /** Join one room without refreshing; the self-join event triggers the refresh. */
  async joinRoom(roomId: string): Promise<void> {
    await this.internal.joinRoom(roomId)
  }

  /**
   * Run the one-shot full-state sync and apply it, joining the rooms the bot was invited into when `autoJoin` is on.
   *
   * The sync's timeline is history the host store already owns, so it is only read for state. A successful join runs
   * the same query once more, which is what puts the new room's name, members and summary in the cache.
   */
  async refreshRooms(): Promise<void> {
    const invites = await enumerateRooms(this.internal, this.rooms, this.selfId)
    if (invites.length === 0) return
    if (!this.config.autoJoin) {
      for (const roomId of invites)
        this.ctx.logger.info(
          `matrix: invited to ${roomId}; autoJoin is off, so it is not joined`,
        )
      return
    }
    let joined = false
    for (const roomId of invites) {
      try {
        await this.internal.joinRoom(roomId)
        joined = true
      } catch (error) {
        // The invitation stays in force, so a later connect retries it; one unjoinable room must not fail the rest.
        this.ctx.logger.warn(
          `matrix: could not join invited room ${roomId}: ${messageOf(error)}`,
        )
      }
    }
    if (joined) await enumerateRooms(this.internal, this.rooms, this.selfId)
  }

  /**
   * Take the bot offline when a Client-Server call reports that its token is gone.
   * @param error - the caught failure of an outbound call or an inbound event handler.
   */
  noteRuntimeError(error: unknown): void {
    if (!isTokenFailure(error)) return
    this.ctx.logger.error(
      'matrix: the user access token was rejected (%s); replace the registration credentials and restart',
      messageOf(error),
    )
    this.offline(error)
  }

  /** Adapt one authenticated media download into the host's response. */
  private async serveMedia(
    request: Request & { query: URLSearchParams },
  ): Promise<Response> {
    const value = request.query.get('mxc')
    if (value === null) return new Response(null, { status: 400 })
    const parsed = parseMxc(
      value.startsWith('mxc://') ? value : `mxc://${value}`,
    )
    if (parsed === undefined) return new Response(null, { status: 400 })
    try {
      return mediaResponse(
        await this.request.download(parsed.serverName, parsed.mediaId),
      )
    } catch (error) {
      this.noteRuntimeError(error)
      this.ctx.logger.warn(
        'matrix: media %s/%s could not be served: %s',
        parsed.serverName,
        parsed.mediaId,
        messageOf(error),
      )
      return new Response(null, { status: 502 })
    }
  }

  /** Run one outbound call, marking the bot offline when the failure is a dead token. */
  private async withApi<T>(run: () => Promise<T>): Promise<T> {
    try {
      return await run()
    } catch (error) {
      this.noteRuntimeError(error)
      throw error
    }
  }

  private sendDeps(): MatrixSendDeps {
    return {
      client: this.request,
      selfId: this.selfId,
      nextTxn: () => this.txnBase + this.txnCounter++,
      rooms: this.rooms,
      isBot: (userId) =>
        this.ctx.bots.some(
          (bot) => bot.platform === 'matrix' && bot.selfId === userId,
        ),
      decode: (chat, event) => decodeMessage(this, event, chat),
    }
  }
}

export { Config }

export default MatrixBot
