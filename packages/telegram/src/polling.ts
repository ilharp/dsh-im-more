import { Status } from '@deepseek-ai/cordis-plugin-im-core'
import type { TelegramBot } from './bot.ts'
import { decodeMessage, decodeUpdate } from './decode.ts'
import { classifyTelegramError } from './errors.ts'
import type { Message, Update } from './types/index.ts'

/** Update families the adapter consumes */
export const ALLOWED_UPDATES = ['message', 'callback_query']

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

/**
 * `getUpdates` long polling.
 *
 * The offset is the next update to fetch. It advances only after
 * `bot.receive` accepted an update, so a crash or a failed intake leaves the
 * update unacknowledged and Telegram redelivers it; the host's event dedupe
 * covers the frames already stored.
 */
export class TelegramPolling {
  private controller: AbortController | undefined
  private running: Promise<void> | undefined
  private offset = 0

  constructor(private readonly bot: TelegramBot) {}

  /** Register nothing; establish the offset and start the loop. */
  async start(): Promise<void> {
    const { internal, config } = this.bot
    try {
      const info = await internal.getWebhookInfo()
      if (info.url !== '') {
        this.bot.ctx.logger.warn(
          'telegram: removing the existing webhook so polling can receive updates',
        )
        await internal.setWebhook({ url: '' })
      }
      if (config.dropPendingUpdates) {
        const pending = await internal.getUpdates({
          offset: -1,
          limit: 1,
          timeout: 0,
        })
        const highest = pending.reduce(
          (max, update) => Math.max(max, update.update_id!),
          -1,
        )
        this.offset = highest + 1
      }
    } catch (error) {
      // `Bot.start` only stores a connect failure on `bot.error`, so log it here.
      this.bot.ctx.logger.error(
        'telegram: long polling could not start: %s',
        error instanceof Error ? error.message : String(error),
      )
      throw error
    }
    this.controller = new AbortController()
    this.running = this.loop(this.controller.signal)
    this.bot.online()
  }

  /** Stop polling and wait for the loop to unwind. */
  async stop(): Promise<void> {
    this.controller?.abort()
    this.controller = undefined
    await this.running?.catch(() => undefined)
    this.running = undefined
  }

  private async loop(signal: AbortSignal): Promise<void> {
    const { internal, config } = this.bot
    let failures = 0
    while (!signal.aborted) {
      try {
        const updates = await internal.getUpdates(
          {
            offset: this.offset,
            limit: 100,
            timeout: Math.max(1, Math.ceil(config.polling.timeoutMs / 1_000)),
            allowed_updates: ALLOWED_UPDATES,
          },
          signal,
        )
        failures = 0
        this.bot.online()
        await this.process(updates, signal)
      } catch (error) {
        if (signal.aborted) return
        const classified = classifyTelegramError(error)
        this.bot.ctx.logger.warn(
          'telegram: long polling failed: %s',
          classified.message,
        )
        this.bot.status = Status.RECONNECT
        // `retryTimes` is a fast-retry budget, not a give-up limit: after that
        // many consecutive failures the loop keeps retrying at the lazy
        // interval, and a rate-limit answer overrides both intervals.
        const base =
          failures < config.polling.retryTimes
            ? config.polling.retryIntervalMs
            : config.polling.retryLazyMs
        await sleep(classified.retryAfterMs ?? base, signal)
        failures += 1
      }
    }
  }

  private async process(
    updates: readonly Update[],
    signal: AbortSignal,
  ): Promise<void> {
    let index = 0
    while (index < updates.length) {
      const update = updates[index]!
      const groupId = update.message?.media_group_id
      if (groupId === undefined) {
        await this.publish(update)
        this.offset = update.update_id! + 1
        index += 1
        continue
      }
      const entries: { updateId: number; message: Message }[] = []
      while (index < updates.length) {
        const candidate = updates[index]!
        const message = candidate.message
        if (message === undefined || message.media_group_id !== groupId) break
        entries.push({ updateId: candidate.update_id!, message })
        index += 1
      }
      // One album arrives as several updates in a burst; wait out the window so
      // the parts are published as one message, then confirm them together.
      await sleep(this.bot.config.polling.mediaGroupWindowMs, signal)
      if (signal.aborted) return
      entries.sort((a, b) => a.message.message_id! - b.message.message_id!)
      const inbound = decodeMessage(
        this.bot,
        entries.map((entry) => entry.message),
      )
      await this.bot.receive(
        this.bot.session({
          type: 'message',
          id: inbound.id,
          timestamp: inbound.time,
          message: inbound,
        }),
      )
      this.offset = Math.max(
        this.offset,
        ...entries.map((entry) => entry.updateId + 1),
      )
    }
  }

  private async publish(update: Update): Promise<void> {
    const session = decodeUpdate(this.bot, update)
    if (session !== undefined) await this.bot.receive(session)
  }
}
