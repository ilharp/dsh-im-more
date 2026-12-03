/**
 * IMAP inbound transport: connection lifecycle, scanning, acknowledgement and reconnection.
 *
 * `node-imap` owns IDLE/NOOP keepalive internally, so this transport never sends a keepalive itself. It starts one
 * `Connection` and reuses it for every reconnect (the library resets its own state and keeps listeners). Every
 * `\\Seen` write happens only after the host accepted the message: a crash or a failed intake therefore leaves the
 * message unread, and the next scan delivers it again (the host dedupes by `Message-ID`). A malformed message is the
 * one exception: it is marked seen, because retrying it would fail forever.
 */

import { simpleParser } from 'mailparser'
import type { ParsedMail } from 'mailparser'
import NodeIMAP from 'node-imap'
import type { Readable } from 'node:stream'
import type { Config } from '../config.ts'
import type { MailSource } from '../decode.ts'

/** The `source` field `node-imap` attaches to its errors (`'authentication'`, `'timeout'`, `'socket'`, …). */
export interface ImapError extends Error {
  source?: string
}

/** The logging surface the transport uses (a `ctx.logger`). */
export interface MailLogger {
  info(...args: unknown[]): void
  warn(...args: unknown[]): void
  error(...args: unknown[]): void
  debug(...args: unknown[]): void
}

/** What the transport needs from the adapter. */
export interface ImapTransportOptions {
  config: Config
  logger: MailLogger
  /** Hand one parsed message to the host; rejection means "not accepted", so the message stays unseen. */
  deliver(mail: ParsedMail, source: MailSource): Promise<void>
  /** The connection opened its mailbox and the first scan may run. */
  onOnline(): void
  /** The connection is down and a reconnect is scheduled (`Status.RECONNECT`). */
  onReconnect(): void
  /** A permanent failure (credentials, mailbox) ended the reconnect loop. */
  onOffline(error: unknown): void
}

/** One message read from the server. */
interface ReadResult {
  uid: number | undefined
  size: number
  mail?: ParsedMail
  error?: unknown
}

/**
 * The delay before the next connection attempt.
 *
 * The fast budget counts consecutive failures: the first `retry.times` dials wait `retry.interval`, later ones wait
 * `retry.lazy`. A successful connection resets the count, so a flap is retried fast again.
 *
 * @param failures - consecutive failures before this attempt.
 * @param retry - the configured retry budget and delays.
 * @returns the delay in milliseconds.
 */
export function reconnectDelay(
  failures: number,
  retry: Config['retry'],
): number {
  return failures < retry.times ? retry.interval : retry.lazy
}

/** The error message of a caught value. */
function messageOf(error: unknown): string {
  return error instanceof Error ? error.message : String(error)
}

/**
 * Read and parse one fetched message. The body stream is piped into `simpleParser` as soon as it arrives (an unread
 * stream would block the parser), so the result is a promise of either the parsed message, a parse error or neither
 * when the server sent no body.
 */
function readMessage(message: NodeIMAP.ImapMessage): Promise<ReadResult> {
  let uid: number | undefined
  let size = 0
  let parsing: Promise<ParsedMail> | undefined
  return new Promise<ReadResult>((resolve) => {
    message.on('body', (stream, info) => {
      size = info.size
      // node-imap hands over a `stream.Readable`, which its declaration file types as `NodeJS.ReadableStream`.
      parsing = simpleParser(stream as Readable)
      // Observed right away: the explicit await below may come later, and an unhandled rejection would end the process.
      parsing.catch(() => undefined)
    })
    message.on('attributes', (attributes) => {
      uid = attributes.uid
    })
    message.on('end', () => {
      const pending = parsing
      if (pending === undefined) {
        resolve({ uid, size })
        return
      }
      pending.then(
        (mail) => {
          resolve({ uid, size, mail })
        },
        (error: unknown) => {
          resolve({ uid, size, error })
        },
      )
    })
  })
}

/**
 * The inbound connection of one account.
 *
 * `start()` resolves once the first attempt reached a stable state: the mailbox is open and the first scan runs in
 * the background, or the failure was transient and the reconnect timer took over. A permanent failure (credentials,
 * mailbox) rejects instead, so a misconfiguration is visible at startup.
 */
