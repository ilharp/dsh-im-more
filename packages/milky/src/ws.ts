/**
 * The client WebSocket to `<origin>/event`: a self-written loop because core's `WsClientBase` treats `retryTimes` as
 * a give-up limit.
 *
 * Three failure classes are kept apart:
 * - configuration failures are found by `connect()` before the loop starts and thrown there;
 * - transport failures (dial, handshake, socket close, identity read) log a warning and enter the reconnect loop;
 * - runtime permanent failures (the endpoint is logged into another account, or a frame names another `self_id`)
 *   log an error, take the bot offline and stop the loop.
 *
 * Frames are handled one at a time in arrival order. A frame whose intake throws is logged and dropped — the protocol
 * has no acknowledgement and no redelivery, so retrying it would only delay the frames behind it.
 */

import { Status, type WebSocket } from '@deepseek-ai/cordis-plugin-im-core'
import type { MilkyBot } from './bot.ts'
import { decodeFrame } from './decode.ts'
import { MilkyIdentityError } from './errors.ts'
import type { Event } from './types/schema.ts'

/** Resolve after `ms`, or as soon as `signal` aborts. */
function sleep(ms: number, signal: AbortSignal): Promise<void> {
  return new Promise((resolve) => {
    if (signal.aborted) {
      resolve()
      return
    }
    const onAbort = (): void => {
      clearTimeout(timer)
      resolve()
    }
    const timer = setTimeout(() => {
      signal.removeEventListener('abort', onAbort)
      resolve()
    }, ms)
    signal.addEventListener('abort', onAbort, { once: true })
  })
}

/** A settled promise nobody waits for. */
const noop = (): void => {}

/** Describe a caught value for a log line. */
function messageOf(error: unknown): string {
  return error instanceof Error ? error.message : String(error)
}

/** The event stream of one Milky protocol endpoint. */
export class MilkyWs {
  private controller: AbortController | undefined
  private running: Promise<void> | undefined
  private socket: WebSocket | undefined
  private queue: Event[] = []
  private draining: Promise<void> | undefined
  private processing = false
  private stopping = false
  private warnedDepth = 0

  /**
   * @param bot - the adapter whose identity, configuration and logger the loop uses.
   */
  constructor(private readonly bot: MilkyBot) {}

  /** Start the reconnect loop; resolves immediately, without waiting for the first connection. */
  start(): void {
    if (this.controller !== undefined) return
    const controller = new AbortController()
    this.controller = controller
    this.stopping = false
    const running = this.loop(controller.signal)
    this.running = running
    void running.catch(noop)
  }

  /**
   * Stop the stream: abort the loop, close the socket, drop the frames that have not started, and wait for the frame
   * being handled to finish.
   */
  async stop(): Promise<void> {
    this.stopping = true
    this.controller?.abort(new Error('adapter stopped'))
    this.controller = undefined
    this.closeSocket(1000, 'adapter stopped')
    this.dropQueue()
    await this.running?.catch(noop)
    this.running = undefined
    await this.draining?.catch(noop)
    this.draining = undefined
  }

  /** The reconnect loop: dial, identify, consume, then retry at the fast or lazy interval. */
  private async loop(signal: AbortSignal): Promise<void> {
    let failures = 0
    while (!signal.aborted) {
      try {
        const socket = await this.dial(signal)
        if (signal.aborted) {
          this.closeSocketOf(socket, 1000, 'adapter stopped')
          return
        }
        this.socket = socket
        await this.bot.identify()
        failures = 0
        this.bot.online()
        const closed = await this.consume(socket, signal)
        if (signal.aborted) return
        throw new Error(
          `websocket closed with ${closed.code}${closed.reason === '' ? '' : `: ${closed.reason}`}`,
        )
      } catch (error) {
        this.closeSocket(3000, 'milky connection failed')
        if (signal.aborted) return
        if (error instanceof MilkyIdentityError) {
          this.bot.ctx.logger.error('milky: %s', error.message)
          this.bot.offline(error)
          this.stopping = true
          return
        }
        this.bot.ctx.logger.warn(
          'milky: connection failed: %s',
          messageOf(error),
        )
        this.bot.status = Status.RECONNECT
        // `retryTimes` is a fast-retry budget, not a give-up limit: the loop keeps retrying at the lazy interval.
        const delay =
          failures < this.bot.config.ws.retryTimes
            ? this.bot.config.ws.retryIntervalMs
            : this.bot.config.ws.retryLazyMs
        failures += 1
        await sleep(delay, signal)
      } finally {
        this.socket = undefined
      }
    }
  }

