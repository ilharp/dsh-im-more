/**
 * Reverse WebSocket transport (`protocol: 'ws-reverse'`).
 *
 * The implementation dials the harness; the adapter owns the endpoint through the profile's `webServer` and keeps
 * listening between connections. A connection that fails the handshake checks is refused and dropped, because the
 * implementation's configuration can change without a restart of this process.
 */

import { Status } from '@deepseek-ai/cordis-plugin-im-core'
import type { IncomingMessage } from 'node:http'
import type { Duplex } from 'node:stream'
import type { WebSocket as Socket } from 'ws'
import { WebSocketServer } from 'ws'
import type { OneBotBot } from '../bot.ts'
import { routePath } from '../config.ts'
import { decodePayload, isPayload } from '../decode.ts'
import {
  ActionRequests,
  installRequest,
  isResponse,
  rejectRequests,
} from '../request.ts'
import type { Payload } from '../types.ts'
import { headerOf, matchesSecret, rejectUpgrade } from './shared.ts'

/** The part of `ctx.webServer` this transport uses. */
interface WebServerLike {
  registerUpgrade(route: {
    path: string
    auth: 'anonymous'
    handler: (
      request: IncomingMessage,
      socket: Duplex,
      head: Buffer,
    ) => void | Promise<void>
  }): () => void
}

/** The reverse WebSocket server of one bot. */
export class OneBotWsServer {
  private server: WebSocketServer | undefined
  private dispose: (() => void) | undefined
  private connection: Socket | undefined
  private requests: ActionRequests | undefined
  private warnedNoToken = false

  constructor(private readonly bot: OneBotBot) {}

  /**
   * Claim the upgrade route. The endpoint then stays available across implementation restarts.
   */
  async start(): Promise<void> {
    const webServer = this.bot.ctx.get('webServer') as WebServerLike | undefined
    if (webServer === undefined) {
      throw this.fail(
        'onebot: protocol "ws-reverse" needs a profile-provided webServer; use protocol "ws" instead',
      )
    }
    const path = routePath(this.bot.config.path)
    const server = new WebSocketServer({ noServer: true })
    try {
      this.dispose = webServer.registerUpgrade({
        path,
        auth: 'anonymous',
        handler: (request, socket, head) => {
          this.upgrade(server, request, socket, head)
        },
      })
    } catch (error) {
      server.close()
      throw this.fail(
        `onebot: cannot claim the ws-reverse route ${path}: ${
          error instanceof Error ? error.message : String(error)
        }`,
      )
    }
    this.server = server
  }

  /** Release the route and close the connected implementation. */
  async stop(): Promise<void> {
    this.dispose?.()
    this.dispose = undefined
    this.closeConnection()
    const server = this.server
    this.server = undefined
    if (server !== undefined) {
      await new Promise<void>((resolve) => {
        server.close(() => {
          resolve()
        })
      })
    }
  }

  /** Log a start failure before throwing it, because `Bot.start` only stores a connect failure on `bot.error`. */
  private fail(message: string): Error {
    this.bot.ctx.logger.error(message)
    return new Error(message)
  }

  /** Validate one upgrade request and hand the accepted socket to `ws`. */
  private upgrade(
    server: WebSocketServer,
    request: IncomingMessage,
    socket: Duplex,
    head: Buffer,
  ): void {
    const { token } = this.bot.config
    if (token === '') {
      if (!this.warnedNoToken) {
        this.warnedNoToken = true
        this.bot.ctx.logger.warn(
          'onebot: token is empty, so reverse WebSocket connections are accepted without Authorization',
        )
      }
    } else {
      const presented = headerOf(request, 'authorization')?.replace(
        /^Bearer\s+/i,
        '',
      )
      if (!matchesSecret(token, presented)) {
        rejectUpgrade(socket, 401, 'Unauthorized')
        return
      }
    }
    if (headerOf(request, 'x-client-role') !== 'Universal') {
      rejectUpgrade(socket, 403, 'Forbidden')
      return
    }
    if (headerOf(request, 'x-self-id') !== this.bot.config.selfId) {
      rejectUpgrade(socket, 403, 'Forbidden')
      return
    }
    server.handleUpgrade(request, socket, head, (ws) => {
      this.accept(ws)
    })
  }

  /**
   * Take over one accepted socket. A newer connection replaces the previous one.
   * @param socket - the upgraded WebSocket connection of the implementation.
   */
  accept(socket: Socket): void {
    this.closeConnection(1008, 'replaced by a new connection')
    this.connection = socket
    const requests = new ActionRequests((frame) => {
      socket.send(JSON.stringify(frame))
    }, this.bot.config.ws.responseTimeout)
    this.requests = requests
    installRequest(this.bot, requests.request)
    socket.on('message', (raw) => {
      this.dispatch(raw.toString(), requests)
    })
    socket.on('close', () => {
      this.drop(socket)
    })
    this.bot.user = {
      id: this.bot.config.selfId,
      name: this.bot.config.selfId,
      isBot: true,
    }
    this.bot.online()
  }

  private closeConnection(code = 1000, reason = 'adapter stopped'): void {
    const socket = this.connection
    const requests = this.requests
    this.connection = undefined
    this.requests = undefined
    requests?.rejectAll(
      new Error('onebot: the reverse WebSocket connection has closed'),
    )
    try {
      socket?.close(code, reason)
    } catch (error) {
      // The socket is already closed or closing; nothing left to release.
      void error
    }
  }

  /** The current connection closed: refuse its pending calls and wait for the implementation to dial again. */
  private drop(socket: Socket): void {
    if (this.connection !== socket) return
    this.connection = undefined
    const failure = new Error(
      'onebot: the reverse WebSocket connection has closed',
    )
    this.requests?.rejectAll(failure)
    this.requests = undefined
    rejectRequests(this.bot, failure)
    this.bot.status = Status.RECONNECT
  }

  /** Dispatch one received frame: an event, an action answer, or noise. */
  private dispatch(text: string, requests: ActionRequests): void {
    let parsed: unknown
    try {
      parsed = JSON.parse(text)
    } catch (error) {
      this.bot.ctx.logger.warn(
        'onebot: cannot parse a WebSocket frame: %s',
        error instanceof Error ? error.message : String(error),
      )
      return
    }
    if (isPayload(parsed)) {
      void this.receive(parsed)
      return
    }
    if (isResponse(parsed) && requests.resolve(parsed)) return
  }

  /** Publish one event; a failed intake is logged because the platform will not redeliver it. */
  private async receive(data: Payload): Promise<void> {
    if (data.post_type === 'meta_event') {
      this.bot.ctx.logger.debug(
        'onebot: %s heartbeat ignored',
        data.meta_event_type ?? 'meta',
      )
      return
    }
    const session = decodePayload(this.bot, data)
    if (session === undefined) {
      this.bot.ctx.logger.debug(
        'onebot: ignored %s event',
        data.post_type ?? 'unknown',
      )
      return
    }
    try {
      await this.bot.receive(session)
    } catch (error) {
      this.bot.ctx.logger.error(
        'onebot: intake failed: %s',
        error instanceof Error ? error.message : String(error),
      )
    }
  }
}
