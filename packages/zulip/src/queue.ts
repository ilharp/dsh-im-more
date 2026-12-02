/**
 * The event queue: registration, long polling, cursor acknowledgement and the retry policy around it.
 *
 * `last_event_id` is Zulip's only acknowledgement: the next `GET /events` confirms every event up to it. The cursor
 * therefore advances only after `bot.receive` resolved, so a message that failed intake is redelivered (the host's
 * `${bot.id}|${event.id}` dedupe covers the ones it stored). A message that can never be stored would otherwise block
 * the bot forever, so an event that failed `retryTimes` deliveries in a row is logged and skipped.
 */

import { Status } from '@deepseek-ai/cordis-plugin-im-core'
import type { ZulipBot } from './bot.ts'
import { decodeEvent } from './decode.ts'
import type { ZulipEvent } from './decode.ts'
import {
  classifyZulipError,
  isPermanentRefusal,
  isQueueExpired,
} from './errors.ts'

/** Event families this adapter consumes. */
export const EVENT_TYPES = '["message","reaction","delete_message","heartbeat"]'

/** Waitable sleep that resolves early on abort. */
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

/** One event that failed delivery, and how many consecutive deliveries it failed. */
interface PoisonedEvent {
  id: number
  count: number
}

/** The queue loop of one bot. */
export class ZulipQueue {
  private controller: AbortController | undefined
  private running: Promise<void> | undefined
  private queueId: string | undefined
  /** Highest event id acknowledged to the server. */
  private last = -1
  private poisoned: PoisonedEvent | undefined

  constructor(private readonly bot: ZulipBot) {}

  /** Register the queue and start polling; resolves once the queue exists, not when the loop ends. */
  async start(): Promise<void> {
    await this.register()
    this.controller = new AbortController()
    this.running = this.loop(this.controller.signal)
    this.bot.online()
  }

  /** Stop polling, wait for the loop to settle and remove the queue. */
  async stop(): Promise<void> {
    this.controller?.abort()
    this.controller = undefined
    await this.running?.catch(() => undefined)
    this.running = undefined
    await this.deleteQueue()
  }

  /**
   * Register a fresh queue and read the platform's message length bound from its answer.
   *
   * `max_message_length` is the only source of the text bound. When the server omits it, the adapter declares no bound
   * (no splitting, no local length check) and warns, rather than inventing a default.
   */
  private async register(): Promise<void> {
    const { internal, config } = this.bot
    const answer = await internal.registerQueue({
      event_types: EVENT_TYPES,
      apply_markdown: false,
      fetch_event_types: '[]',
      client_gravatar: true,
      all_public_streams: config.allPublicStreams,
    })
    if (answer.queue_id === undefined || answer.queue_id === '') {
      throw new Error('zulip: POST /register answered without a queue_id')
    }
    this.queueId = answer.queue_id
    // A new queue only carries events after it was registered, so the cursor restarts and no failure carries over.
    this.last = -1
    this.poisoned = undefined
    const max = answer.max_message_length
    if (typeof max === 'number' && max > 0) {
      this.bot.maxMessageChars = max
    } else {
      this.bot.maxMessageChars = undefined
      this.bot.ctx.logger.warn(
        'zulip: POST /register did not report max_message_length; messages are neither split nor length-checked',
      )
    }
  }

  /** Best-effort removal of the current queue; a server that never saw it accepts the call anyway. */
  private async deleteQueue(): Promise<void> {
    const queueId = this.queueId
    this.queueId = undefined
    if (queueId === undefined) return
    try {
      await this.bot.internal.deleteQueue({ queue_id: queueId })
    } catch (error) {
      this.bot.ctx.logger.debug(
        'zulip: could not delete the event queue: %s',
        error instanceof Error ? error.message : String(error),
      )
    }
  }

  private async loop(signal: AbortSignal): Promise<void> {
    let failures = 0
    while (!signal.aborted) {
      if (this.queueId === undefined) {
        try {
          await this.register()
        } catch (error) {
          if (signal.aborted) return
          if (isPermanentRefusal(error)) {
            this.bot.ctx.logger.error(
              'zulip: the event queue cannot be registered: %s',
              error instanceof Error ? error.message : String(error),
            )
            this.bot.offline(error)
            return
          }
          failures = await this.backoff(error, failures, signal)
          continue
        }
      }
      const queueId = this.queueId
      if (queueId === undefined) continue
      try {
        const answer = await this.bot.internal.getEvents({
          queue_id: queueId,
          last_event_id: this.last,
        })
        failures = 0
        this.bot.online()
        await this.process(answer.events ?? [])
      } catch (error) {
        if (signal.aborted) return
        if (isQueueExpired(error)) {
          // The server reclaimed a queue idle for ten minutes (or restarted): register a new one and keep going.
          this.bot.ctx.logger.warn(
            'zulip: the event queue expired; registering a new one',
          )
          await this.deleteQueue()
          continue
        }
        if (isPermanentRefusal(error)) {
          this.bot.ctx.logger.error(
            'zulip: the event queue was refused: %s',
            error instanceof Error ? error.message : String(error),
          )
          this.bot.offline(error)
          return
        }
        failures = await this.backoff(error, failures, signal)
      }
    }
  }

  /** Log one transport failure, wait its interval (honouring a rate-limit answer) and return the new failure count. */
  private async backoff(
    error: unknown,
    failures: number,
    signal: AbortSignal,
  ): Promise<number> {
    const { config } = this.bot
    const classified = classifyZulipError(error)
    this.bot.ctx.logger.warn(
      'zulip: the event queue failed: %s',
      classified.message,
    )
    this.bot.status = Status.RECONNECT
    const base =
      failures < config.retryTimes ? config.retryInterval : config.retryLazy
    await sleep(classified.retryAfterMs ?? base, signal)
    return failures + 1
  }

  /** Decode and deliver one batch; the cursor advances per event, after `receive` resolved. */
  private async process(events: readonly ZulipEvent[]): Promise<void> {
    for (const event of events) {
      const eventId = typeof event.id === 'number' ? event.id : undefined
      try {
        const session = await decodeEvent(this.bot, event)
        if (session !== undefined) await this.bot.receive(session)
      } catch (error) {
        const count = this.recordFailure(eventId)
        if (count < this.bot.config.retryTimes) throw error
        this.bot.ctx.logger.error(
          'zulip: skipping event %s after %d failed deliveries: %s',
          String(eventId),
          count,
          error instanceof Error ? error.message : String(error),
        )
        this.poisoned = undefined
        if (eventId !== undefined) this.last = Math.max(this.last, eventId)
        continue
      }
      this.poisoned = undefined
      if (eventId !== undefined) this.last = Math.max(this.last, eventId)
    }
  }

  /** Count one more consecutive failure of the same event; a different event starts a new count. */
  private recordFailure(eventId: number | undefined): number {
    if (eventId === undefined) return 1
    if (this.poisoned?.id === eventId) {
      this.poisoned.count += 1
      return this.poisoned.count
    }
    this.poisoned = { id: eventId, count: 1 }
    return 1
  }
}
