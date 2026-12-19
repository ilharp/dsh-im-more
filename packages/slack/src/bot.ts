import type { Context } from '@deepseek-ai/cordis'
import { Adapter, createThreadChat } from '@deepseek-ai/cordis-plugin-im-core'
import type {
  ChatRef,
  InboundMessage,
  MembersPage,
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
import { configError, Config } from './config.ts'
import { classifySlackError } from './errors.ts'
import { verifyIdentity } from './identity.ts'
import { createMrkdwnMode } from './modes/mrkdwn.ts'
import { fileName } from './modes/shared.ts'
import type { SlackModeTypes } from './modes/shared.ts'
import {
  callApi,
  createSlackApi,
  downloadFile,
  putUploadBytes,
  startUpload,
} from './request.ts'
import type { SlackApi } from './request.ts'
import {
  createReaction,
  deletePart,
  deleteReaction,
  getMessage,
  members,
  sendPayload,
} from './send.ts'
import type { SlackSendDeps } from './send.ts'
import { threadTsOfTarget } from './thread.ts'
import { SlackSocketMode } from './transport/socket.ts'
import { SlackWebhook } from './transport/webhook.ts'
// The migrated declarations install every documented method on `Internal` when they are imported.
import './types/index.ts'
import { Internal } from './types/internal.ts'

/** The single mode this adapter always registers. */
export interface SlackModes {
  [mode: string]: Mode<SlackModeTypes>
  mrkdwn: Mode<SlackModeTypes>
}

/** A transport `connect` starts and `disconnect` stops. */
interface SlackTransport {
  start(): Promise<void>
  stop(): Promise<void>
}

/** The `files.info` fields this adapter reads. */
interface FilesInfoAnswer {
  ok?: boolean
  file?: { url_private?: string }
}

/** Message of any caught value, for a log line. */
function messageOf(error: unknown): string {
  return error instanceof Error ? error.message : String(error)
}

/**
 * Name of an attachment whose element declared none.
 * @param ref - the unresolved resource.
 * @returns the source's file name, else one naming the kind.
 */
function uploadName(ref: ResourceRef): string {
  const named = fileName(undefined, ref.src)
  return named === 'file' ? `slack-${ref.kind}` : named
}

/**
 * Slack adapter.
 *
 * Identity is the configured `selfId`, checked against `auth.test` on connect; Socket Mode and the Events API are the
 * two transports; `mrkdwn` is the only mode, because Slack message text is the only way the upstream adapter ever
 * rendered content. Inbound media is served from the bot's own `satori:` route, because `url_private` needs the bot
 * token and the host does not have it.
 */
export class SlackBot extends Adapter<Config, SlackModes> {
  /** The adapter needs the Satori service and the isolated `http` service. */
  static override inject = ['satori', 'http']
  /** The Loader applies this schema to a profile row's `config` before the constructor runs. */
  static readonly Config = Config

  readonly modes: SlackModes
  readonly modeOrder = ['mrkdwn'] as const

  /** Endpoints shared by every Web API call of this bot. */
  readonly api: SlackApi
  /** Full typed Slack Web API surface registered by the migrated declarations. */
  override readonly internal: Internal
  /** `team_id` of the installation, once `auth.test` answered. */
  teamId: string | undefined

  private transport: SlackTransport | undefined

  constructor(ctx: Context, config: Config) {
    // A profile whose protocol lacks its credential cannot work at all; refusing it here fails at load instead of at
    // the first dial or the first callback.
    const invalid = configError(config)
    if (invalid !== undefined) throw invalid
    super(ctx, config, {
      id: `slack:${config.selfId}`,
      platform: 'slack',
      adapter: 'slack',
    })
    this.selfId = config.selfId
    this.api = createSlackApi(ctx, config)
    // The migrated client addresses the API root with absolute paths, so the http service it uses carries the root as
    // its base URL (the upstream adapter injected the same base).
    this.internal = new Internal(
      this,
      this.ctx.http.extend({ baseUrl: `${this.api.base}/` }),
    )
    this.modes = { mrkdwn: createMrkdwnMode(config.replyBroadcast) }
    this.defineInternalRoute('/files/:fileId', async ({ params }) =>
      this.serveFile(params.fileId),
    )
  }

  override async connect(): Promise<void> {
    try {
      const identity = await verifyIdentity(this.api, this.config.selfId)
      this.selfId = identity.userId
      this.teamId = identity.teamId
      this.user = {
        id: identity.userId,
        name: identity.userName === '' ? identity.userId : identity.userName,
        isBot: true,
      }
    } catch (error) {
      // `Bot.start` only stores a connect failure on `bot.error`, so log it here.
      this.ctx.logger.error('slack: connect failed: %s', messageOf(error))
      throw error
    }
    this.transport =
      this.config.protocol === 'http'
        ? new SlackWebhook(this)
        : new SlackSocketMode(this)
    await this.transport.start()
  }

  override async disconnect(): Promise<void> {
    const transport = this.transport
    this.transport = undefined
    await transport?.stop()
  }

  /**
   * Upload one outbound attachment through the two-step file API.
   *
   * `files.upload` is retired, so the bytes go to a pre-signed URL and the returned file id is what
   * `files.completeUploadExternal` shares into the channel.
   */
  override async upload(
    ref: ResourceRef,
    _scope: string,
    ctx: PrepareContext,
  ): Promise<ResolvedResource> {
    const fetched = await ctx.fetch(ref.src, ctx.signal)
    const name = ref.meta.name ?? fetched.name ?? uploadName(ref)
    const ticket = await startUpload(
      this.api,
      { name, length: fetched.data.byteLength },
      ctx.signal,
    )
    await putUploadBytes(this.api, ticket, fetched.data, ctx.signal)
    return { key: ticket.fileId, extra: { name } }
  }

  override resourceScope(target: Target, _kind: ResourceKind): string {
    threadTsOfTarget(this.config.threadScope, target)
    return this.id
  }

  /**
   * Derive a thread chat from a parent chat and thread root timestamp. Only
   * available while `threadScope` is `thread`.
   *
   * @param parent - the parent chat (any non-thread chat).
   * @param rootMessageId - timestamp of the thread root message.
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
    return await sendPayload(
      this.sendDeps(),
      payload as Parameters<typeof sendPayload>[1],
      target,
      ctx,
    )
  }

  override async deletePart(
    part: SentPart,
    handle: Parameters<typeof deletePart>[2],
  ): Promise<void> {
    await deletePart(this.sendDeps(), part, handle)
  }

  override async members(
    chat: ChatRef,
    cursor?: string,
    limit?: number,
  ): Promise<MembersPage> {
    return await members(this.sendDeps(), chat, cursor, limit)
  }

  override async getMessage(
    chat: ChatRef,
    id: string,
  ): Promise<InboundMessage> {
    return await getMessage(this.sendDeps(), this, chat, id)
  }

  override async createReaction(
    message: MessageRef,
    emoji: string,
  ): Promise<void> {
    await createReaction(this.sendDeps(), message, emoji)
  }

  override async deleteReaction(
    message: MessageRef,
    emoji: string,
  ): Promise<void> {
    await deleteReaction(this.sendDeps(), message, emoji)
  }

  override classify(error: unknown) {
    return classifySlackError(error)
  }

  private sendDeps(): SlackSendDeps {
    return { api: this.api, teamId: this.teamId }
  }

  /**
   * Resolve one `satori:` file route.
   *
   * `files.info` names the download URL, which is fetched with the bot token only when its host belongs to Slack; the
   * bytes are streamed back to the host without buffering.
   */
  private async serveFile(fileId: string): Promise<Response> {
    try {
      const answer = await callApi<FilesInfoAnswer>(this.api, 'filesInfo', {
        file: fileId,
      })
      const src = answer.file?.url_private
      if (src === undefined || src === '') {
        return new Response(null, { status: 404 })
      }
      const response = await downloadFile(this.api, src)
      const headers = new Headers()
      const mime = response.headers.get('content-type')
      if (mime !== null) headers.set('content-type', mime)
      return new Response(response.body, { status: response.status, headers })
    } catch (error) {
      this.ctx.logger.warn(
        'slack: file %s could not be served: %s',
        fileId,
        messageOf(error),
      )
      return new Response(null, { status: 502 })
    }
  }
}

export { Config }

export default SlackBot
