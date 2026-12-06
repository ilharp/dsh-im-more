import type { Context } from '@deepseek-ai/cordis'
import { Status } from '@deepseek-ai/cordis-plugin-im-core'
import { afterEach, describe, expect, it, vi } from 'vitest'
import type { ZulipBot, ZulipConfig, ZulipEvent } from '../src/adapter.ts'
import {
  hookApi,
  jsonAnswer,
  mountZulip,
  messageEvent,
  streamMessage,
  tick,
  until,
} from './mount.ts'
import type { ApiCall } from './mount.ts'

const contexts: Context[] = []

afterEach(async () => {
  for (const ctx of contexts.splice(0)) await ctx.fiber.dispose()
})

/** What one queue test's platform answers. */
interface ServerOptions {
  /** The answer of `POST /register`; `queue_id` and `max_message_length` by default. */
  register?: (call: ApiCall) => Response
  /** The answer of one `GET /events`; defaults to a heartbeat every few milliseconds. */
  events?: (call: ApiCall, index: number) => Response | Promise<Response>
}

/**
 * Start one bot against a scripted event queue.
 *
 * `prepare` runs before `connect`, so a test can replace `receive` or install a logger spy before the first event can
 * arrive.
 */
async function startQueue(
  options: ServerOptions = {},
  overrides: Partial<ZulipConfig> = {},
  prepare?: (bot: ZulipBot) => void,
) {
  const mounted = await mountZulip({
    retryTimes: 2,
    retryInterval: 5,
    retryLazy: 60_000,
    ...overrides,
  })
  contexts.push(mounted.ctx)
  let eventIndex = 0
  let heartbeat = 0
  const calls = hookApi(mounted.ctx, (call) => {
    if (call.path === '/api/v1/users/me') {
      return jsonAnswer({ result: 'success', user_id: 31, full_name: 'Bot' })
    }
    if (call.path === '/api/v1/register') {
      return (
        options.register?.(call) ??
        jsonAnswer({
          result: 'success',
          queue_id: 'q1',
          last_event_id: 0,
          max_message_length: 10_000,
        })
      )
    }
    if (call.path === '/api/v1/events') {
      if (call.method === 'DELETE') return jsonAnswer({ result: 'success' })
      const index = eventIndex++
      if (options.events !== undefined) return options.events(call, index)
      return delayed(
        2,
        jsonAnswer({
          result: 'success',
          events: [{ id: ++heartbeat, type: 'heartbeat' }],
        }),
      )
    }
    throw new Error(`unexpected Zulip call ${call.method} ${call.path}`)
  })
  prepare?.(mounted.bot)
  await mounted.bot.connect()
  return { ...mounted, calls }
}

/** A response produced after a short delay, so the loop is not a busy spin. */
function delayed(ms: number, body: Response): Promise<Response> {
  return new Promise((resolve) =>
    setTimeout(() => {
      resolve(body)
    }, ms),
  )
}

/** The `GET /events` calls of one recording. */
function eventsCalls(calls: readonly ApiCall[]): ApiCall[] {
  return calls.filter(
    (call) => call.path === '/api/v1/events' && call.method === 'GET',
  )
}

/** The `last_event_id` of one events call. */
function lastOf(call: ApiCall): string | null {
  return call.query.get('last_event_id')
}

/**
 * A queue that keeps every unacknowledged event, like the server: a retry with the same `last_event_id` receives the
 * same batch again, and once everything is acknowledged an empty poll answers a heartbeat.
 */
function batch(
  events: ZulipEvent[],
): (call: ApiCall, index: number) => Response | Promise<Response> {
  return (call) => {
    const last = Number(call.query.get('last_event_id') ?? '-1')
    const pending = events.filter((event) => (event.id ?? -1) > last)
    if (pending.length > 0)
      return jsonAnswer({ result: 'success', events: pending })
    return delayed(
      2,
      jsonAnswer({
        result: 'success',
        events: [{ id: 900, type: 'heartbeat' }],
      }),
    )
  }
}

