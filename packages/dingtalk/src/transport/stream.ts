/**
 * Stream Mode transport (`protocol: 'ws'`).
 *
 * The adapter registers a fresh connection before every dial: the platform's ticket is single-use and expires within 90
 * seconds, so it can never be cached. The loop dials again forever — `ws.retryTimes` is a fast-retry budget, not a
 * give-up count — and only a credential refusal stops it.
 *
 * A callback frame is acknowledged only after `bot.receive` accepted the message (`Bot.receive` waits for the intake
 * listeners), so an acknowledgement always means the message is stored. Robot messages are fire-and-forget: the platform
 * does not redeliver an acknowledged frame.
 */

import { Status } from '@deepseek-ai/cordis-plugin-im-core'
import type {} from '@deepseek-ai/cordis-plugin-http'
import type { DingtalkBot } from '../bot.ts'
import { decodeMessage } from '../decode.ts'
import { isAuthRefusal, isCredentialRefusal } from '../errors.ts'
import { invoke } from '../request.ts'
import type { Message } from '../types/index.ts'

/** The one topic this adapter subscribes to. */
export const CALLBACK_TOPIC = '/v1.0/im/bot/messages/get'

/** System topics the protocol defines. */
const PING_TOPIC = 'ping'
const DISCONNECT_TOPIC = 'disconnect'

/**
 * The `ua` of the connection registration (`name-sdk-lang/version`). Keep the version in step with `package.json`.
 */
export const CLIENT_USER_AGENT = 'dsh-im-more/dingtalk/0.1.2'

/** The code of a protocol acknowledgement. */
export type AckCode = 200 | 404 | 500

/** The acknowledgement the protocol expects for one frame. */
export interface DingtalkAck {
  code: AckCode
  headers: { messageId?: string; contentType: string }
  message: string
  data?: string
}

/** One frame the platform pushes. `data` is a JSON string, so a callback body is parsed a second time. */
export interface DingtalkFrame {
  specVersion?: string
  type?: string
  headers?: {
    topic?: string
    messageId?: string
    contentType?: string
    time?: string
  }
  data?: string
}

/** The answer of the connection registration. */
export interface DingtalkConnection {
  endpoint?: string
  ticket?: string
}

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

/** Message of any caught value, for a log line. */
function messageOf(error: unknown): string {
  return error instanceof Error ? error.message : String(error)
}

/** The WebSocket the `http` service opens. */
type DingtalkSocket = ReturnType<DingtalkBot['ctx']['http']['ws']>

/** The Stream Mode client of one bot. */
export class DingtalkStream {
  private controller: AbortController | undefined
  private running: Promise<void> | undefined
  private socket: DingtalkSocket | undefined
  /** Set by a `disconnect` frame: the redial follows at once instead of waiting out the retry interval. */
  private redialImmediately = false

  constructor(private readonly bot: DingtalkBot) {}

  /**
   * Start the reconnect loop.
   *
   * Returning before the first dial is deliberate: `Bot.start` awaits `connect()`, and waiting here would hold plugin
   * initialization for as long as the platform is unreachable.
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
    let authFailures = 0
    while (!signal.aborted) {
      try {
        const url = await this.openUrl(signal)
        const socket = await this.dial(url, signal)
        this.socket = socket
        this.bot.online()
        failures = 0
        authFailures = 0
        await this.accept(socket, signal)
        this.socket = undefined
        if (signal.aborted) return
        this.bot.ctx.logger.warn(
          'dingtalk: the Stream Mode connection closed; reconnecting',
        )
        this.bot.status = Status.RECONNECT
        if (this.redialImmediately) {
          this.redialImmediately = false
          continue
        }
        await sleep(this.intervalOf(failures), signal)
      } catch (error) {
        if (signal.aborted) return
        if (isCredentialRefusal(error)) {
          // A rejected client id or secret cannot be fixed by reconnecting: report it and stop until the profile is
          // edited.
          this.bot.ctx.logger.error('dingtalk: %s', messageOf(error))
          this.bot.offline(error)
          return
        }
        authFailures = isAuthRefusal(error) ? authFailures + 1 : 0
        failures += 1
        this.bot.ctx.logger.warn('dingtalk: %s; reconnecting', messageOf(error))
        this.bot.status = Status.RECONNECT
        if (authFailures >= this.bot.config.ws.retryTimes) {
          this.bot.ctx.logger.error(
            'dingtalk: %s consecutive authentication refusals; check appkey and secret, then restart the bot',
            String(authFailures),
          )
          this.bot.offline(error)
          return
        }
        await sleep(this.intervalOf(failures), signal)
      }
    }
  }

  /** Delay before the next dial: the fast interval while the failure budget lasts, the lazy one after it. */
  private intervalOf(failures: number): number {
    const { ws } = this.bot.config
    return failures < ws.retryTimes ? ws.retryInterval : ws.retryLazy
  }

