/**
 * The Milky adapter: an application-side client of one protocol endpoint (LLOneBot, NapCat, …).
 *
 * The endpoint is a plain HTTP server with `/api` for calls and `/event` for the event stream. This adapter is an HTTP
 * client and a WebSocket client; it never serves anything and registers no `webServer` route. Its only inbound surface
 * is the `satori:` media routes it defines for the host to fetch lazily.
 */

import {
  Adapter,
  PlatformError,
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
  type Target,
  type WebSocket,
} from '@deepseek-ai/cordis-plugin-im-core'
import { Config } from './config.ts'
import {
  classifyMilkyError,
  MilkyApiError,
  MilkyConfigError,
} from './errors.ts'
import { implementsMilky1, verifyIdentity, versionWarning } from './identity.ts'
import { Internal } from './internal.ts'
import {
  createMilkyTextMode,
  type MilkyModeTypes,
  type MilkyPayload,
} from './modes/text.ts'
import { createReaction, deleteReaction, getMessage, members } from './reads.ts'
import {
  createMilkyRequest,
  eventUrl,
  milkyOrigin,
  normalizeEndpoint,
  type MilkyRequest,
} from './request.ts'
import { deletePart, refuseThreadChat, sendPayload } from './send.ts'
import { MilkyWs } from './ws.ts'

/** The modes this adapter always registers. */
export interface MilkyModes {
  [mode: string]: Mode<MilkyModeTypes>
  text: Mode<MilkyModeTypes>
}

/**
 * Milky adapter for one protocol endpoint.
 *
 * Identity comes from the required `selfId`, verified against `get_login_info.uin` on every connection; events arrive
 * over a reconnecting client WebSocket, while every write is an independent HTTP call.
 */
export class MilkyBot extends Adapter<Config, MilkyModes> {
  /** The adapter waits for the Satori service; the Loader row isolates `http` for this adapter. */
  static override inject = ['satori', 'http']
  /** The Loader applies this schema to a profile row's `config` before the constructor runs. */
  static readonly Config = Config

  readonly modes: MilkyModes = { text: createMilkyTextMode() }
  readonly modeOrder = ['text'] as const

  /** API endpoints derived from the origin of `endpoint`. */
  readonly request: MilkyRequest
  /** The whole Milky API surface, including the methods the DSH host does not call. */
  override readonly internal: Internal

  private readonly endpointError: Error | undefined
  private ws: MilkyWs | undefined

  /**
   * @param ctx - plugin context.
   * @param config - validated configuration; the constructor still asserts `selfId` against a config that bypassed the
   *   schema, because `bot.id` must be stable before any connection.
   * @throws MilkyConfigError when `selfId` is not a QQ number.
   */
  constructor(ctx: Context, config: Config) {
    const selfId = String(config.selfId)
    if (!/^\d+$/.test(selfId)) {
      throw new MilkyConfigError(
        `milky: selfId must be the bot QQ number (digits only), got "${config.selfId}"`,
      )
    }
    const endpoint = normalizeEndpoint(config.endpoint)
    let origin = ''
    let endpointError: Error | undefined
    try {
      origin = milkyOrigin(endpoint)
    } catch (error) {
      endpointError = error instanceof Error ? error : new Error(String(error))
    }
    super(
      ctx,
      { ...config, endpoint },
      { id: `milky:${selfId}`, platform: 'milky', adapter: 'milky' },
    )
    this.selfId = selfId
    this.request = createMilkyRequest(ctx, config.token, origin)
    this.internal = new Internal(this.request)
    this.endpointError = endpointError
    // Inbound media becomes a `satori:` route; the host fetches it only when it needs the bytes.
    this.defineInternalRoute('/resources/:resourceId', async ({ params }) =>
      this.serveResource(params.resourceId),
    )
    this.defineInternalRoute(
      '/files/:scene/:peer/:fileId',
      async ({ params, query }) =>
        this.serveFile(
          params.scene,
          params.peer,
          params.fileId,
          query.get('hash'),
        ),
    )
  }

  /**
   * Validate the endpoint and start the reconnect loop. Returns immediately: the loop dials in the background, so a
   * protocol endpoint that starts later does not hold up the plugin row.
   * @throws MilkyConfigError when `endpoint` is not an http(s) URL.
   */
  override async connect(): Promise<void> {
    if (this.endpointError !== undefined) {
      this.ctx.logger.error('milky: %s', this.endpointError.message)
      throw this.endpointError
    }
    const ws = new MilkyWs(this)
    this.ws = ws
    ws.start()
  }