/** A retryable 500 answer. */
function serverError(): Response {
  return new Response(JSON.stringify({ result: 'error', msg: 'down' }), {
    status: 500,
    headers: { 'content-type': 'application/json' },
  })
}

describe('event queue registration', () => {
  it('registers with the documented filters and the configured allPublicStreams', async () => {
    const { bot, calls } = await startQueue()
    const register = calls.find((call) => call.path === '/api/v1/register')!
    const form = Object.fromEntries(
      (register.body as URLSearchParams).entries(),
    )
    expect(JSON.parse(form.event_types!)).toEqual([
      'message',
      'reaction',
      'delete_message',
      'heartbeat',
    ])
    expect(form.apply_markdown).toBe('false')
    expect(form.fetch_event_types).toBe('[]')
    expect(form.client_gravatar).toBe('true')
    expect(form.all_public_streams).toBe('false')
    expect(bot.selfId).toBe('31')
    await bot.disconnect()
  })

  it('stores max_message_length from the register answer', async () => {
    const { bot } = await startQueue({
      register: () =>
        jsonAnswer({
          result: 'success',
          queue_id: 'q1',
          max_message_length: 777,
        }),
    })
    expect(bot.maxMessageChars).toBe(777)
    await bot.disconnect()
  })

  it('declares no bound and warns when the register answer omits max_message_length', async () => {
    let warn: ReturnType<typeof vi.spyOn> | undefined
    const { bot } = await startQueue(
      { register: () => jsonAnswer({ result: 'success', queue_id: 'q1' }) },
      {},
      (mounted) => {
        warn = vi.spyOn(mounted.ctx.logger, 'warn')
      },
    )
    expect(bot.maxMessageChars).toBeUndefined()
    expect(
      warn!.mock.calls.some((call: unknown[]) =>
        String(call[0]).includes('max_message_length'),
      ),
    ).toBe(true)
    await bot.disconnect()
  })

  it('honours allPublicStreams', async () => {
    const { bot, calls } = await startQueue({}, { allPublicStreams: true })
    const register = calls.find((call) => call.path === '/api/v1/register')!
    expect((register.body as URLSearchParams).get('all_public_streams')).toBe(
      'true',
    )
    await bot.disconnect()
  })
})

describe('cursor acknowledgement', () => {
  it('advances last_event_id only after receive resolved', async () => {
    let release!: () => void
    let receiveStarted = false
    const pending = new Promise<void>((resolve) => {
      release = resolve
    })
    const { bot, calls } = await startQueue(
      {
        events: batch([
          { id: 1, type: 'heartbeat' },
          messageEvent(2, streamMessage(42)),
        ]),
      },
      {},
      (mounted) => {
        mounted.receive = async () => {
          receiveStarted = true
          await pending
        }
      },
    )
    await until(() => receiveStarted)
    await tick(20)
    expect(eventsCalls(calls).length).toBe(1)
    release()
    await until(() => eventsCalls(calls).length >= 2)
    expect(lastOf(eventsCalls(calls)[1]!)).toBe('2')
    await bot.disconnect()
  })

  it('advances the cursor on a heartbeat without producing a session', async () => {
    const sessions: unknown[] = []
    const { bot, calls } = await startQueue(
      { events: batch([{ id: 7, type: 'heartbeat' }]) },
      {},
      (mounted) => {
        mounted.receive = async (session: unknown) => {
          sessions.push(session)
        }
      },
    )
    await until(() => eventsCalls(calls).length >= 2)
    expect(lastOf(eventsCalls(calls)[1]!)).toBe('7')
    expect(sessions.length).toBe(0)
    await bot.disconnect()
  })

  it('advances the cursor past an event it drops', async () => {
    const { bot, calls } = await startQueue({
      events: batch([{ id: 9, type: 'update_message' }]),
    })
    await until(() => eventsCalls(calls).length >= 2)
    expect(lastOf(eventsCalls(calls)[1]!)).toBe('9')
    await bot.disconnect()
  })
})

