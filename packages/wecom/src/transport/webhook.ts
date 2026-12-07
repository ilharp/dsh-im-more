/**
 * The callback transport.
 *
 * A self-built application has exactly one inbound path: the platform POSTs an encrypted XML envelope to the URL saved
 * on the app's receive-message page, and verifies that URL by a GET to the same address when the configuration is
 * saved. Both methods are answered by one handler because a `WebRoute` does not match on the method, and splitting them
 * into two routes of the same path would make the registration order decide which one sees the GET.
 *
 * The handler answers `200` only after `bot.receive` stored the message, so a platform that retries a timed-out delivery
 * finds the repeat deduplicated by `${bot.id}|${event.id}`; an intake failure answers `500` instead of pretending.
 */

import type { IncomingMessage, ServerResponse } from 'node:http'
import type { WecomBot } from '../bot.ts'
import { routePath } from '../config.ts'
import { decryptPayload, matchesSignature, signatureOf } from '../crypto.ts'
import { decodeMessage } from '../decode.ts'
import { parseMessageXml, parseXml, WecomXmlError } from '../xml.ts'
import type { XmlFields } from '../xml.ts'

/** The part of `ctx.webServer` this adapter registers on. */
export interface WebServerLike {
  register(route: WebHandlerRoute): () => void
}

/** One exact path answered by a handler that owns the whole response. */
export interface WebHandlerRoute {
  kind: 'exact'
  path: string
  auth: 'anonymous'
  handler: (
    request: IncomingMessage,
    response: ServerResponse,
  ) => void | Promise<void>
}

/** Message of any caught value, for a log line. */
function messageOf(error: unknown): string {
  return error instanceof Error ? error.message : String(error)
}

/** Read a request body to its end. The callback body is small and the platform publishes no size limit. */
async function readBody(request: IncomingMessage): Promise<string> {
  const chunks: Buffer[] = []
  for await (const chunk of request) {
    chunks.push(
      Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk as Uint8Array),
    )
  }
  return Buffer.concat(chunks).toString('utf8')
}

/** Write one bodiless answer. */
function writeStatus(
  response: ServerResponse,
  status: number,
  headers: Record<string, string> = {},
): void {
  response.writeHead(status, headers)
  response.end()
}

/**
 * Write one plain-text answer, verbatim.
 *
 * The platform requires the decrypted `echostr` back without quotes, a byte-order mark or a trailing newline.
 */
function writeText(
  response: ServerResponse,
  status: number,
  text: string,
): void {
  response.writeHead(status, {
    'content-type': 'text/plain; charset=utf-8',
    'content-length': String(Buffer.byteLength(text, 'utf8')),
  })
  response.end(text)
}

/** The decoded query of one request. */
function queryOf(request: IncomingMessage): URLSearchParams {
  try {
    return new URL(request.url ?? '/', 'http://localhost').searchParams
  } catch {
    // A request target the URL parser refuses names no parameters at all.
    return new URLSearchParams()
  }
}

/** The one callback route of {@link WecomWebhook}. */
export class WecomWebhook {
  private dispose: (() => void) | undefined

  constructor(
    private readonly bot: WecomBot,
    private readonly webServer: WebServerLike,
  ) {}

  /** Register the route over the profile's web server. */
  start(): void {
    this.dispose = this.webServer.register({
      kind: 'exact',
      path: routePath(this.bot.config.path),
      auth: 'anonymous',
      handler: (request, response) => this.handle(request, response),
    })
  }

  /** Release the route. */
  stop(): void {
    this.dispose?.()
    this.dispose = undefined
  }

  private async handle(
    request: IncomingMessage,
    response: ServerResponse,
  ): Promise<void> {
    try {
      switch (request.method) {
        case 'GET':
          await this.handleVerify(request, response)
          return
        case 'POST':
          await this.handleCallback(request, response)
          return
        default:
          writeStatus(response, 405, { allow: 'GET, POST' })
      }
    } catch (error) {
      this.bot.ctx.logger.warn(
        'wecom: callback delivery failed: %s',
        messageOf(error),
      )
      if (!response.headersSent) writeStatus(response, 500)
      else response.end()
    }
  }

