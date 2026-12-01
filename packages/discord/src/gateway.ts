/**
 * The Gateway WebSocket: a self-written reconnect loop, because core's `WsClientBase` treats `retryTimes` as a
 * give-up limit (`vendor/im/core/src/ws.ts`).
 *
 * Three failure classes are kept apart:
 * - configuration failures are found by `connect()` before the loop starts and thrown there;
 * - transport failures (dial, handshake, a socket close, a zombie heartbeat) log a warning, report `RECONNECT` and
 *   retry on the fast budget, then lazily — the loop never gives up;
 * - runtime permanent failures (a close code Discord marks as not reconnectable, a `Ready` for another account) log an
 *   error, take the bot offline and stop the loop.
 *
 * `seq` advances only after `bot.receive` resolved, so a reconnected session resumes at the last event the host
 * actually stored. Discord has no per-event acknowledgement; `Resume`'s `seq` is the acknowledgement.
 */

import {
  Status,
  type Session,
  type WebSocket,
} from '@deepseek-ai/cordis-plugin-im-core'
import type { DiscordBot } from './bot.ts'
import { decodeDispatch } from './decode.ts'
import { DiscordIdentityError } from './errors.ts'
import { decodeSelf, verifyIdentity } from './identity.ts'
import {
  Gateway,
  type GetGatewayBotResponse,
  type User,
} from './types/index.ts'

/** Close codes Discord marks `Reconnect: false` (`opcodes-and-status-codes#gateway-close-event-codes`). */
const PERMANENT_CLOSE_CODES: ReadonlyMap<number, string> = new Map([
  [4004, 'authentication failed: the bot token is wrong'],
  [4010, 'invalid shard'],
  [
    4011,
    'the bot is in more servers than one connection supports; Discord requires sharding, which this adapter' +
      ' does not implement',
  ],
  [4012, 'invalid API version'],
  [4013, 'invalid intents'],
  [
    4014,
    "disallowed intents: enable the privileged intents this configuration subscribes in the application's Bot" +
      ' settings',
  ],
])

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

/** How one open socket ended. */
type Outcome =
  /** The socket closed; `code` decides whether reconnecting can help. */
  | { kind: 'close'; code: number; reason: string }
  /** `RECONNECT` (op 7): reconnect at once. */
  | { kind: 'reconnect' }
  /** `INVALID_SESSION` (op 9): resume the session, or identify a new one. */
  | { kind: 'invalid-session'; resumable: boolean }

/** One frame of the Gateway protocol (`topics/gateway-events#payload-structure`). */
interface Payload {
  op: number
  d?: unknown
  t?: string
  s?: number
}

/** The `Ready` dispatch: the session the connection opened, and the account it authenticated. */
interface ReadyPayload {
  session_id: string
  resume_gateway_url: string
  user: User
}

/** The event stream of one Discord bot. */
export class DiscordGateway {
  private controller: AbortController | undefined
  private running: Promise<void> | undefined
  private socket: WebSocket | undefined
  private beatTimer: ReturnType<typeof setTimeout> | undefined
  private heartbeatInterval = 0
  private heartbeatActive = false
  private sessionId: string | undefined
  private resumeUrl: string | undefined
  private gatewayUrl: string | undefined
  private seq = 0
  private acked = true
  private established = false
  private stopping = false
  private queue: Payload[] = []
  private draining: Promise<void> | undefined
  private processing = false

  /**
   * @param bot - the adapter whose configuration, listener and logger the loop uses.
   */
  constructor(private readonly bot: DiscordBot) {}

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
   * Stop the stream: abort the loop, close the socket, drop the dispatches that have not started, and wait for the
   * dispatch being handled to finish.
   */
  async stop(): Promise<void> {
    this.stopping = true
    this.controller?.abort(new Error('adapter stopped'))
    this.controller = undefined
    this.stopHeartbeat()
    this.closeSocket(1000, 'adapter stopped')
    this.dropQueue()
    await this.running?.catch(noop)
    this.running = undefined
    await this.draining?.catch(noop)
    this.draining = undefined
  }

