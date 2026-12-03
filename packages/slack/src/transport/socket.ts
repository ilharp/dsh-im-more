/**
 * Socket Mode transport (`protocol: 'ws'`).
 *
 * The adapter asks for a fresh connection URL before every dial (Slack hands out one ticket per connection), dials it
 * with the `http` service, and dials again forever: `ws.retryTimes` is a fast-retry budget, not a give-up count.
 * Configuration failures are the caller's to fix and throw out of `connect()`; transport failures retry.
 *
 * Every `events_api` envelope is acknowledged before it is decoded, which is what Slack's own guidance asks and what
 * keeps a slow intake from tripping the delivery timeout. The cost is that a crash between the acknowledgement and the
 * store loses the event: Slack does not redeliver an acknowledged envelope.
 */

import { Status } from '@deepseek-ai/cordis-plugin-im-core'
import type {} from '@deepseek-ai/cordis-plugin-http'
import type { SlackBot } from '../bot.ts'
import { decodeEvent } from '../decode.ts'
import type { SlackEnvelopeLike } from '../decode.ts'
import { SlackApiError, SlackFatalError } from '../errors.ts'
import { callApi } from '../request.ts'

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
type SlackSocket = ReturnType<SlackBot['ctx']['http']['ws']>

/** `apps.connections.open` refusals that only an app or token change can fix. */
const PERMANENT_OPEN_ERRORS = new Set([
  'invalid_auth',
  'not_authed',
  'token_revoked',
  'missing_scope',
])

/** `hello`: the connection is up. */
interface HelloFrame {
  type: 'hello'
  num_connections?: number
  approximate_connection_time?: number
  connection_info?: { app_id?: string }
}

/** One event the platform pushes over the socket. */
interface EventsFrame {
  type: 'events_api'
  envelope_id: string
  payload: SlackEnvelopeLike
  accepts_response_payload?: boolean
}

/** The platform about to close the connection. */
interface DisconnectFrame {
  type: 'disconnect'
  reason?: string
}

/** A frame this adapter consumes without handling: v1 sends no buttons, forms or slash commands. */
interface UnsupportedFrame {
  type: 'interactive' | 'slash_commands'
  envelope_id: string
}

/** Text of one WebSocket frame. */
function frameText(data: unknown): string {
  return typeof data === 'string' ? data : String(data)
}

/** Message of any caught value, for a log line. */
function messageOf(error: unknown): string {
  return error instanceof Error ? error.message : String(error)
}

/** The Socket Mode client of one bot. */
export class SlackSocketMode {
  private controller: AbortController | undefined
  private running: Promise<void> | undefined
  private socket: SlackSocket | undefined

  constructor(private readonly bot: SlackBot) {}

  /**
   * Start the reconnect loop.
   *
   * Returning before the first dial is deliberate: `Bot.start` awaits `connect()`, so waiting here would hold up
   * plugin initialization for as long as Slack is unreachable.
   */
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

  private async loop(signal: AbortSignal): Promise<void> {
    let failures = 0
    while (!signal.aborted) {
      try {
        const url = await this.openUrl(signal)
        const socket = await this.dial(url, signal)
        this.socket = socket
        const greeted = await this.accept(socket, signal)
        this.socket = undefined
        if (signal.aborted) return
        // A connection that greeted once proves the credentials work, so the next dial goes out at the fast interval.
        failures = greeted ? 0 : failures + 1
        this.bot.ctx.logger.warn(
          'slack: the Socket Mode connection closed; reconnecting',
        )
        this.bot.status = Status.RECONNECT
        await sleep(this.intervalOf(failures), signal)
      } catch (error) {
        if (signal.aborted) return
        if (error instanceof SlackFatalError) {
          // A rejected app token cannot be fixed by reconnecting: report it and stop until the profile is edited.
          this.bot.ctx.logger.error('%s', error.message)
          this.bot.offline(error)
          return
        }
        failures += 1
        this.bot.ctx.logger.warn('slack: %s; reconnecting', messageOf(error))
        this.bot.status = Status.RECONNECT
        await sleep(this.intervalOf(failures), signal)
      }
    }
  }

  /** Delay before the next dial: the fast interval while the failure budget lasts, the lazy one after it. */
  private intervalOf(failures: number): number {
    const { ws } = this.bot.config
    return failures < ws.retryTimes ? ws.retryInterval : ws.retryLazy
  }

  /** Fetch the connection URL of the next dial. */
  private async openUrl(signal: AbortSignal): Promise<string> {
    let answer: { ok?: boolean } & { url?: string }
    try {
      answer = await callApi(
        this.bot.api,
        'appsConnectionsOpen',
        {},
        {
          app: true,
          signal,
        },
      )
    } catch (error) {
      if (
        error instanceof SlackApiError &&
        error.code !== undefined &&
        PERMANENT_OPEN_ERRORS.has(error.code)
      ) {
        throw new SlackFatalError(
          `slack: apps.connections.open refused the app-level token (${error.code}); fix token and restart`,
          { cause: error },
        )
      }
      throw error
    }
    if (answer.url === undefined || answer.url === '') {
      throw new Error('slack: apps.connections.open answered without a url')
    }
    return answer.url
  }