  /** Register one connection and give back the socket URL its single-use ticket belongs to. */
  private async openUrl(signal: AbortSignal): Promise<string> {
    const answer = await invoke<DingtalkConnection>(
      this.bot,
      'api',
      'POST',
      '/v1.0/gateway/connections/open',
      {
        data: {
          clientId: this.bot.config.appkey,
          clientSecret: this.bot.config.secret,
          subscriptions: [{ type: 'CALLBACK', topic: CALLBACK_TOPIC }],
          ua: CLIENT_USER_AGENT,
        },
        signal,
      },
    )
    if (!answer.endpoint || !answer.ticket) {
      throw new Error(
        'dingtalk: gateway/connections/open answered without an endpoint and ticket',
      )
    }
    return `${answer.endpoint}?ticket=${encodeURIComponent(answer.ticket)}`
  }

  /** Dial the connection URL and resolve once the socket is open. */
  private dial(url: string, signal: AbortSignal): Promise<DingtalkSocket> {
    const socket = this.bot.ctx.http.ws(url)
    return new Promise<DingtalkSocket>((resolve, reject) => {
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
            `dingtalk: WebSocket error${event.message === undefined ? '' : `: ${event.message}`}`,
          ),
        )
      }
      const onClose = (event: { code: number }): void => {
        cleanup()
        reject(
          new Error(
            `dingtalk: WebSocket closed before opening (code ${String(event.code)})`,
          ),
        )
      }
      const onAbort = (): void => {
        cleanup()
        reject(signal.reason ?? new Error('dingtalk: adapter stopped'))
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

  /** Serve one open connection until it closes. */
  private async accept(
    socket: DingtalkSocket,
    signal: AbortSignal,
  ): Promise<void> {
    const closed = new Promise<void>((resolve) => {
      socket.addEventListener('close', () => {
        resolve()
      })
    })
    socket.addEventListener('message', (event) => {
      this.handleFrame(socket, String(event.data))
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
  }

  /** Dispatch one received frame: a system notice, a callback, or a topic this adapter does not subscribe to. */
  private handleFrame(socket: DingtalkSocket, text: string): void {
    let frame: DingtalkFrame
    try {
      frame = JSON.parse(text) as DingtalkFrame
    } catch (error) {
      this.bot.ctx.logger.warn(
        'dingtalk: cannot parse a Stream frame: %s',
        messageOf(error),
      )
      return
    }
    if (typeof frame !== 'object' || frame === null) return
    const topic = frame.headers?.topic
    if (frame.type === 'SYSTEM' && topic === PING_TOPIC) {
      this.acknowledge(socket, frame, {
        code: 200,
        message: 'OK',
        data: opaqueEcho(frame.data),
      })
      return
    }
    if (frame.type === 'SYSTEM' && topic === DISCONNECT_TOPIC) {
      // The platform closes the TCP connection ten seconds after this notice; closing now trades that window for one
      // handshake.
      this.bot.ctx.logger.info(
        'dingtalk: the platform announced the connection expiry; redialing',
      )
      this.redialImmediately = true
      this.closeSocket()
      return
    }
    if (frame.type === 'SYSTEM') {
      // `CONNECTED`/`REGISTERED`-style notices need no answer; the set of topics is not documented.
      this.bot.ctx.logger.debug(
        'dingtalk: ignored a system frame of topic "%s"',
        topic ?? 'unknown',
      )
      return
    }
    if (frame.type === 'CALLBACK' && topic === CALLBACK_TOPIC) {
      void this.deliver(socket, frame)
      return
    }
    this.bot.ctx.logger.debug(
      'dingtalk: ignored a frame of type "%s" and topic "%s"',
      frame.type ?? 'unknown',
      topic ?? 'unknown',
    )
    this.acknowledge(socket, frame, {
      code: 404,
      message: 'topic not supported',
    })
  }

  /**
   * Hand one callback frame to intake, then acknowledge it.
   *
   * The acknowledgement goes out after `receive` resolved: the host stores a message before `receive` returns, so an
   * acknowledged frame is a stored message. A failed intake is only logged, because no acknowledgement means the
   * platform will not redeliver anyway (robot messages are fire-and-forget).
   */
  private async deliver(
    socket: DingtalkSocket,
    frame: DingtalkFrame,
  ): Promise<void> {
    let body: Message
    try {
      body = JSON.parse(frame.data ?? '') as Message
    } catch (error) {
      this.bot.ctx.logger.error(
        'dingtalk: cannot parse a callback body: %s',
        messageOf(error),
      )
      this.acknowledge(socket, frame, { code: 500, message: 'internal error' })
      return
    }
    let session
    try {
      session = decodeMessage(this.bot, body)
    } catch (error) {
      this.bot.ctx.logger.error(
        'dingtalk: cannot decode a callback: %s',
        messageOf(error),
      )
      this.acknowledge(socket, frame, { code: 500, message: 'internal error' })
      return
    }
    if (session === undefined) {
      // A quota failure or an unsupported msgtype: the frame was handled, there is just nothing to store.
      this.acknowledge(socket, frame, {
        code: 200,
        message: 'OK',
        data: '{"response":null}',
      })
      return
    }
    try {
      await this.bot.receive(session)
    } catch (error) {
      this.bot.ctx.logger.error('dingtalk: intake failed: %s', messageOf(error))
      return
    }
    this.acknowledge(socket, frame, {
      code: 200,
      message: 'OK',
      data: '{"response":null}',
    })
  }

  /** Send one acknowledgement; a socket that already closed cannot carry it, which is only logged. */
  private acknowledge(
    socket: DingtalkSocket,
    frame: DingtalkFrame,
    body: { code: AckCode; message: string; data?: string },
  ): void {
    const ack: DingtalkAck = {
      code: body.code,
      headers: {
        ...(frame.headers?.messageId === undefined
          ? {}
          : { messageId: frame.headers.messageId }),
        contentType: 'application/json',
      },
      message: body.message,
      ...(body.data === undefined ? {} : { data: body.data }),
    }
    try {
      socket.send(JSON.stringify(ack))
    } catch (error) {
      this.bot.ctx.logger.warn(
        'dingtalk: could not acknowledge a frame: %s',
        messageOf(error),
      )
    }
  }

  private closeSocket(): void {
    const socket = this.socket
    this.socket = undefined
    try {
      socket?.close(1000, 'adapter stopped')
    } catch (error) {
      // The socket is already closed or closing; nothing left to release.
      error
    }
  }
}

/**
 * The acknowledgement body of a `ping`: the frame's `opaque` value echoed back.
 *
 * @param data - the frame's JSON-string `data`, expected to carry `opaque`.
 * @returns a JSON string carrying the same `opaque`, or the original string when it cannot be read.
 */
function opaqueEcho(data: string | undefined): string {
  if (data === undefined) return '{"opaque":null}'
  try {
    const parsed = JSON.parse(data) as { opaque?: unknown }
    if (typeof parsed === 'object' && parsed !== null && 'opaque' in parsed) {
      return JSON.stringify({ opaque: parsed.opaque })
    }
  } catch (error) {
    // Not JSON: the frame cannot be echoed structurally; the raw string is the closest answer.
    error
  }
  return data
}