  /** Stop the event stream and wait for the frame being handled. */
  override async disconnect(): Promise<void> {
    const ws = this.ws
    this.ws = undefined
    await ws?.stop()
  }

  /** Address of the event socket (`ws(s)://<origin>/event`) with the configured bearer token. */
  openEventSocket(): WebSocket {
    return this.ctx.http.ws(eventUrl(this.request), {
      ...(this.config.token === ''
        ? {}
        : { headers: { authorization: `Bearer ${this.config.token}` } }),
    }) as unknown as WebSocket
  }

  /**
   * Read and verify the endpoint identity, then report an unexpected protocol version.
   * @throws MilkyIdentityError when the endpoint is logged into another account.
   * @throws MilkyApiError when `get_login_info` itself fails (a transport failure, retried by the loop).
   */
  async identify(): Promise<void> {
    const login = await this.internal.getLoginInfo()
    if (
      login === undefined ||
      login === null ||
      typeof login.uin !== 'number'
    ) {
      // A 200 answer without the required field: the call ran, the receipt is incomplete.
      throw new MilkyApiError('milky: get_login_info answered without a uin', {
        api: 'get_login_info',
        httpStatus: 200,
      })
    }
    this.user = verifyIdentity(this.selfId, login)
    try {
      const info = await this.internal.getImplInfo()
      if (!implementsMilky1(info.milky_version))
        this.ctx.logger.warn('%s', versionWarning(info))
    } catch (error) {
      // The compatibility policy is forward-compatible, so a version read failure only costs the diagnostic.
      this.ctx.logger.warn(
        'milky: reading the endpoint implementation failed: %s',
        messageOf(error),
      )
    }
  }

  /**
   * Turn a media source into a URI the protocol endpoint can read.
   *
   * Milky has no message-media upload endpoint: image / record / video segments take a `file://`, `http(s)://` or
   * `base64://` URI and the endpoint fetches it itself. No size limit is applied here; the endpoint decides what it
   * accepts.
   *
   * @param ref - the resource placeholder produced by the mode.
   * @param _scope - cache scope from {@link resourceScope} (unused: the key is the source itself).
   * @param ctx - prepare context (byte fetch for `data:` / `satori:` sources).
   * @returns the URI to place in the segment.
   */
  override async upload(
    ref: ResourceRef,
    _scope: string,
    ctx: PrepareContext,
  ): Promise<ResolvedResource> {
    const src = ref.src
    if (
      /^https?:/i.test(src) ||
      src.startsWith('file:') ||
      src.startsWith('base64:')
    )
      return { key: src }
    if (/^data:/i.test(src)) {
      const base64 = /^data:[^,]*;base64,([\s\S]*)$/.exec(src)
      if (base64 !== null) return { key: `base64://${base64[1]}` }
      return await this.fetchAsBase64(src, ctx)
    }
    if (src.startsWith('satori:')) return await this.fetchAsBase64(src, ctx)
    throw new PlatformError(
      'invalid',
      `milky: unsupported media source "${preview(src)}"`,
      { published: 'no' },
    )
  }

  /** No platform-side resource is reused by this adapter; the scope only separates bots in the prepare cache. */
  override resourceScope(target: Target, _kind: ResourceKind): string {
    refuseThreadChat(target)
    return this.id
  }

  /**
   * Publish one serialized payload: a segment message, or one file uploaded to the QQ file area.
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
      { internal: this.internal },
      payload as MilkyPayload,
      target,
      ctx,
    )
  }

  /**
   * Delete one published part: recall a message, or delete a group file.
   * @param part - the published part.
   * @param handle - the message handle (carries the target chat).
   */
  override async deletePart(
    part: SentPart,
    handle: MessageHandle,
  ): Promise<void> {
    await deletePart({ internal: this.internal }, part, handle)
  }

  override classify(error: unknown) {
    return classifyMilkyError(error)
  }