export class ImapTransport {
  private imap: NodeIMAP | undefined
  private first:
    { resolve: () => void; reject: (error: unknown) => void } | undefined
  private failures = 0
  private connected = false
  private stopping = false
  private permanent: unknown
  private reconnectTimer: ReturnType<typeof setTimeout> | undefined
  private scanning = false
  private rescan = false
  private scanPromise: Promise<void> | undefined
  private mailListenerAttached = false

  constructor(private readonly options: ImapTransportOptions) {}

  /** Create the connection (once) and wait for the first attempt's stable outcome. */
  async start(): Promise<void> {
    const { config } = this.options
    const imap = new NodeIMAP({
      user: config.username,
      password: config.password,
      host: config.imap.host,
      port: config.imap.port,
      tls: config.imap.tls,
    })
    this.imap = imap
    imap.on('error', (error) => {
      this.handleError(error)
    })
    imap.on('ready', () => {
      this.handleReady()
    })
    imap.on('close', () => {
      this.handleClose()
    })
    const first = new Promise<void>((resolve, reject) => {
      this.first = { resolve, reject }
    })
    imap.connect()
    return first
  }

  /** Abort the reconnect timer, log out and wait for an in-flight scan. */
  async stop(): Promise<void> {
    this.stopping = true
    this.clearReconnect()
    const imap = this.imap
    this.imap = undefined
    if (imap !== undefined) imap.end()
    await this.scanPromise?.catch(() => undefined)
  }

  /**
   * Re-fetch one message by UID for the attachment route (`undefined` when the UID no longer exists).
   * @param uid - the IMAP UID to fetch.
   * @returns the parsed message.
   */
  async fetch(uid: number): Promise<ParsedMail | undefined> {
    const imap = this.imap
    if (imap === undefined)
      throw new Error('mail: the IMAP connection is not open')
    const fetched = imap.fetch(uid, { bodies: '' })
    const results: ReadResult[] = []
    const tasks: Promise<void>[] = []
    await new Promise<void>((resolve, reject) => {
      fetched.on('message', (message) => {
        tasks.push(
          readMessage(message).then((result) => {
            results.push(result)
          }),
        )
      })
      fetched.on('end', () => {
        resolve()
      })
      fetched.on('error', reject)
    })
    await Promise.all(tasks)
    const [result] = results
    if (result === undefined) return undefined
    if (result.error !== undefined) throw result.error
    return result.mail
  }

  private handleReady(): void {
    if (this.stopping) return
    const imap = this.imap
    if (imap === undefined) return
    imap.openBox(this.options.config.mailbox, false, (error) => {
      if (this.stopping) return
      if (error) {
        this.options.logger.error(
          'mail: the mailbox %s could not be opened: %s',
          this.options.config.mailbox,
          messageOf(error),
        )
        this.failPermanently(error)
        return
      }
      this.failures = 0
      this.connected = true
      this.options.onOnline()
      this.first?.resolve()
      this.first = undefined
      this.attachMailListener()
      void this.scan()
    })
  }

  private handleError(error: ImapError): void {
    if (this.stopping) return
    if (error.source === 'authentication') {
      this.options.logger.error(
        'mail: IMAP authentication failed: %s',
        messageOf(error),
      )
      this.failPermanently(error)
      return
    }
    this.options.logger.warn(
      'mail: IMAP error (%s): %s',
      error.source ?? 'unknown',
      messageOf(error),
    )
    // A transient first failure lets startup continue with the reconnect timer instead of failing the whole profile.
    this.first?.resolve()
    this.first = undefined
  }

  private handleClose(): void {
    if (this.stopping) return
    this.connected = false
    if (this.permanent !== undefined) return
    // A close during the first attempt is transient too: the reconnect loop takes over.
    this.first?.resolve()
    this.first = undefined
    this.options.onReconnect()
    this.scheduleReconnect()
  }

  private failPermanently(error: unknown): void {
    this.permanent = error
    this.connected = false
    this.clearReconnect()
    this.first?.reject(error)
    this.first = undefined
    this.options.onOffline(error)
  }

