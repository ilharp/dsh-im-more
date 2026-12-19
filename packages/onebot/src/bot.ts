import type { Context } from '@deepseek-ai/cordis'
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
import { Adapter, PlatformError } from '@deepseek-ai/cordis-plugin-im-core'
import { fileURLToPath } from 'node:url'
import { Config } from './config.ts'
import { classifyOneBotError } from './errors.ts'
import { createSegmentMode } from './modes/segment.ts'
import type { OneBotModeTypes, OneBotPayload } from './modes/shared.ts'
import { refuseThreadChat } from './modes/shared.ts'
import type { OneBotSendDeps } from './send.ts'
import {
  createReaction,
  deletePart,
  deleteReaction,
  getMessage,
  members,
  normalizeSource,
  sendPayload,
} from './send.ts'
import { OneBotHttp } from './transport/http.ts'
import { OneBotWsClient } from './transport/ws.ts'
import { OneBotWsServer } from './transport/wsReverse.ts'
import { Internal } from './types.ts'

/** The single mode this adapter always registers. */
export interface OneBotModes {
  [mode: string]: Mode<OneBotModeTypes>
  segment: Mode<OneBotModeTypes>
}

/** A transport `connect` starts and `disconnect` stops. */
interface OneBotTransport {
  start(): Promise<void>
  stop(): Promise<void>
}

/**
 * OneBot 11 adapter.
 *
 * The implementation is a third-party process; this adapter is the framework side of the protocol. Identity is the
 * configured `selfId`, verified with `get_login_info` on the forward WebSocket, and the transports are the three
 * `protocol` values of the upstream plugin.
 */
export class OneBotBot extends Adapter<Config, OneBotModes> {
  /** The adapter needs the Satori service and the isolated `http` service. */
  static override inject = ['satori', 'http']
  /** The Loader applies this schema to a profile row's `config` before the constructor runs. */
  static readonly Config = Config

  readonly modes: OneBotModes
  readonly modeOrder = ['segment'] as const

  /** Full typed OneBot 11 action surface registered by the migrated declarations. */
  override readonly internal: Internal

  private transport: OneBotTransport | undefined

  constructor(ctx: Context, config: Config) {
    super(ctx, config, {
      id: `onebot:${config.selfId}`,
      platform: 'onebot',
      adapter: 'onebot',
    })
    this.selfId = config.selfId
    this.modes = {
      segment: createSegmentMode(config.advanced.splitMixedContent),
    }
    this.internal = new Internal(this)
  }

  override async connect(): Promise<void> {
    this.validate()
    const transport = this.createTransport()
    this.transport = transport
    try {
      await transport.start()
    } catch (error) {
      this.transport = undefined
      throw error
    }
  }

  override async disconnect(): Promise<void> {
    const transport = this.transport
    this.transport = undefined
    await transport?.stop()
  }

  /**
   * Resolve one outbound resource.
   *
   * OneBot has no upload endpoint: an image, record or video segment carries its source, which the implementation
   * fetches itself. A `<file>` needs a path on the implementation's host, so a local `file:` source is used directly
   * and anything else is handed to `download_file`.
   */
  override async upload(
    ref: ResourceRef,
    _scope: string,
    _ctx: PrepareContext,
  ): Promise<ResolvedResource> {
    if (ref.kind !== 'file') return { key: normalizeSource(ref.src) }
    if (ref.src.startsWith('file:')) {
      return { key: fileURLToPath(ref.src) }
    }
    const downloaded: string | undefined = await this.internal.downloadFile(
      ref.src,
    )
    if (downloaded === undefined) {
      throw new PlatformError(
        'not-found',
        `onebot: download_file returned no path for ${ref.src}`,
      )
    }
    return { key: downloaded }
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
      this.sendDeps(),
      payload as OneBotPayload,
      target,
      ctx,
    )
  }

  override async deletePart(part: SentPart): Promise<void> {
    await deletePart(this.sendDeps(), part)
  }

  override async members(
    chat: ChatRef,
    _cursor?: string,
    _limit?: number,
  ): Promise<MembersPage> {
    return await members(this.sendDeps(), chat)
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
    return classifyOneBotError(error)
  }

  private sendDeps(): OneBotSendDeps {
    return { internal: this.internal }
  }

  /** Reject a configuration the selected transport cannot work from; such a failure is not retryable. */
  private validate(): void {
    const { protocol, endpoint } = this.config
    if (protocol === 'ws-reverse') return
    if (endpoint === '') {
      throw this.fail(
        `onebot: protocol "${protocol}" needs endpoint (the implementation's ${protocol === 'ws' ? 'ws' : 'http'}:// URL)`,
      )
    }
    let url: URL
    try {
      url = new URL(endpoint)
    } catch {
      throw this.fail(`onebot: endpoint "${endpoint}" is not a valid URL`)
    }
    const accepted = protocol === 'ws' ? ['ws:', 'wss:'] : ['http:', 'https:']
    if (!accepted.includes(url.protocol)) {
      throw this.fail(
        `onebot: endpoint "${endpoint}" must be a ${accepted.join(' or ')} URL for protocol "${protocol}"`,
      )
    }
  }

  private fail(message: string): Error {
    this.ctx.logger.error(message)
    return new Error(message)
  }

  private createTransport(): OneBotTransport {
    switch (this.config.protocol) {
      case 'ws':
        return new OneBotWsClient(this)
      case 'ws-reverse':
        return new OneBotWsServer(this)
      case 'http':
        return new OneBotHttp(this)
    }
  }
}

export { Config }

export default OneBotBot