  /** Open one socket and wait for its `open` event; a close or error before that is a transport failure. */
  private dial(signal: AbortSignal): Promise<WebSocket> {
    return new Promise<WebSocket>((resolve, reject) => {
      let socket: WebSocket
      try {
        socket = this.bot.openEventSocket()
      } catch (error) {
        reject(error)
        return
      }
      const cleanup = (): void => {
        socket.removeEventListener('open', onOpen)
        socket.removeEventListener('close', onClose)
        socket.removeEventListener('error', onError)
        signal.removeEventListener('abort', onAbort)
      }
      const onOpen = (): void => {
        cleanup()
        resolve(socket)
      }
      const onClose = (event: { code: number }): void => {
        cleanup()
        reject(
          new Error(`websocket closed with ${event.code} before it opened`),
        )
      }
      const onError = (event: { message?: string }): void => {
        cleanup()
        reject(
          new Error(
            event.message ?? 'websocket transport error before it opened',
          ),
        )
      }
      const onAbort = (): void => {
        cleanup()
        this.closeSocketOf(socket, 1000, 'adapter stopped')
        reject(signal.reason ?? new Error('adapter stopped'))
      }
      socket.addEventListener('open', onOpen)
      socket.addEventListener('close', onClose)
      socket.addEventListener('error', onError)
      signal.addEventListener('abort', onAbort, { once: true })
      if (signal.aborted) onAbort()
    })
  }

  /** Deliver every frame of one open socket until it closes; resolves with the close details. */
  private consume(
    socket: WebSocket,
    signal: AbortSignal,
  ): Promise<{ code: number; reason: string }> {
    return new Promise((resolve) => {
      const cleanup = (): void => {
        socket.removeEventListener('message', onMessage)
        socket.removeEventListener('close', onClose)
        socket.removeEventListener('error', onError)
        signal.removeEventListener('abort', onAbort)
      }
      const onMessage = (event: { data: unknown }): void => {
        if (typeof event.data === 'string') this.accept(event.data)
        else
          this.bot.ctx.logger.warn(
            'milky: ignored a websocket frame that was not text',
          )
      }
      const onClose = (event: { code: number; reason: string }): void => {
        cleanup()
        resolve({ code: event.code, reason: event.reason })
      }
      const onError = (): void => {
        this.bot.ctx.logger.warn('milky: websocket transport error')
      }
      const onAbort = (): void => {
        cleanup()
        this.closeSocketOf(socket, 1000, 'adapter stopped')
        resolve({ code: 1000, reason: 'adapter stopped' })
      }
      socket.addEventListener('message', onMessage)
      socket.addEventListener('close', onClose)
      socket.addEventListener('error', onError)
      signal.addEventListener('abort', onAbort, { once: true })
      if (signal.aborted) onAbort()
      // A socket that reported close before this listener was attached would never fire it again.
      else if (socket.readyState === 3) {
        cleanup()
        resolve({ code: 1006, reason: 'closed before the frame listener' })
      }
    })
  }