  /**
   * List the people a chat lists as its members.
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
    return await members(this.internal, chat, cursor, limit)
  }

  /**
   * Read one message by id, expanding a merged forward placeholder.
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
   * Add one reaction (group chats only).
   * @param message - the reacted message.
   * @param emoji - `<reaction_type>|<reaction_id>`, or a bare face id.
   */
  override async createReaction(
    message: MessageRef,
    emoji: string,
  ): Promise<void> {
    await createReaction(this.internal, message, emoji)
  }

  /**
   * Remove one reaction (group chats only).
   * @param message - the reacted message.
   * @param emoji - `<reaction_type>|<reaction_id>`, or a bare face id.
   */
  override async deleteReaction(
    message: MessageRef,
    emoji: string,
  ): Promise<void> {
    await deleteReaction(this.internal, message, emoji)
  }

  /** Fetch a source into a `base64://` URI, keeping the name the source reported. */
  private async fetchAsBase64(
    src: string,
    ctx: PrepareContext,
  ): Promise<ResolvedResource> {
    const fetched = await ctx.fetch(src, ctx.signal)
    return {
      key: `base64://${Buffer.from(fetched.data).toString('base64')}`,
      ...(fetched.name === undefined || fetched.name === ''
        ? {}
        : { extra: { name: fetched.name } }),
    }
  }

  /** Serve one `resource_id` by resolving it to a temporary URL when the host reads it. */
  private async serveResource(resourceId: string): Promise<Response> {
    const id = decodeURIComponentOrUndefined(resourceId)
    if (id === undefined) return new Response(null, { status: 400 })
    try {
      const result = await this.internal.getResourceTempUrl(id)
      const url = result?.url
      if (typeof url !== 'string' || url === '')
        return new Response(null, { status: 502 })
      return await this.proxy(url)
    } catch (error) {
      // The upstream error can carry a CDN URL with its token, so only the failure class is logged.
      this.ctx.logger.warn(
        'milky: resource %s could not be served (%s)',
        id,
        failureOf(error),
      )
      return new Response(null, { status: 502 })
    }
  }

  /** Serve one file of the file area through `get_*_file_download_url`. */
  private async serveFile(
    scene: string,
    peer: string,
    fileId: string,
    hash: string | null,
  ): Promise<Response> {
    const file = decodeURIComponentOrUndefined(fileId)
    if (file === undefined) return new Response(null, { status: 400 })
    const peerId = Number(peer)
    if (!Number.isSafeInteger(peerId) || peerId <= 0)
      return new Response(null, { status: 400 })
    try {
      let url: string | undefined
      if (scene === 'group') {
        url = (await this.internal.getGroupFileDownloadUrl(peerId, file))
          ?.download_url
      } else if (scene === 'private' || scene === 'temp') {
        if (hash === null || hash === '')
          return new Response(null, { status: 400 })
        url = (
          await this.internal.getPrivateFileDownloadUrl(peerId, file, hash)
        )?.download_url
      } else {
        return new Response(null, { status: 400 })
      }
      if (typeof url !== 'string' || url === '')
        return new Response(null, { status: 502 })
      return await this.proxy(url)
    } catch (error) {
      this.ctx.logger.warn(
        'milky: file %s could not be served (%s)',
        file,
        failureOf(error),
      )
      return new Response(null, { status: 502 })
    }
  }

  /** Fetch an upstream URL and pass its status, body and content type through. */
  private async proxy(url: string): Promise<Response> {
    const response = await this.ctx.http(url, {})
    const headers = new Headers()
    const contentType = response.headers.get('content-type')
    if (contentType !== null) headers.set('content-type', contentType)
    return new Response(response.body, { status: response.status, headers })
  }
}

/** Decode one URL path parameter, or refuse a malformed escape. */
function decodeURIComponentOrUndefined(value: string): string | undefined {
  try {
    return decodeURIComponent(value)
  } catch (error) {
    void error
    return undefined
  }
}

/** A short, token-free description of a caught failure for a log line. */
function failureOf(error: unknown): string {
  if (error instanceof MilkyApiError)
    return `${error.api} failed (${error.httpStatus ?? error.retcode ?? 'no status'})`
  return error instanceof Error ? error.name : 'unknown error'
}

/** Describe a caught value for a log line. */
function messageOf(error: unknown): string {
  return error instanceof Error ? error.message : String(error)
}

/** A source shortened for a diagnostic (a data: URL can be megabytes long). */
function preview(src: string): string {
  return src.length <= 120 ? src : `${src.slice(0, 120)}…`
}

export default MilkyBot
