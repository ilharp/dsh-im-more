import type { Context } from '@deepseek-ai/cordis'
import {
  Adapter,
  PlatformError,
  Status,
} from '@deepseek-ai/cordis-plugin-im-core'
import type {
  Mode,
  PrepareContext,
  ResolvedResource,
  ResourceKind,
  ResourceRef,
  SendContext,
  SentPart,
  Target,
} from '@deepseek-ai/cordis-plugin-im-core'
import type { Attachment, ParsedMail } from 'mailparser'
import { addressOf, Config } from './config.ts'
import type { Config as MailConfig } from './config.ts'
import { decodeMessage } from './decode.ts'
import type { MailDecoder, MailSource } from './decode.ts'
import { classifyMailError } from './errors.ts'
import { MediaStaging } from './media.ts'
import { createHtmlMode } from './modes/html.ts'
import type { MailModeTypes, MailPayload } from './modes/shared.ts'
import { refuseThreadChat } from './modes/shared.ts'
import { sendPayload } from './send.ts'
import { ImapTransport } from './transport/imap.ts'
import { SMTP } from './mail.ts'

/** The one mode this adapter implements. */
export interface MailModes {
  [mode: string]: Mode<MailModeTypes>
  html: Mode<MailModeTypes>
}

/** The error message of a caught value. */
function messageOf(error: unknown): string {
  return error instanceof Error ? error.message : String(error)
}

/** Response headers of one attachment served through the `satori:` route. */
function attachmentHeaders(attachment: Attachment): Headers {
  const headers = new Headers({ 'content-type': attachment.contentType })
  const disposition = attachment.contentDisposition ?? 'attachment'
  headers.set(
    'content-disposition',
    attachment.filename === undefined
      ? disposition
      : `${disposition}; filename="${attachment.filename.replaceAll('"', '')}"`,
  )
  return headers
}

/**
 * Mail adapter: IMAP inbound, SMTP outbound, one `html` mode.
 *
 * Identity is fixed at construction because a mail account has no platform user id to look up: `bot.id` is
 * `mail:<address>` and `bot.selfId` is the address itself. Inbound messages are acknowledged by `\\Seen` only after
 * `bot.receive` accepted them; outbound attachments are staged in memory between `prepare` and `sendPayload`.
 */
export class MailBot extends Adapter<MailConfig, MailModes> {
  /** The Loader applies this schema to a profile row's `config` before the constructor runs. */
  static readonly Config = Config

  readonly modes: MailModes = { html: createHtmlMode() }
  readonly modeOrder = ['html'] as const

  /** Outbound SMTP transport (the adapter's platform API). */
  override readonly internal: SMTP
  /** Outbound attachment bytes between `prepare` and `sendPayload`. */
  readonly staging: MediaStaging

  private transport: ImapTransport | undefined
  /** Single-entry memo of the last message fetched for an attachment, so a message with several attachments costs one fetch. */
  private memo: { uid: number; mail: ParsedMail } | undefined

  constructor(ctx: Context, config: MailConfig) {
    const address = addressOf(config)
    super(ctx, config, {
      id: `mail:${address}`,
      platform: 'mail',
      adapter: 'mail',
    })
    this.selfId = address
    this.user = {
      id: address,
      ...(config.name ? { name: config.name } : {}),
      isBot: true,
    }
    this.internal = new SMTP(config)
    this.staging = new MediaStaging(
      config.media.stagingTtlMs,
      config.media.maxStagedBytes,
    )
    this.defineInternalRoute('/messages/:uid/attachments/:index', (request) =>
      this.serveAttachment(request),
    )
  }

  override async connect(): Promise<void> {
    // A wrong SMTP configuration becomes visible at startup, but inbound must not be blocked by it.
    try {
      await this.internal.transporter.verify()
      this.ctx.logger.debug('mail: SMTP credentials verified')
    } catch (error) {
      this.ctx.logger.warn(
        'mail: SMTP verification failed, sending may fail: %s',
        messageOf(error),
      )
    }
    const transport = new ImapTransport({
      config: this.config,
      logger: this.ctx.logger,
      deliver: (mail, source) => this.deliver(mail, source),
      onOnline: () => {
        this.online()
      },
      onReconnect: () => {
        this.status = Status.RECONNECT
      },
      onOffline: (error) => {
        this.offline(error)
      },
    })
    this.transport = transport
    try {
      await transport.start()
    } catch (error) {
      // `Bot.start` only stores a connect failure on `bot.error`; a permanent failure belongs in the log as well.
      this.ctx.logger.error('mail: connect failed: %s', messageOf(error))
      await transport.stop()
      this.transport = undefined
      throw error
    }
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
    let fetched
    try {
      fetched = await ctx.fetch(ref.src, ctx.signal)
    } catch (error) {
      // No byte left this host, so the publication certainly did not happen.
      throw new PlatformError(
        'invalid',
        `mail: the resource "${ref.src}" could not be read: ${messageOf(error)}`,
        {
          published: 'no',
          cause: error,
        },
      )
    }
    const mime = ref.meta.mime ?? fetched.mime
    return this.staging.stage({
      data: fetched.data,
      name: ref.meta.name ?? fetched.name ?? '',
      ...(mime === undefined ? {} : { mime }),
    })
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
    return sendPayload(
      { config: this.config, staging: this.staging, smtp: this.internal },
      payload as MailPayload,
      target,
      ctx,
    )
  }

  override classify(error: unknown) {
    return classifyMailError(error)
  }

  /** Decode and hand one message to the host; `\\Seen` is written by the transport once this resolved. */
  private async deliver(mail: ParsedMail, source: MailSource): Promise<void> {
    const decoder: MailDecoder = {
      selfId: this.selfId,
      config: this.config,
      getInternalUrl: (path, init) => this.getInternalUrl(path, init),
      log: (text) => {
        this.ctx.logger.debug(text)
      },
    }
    const message = decodeMessage(decoder, mail, source)
    if (message === undefined) return
    await this.receive(
      this.session({
        type: 'message',
        id: message.id,
        timestamp: message.time,
        message,
      }),
    )
  }

  /** Serve one attachment of a stored message, re-fetching the message by UID. */
  private async serveAttachment(
    request: Request & {
      params: { uid: string; index: string }
      query: URLSearchParams
    },
  ): Promise<Response> {
    const uid = Number(request.params.uid)
    const index = Number(request.params.index)
    if (
      !Number.isSafeInteger(uid) ||
      uid <= 0 ||
      !Number.isSafeInteger(index) ||
      index < 0
    ) {
      return new Response(null, { status: 400 })
    }
    if (request.query.get('box') !== this.config.mailbox)
      return new Response(null, { status: 404 })
    let mail: ParsedMail | undefined
    try {
      mail = await this.fetchMail(uid)
    } catch (error) {
      this.ctx.logger.warn(
        'mail: the message %d could not be fetched: %s',
        uid,
        messageOf(error),
      )
      return new Response(null, { status: 502 })
    }
    const attachment = mail?.attachments[index]
    if (attachment === undefined) return new Response(null, { status: 404 })
    return new Response(new Uint8Array(attachment.content), {
      headers: attachmentHeaders(attachment),
    })
  }

  /** Fetch one message for the attachment route, memoizing the last one. */
  private async fetchMail(uid: number): Promise<ParsedMail | undefined> {
    if (this.memo?.uid === uid) return this.memo.mail
    const transport = this.transport
    if (transport === undefined)
      throw new Error('mail: the IMAP connection is not open')
    const mail = await transport.fetch(uid)
    if (mail !== undefined) this.memo = { uid, mail }
    return mail
  }
}

export { Config }

export default MailBot
