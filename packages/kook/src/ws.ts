/**
 * Gateway WebSocket transport (`protocol: 'ws'`).
 *
 * The adapter fetches `/gateway/index?compress=0` before **every** dial (KOOK hands out a fresh gateway URL), dials it
 * with the `http` service and keeps dialing forever: `ws.retryTimes` is a fast-retry budget, not a give-up count.
 * Resume is not implemented — the platform would replay the offline window only for a client that keeps its session,
 * and the upstream adapter never did — so a dropped connection loses the events it missed and the bot says so in its
 * logs.
 *
 * The `sn` heartbeat confirmation is the platform's ACK: the `sn` a PING carries is the last message `bot.receive`
 * accepted, so a receive that fails leaves the event unconfirmed and the platform retransmits it on the next heartbeat.
 */

import { Status } from '@deepseek-ai/cordis-plugin-im-core'
import type {} from '@deepseek-ai/cordis-plugin-http'
import type { KookBot } from './bot.ts'
import { decodeEvent } from './decode.ts'
import { isPermanentHelloCode, isResumeCode } from './errors.ts'
import { invoke } from './request.ts'
import { Signal } from './types.ts'
import type { Data } from './types.ts'

/** The platform requires HELLO within 6 s of the connection opening. */
const HELLO_TIMEOUT = 6_000
/** The platform requires PONG within 6 s of a PING. */
const PONG_TIMEOUT = 6_000
/** Heartbeat interval, 30 s plus a random ±5 s as the platform asks. */
const HEARTBEAT_BASE = 30_000
const HEARTBEAT_JITTER = 5_000

/** One received frame. `d` is untyped wire JSON: its shape depends on `s`. */
interface Frame {
  s?: number
  sn?: number
  // The signalled payload is wire JSON; the decoder validates the fields it reads.
  d?: any
}

/** The WebSocket the `http` service opens (Node's global `WebSocket`). */
type KookSocket = ReturnType<KookBot['ctx']['http']['ws']>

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

/** Text of one WebSocket frame. */
function frameText(data: unknown): string {
  return typeof data === 'string' ? data : String(data)
}

/** One JSON field of one frame, when it is an object. */
function recordOf(value: unknown): Record<string, unknown> | undefined {
  return typeof value === 'object' && value !== null
    ? (value as Record<string, unknown>)
    : undefined
}

/** One number field of one frame. */
function numberOf(value: unknown): number | undefined {
  return typeof value === 'number' && Number.isFinite(value) ? value : undefined
}

/** The platform refused the connection for a reason only a corrected configuration can fix. */
class KookGatewayFatalError extends Error {
  constructor(message: string) {
    super(message)
    this.name = 'KookGatewayFatalError'
  }
}

/**
 * The Gateway client of one bot.
 *
 * `start()` returns after starting the reconnect loop, never after the first HELLO: `Bot.start` awaits `connect()`,
 * and holding plugin initialization open until KOOK is reachable would block the whole profile.
 */
export class KookWsTransport {
  private controller: AbortController | undefined
  private running: Promise<void> | undefined
  private socket: KookSocket | undefined
  private heartbeatTimer: ReturnType<typeof setTimeout> | undefined
  private pongTimer: ReturnType<typeof setTimeout> | undefined

  constructor(private readonly bot: KookBot) {}

  /** Start the reconnect loop. */
  async start(): Promise<void> {
    this.controller = new AbortController()
    this.running = this.loop(this.controller.signal)
  }

  /** Stop the loop and wait for it to unwind. */
  async stop(): Promise<void> {
    this.controller?.abort()
    this.controller = undefined
    this.closeSocket()
    await this.running?.catch(() => undefined)
    this.running = undefined
  }

  /** Delay before the next dial: the fast interval while the failure budget lasts, the lazy one after it. */
  private intervalOf(failures: number): number {
    const { ws } = this.bot.config
    return failures < ws.retryTimes ? ws.retryInterval : ws.retryLazy
  }