  private scheduleReconnect(): void {
    if (
      this.stopping ||
      this.permanent !== undefined ||
      this.reconnectTimer !== undefined ||
      this.connected
    )
      return
    const delay = reconnectDelay(this.failures, this.options.config.retry)
    this.failures += 1
    this.reconnectTimer = setTimeout(() => {
      this.reconnectTimer = undefined
      if (this.stopping || this.permanent !== undefined) return
      this.imap?.connect()
    }, delay)
  }

  private clearReconnect(): void {
    if (this.reconnectTimer === undefined) return
    clearTimeout(this.reconnectTimer)
    this.reconnectTimer = undefined
  }

  /** Register the new-mail listener once: every reconnect reuses the connection and its listeners. */
  private attachMailListener(): void {
    const imap = this.imap
    if (this.mailListenerAttached || imap === undefined) return
    this.mailListenerAttached = true
    imap.on('mail', () => {
      void this.scan()
    })
  }

  /** Run one scan; a request during a scan sets one "run again" flag instead of starting a second scan. */
  private scan(): Promise<void> {
    if (this.scanning) {
      this.rescan = true
      return Promise.resolve()
    }
    this.scanning = true
    const run = (async () => {
      try {
        do {
          this.rescan = false
          await this.scanOnce()
        } while (this.rescan && !this.stopping && this.connected)
      } catch (error) {
        // A failed scan never ends the connection loop: the next mail event or reconnect scans again.
        this.options.logger.error('mail: the scan failed: %s', messageOf(error))
      } finally {
        this.scanning = false
      }
    })()
    this.scanPromise = run
    return run
  }

  private async scanOnce(): Promise<void> {
    const imap = this.imap
    if (imap === undefined) return
    const uids = await new Promise<number[]>((resolve, reject) => {
      imap.search(['UNSEEN'], (error, result) => {
        if (error) reject(error)
        else resolve(result ?? [])
      })
    })
    if (uids.length === 0) return
    const fetched = imap.fetch(uids, { bodies: '' })
    const tasks: Promise<void>[] = []
    await new Promise<void>((resolve) => {
      let settled = false
      const done = () => {
        if (settled) return
        settled = true
        resolve()
      }
      fetched.on('message', (message) => {
        tasks.push(this.deliverMessage(message))
      })
      fetched.on('end', done)
      fetched.on('error', (error) => {
        this.options.logger.error(
          'mail: fetching the message bodies failed: %s',
          messageOf(error),
        )
        done()
      })
    })
    await Promise.all(tasks)
  }

  /** Parse one fetched message, hand it to the host and acknowledge it only when the host accepted it. */
  private async deliverMessage(message: NodeIMAP.ImapMessage): Promise<void> {
    const result = await readMessage(message)
    if (result.mail === undefined) {
      // A malformed message can never be parsed: marking it seen is the only way out of the retry loop.
      if (result.error !== undefined) {
        this.options.logger.error(
          'mail: the message could not be parsed: %s',
          messageOf(result.error),
        )
      } else {
        this.options.logger.error('mail: a fetched message carried no body')
      }
      if (result.uid !== undefined) await this.markSeen(result.uid)
      return
    }
    if (result.uid === undefined) {
      // Without the UID there is nothing to acknowledge; the host still receives the message.
      this.options.logger.error('mail: a fetched message carried no UID')
      return
    }
    try {
      await this.options.deliver(result.mail, {
        uid: result.uid,
        mailbox: this.options.config.mailbox,
        size: result.size,
      })
    } catch (error) {
      // Not accepted: leave it unseen so the next scan retries it.
      this.options.logger.error(
        'mail: the host did not accept a message, it stays unseen: %s',
        messageOf(error),
      )
      return
    }
    await this.markSeen(result.uid)
  }

  /** Write `\\Seen`; a failure only warns, because the host deduplicates the redelivery by `Message-ID`. */
  private async markSeen(uid: number): Promise<void> {
    const imap = this.imap
    if (imap === undefined) return
    try {
      await new Promise<void>((resolve, reject) => {
        imap.setFlags(uid, ['\\SEEN'], (error) => {
          if (error) reject(error)
          else resolve()
        })
      })
    } catch (error) {
      this.options.logger.warn(
        'mail: the message %d could not be marked as seen: %s',
        uid,
        messageOf(error),
      )
    }
  }
}
