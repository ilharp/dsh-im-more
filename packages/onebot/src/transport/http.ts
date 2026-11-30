/**
 * HTTP transport (`protocol: 'http'`): an outbound `POST {endpoint}/{action}` client and an inbound event route.
 *
 * Both directions run at once, as in the upstream plugin. The outbound call authenticates with the standard
 * `Authorization: Bearer` header; the inbound route checks `X-Signature` (HMAC-SHA1 over the re-serialized parsed body,
 * the upstream behaviour implementations in the field verify) and `X-Self-ID`, and answers `204` only after the host
 * accepted the event.
 */

import type { Dict } from '@deepseek-ai/cosmokit'
import type { IncomingMessage, ServerResponse } from 'node:http'
import type { OneBotBot } from '../bot.ts'
import { routePath } from '../config.ts'
import { decodePayload } from '../decode.ts'
import { OneBotHttpError } from '../errors.ts'
import { installRequest } from '../request.ts'
import type { Response as OneBotResponse, Payload } from '../types.ts'
import {
  headerOf,
  matchesSecret,
  readBody,
  signatureOf,
  writeStatus,
} from './shared.ts'

/** The part of `ctx.webServer` this transport uses. */
interface WebServerLike {
  register(route: {
    kind: 'exact'
    path: string
    auth: 'anonymous'
    handler: (
      request: IncomingMessage,
      response: ServerResponse,
    ) => void | Promise<void>
  }): () => void
}

/** The HTTP service's failure carries the response it refused; recover it structurally. */
function responseOf(cause: unknown): Response | undefined {
  if (typeof cause !== 'object' || cause === null || !('response' in cause))
    return undefined
  const response = (cause as { response?: unknown }).response
  return response instanceof Response ? response : undefined
}

/** The HTTP transport of one bot. */
export class OneBotHttp {
  private dispose: (() => void) | undefined
  private warnedNoSecret = false

  constructor(private readonly bot: OneBotBot) {}

  /**
   * Claim the event route and install the action caller.
   */
  async start(): Promise<void> {
    const webServer = this.bot.ctx.get('webServer') as WebServerLike | undefined
    if (webServer === undefined) {
      throw this.fail(
        'onebot: protocol "http" needs a profile-provided webServer to receive event reports',
      )
    }
    const path = routePath(this.bot.config.path)
    try {
      this.dispose = webServer.register({
        kind: 'exact',
        path,
        auth: 'anonymous',
        handler: (request, response) => this.handle(request, response),
      })
    } catch (error) {
      throw this.fail(
        `onebot: cannot claim the http event route ${path}: ${
          error instanceof Error ? error.message : String(error)
        }`,
      )
    }
    const endpoint = this.bot.config.endpoint
    installRequest(this.bot, (action, params) =>
      this.call(endpoint, action, params),
    )
    this.bot.user = {
      id: this.bot.config.selfId,
      name: this.bot.config.selfId,
      isBot: true,
    }
    this.bot.online()
  }

  /** Release the event route. */
  async stop(): Promise<void> {
    this.dispose?.()
    this.dispose = undefined
  }

  /** Log a start failure before throwing it, because `Bot.start` only stores a connect failure on `bot.error`. */
  private fail(message: string): Error {
    this.bot.ctx.logger.error(message)
    return new Error(message)
  }

  /** One action call against `{endpoint}/{action}`. */
  private async call(
    endpoint: string,
    action: string,
    params: Dict,
  ): Promise<OneBotResponse> {
    const url = `${endpoint.replace(/\/+$/, '')}/${action}`
    const { token } = this.bot.config
    let response: Response
    try {
      response = await this.bot.ctx.http(url, {
        method: 'POST',
        data: params,
        ...(token === ''
          ? {}
          : { headers: { Authorization: `Bearer ${token}` } }),
      })
    } catch (cause) {
      const refused = responseOf(cause)
      if (refused !== undefined) {
        const body = await refused.text().catch(() => '')
        throw new OneBotHttpError(
          `onebot: ${action} was refused with HTTP ${refused.status}${
            body === '' ? '' : `: ${body.slice(0, 200)}`
          }`,
          refused.status,
          { cause },
        )
      }
      throw new OneBotHttpError(
        `onebot: ${action} request failed: ${
          cause instanceof Error ? cause.message : String(cause)
        }`,
        0,
        { cause },
      )
    }
    let body: unknown
    try {
      body = await response.json()
    } catch (cause) {
      throw new OneBotHttpError(
        `onebot: ${action} answered with a body that is not JSON`,
        response.status,
        { cause },
      )
    }
    if (typeof body !== 'object' || body === null) {
      throw new OneBotHttpError(
        `onebot: ${action} answered with a body that is not an action envelope`,
        response.status,
      )
    }
    return body as OneBotResponse
  }

  /** Check and deliver one event report. */
  private async handle(
    request: IncomingMessage,
    response: ServerResponse,
  ): Promise<void> {
    try {
      if (request.method !== 'POST') {
        writeStatus(response, 405, { allow: 'POST' })
        return
      }
      const { secret } = this.bot.config
      const signature = headerOf(request, 'x-signature')
      if (secret === '') {
        if (!this.warnedNoSecret) {
          this.warnedNoSecret = true
          this.bot.ctx.logger.warn(
            'onebot: secret is empty, so event reports are accepted without X-Signature',
          )
        }
      } else if (signature === undefined || signature === '') {
        writeStatus(response, 401)
        return
      }
      const body = await readBody(request)
      let parsed: unknown
      try {
        parsed = JSON.parse(body)
      } catch (error) {
        this.bot.ctx.logger.debug(
          'onebot: event report is not JSON: %s',
          error instanceof Error ? error.message : String(error),
        )
        writeStatus(response, 400)
        return
      }
      if (
        secret !== '' &&
        !matchesSecret(signatureOf(secret, parsed), signature)
      ) {
        writeStatus(response, 403)
        return
      }
      if (headerOf(request, 'x-self-id') !== this.bot.config.selfId) {
        writeStatus(response, 403)
        return
      }
      if (typeof parsed !== 'object' || parsed === null) {
        writeStatus(response, 400)
        return
      }
      const session = decodePayload(this.bot, parsed as Payload)
      if (session !== undefined) await this.bot.receive(session)
      writeStatus(response, 204)
    } catch (error) {
      this.bot.ctx.logger.warn(
        'onebot: event report failed: %s',
        error instanceof Error ? error.message : String(error),
      )
      if (!response.headersSent) writeStatus(response, 500)
      else response.end()
    }
  }
}