describe('event delivery', () => {
  it('publishes a message event as a message session', async () => {
    const sessions: { type: string; id: string | undefined }[] = []
    const { bot } = await startQueue(
      { events: batch([messageEvent(2, streamMessage(42))]) },
      {},
      (mounted) => {
        mounted.receive = async (session: {
          type: string
          event: { id?: string }
        }) => {
          sessions.push({ type: session.type, id: session.event.id })
        }
      },
    )
    await until(() => sessions.length > 0)
    expect(sessions[0]).toMatchObject({ type: 'message', id: '42' })
    await bot.disconnect()
  })

  it('publishes a reaction event', async () => {
    const sessions: { type: string; id: string | undefined }[] = []
    const { bot } = await startQueue(
      {
        events: batch([
          {
            id: 2,
            type: 'reaction',
            op: 'add',
            message_id: 42,
            user_id: 31,
            emoji_name: 'tada',
          },
        ]),
      },
      {},
      (mounted) => {
        mounted.receive = async (session: {
          type: string
          event: { id?: string }
        }) => {
          sessions.push({ type: session.type, id: session.event.id })
        }
      },
    )
    await until(() => sessions.length > 0)
    expect(sessions[0]).toMatchObject({ type: 'reaction-added', id: '2' })
    await bot.disconnect()
  })

  it('publishes a stream message deletion', async () => {
    const sessions: { type: string; id: string | undefined }[] = []
    const { bot } = await startQueue(
      {
        events: batch([
          {
            id: 2,
            type: 'delete_message',
            message_type: 'stream',
            message_id: 42,
            stream_id: 9,
            topic: 'announce',
          },
        ]),
      },
      {},
      (mounted) => {
        mounted.receive = async (session: {
          type: string
          event: { id?: string }
        }) => {
          sessions.push({ type: session.type, id: session.event.id })
        }
      },
    )
    await until(() => sessions.length > 0)
    expect(sessions[0]).toMatchObject({ type: 'message-deleted', id: '2' })
    await bot.disconnect()
  })
})

