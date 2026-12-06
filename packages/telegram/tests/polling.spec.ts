import { describe, expect, it, vi } from 'vitest'
import { TelegramApiError } from '../src/errors.ts'
import { TelegramPolling } from '../src/polling.ts'
import type { GetUpdatesPayload, Update } from '../src/types/index.ts'
import { mountTelegram } from './mount.ts'

const update: Update = {
  update_id: 41,
  message: {
    message_id: 7,
    date: 1_700_000_000,
    chat: { id: 5, type: 'private', first_name: 'Ann' },
    from: { id: 7, is_bot: false, first_name: 'Ann' },
    text: 'hello',
  },
}

/**
 * Mount a bot whose `getUpdates` fails every time, and start polling on fake
 * timers so the retry delays are observable without waiting for them.
 */
async function mountFailingPolling(
  retry: { retryTimes: number; retryIntervalMs: number; retryLazyMs: number },
  failure: Error,
) {
  const { ctx, bot } = await mountTelegram({ dropPendingUpdates: false })
  Object.assign(bot.config.polling, retry)
  bot.internal.getWebhookInfo = async () => ({
    url: '',
    has_custom_certificate: false,
    pending_update_count: 0,
  })
  let attempts = 0
  bot.internal.getUpdates = async () => {
    attempts += 1
    throw failure
  }
  vi.useFakeTimers()
  const polling = new TelegramPolling(bot)
  await polling.start()
  return {
    attempts: () => attempts,
    async stop() {
      await polling.stop()
      vi.useRealTimers()
      await ctx.fiber.dispose()
    },
  }
}

describe('polling transport', () => {
  it('delivers an update before waiting for the next batch', async () => {
    const { ctx, bot } = await mountTelegram({ dropPendingUpdates: false })
    bot.internal.getWebhookInfo = async () => ({
      url: '',
      has_custom_certificate: false,
      pending_update_count: 0,
    })
    let calls = 0
    bot.internal.getUpdates = async (
      _payload: GetUpdatesPayload,
      signal?: AbortSignal,
    ) => {
      calls += 1
      if (calls === 1) return [update]
      return await new Promise<Update[]>((_resolve, reject) => {
        signal?.addEventListener('abort', () => {
          reject(signal.reason)
        })
      })
    }
    const seen: string[] = []
    bot.receive = async (session) => {
      if (session.message !== undefined) seen.push(session.message.id)
    }
    const polling = new TelegramPolling(bot)
    await polling.start()
    for (let i = 0; i < 50 && seen.length === 0; i += 1) {
      await new Promise((resolve) => setTimeout(resolve, 10))
    }
    expect(seen).toEqual(['7'])
    await polling.stop()
    await ctx.fiber.dispose()
  })

  it('backs off at retryIntervalMs for retryTimes failures, then at retryLazyMs', async () => {
    const failing = await mountFailingPolling(
      { retryTimes: 2, retryIntervalMs: 100, retryLazyMs: 5_000 },
      new Error('network down'),
    )
    try {
      await vi.advanceTimersByTimeAsync(0)
      expect(failing.attempts()).toBe(1)
      await vi.advanceTimersByTimeAsync(99)
      expect(failing.attempts()).toBe(1)
      // Failures 1 and 2 of the fast budget keep the short interval.
      await vi.advanceTimersByTimeAsync(1)
      expect(failing.attempts()).toBe(2)
      await vi.advanceTimersByTimeAsync(100)
      expect(failing.attempts()).toBe(3)
      // The budget is spent, so the next attempt waits out the lazy interval.
      await vi.advanceTimersByTimeAsync(4_000)
      expect(failing.attempts()).toBe(3)
      await vi.advanceTimersByTimeAsync(1_000)
      expect(failing.attempts()).toBe(4)
      // Reaching retryTimes never stops the loop.
      await vi.advanceTimersByTimeAsync(5_000)
      expect(failing.attempts()).toBe(5)
    } finally {
      await failing.stop()
    }
  })

  it('lets a rate-limit retry_after override both retry intervals', async () => {
    const failing = await mountFailingPolling(
      { retryTimes: 1, retryIntervalMs: 100, retryLazyMs: 5_000 },
      new TelegramApiError(
        'telegram getUpdates answered 429: Too Many Requests',
        {
          method: 'getUpdates',
          status: 429,
          errorCode: 429,
          retryAfterMs: 3_000,
        },
      ),
    )
    try {
      await vi.advanceTimersByTimeAsync(0)
      expect(failing.attempts()).toBe(1)
      // The first failure overrides retryIntervalMs...
      await vi.advanceTimersByTimeAsync(2_999)
      expect(failing.attempts()).toBe(1)
      await vi.advanceTimersByTimeAsync(1)
      expect(failing.attempts()).toBe(2)
      // ...and a spent fast budget still leaves retry_after over retryLazyMs.
      await vi.advanceTimersByTimeAsync(2_999)
      expect(failing.attempts()).toBe(2)
      await vi.advanceTimersByTimeAsync(1)
      expect(failing.attempts()).toBe(3)
    } finally {
      await failing.stop()
    }
  })

  it('restarts the fast retry budget after a successful poll', async () => {
    const { ctx, bot } = await mountTelegram({ dropPendingUpdates: false })
    Object.assign(bot.config.polling, {
      retryTimes: 1,
      retryIntervalMs: 100,
      retryLazyMs: 5_000,
    })
    bot.internal.getWebhookInfo = async () => ({
      url: '',
      has_custom_certificate: false,
      pending_update_count: 0,
    })
    // Two failures spend the one-failure budget, then a success clears it and
    // the next failure waits the short interval again.
    const responses: (Error | Update[])[] = [
      new Error('down'),
      new Error('down'),
      [],
    ]
    let attempts = 0
    bot.internal.getUpdates = async () => {
      const next = responses[attempts] ?? new Error('down')
      attempts += 1
      if (next instanceof Error) throw next
      return next
    }
    vi.useFakeTimers()
    const polling = new TelegramPolling(bot)
    try {
      await polling.start()
      await vi.advanceTimersByTimeAsync(0)
      expect(attempts).toBe(1)
      await vi.advanceTimersByTimeAsync(100)
      expect(attempts).toBe(2)
      // failures === retryTimes: the next delay is the lazy interval.
      await vi.advanceTimersByTimeAsync(4_999)
      expect(attempts).toBe(2)
      await vi.advanceTimersByTimeAsync(1)
      // The empty batch succeeds, then the immediate retry fails again from a
      // cleared budget, so it waits retryIntervalMs rather than retryLazyMs.
      expect(attempts).toBe(4)
      await vi.advanceTimersByTimeAsync(99)
      expect(attempts).toBe(4)
      await vi.advanceTimersByTimeAsync(1)
      expect(attempts).toBe(5)
    } finally {
      await polling.stop()
      vi.useRealTimers()
      await ctx.fiber.dispose()
    }
  })

  it('logs a failed startup and keeps the original error', async () => {
    const { ctx, bot } = await mountTelegram()
    bot.internal.getWebhookInfo = async () => {
      throw new Error('unauthorized')
    }
    const errors = vi.spyOn(ctx.logger, 'error')
    const polling = new TelegramPolling(bot)
    await expect(polling.start()).rejects.toThrow('unauthorized')
    expect(errors).toHaveBeenCalledWith(
      expect.stringContaining('long polling could not start'),
      'unauthorized',
    )
    await ctx.fiber.dispose()
  })
})
