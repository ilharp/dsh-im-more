/**
 * Forward WebSocket transport (`protocol: 'ws'`).
 *
 * The adapter dials the implementation's WebSocket endpoint and dials again forever: `ws.retryTimes` is a fast-retry
 * budget, not a give-up count, so an implementation that starts after the harness still comes online without a
 * restart. Configuration failures are the caller's to fix and throw out of `connect()`; transport failures retry.
 */

import { Status } from '@deepseek-ai/cordis-plugin-im-core'
import type {} from '@deepseek-ai/cordis-plugin-http'
import type { OneBotBot } from '../bot.ts'
import { decodePayload, isPayload } from '../decode.ts'
import { OneBotIdentityError, verifyIdentity } from '../identity.ts'
import {
  ActionRequests,
  installRequest,
  isResponse,
  rejectRequests,
} from '../request.ts'
import type { Payload } from '../types.ts'

/** Waitable sleep that resolves early on abort. */
function sleep(ms: number, signal: AbortSignal): Promise<void> {
  return new Promise((resolve) => {
    if (signal.aborted) {
      resolve()
      return
    }
    const timer = setTimeout(() => {
      signal.removeEventListener('abort', onAbort)
      resolve()
    }, ms)
    const onAbort = (): void => {
      clearTimeout(timer)
      resolve()
    }
    signal.addEventListener('abort', onAbort, { once: true })
  })
}

/** The WebSocket the `http` service opens (Node's global `WebSocket`). */
type OneBotSocket = ReturnType<OneBotBot['ctx']['http']['ws']>

/** Text of one WebSocket frame. */
function frameText(data: unknown): string {
  return typeof data === 'string' ? data : String(data)
}

/** The forward WebSocket client of one bot. */
export class OneBotWsClient {
  private controller: AbortController | undefined
  private running: Promise<void> | undefined
  private socket: OneBotSocket | undefined

  constructor(private readonly bot: OneBotBot) {}

  /**
   * Validate the endpoint and start the reconnect loop.
   *
   * Returning before the first dial is deliberate: `Bot.start` awaits `connect()`, so waiting here would hold up
   * plugin initialization for as long as the implementation is late.
   */
  async start(): Promise<void> {
    const endpoint = this.bot.config.endpoint
    if (endpoint === '') {
      throw this.fail(
        'onebot: protocol "ws" needs endpoint (the implementation\'s ws:// URL)',
      )
    }
    this.controller = new AbortController()
    this.running = this.loop(endpoint, this.controller.signal)
  }

  /** Stop the loop and wait for it to unwind. */
  async stop(): Promise<void> {
    this.controller?.abort()
    this.controller = undefined
    this.closeSocket()
    await this.running?.catch(() => undefined)
    this.running = undefined
  }

  /** Log a start failure before throwing it, because `Bot.start` only stores a connect failure on `bot.error`. */
  private fail(message: string): Error {
    this.bot.ctx.logger.error(message)
    return new Error(message)
  }

  private closeSocket(): void {
    const socket = this.socket
    this.socket = undefined
    try {
      socket?.close(1000, 'adapter stopped')
    } catch (error) {
      // The socket is already closed or closing; nothing left to release.
      void error
    }
  }

  private async loop(endpoint: string, signal: AbortSignal): Promise<void> {
    const { config } = this.bot
    let failures = 0
    while (!signal.aborted) {
      try {
        const socket = await this.dial(endpoint, signal)
        failures = 0
        await this.accept(socket, signal)
        if (signal.aborted) return
        this.bot.ctx.logger.warn(
          'onebot: the WebSocket connection closed; reconnecting',
        )
        this.bot.status = Status.RECONNECT
        // The connection was working, so the next dial goes out at the fast interval.
        await sleep(config.ws.retryInterval, signal)
      } catch (error) {
        if (signal.aborted) return
        if (error instanceof OneBotIdentityError) {
          // A wrong selfId cannot be fixed by reconnecting: report it and stop until the profile is edited.
          this.bot.ctx.logger.error('onebot: %s', error.message)
          this.bot.offline(error)
          return
        }
        const message = error instanceof Error ? error.message : String(error)
        this.bot.ctx.logger.warn('onebot: %s; reconnecting', message)
        this.bot.status = Status.RECONNECT
        const base =
          failures < config.ws.retryTimes
            ? config.ws.retryInterval
            : config.ws.retryLazy
        failures += 1
        await sleep(base, signal)
      }
    }
  }

  /** Dial the endpoint and resolve once the socket is open. */
  private dial(endpoint: string, signal: AbortSignal): Promise<OneBotSocket> {
    const { token } = this.bot.config
    const socket = this.bot.ctx.http.ws(
      endpoint,
      token === '' ? {} : { headers: { Authorization: `Bearer ${token}` } },
    )
    return new Promise<OneBotSocket>((resolve, reject) => {
      const cleanup = (): void => {
        socket.removeEventListener('open', onOpen)
        socket.removeEventListener('error', onError)
        socket.removeEventListener('close', onClose)
        signal.removeEventListener('abort', onAbort)
      }
      const onOpen = (): void => {
        cleanup()
        resolve(socket)
      }
      const onError = (event: { message?: string }): void => {
        cleanup()
        reject(
          new Error(
            `onebot: WebSocket error${event.message === undefined ? '' : `: ${event.message}`}`,
          ),
        )
      }
      const onClose = (event: { code: number }): void => {
        cleanup()
        reject(
          new Error(
            `onebot: WebSocket closed before opening (code ${event.code})`,
          ),
        )
      }
      const onAbort = (): void => {
        cleanup()
        reject(signal.reason ?? new Error('onebot: adapter stopped'))
      }
      if (signal.aborted) {
        onAbort()
        return
      }
      socket.addEventListener('open', onOpen)
      socket.addEventListener('error', onError)
      socket.addEventListener('close', onClose)
      signal.addEventListener('abort', onAbort, { once: true })
    })
  }

  /**
   * Take over one open socket: install the action caller, check the identity, publish events until the socket closes.
   */
  private async accept(
    socket: OneBotSocket,
    signal: AbortSignal,
  ): Promise<void> {
    this.socket = socket
    const requests = new ActionRequests(
      (frame) => socket.send(JSON.stringify(frame)),
      this.bot.config.ws.responseTimeout,
    )
    installRequest(this.bot, requests.request)

    const closed = new Promise<void>((resolve) => {
      socket.addEventListener('close', () => resolve())
    })
    socket.addEventListener('message', (event) => {
      this.dispatch(frameText(event.data), requests)
    })

    const onAbort = (): void => {
      requests.rejectAll(new Error('onebot: adapter stopped'))
      this.closeSocket()
    }
    signal.addEventListener('abort', onAbort, { once: true })

    try {
      const login = await verifyIdentity(
        this.bot.internal,
        this.bot.config.selfId,
      )
      this.bot.user = {
        id: String(login.user_id),
        name: login.nickname,
        isBot: true,
      }
      this.bot.online()
    } catch (error) {
      const failure = error instanceof Error ? error : new Error(String(error))
      requests.rejectAll(failure)
      rejectRequests(this.bot, failure)
      this.closeSocket()
      throw failure
    } finally {
      signal.removeEventListener('abort', onAbort)
    }

    await closed
    const failure = new Error('onebot: the WebSocket connection has closed')
    requests.rejectAll(failure)
    // Calls made after the close must not hang on the dead socket.
    rejectRequests(this.bot, failure)
    this.socket = undefined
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