  /** Dial the connection URL and resolve once the socket is open. */
  private dial(url: string, signal: AbortSignal): Promise<SlackSocket> {
    const socket = this.bot.ctx.http.ws(url)
    return new Promise<SlackSocket>((resolve, reject) => {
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
            `slack: WebSocket error${event.message === undefined ? '' : `: ${event.message}`}`,
          ),
        )
      }
      const onClose = (event: { code: number }): void => {
        cleanup()
        reject(
          new Error(
            `slack: WebSocket closed before opening (code ${event.code})`,
          ),
        )
      }
      const onAbort = (): void => {
        cleanup()
        reject(signal.reason ?? new Error('slack: adapter stopped'))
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
   * @returns whether `hello` arrived, i.e. whether the connection ever worked.
   */
  private async accept(
    socket: SlackSocket,
    signal: AbortSignal,
  ): Promise<boolean> {
    let greeted = false
    const closed = new Promise<void>((resolve) => {
      socket.addEventListener('close', () => {
        resolve()
      })
    })
    socket.addEventListener('message', (event) => {
      this.handleFrame(socket, frameText(event.data), () => {
        greeted = true
      })
    })
    const onAbort = (): void => {
      this.closeSocket()
    }
    signal.addEventListener('abort', onAbort, { once: true })
    try {
      await closed
    } finally {
      signal.removeEventListener('abort', onAbort)
    }
    return greeted
  }

  /** Dispatch one received frame: a greeting, an event, a disconnect notice or noise. */
  private handleFrame(
    socket: SlackSocket,
    text: string,
    markGreeted: () => void,
  ): void {
    let parsed: unknown
    try {
      parsed = JSON.parse(text)
    } catch (error) {
      this.bot.ctx.logger.warn(
        'slack: cannot parse a Socket Mode frame: %s',
        messageOf(error),
      )
      return
    }
    if (typeof parsed !== 'object' || parsed === null) return
    switch ((parsed as { type?: unknown }).type) {
      case 'hello': {
        const frame = parsed as HelloFrame
        markGreeted()
        this.bot.ctx.logger.debug(
          'slack: connected to app %s (%s connection(s)); the platform may keep it for about %s s',
          frame.connection_info?.app_id ?? 'unknown',
          frame.num_connections ?? 1,
          frame.approximate_connection_time ?? 0,
        )
        this.bot.online()
        return
      }
      case 'events_api':
        void this.deliver(socket, parsed as EventsFrame)
        return
      case 'disconnect':
        this.disconnect(parsed as DisconnectFrame)
        return
      case 'interactive':
      case 'slash_commands': {
        // v1 publishes no buttons, forms or slash commands, but an unacknowledged envelope is redelivered forever.
        this.acknowledge(socket, (parsed as UnsupportedFrame).envelope_id)
        this.bot.ctx.logger.debug(
          'slack: ignored an %s envelope',
          (parsed as UnsupportedFrame).type,
        )
        return
      }
      default:
        this.bot.ctx.logger.debug(
          'slack: ignored a Socket Mode frame of type "%s"',
          String((parsed as { type?: unknown }).type ?? 'unknown'),
        )
    }
  }

  /** Send the acknowledgement of one envelope, when the socket still accepts it. */
  private acknowledge(socket: SlackSocket, envelopeId: string): void {
    try {
      socket.send(JSON.stringify({ envelope_id: envelopeId }))
    } catch (error) {
      this.bot.ctx.logger.warn(
        'slack: could not acknowledge an envelope: %s',
        messageOf(error),
      )
    }
  }

  /**
   * Acknowledge one envelope, then hand its event to intake.
   *
   * The acknowledgement goes out first and its failure is only logged: Slack will not redeliver an acknowledged event,
   * so a failed intake is reported here instead of being retried by the platform.
   */
  private async deliver(
    socket: SlackSocket,
    frame: EventsFrame,
  ): Promise<void> {
    this.acknowledge(socket, frame.envelope_id)
    let session
    try {
      session = decodeEvent(this.bot, frame.payload)
    } catch (error) {
      this.bot.ctx.logger.error(
        'slack: cannot decode an envelope: %s',
        messageOf(error),
      )
      return
    }
    if (session === undefined) {
      this.bot.ctx.logger.debug(
        'slack: ignored an %s event',
        frame.payload.event?.type ?? 'unknown',
      )
      return
    }
    try {
      await this.bot.receive(session)
    } catch (error) {
      this.bot.ctx.logger.error('slack: intake failed: %s', messageOf(error))
    }
  }

  /** Handle the platform's notice that the connection is going away. */
  private disconnect(frame: DisconnectFrame): void {
    const reason = frame.reason ?? ''
    if (reason === 'warning') {
      this.bot.ctx.logger.info(
        'slack: the platform will refresh the connection soon; keeping it until it closes',
      )
      return
    }
    this.bot.ctx.logger.info(
      'slack: the platform closed the connection (%s); reconnecting',
      reason === '' ? 'no reason given' : reason,
    )
    this.closeSocket()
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
}