  /** The URL verification the platform sends when the callback configuration is saved. */
  private async handleVerify(
    request: IncomingMessage,
    response: ServerResponse,
  ): Promise<void> {
    const query = queryOf(request)
    const msgSignature = query.get('msg_signature')
    const timestamp = query.get('timestamp')
    const nonce = query.get('nonce')
    const echostr = query.get('echostr')
    if (
      msgSignature === null ||
      msgSignature === '' ||
      timestamp === null ||
      timestamp === '' ||
      nonce === null ||
      nonce === '' ||
      echostr === null ||
      echostr === ''
    ) {
      writeStatus(response, 400)
      return
    }
    const expected = signatureOf(
      this.bot.config.token,
      timestamp,
      nonce,
      echostr,
    )
    if (!matchesSignature(expected, msgSignature)) {
      writeStatus(response, 403)
      return
    }
    let plaintext: string
    let receiveId: string
    try {
      const decrypted = decryptPayload(this.bot.config.aesKey, echostr)
      plaintext = decrypted.message
      receiveId = decrypted.receiveId
    } catch (error) {
      this.bot.ctx.logger.warn(
        'wecom: verification payload could not be decrypted: %s',
        messageOf(error),
      )
      writeStatus(response, 400)
      return
    }
    if (receiveId !== this.bot.config.corpId) {
      this.bot.ctx.logger.warn(
        'wecom: verification payload was encrypted for %s, not corpId %s',
        receiveId,
        this.bot.config.corpId,
      )
      writeStatus(response, 403)
      return
    }
    writeText(response, 200, plaintext)
  }

  /** One business callback. */
  private async handleCallback(
    request: IncomingMessage,
    response: ServerResponse,
  ): Promise<void> {
    const query = queryOf(request)
    const body = await readBody(request)
    let outer: XmlFields
    try {
      outer = await parseXml(body)
    } catch (error) {
      if (error instanceof WecomXmlError) {
        this.bot.ctx.logger.warn(
          'wecom: cannot parse a callback request: %s',
          messageOf(error),
        )
        writeStatus(response, 400)
        return
      }
      throw error
    }
    if (outer.AgentID !== this.bot.config.agentId) {
      // Another application of the same enterprise posts to the same URL; the envelope names whose callback this is.
      writeStatus(response, 403)
      return
    }
    let fields = outer
    const encrypt = outer.Encrypt
    if (encrypt !== undefined && encrypt !== '') {
      const msgSignature = query.get('msg_signature')
      const timestamp = query.get('timestamp')
      const nonce = query.get('nonce')
      if (
        msgSignature === null ||
        msgSignature === '' ||
        timestamp === null ||
        timestamp === '' ||
        nonce === null ||
        nonce === ''
      ) {
        writeStatus(response, 400)
        return
      }
      const expected = signatureOf(
        this.bot.config.token,
        timestamp,
        nonce,
        encrypt,
      )
      if (!matchesSignature(expected, msgSignature)) {
        writeStatus(response, 403)
        return
      }
      let message: string
      let receiveId: string
      try {
        const decrypted = decryptPayload(this.bot.config.aesKey, encrypt)
        message = decrypted.message
        receiveId = decrypted.receiveId
      } catch (error) {
        // The signature matched, so the platform sent these bytes: a payload this key cannot read names a wrong aesKey.
        this.bot.ctx.logger.warn(
          'wecom: callback payload could not be decrypted: %s',
          messageOf(error),
        )
        writeStatus(response, 403)
        return
      }
      if (receiveId !== this.bot.config.corpId) {
        this.bot.ctx.logger.warn(
          'wecom: callback was encrypted for %s, not corpId %s',
          receiveId,
          this.bot.config.corpId,
        )
        writeStatus(response, 403)
        return
      }
      try {
        fields = await parseMessageXml(message)
      } catch (error) {
        this.bot.ctx.logger.warn(
          'wecom: cannot parse a decrypted callback: %s',
          messageOf(error),
        )
        writeStatus(response, 400)
        return
      }
    }
    const session = decodeMessage(this.bot, fields)
    // An event this contract has no consumer for is acknowledged and dropped; the platform must not retry it.
    if (session !== undefined) await this.bot.receive(session)
    writeText(response, 200, 'success')
  }
}