  private async loop(signal: AbortSignal): Promise<void> {
    let failures = 0
    while (!signal.aborted) {
      try {
        const socket = await this.open(signal)
        const greeted = await this.accept(socket, signal)
        if (signal.aborted) return
        // A connection that greeted once proves the token works, so the next dial goes out at the fast interval.
        failures = greeted ? 0 : failures + 1
        this.bot.ctx.logger.warn(
          'kook: the gateway connection closed; reconnecting',
        )
        this.bot.status = Status.RECONNECT
        await sleep(this.intervalOf(failures), signal)
      } catch (error) {
        if (signal.aborted) return
        if (error instanceof KookGatewayFatalError) {
          // A rejected token cannot be fixed by reconnecting: report it and stop until the profile is edited.
          this.bot.ctx.logger.error(error.message)
          this.bot.offline(error)
          return
        }
        failures += 1
        this.bot.ctx.logger.warn('kook: %s; reconnecting', messageOf(error))
        this.bot.status = Status.RECONNECT
        await sleep(this.intervalOf(failures), signal)
      }
    }
  }

  /** Fetch a fresh gateway URL and dial it, resolving once the socket opens. */
  private async open(signal: AbortSignal): Promise<KookSocket> {
    const gateway = await invoke<{ url?: string }>(
      this.bot.request,
      'GET',
      '/gateway/index',
      { compress: 0 },
      signal,
    )
    const url = gateway?.url
    if (url === undefined || url === '') {
      throw new Error('kook: /gateway/index answered without a url')
    }
    return await this.dial(url, signal)
  }