describe('failure handling', () => {
  it('stops the rest of a batch when one event fails, then redelivers it', async () => {
    const delivered: string[] = []
    let failures = 0
    const { bot, calls } = await startQueue(
      {
        events: batch([
          messageEvent(2, streamMessage(42)),
          messageEvent(3, streamMessage(43)),
        ]),
      },
      {},
      (mounted) => {
        mounted.receive = async (session: { event: { id?: string } }) => {
          const id = session.event.id!
          if (id === '42' && failures === 0) {
            failures += 1
            delivered.push('failed:42')
            throw new Error('intake refused')
          }
          delivered.push(id)
        }
      },
    )
    await until(() => delivered.includes('43'))
    expect(delivered).toEqual(['failed:42', '42', '43'])
    expect(lastOf(eventsCalls(calls)[1]!)).toBe('-1')
    await bot.disconnect()
  })

  it('skips an event that failed retryTimes deliveries and keeps the queue moving', async () => {
    const delivered: string[] = []
    let error: ReturnType<typeof vi.spyOn> | undefined
    const { bot } = await startQueue(
      {
        events: batch([
          messageEvent(2, streamMessage(42)),
          messageEvent(3, streamMessage(43)),
        ]),
      },
      {},
      (mounted) => {
        error = vi.spyOn(mounted.ctx.logger, 'error')
        mounted.receive = async (session: { event: { id?: string } }) => {
          const id = session.event.id!
          if (id === '42') throw new Error('poison')
          delivered.push(id)
        }
      },
    )
    await until(() => delivered.includes('43'))
    expect(delivered).toEqual(['43'])
    expect(
      error!.mock.calls.some(
        (call: unknown[]) =>
          String(call[0]).includes('skipping event') && String(call[1]) === '2',
      ),
    ).toBe(true)
    await bot.disconnect()
  })

  it('re-registers when the server reports BAD_EVENT_QUEUE_ID', async () => {
    const { bot, calls } = await startQueue({
      events: (_call, index) => {
        if (index === 0) {
          return jsonAnswer(
            {
              result: 'error',
              msg: 'Bad event queue ID',
              code: 'BAD_EVENT_QUEUE_ID',
            },
            { status: 400 },
          )
        }
        return delayed(
          2,
          jsonAnswer({
            result: 'success',
            events: [{ id: index, type: 'heartbeat' }],
          }),
        )
      },
    })
    await until(
      () =>
        calls.filter((call) => call.path === '/api/v1/register').length >= 2,
    )
    expect(
      calls.some(
        (call) => call.path === '/api/v1/events' && call.method === 'DELETE',
      ),
    ).toBe(true)
    await until(() => eventsCalls(calls).length >= 2)
    expect(lastOf(eventsCalls(calls)[1]!)).toBe('-1')
    await bot.disconnect()
  })

  it('honours retry-after of a rate-limit answer', async () => {
    const times: number[] = []
    const { bot } = await startQueue({
      events: (_call, index) => {
        times.push(Date.now())
        if (index === 0) {
          return jsonAnswer(
            {
              result: 'error',
              msg: 'Rate limit exceeded',
              code: 'RATE_LIMIT_HIT',
            },
            { status: 429, headers: { 'retry-after': '0.15' } },
          )
        }
        return delayed(
          2,
          jsonAnswer({
            result: 'success',
            events: [{ id: index, type: 'heartbeat' }],
          }),
        )
      },
    })
    await until(() => times.length >= 2, 3_000)
    expect(times[1]! - times[0]!).toBeGreaterThanOrEqual(100)
    await bot.disconnect()
  })

  it('uses the lazy interval once the fast-retry budget is spent', async () => {
    const times: number[] = []
    const { bot } = await startQueue(
      {
        events: (_call, index) => {
          times.push(Date.now())
          if (index < 3) return serverError()
          return delayed(
            2,
            jsonAnswer({
              result: 'success',
              events: [{ id: index, type: 'heartbeat' }],
            }),
          )
        },
      },
      { retryInterval: 5, retryLazy: 120 },
    )
    await until(() => times.length >= 4, 3_000)
    expect(times[1]! - times[0]!).toBeLessThan(80)
    expect(times[3]! - times[2]!).toBeGreaterThanOrEqual(80)
    await bot.disconnect()
  })

  it('resets the fast-retry budget after a success', async () => {
    const times: number[] = []
    const { bot } = await startQueue(
      {
        events: (_call, index) => {
          times.push(Date.now())
          if (index === 0 || index === 2) return serverError()
          return delayed(
            2,
            jsonAnswer({
              result: 'success',
              events: [{ id: index, type: 'heartbeat' }],
            }),
          )
        },
      },
      { retryInterval: 5, retryLazy: 5_000 },
    )
    await until(() => times.length >= 4, 3_000)
    expect(times[3]! - times[2]!).toBeLessThan(80)
    await bot.disconnect()
  })

  it('stops the loop on a permanent credential refusal', async () => {
    const { bot, calls } = await startQueue({
      events: () =>
        jsonAnswer(
          { result: 'error', msg: 'Invalid API key', code: 'INVALID_API_KEY' },
          { status: 401 },
        ),
    })
    await until(() => bot.status === Status.OFFLINE && bot.error !== undefined)
    expect(bot.error).toBeInstanceOf(Error)
    const before = eventsCalls(calls).length
    await tick(30)
    expect(eventsCalls(calls).length).toBe(before)
  })
})

describe('shutdown', () => {
  it('aborts the loop and deletes its queue', async () => {
    const { bot, calls } = await startQueue()
    await until(() => eventsCalls(calls).length >= 1)
    await bot.disconnect()
    const removal = calls.find(
      (call) => call.path === '/api/v1/events' && call.method === 'DELETE',
    )
    expect(removal?.query.get('queue_id')).toBe('q1')
    const after = eventsCalls(calls).length
    await tick(20)
    expect(eventsCalls(calls).length).toBe(after)
  })
})
