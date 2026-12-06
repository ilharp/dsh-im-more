import type { Target } from '@deepseek-ai/cordis-plugin-im-core'
import { h } from '@deepseek-ai/satori-element'
import { describe, expect, it } from 'vitest'
import { TelegramApiError } from '../src/errors.ts'
import type { Message, SendMessagePayload } from '../src/types/index.ts'
import { mountTelegram } from './mount.ts'

const target: Target = { chat: { id: '5', type: 'direct' } }

describe('stream cancellation', () => {
  it('classifies a cancelled stream request as fatal and unknown without resending', async () => {
    const { ctx, bot } = await mountTelegram()
    const calls: string[] = []
    let markStarted: () => void = () => {}
    const requestStarted = new Promise<void>((resolve) => {
      markStarted = resolve
    })
    // Hold the first Bot API request open until the test cancels it, like a fetch waiting on the socket.
    ctx.on('http/fetch', (url, init) => {
      calls.push(url.pathname.split('/').pop() ?? '')
      return new Promise<Response>((_resolve, reject) => {
        const signal = init.signal
        const cancelled = () => {
          reject(signal?.reason ?? new Error('request was cancelled'))
        }
        if (signal?.aborted === true) {
          cancelled()
          return
        }
        signal?.addEventListener('abort', cancelled, { once: true })
        markStarted()
      })
    })
    const failures: unknown[] = []
    const sendMessage = bot.internal.sendMessage.bind(bot.internal)
    let opens = 0
    bot.internal.sendMessage = async (
      payload: SendMessagePayload,
      signal?: AbortSignal,
    ): Promise<Message> => {
      opens += 1
      try {
        return await sendMessage(payload, signal)
      } catch (error) {
        failures.push(error)
        throw error
      }
    }
    const caller = new AbortController()
    const stream = bot.stream(target, {
      signal: caller.signal,
      firstDelayMs: 0,
    })
    stream.update(h('p', 'streaming'))
    await requestStarted
    caller.abort()
    await expect(stream.done).rejects.toMatchObject({ name: 'AbortError' })
    expect(stream.state).toBe('closed')
    expect(failures).toHaveLength(1)
    const failure = failures[0]
    expect(failure).not.toBeInstanceOf(TelegramApiError)
    expect(bot.classify(failure)).toMatchObject({
      kind: 'fatal',
      published: 'unknown',
    })
    // No automatic resend: the cancelled open is the only request the stream made.
    expect(opens).toBe(1)
    expect(calls).toEqual(['sendMessage'])
    await ctx.fiber.dispose()
  })
})