  /** Parse, validate and queue one frame. */
  private accept(raw: string): void {
    let parsed: unknown
    try {
      parsed = JSON.parse(raw)
    } catch (error) {
      // A frame this adapter cannot read is dropped; the next frame is unaffected.
      this.bot.ctx.logger.warn(
        'milky: ignored a frame that is not JSON: %s',
        messageOf(error),
      )
      return
    }
    if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) {
      this.bot.ctx.logger.warn(
        'milky: ignored a frame that is not an event object',
      )
      return
    }
    const event = parsed as Partial<Event> & {
      self_id?: unknown
      time?: unknown
    }
    if (
      typeof event.event_type !== 'string' ||
      typeof event.self_id !== 'number' ||
      typeof event.time !== 'number'
    ) {
      this.bot.ctx.logger.warn(
        'milky: ignored a frame without event_type, self_id or time',
      )
      return
    }
    if (String(event.self_id) !== this.bot.selfId) {
      // Another account's event would be stored as this bot's message: permanent, and retrying cannot fix it.
      this.halt(
        new MilkyIdentityError(
          `milky: a frame names account ${String(event.self_id)}, but this adapter is configured for ${this.bot.selfId}`,
        ),
      )
      return
    }
    this.enqueue(event as Event)
  }

  /** Queue one frame behind the frames already waiting, warning once per doubling of the backlog. */
  private enqueue(event: Event): void {
    this.queue.push(event)
    const depth = this.queue.length
    if (depth >= 2 && (depth & (depth - 1)) === 0 && depth > this.warnedDepth) {
      this.warnedDepth = depth
      this.bot.ctx.logger.warn('milky: %d events are waiting for intake', depth)
    }
    if (this.processing) return
    const draining = this.drain()
    this.draining = draining
    void draining.finally(() => {
      if (this.draining === draining) this.draining = undefined
    })
  }

  /** Handle queued frames one at a time, in arrival order. */
  private async drain(): Promise<void> {
    if (this.processing) return
    this.processing = true
    try {
      while (this.queue.length > 0) {
        if (this.stopping) {
          this.dropQueue()
          return
        }
        const event = this.queue.shift()!
        await this.handle(event)
      }
      this.warnedDepth = 0
    } finally {
      this.processing = false
    }
  }

  /** Decode and receive one frame; a failure drops that frame and nothing else. */
  private async handle(event: Event): Promise<void> {
    if (event.event_type === 'bot_offline') {
      this.bot.ctx.logger.warn(
        'milky: the protocol endpoint reports the account offline: %s',
        event.data.reason,
      )
      return
    }
    let session
    try {
      session = decodeFrame(this.bot, event)
    } catch (error) {
      this.bot.ctx.logger.error(
        'milky: a %s frame could not be decoded: %s',
        event.event_type,
        messageOf(error),
      )
      return
    }
    if (session === undefined) {
      this.bot.ctx.logger.debug('milky: ignored event %s', event.event_type)
      return
    }
    try {
      await this.bot.receive(session)
    } catch (error) {
      this.bot.ctx.logger.error(
        'milky: event %s could not be received: %s',
        session.event.id ?? event.event_type,
        messageOf(error),
      )
    }
  }

  /** Stop the loop for a failure that reconnecting cannot fix. */
  private halt(error: Error): void {
    this.bot.ctx.logger.error('milky: %s', error.message)
    this.bot.offline(error)
    this.stopping = true
    this.controller?.abort(error)
    this.closeSocket(1000, 'milky identity mismatch')
  }

  /** Drop every frame that has not started; the frame being handled still finishes. */
  private dropQueue(): void {
    const count = this.queue.length
    if (count === 0) return
    this.queue = []
    this.warnedDepth = 0
    this.bot.ctx.logger.warn(
      'milky: dropped %d event(s) that had not started yet',
      count,
    )
  }

  /** Close the current socket, ignoring a socket that is already gone. */
  private closeSocket(code: number, reason: string): void {
    const socket = this.socket
    this.socket = undefined
    if (socket !== undefined) this.closeSocketOf(socket, code, reason)
  }

  /** Close one socket, ignoring a close that the transport refuses because it is already closed. */
  private closeSocketOf(socket: WebSocket, code: number, reason: string): void {
    try {
      socket.close(code, reason)
    } catch (error) {
      // A socket that already reported close rejects a second close; there is nothing left to release.
      this.bot.ctx.logger.debug(
        'milky: a closed socket was closed again: %s',
        messageOf(error),
      )
    }
  }
}