  /** Dial one gateway URL and resolve once the socket is open. */
  private dial(url: string, signal: AbortSignal): Promise<KookSocket> {
    const socket = this.bot.ctx.http.ws(url, {
      headers: { authorization: `Bot ${this.bot.config.token}` },
    })
    return new Promise<KookSocket>((resolve, reject) => {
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
            `kook: WebSocket error${event.message === undefined ? '' : `: ${event.message}`}`,
          ),
        )
      }
      const onClose = (event: { code: number }): void => {
        cleanup()
        reject(
          new Error(
            `kook: WebSocket closed before opening (code ${event.code})`,
          ),
        )
      }
      const onAbort = (): void => {
        cleanup()
        reject(signal.reason ?? new Error('kook: adapter stopped'))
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
   * Serve one open connection until it closes.
   * @param socket - the open socket.
   * @param signal - cancellation of the loop.
   * @returns whether HELLO arrived, i.e. whether the connection ever worked.
   */
  private async accept(
    socket: KookSocket,
    signal: AbortSignal,
  ): Promise<boolean> {
    this.socket = socket
    let greeted = false
    let sn = 0
    // Events are received one at a time so `sn` only advances past a message whose `bot.receive` resolved.
    let queue: Promise<void> = Promise.resolve()

    // HELLO settles through one of: the frame, the connection closing, the deadline, or the loop stopping.
    let helloCode: number | undefined
    let helloDone = false
    let settleHello: (() => void) | undefined
    const hello = new Promise<void>((resolve) => {
      settleHello = resolve
    })
    const settle = (code: number | undefined): void => {
      if (helloDone) return
      helloDone = true
      helloCode = code
      settleHello?.()
    }

    const closed = new Promise<void>((resolve) => {
      socket.addEventListener('close', () => {
        settle(undefined)
        resolve()
      })
    })

    socket.addEventListener('message', (event) => {
      let parsed: Frame
      try {
        parsed = JSON.parse(frameText(event.data)) as Frame
      } catch (error) {
        this.bot.ctx.logger.warn(
          'kook: cannot parse a gateway frame: %s',
          messageOf(error),
        )
        return
      }
      switch (parsed.s) {
        case Signal.event: {
          queue = queue.then(async () => {
            try {
              const session = decodeEvent(this.bot, parsed.d as Data)
              if (session !== undefined) await this.bot.receive(session)
              const frameSn = numberOf(parsed.sn)
              if (frameSn !== undefined) sn = Math.max(sn, frameSn)
            } catch (error) {
              // The heartbeat's `sn` still points at the previous message, so the platform retransmits this one.
              this.bot.ctx.logger.error(
                'kook: intake failed: %s',
                messageOf(error),
              )
            }
          })
          break
        }
        case Signal.hello: {
          settle(numberOf(recordOf(parsed.d)?.code) ?? 0)
          break
        }
        case Signal.pong: {
          this.clearPong()
          break
        }
        case Signal.resume: {
          // The migrated enum names s=5 `resume`; the platform sends s=5 to demand a reconnect (and s=4 is only ever
          // sent by a client that resumes, which this adapter does not).
          const code = numberOf(recordOf(parsed.d)?.code)
          this.bot.ctx.logger.info(
            'kook: the platform asked for a reconnect%s',
            code === undefined ? '' : ` (code ${code})`,
          )
          if (isResumeCode(code)) {
            this.bot.ctx.logger.warn(
              'kook: the platform refused the session (%s); resume is not implemented, so the offline window is lost',
              code,
            )
          }
          this.closeSocket()
          break
        }
        default:
          this.bot.ctx.logger.debug(
            'kook: ignored a gateway frame with s=%s',
            String(parsed.s),
          )
      }
    })

    const deadline = setTimeout(() => {
      settle(Number.NaN)
    }, HELLO_TIMEOUT)
    const onAbort = (): void => {
      settle(Number.NaN)
      this.closeSocket()
    }
    signal.addEventListener('abort', onAbort, { once: true })

    try {
      await hello
      clearTimeout(deadline)
      if (signal.aborted) return false
      if (helloCode === undefined) {
        // The connection closed before HELLO: a transport failure, not a configuration one.
        throw new Error('kook: the gateway connection closed before HELLO')
      }
      if (Number.isNaN(helloCode)) {
        this.closeSocket()
        throw new Error(
          `kook: HELLO did not arrive within ${HELLO_TIMEOUT / 1_000} s`,
        )
      }
      if (helloCode !== 0) {
        this.closeSocket()
        // Only 40100–40103 are configuration refusals; an undocumented code is retried like any other transport failure.
        if (isPermanentHelloCode(helloCode)) {
          throw new KookGatewayFatalError(
            `kook: the gateway refused the connection (code ${helloCode}); fix token/selfId and restart`,
          )
        }
        throw new Error(`kook: the gateway HELLO failed with code ${helloCode}`)
      }
      greeted = true
      this.bot.online()
      this.scheduleHeartbeat(socket, () => sn, signal)
      await closed
      // Let the receives already queued finish before a new connection starts dispatching.
      await queue
      return greeted
    } finally {
      clearTimeout(deadline)
      signal.removeEventListener('abort', onAbort)
      this.stopHeartbeat()
      if (this.socket === socket) this.socket = undefined
    }
  }

  /** One heartbeat at 30 s ± 5 s, then another; a missing PONG within 6 s closes the socket for the reconnect loop. */
  private scheduleHeartbeat(
    socket: KookSocket,
    sn: () => number,
    signal: AbortSignal,
  ): void {
    this.stopHeartbeat()
    this.queueHeartbeat(socket, sn, signal)
  }

  /** Arm the next heartbeat without dropping the PONG deadline of the one already sent. */
  private queueHeartbeat(
    socket: KookSocket,
    sn: () => number,
    signal: AbortSignal,
  ): void {
    const delay =
      HEARTBEAT_BASE + Math.round((Math.random() * 2 - 1) * HEARTBEAT_JITTER)
    this.heartbeatTimer = setTimeout(() => {
      if (signal.aborted || this.socket !== socket) return
      try {
        socket.send(JSON.stringify({ s: Signal.ping, sn: sn() }))
      } catch (error) {
        this.bot.ctx.logger.warn(
          'kook: could not send a heartbeat: %s',
          messageOf(error),
        )
        this.closeSocket()
        return
      }
      this.pongTimer = setTimeout(() => {
        if (this.socket !== socket) return
        this.bot.ctx.logger.warn(
          'kook: the gateway did not answer the heartbeat within %s s; reconnecting',
          PONG_TIMEOUT / 1_000,
        )
        this.closeSocket()
      }, PONG_TIMEOUT)
      this.queueHeartbeat(socket, sn, signal)
    }, delay)
  }

  private clearPong(): void {
    if (this.pongTimer !== undefined) clearTimeout(this.pongTimer)
    this.pongTimer = undefined
  }

  private stopHeartbeat(): void {
    if (this.heartbeatTimer !== undefined) clearTimeout(this.heartbeatTimer)
    this.heartbeatTimer = undefined
    this.clearPong()
  }

  private closeSocket(): void {
    const socket = this.socket
    this.socket = undefined
    this.stopHeartbeat()
    try {
      socket?.close(1000, 'adapter stopped')
    } catch (error) {
      // The socket is already closed or closing; nothing left to release.
      error
    }
  }
}

/** Message of any caught value, for a log line. */
function messageOf(error: unknown): string {
  return error instanceof Error ? error.message : String(error)
}