  /** The reconnect loop: dial, consume, then retry at the fast or the lazy interval. */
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
        this.established = false
        const outcome = await this.consume(socket, signal)
        this.stopHeartbeat()
        if (signal.aborted) return
        if (this.established) failures = 0
        if (outcome.kind === 'reconnect') {
          this.closeSocket(4000, 'reconnecting')
          continue
        }
        if (outcome.kind === 'invalid-session') {
          this.closeSocket(1000, 'invalid session')
          if (!outcome.resumable) this.resetSession()
          // The documented delay before reconnecting an invalid session is one to five seconds.
          await sleep(1_000 + Math.floor(Math.random() * 4_000), signal)
          continue
        }
        const permanent = PERMANENT_CLOSE_CODES.get(outcome.code)
        if (permanent !== undefined) {
          this.halt(
            new Error(
              `discord: the gateway closed with ${outcome.code}: ${permanent}`,
            ),
          )
          return
        }
        throw new Error(
          `discord: the gateway closed with ${outcome.code}${outcome.reason === '' ? '' : `: ${outcome.reason}`}`,
        )
      } catch (error) {
        this.stopHeartbeat()
        this.closeSocket(4000, 'reconnecting')
        if (signal.aborted) return
        if (error instanceof DiscordIdentityError) {
          this.halt(error)
          return
        }
        this.bot.ctx.logger.warn(
          'discord: gateway connection failed: %s',
          messageOf(error),
        )
        this.bot.status = Status.RECONNECT
        // `retryTimes` is a fast-retry budget, not a give-up limit: past it the loop keeps retrying lazily.
        const delay =
          failures < this.bot.config.ws.retryTimes
            ? this.bot.config.ws.retryInterval
            : this.bot.config.ws.retryLazy
        failures += 1
        await sleep(delay, signal)
      } finally {
        this.stopHeartbeat()
        this.socket = undefined
      }
    }
  }

  /** The next address to dial: the resume URL when there is a session, else the cached `/gateway/bot` answer. */
  private async dialUrl(): Promise<string> {
    if (
      this.sessionId !== undefined &&
      this.resumeUrl !== undefined &&
      this.resumeUrl !== ''
    ) {
      return `${this.resumeUrl.replace(/\/+$/, '')}/?v=10&encoding=json`
    }
    if (this.gatewayUrl === undefined) {
      const answer: GetGatewayBotResponse =
        await this.bot.internal.getGatewayBot()
      this.gatewayUrl = answer.url.replace(/\/+$/, '')
      if (typeof answer.shards === 'number' && answer.shards > 1) {
        // No sharding in v1: Discord answers `4011` on `Identify` once the session would need more than one shard.
        this.bot.ctx.logger.warn(
          'discord: Discord reports %d shards for this bot; this adapter does not implement sharding',
          answer.shards,
        )
      }
    }
    return `${this.gatewayUrl}/?v=10&encoding=json`
  }

  /** Open one socket and wait for its `open` event; a close or error before that is a transport failure. */
  private async dial(signal: AbortSignal): Promise<WebSocket> {
    const url = await this.dialUrl()
    const socket: WebSocket = this.bot.ctx.http.ws(url, {})
    await new Promise<void>((resolve, reject) => {
      const cleanup = (): void => {
        socket.removeEventListener('open', onOpen)
        socket.removeEventListener('close', onClose)
        socket.removeEventListener('error', onError)
        signal.removeEventListener('abort', onAbort)
      }
      const onOpen = (): void => {
        cleanup()
        resolve()
      }
      const onClose = (event: { code: number }): void => {
        cleanup()
        reject(
          new Error(
            `discord: the gateway socket closed with ${event.code} before it opened`,
          ),
        )
      }
      const onError = (event: { message?: string }): void => {
        cleanup()
        reject(
          new Error(
            event.message ??
              'discord: gateway transport error before the socket opened',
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
    return socket
  }

  /** Deliver every frame of one open socket until it closes. */
  private consume(socket: WebSocket, signal: AbortSignal): Promise<Outcome> {
    return new Promise((resolve) => {
      const cleanup = (): void => {
        socket.removeEventListener('message', onMessage)
        socket.removeEventListener('close', onClose)
        socket.removeEventListener('error', onError)
        signal.removeEventListener('abort', onAbort)
      }
      const finish = (outcome: Outcome): void => {
        cleanup()
        resolve(outcome)
      }
      const onMessage = (event: { data: unknown }): void => {
        if (typeof event.data === 'string') this.accept(event.data, finish)
        else
          this.bot.ctx.logger.warn(
            'discord: ignored a gateway frame that was not text',
          )
      }
      const onClose = (event: { code: number; reason: string }): void => {
        finish({ kind: 'close', code: event.code, reason: event.reason })
      }
      const onError = (): void => {
        this.bot.ctx.logger.warn('discord: gateway transport error')
      }
      const onAbort = (): void => {
        this.closeSocketOf(socket, 1000, 'adapter stopped')
        finish({ kind: 'close', code: 1000, reason: 'adapter stopped' })
      }
      socket.addEventListener('message', onMessage)
      socket.addEventListener('close', onClose)
      socket.addEventListener('error', onError)
      signal.addEventListener('abort', onAbort, { once: true })
      if (signal.aborted) onAbort()
      // A socket that reported close before this listener was attached would never fire it again.
      else if (socket.readyState === 3)
        finish({
          kind: 'close',
          code: 1006,
          reason: 'closed before the frame listener',
        })
    })
  }

  /** Parse one frame; transport opcodes are answered here, dispatches are queued for `receive` in order. */
  private accept(raw: string, finish: (outcome: Outcome) => void): void {
    let payload: Payload
    try {
      payload = JSON.parse(raw) as Payload
    } catch (error) {
      this.bot.ctx.logger.warn(
        'discord: ignored a gateway frame that is not JSON: %s',
        messageOf(error),
      )
      return
    }
    if (
      !payload ||
      typeof payload !== 'object' ||
      typeof payload.op !== 'number'
    ) {
      this.bot.ctx.logger.warn(
        'discord: ignored a gateway frame without an opcode',
      )
      return
    }
    switch (payload.op) {
      case Gateway.Opcode.HELLO: {
        const hello = payload.d as Gateway.Params.Hello
        this.startHeartbeat(hello.heartbeat_interval)
        this.identifyOrResume()
        return
      }
      case Gateway.Opcode.HEARTBEAT_ACK:
        this.acked = true
        return
      case Gateway.Opcode.HEARTBEAT:
        // The server asked for a heartbeat: answer at once (`topics/gateway#heartbeat-requests`).
        this.send(
          JSON.stringify({
            op: Gateway.Opcode.HEARTBEAT,
            d: this.seq === 0 ? null : this.seq,
          }),
        )
        return
      case Gateway.Opcode.RECONNECT:
        this.bot.ctx.logger.warn('discord: Discord asked to reconnect')
        finish({ kind: 'reconnect' })
        return
      case Gateway.Opcode.INVALID_SESSION:
        this.bot.ctx.logger.warn('discord: the session was invalidated')
        finish({ kind: 'invalid-session', resumable: payload.d === true })
        return
      case Gateway.Opcode.DISPATCH:
        this.enqueue(payload)
        return
      default:
        this.bot.ctx.logger.debug(
          'discord: ignored gateway opcode %d',
          payload.op,
        )
    }
  }

  /** Identify a new session, or resume the current one. */
  private identifyOrResume(): void {
    const token = this.bot.config.token
    if (this.sessionId !== undefined) {
      this.send(
        JSON.stringify({
          op: Gateway.Opcode.RESUME,
          d: { token, session_id: this.sessionId, seq: this.seq },
        }),
      )
      return
    }
    this.send(
      JSON.stringify({
        op: Gateway.Opcode.IDENTIFY,
        d: {
          token,
          properties: {
            os: process.platform,
            browser: 'dsh-im-more',
            device: 'dsh-im-more',
          },
          compress: false,
          intents: this.bot.config.intents,
        },
      }),
    )
  }

  /** Start the heartbeat: one jittered first beat, then the documented interval. */
  private startHeartbeat(interval: number): void {
    this.stopHeartbeat()
    this.acked = true
    this.heartbeatInterval = interval
    this.heartbeatActive = true
    this.armHeartbeat(Math.floor(interval * Math.random()))
  }

  /** Arm the next beat. */
  private armHeartbeat(delay: number): void {
    this.beatTimer = setTimeout(() => {
      this.beatTimer = undefined
      this.beat()
      if (this.heartbeatActive) this.armHeartbeat(this.heartbeatInterval)
    }, delay)
  }

  /** Stop the heartbeat timer. */
  private stopHeartbeat(): void {
    this.heartbeatActive = false
    if (this.beatTimer === undefined) return
    clearTimeout(this.beatTimer)
    this.beatTimer = undefined
  }

  /** Send one heartbeat, or drop the connection when the previous one was never acknowledged (a zombie session). */
  private beat(): void {
    if (!this.heartbeatActive) return
    if (!this.acked) {
      // Documented zombie detection: a `HEARTBEAT_ACK` missing before the next beat means the session is dead.
      this.bot.ctx.logger.warn(
        'discord: the heartbeat was not acknowledged; reconnecting',
      )
      this.stopHeartbeat()
      this.closeSocket(4000, 'heartbeat not acknowledged')
      return
    }
    this.acked = false
    this.send(
      JSON.stringify({
        op: Gateway.Opcode.HEARTBEAT,
        d: this.seq === 0 ? null : this.seq,
      }),
    )
  }

  /** Queue one dispatch behind the dispatches already waiting, and start draining. */
  private enqueue(payload: Payload): void {
    this.queue.push(payload)
    if (this.processing) return
    const draining = this.drain()
    this.draining = draining
    void draining.finally(() => {
      if (this.draining === draining) this.draining = undefined
    })
  }

  /** Handle queued dispatches one at a time, in arrival order. */
  private async drain(): Promise<void> {
    if (this.processing) return
    this.processing = true
    try {
      while (this.queue.length > 0) {
        if (this.stopping) {
          this.dropQueue()
          return
        }
        const payload = this.queue.shift()!
        await this.handle(payload)
      }
    } finally {
      this.processing = false
    }
  }

  /** Handle one dispatch; a failure of this dispatch is logged and never escapes the drain loop. */
  private async handle(payload: Payload): Promise<void> {
    try {
      await this.handleDispatch(payload)
    } catch (error) {
      if (error instanceof DiscordIdentityError) {
        this.halt(error)
        return
      }
      this.bot.ctx.logger.error(
        'discord: a %s event failed: %s',
        payload.t ?? 'gateway',
        messageOf(error),
      )
    }
  }

  /** Decode and receive one dispatch; `seq` advances only after the host stored it. */
  private async handleDispatch(payload: Payload): Promise<void> {
    if (this.stopping) return
    if (payload.t === 'READY') {
      const ready = payload.d as ReadyPayload
      this.sessionId = ready.session_id
      this.resumeUrl = ready.resume_gateway_url
      verifyIdentity(this.bot.selfId, ready.user)
      this.bot.user = decodeSelf(ready.user)
      this.established = true
      this.bot.online()
      this.advance(payload)
      return
    }
    if (payload.t === 'RESUMED') {
      this.established = true
      this.bot.online()
      this.advance(payload)
      return
    }
    const session: Session | undefined = await decodeDispatch(
      this.bot,
      payload as Gateway.Payload,
    )
    if (session === undefined) {
      this.advance(payload)
      return
    }
    try {
      await this.bot.receive(session)
    } catch (error) {
      // The host did not store this event, so `seq` stays behind it: a resume retries it and intake dedupes the rest.
      this.bot.ctx.logger.error(
        'discord: event %s could not be received: %s',
        session.event.id ?? payload.t ?? 'gateway',
        messageOf(error),
      )
      return
    }
    this.advance(payload)
  }

  /** Advance the resume sequence number past one handled dispatch. */
  private advance(payload: Payload): void {
    if (typeof payload.s === 'number') this.seq = payload.s
  }

  /** Send one frame, ignoring a socket that is gone. */
  private send(frame: string): void {
    const socket = this.socket
    if (socket === undefined) return
    try {
      socket.send(frame)
    } catch (error) {
      // The close listener reports the disconnection; a frame that cannot be written changes nothing.
      this.bot.ctx.logger.debug(
        'discord: a gateway frame could not be sent: %s',
        messageOf(error),
      )
    }
  }

  /** Forget the resumable session so the next connection identifies a new one. */
  private resetSession(): void {
    this.sessionId = undefined
    this.resumeUrl = undefined
    this.seq = 0
  }

  /** Stop the loop for a failure that reconnecting cannot fix. */
  private halt(error: Error): void {
    this.bot.ctx.logger.error('discord: %s', error.message)
    this.bot.offline(error)
    this.stopping = true
    this.controller?.abort(error)
    this.controller = undefined
    this.stopHeartbeat()
    this.closeSocket(1000, 'adapter stopped')
    this.dropQueue()
  }

  /** Drop every dispatch that has not started; the one being handled still finishes. */
  private dropQueue(): void {
    const count = this.queue.length
    if (count === 0) return
    this.queue = []
    this.bot.ctx.logger.warn(
      'discord: dropped %d event(s) that had not started yet',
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
        'discord: a closed socket was closed again: %s',
        messageOf(error),
      )
    }
  }
}
