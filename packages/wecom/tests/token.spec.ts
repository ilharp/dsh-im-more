import type { Context } from '@deepseek-ai/cordis'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { AccessTokenCache, WecomApiError } from '../src/adapter.ts'
import type { WecomPayload } from '../src/adapter.ts'
import {
  answering,
  callsTo,
  hookApi,
  jsonAnswer,
  mountWecom,
  USER_ID,
} from './mount.ts'

const contexts: Context[] = []

afterEach(async () => {
  for (const ctx of contexts.splice(0)) await ctx.fiber.dispose()
})

const GET_TOKEN = '/cgi-bin/gettoken'
const SEND = '/cgi-bin/message/send'

/** One message body the request-level tests send. */
const PAYLOAD: WecomPayload = {
  touser: USER_ID,
  agentid: 218,
  msgtype: 'markdown',
  markdown: { content: 'hello' },
}

/** A token answer of one generation. */
function tokenAnswer(value: string) {
  return { errcode: 0, access_token: value, expires_in: 7_200 }
}

describe('the access token cache', () => {
  // The cache reads the production clock; a fake clock makes the expiry margin an exact, instant assertion instead of a
  // wait on the real one.
  beforeEach(() => {
    vi.useFakeTimers({ now: 0 })
  })

  afterEach(() => {
    vi.useRealTimers()
  })

  it('mints once and reuses the token', async () => {
    let mints = 0
    const cache = new AccessTokenCache(async () => {
      mints += 1
      return tokenAnswer(`token-${mints}`)
    })
    expect(await cache.get()).toBe('token-1')
    expect(await cache.get()).toBe('token-1')
    expect(mints).toBe(1)
    expect(cache.cached).toBe('token-1')
  })

  it('re-requests shortly before the announced lifetime ends', async () => {
    let mints = 0
    const cache = new AccessTokenCache(async () => {
      mints += 1
      return tokenAnswer(`token-${mints}`)
    })
    expect(await cache.get()).toBe('token-1')
    // 7,200 seconds minus the 300-second margin is when the next request is due; the check is a strict bound.
    vi.setSystemTime((7_200 - 300) * 1_000 - 1)
    expect(await cache.get()).toBe('token-1')
    vi.setSystemTime((7_200 - 300) * 1_000)
    expect(await cache.get()).toBe('token-2')
    expect(mints).toBe(2)
  })

  it('shares one request between concurrent callers', async () => {
    let mints = 0
    const cache = new AccessTokenCache(async () => {
      mints += 1
      return tokenAnswer('token-1')
    })
    const tokens = await Promise.all([cache.get(), cache.get(), cache.get()])
    expect(tokens).toEqual(['token-1', 'token-1', 'token-1'])
    expect(mints).toBe(1)
  })

  it('asks again after an invalidation', async () => {
    let mints = 0
    const cache = new AccessTokenCache(async () => {
      mints += 1
      return tokenAnswer(`token-${mints}`)
    })
    expect(await cache.get()).toBe('token-1')
    cache.invalidate()
    expect(await cache.get()).toBe('token-2')
    expect(mints).toBe(2)
  })

  it('refuses an answer without a token instead of sending an empty one', async () => {
    const cache = new AccessTokenCache(async () => ({
      errcode: 40001,
      errmsg: 'invalid secret',
    }))
    await expect(cache.get()).rejects.toThrow(/without a token: invalid secret/)
  })

  it('does not cache a token whose lifetime it cannot read', async () => {
    let mints = 0
    const cache = new AccessTokenCache(async () => {
      mints += 1
      return { access_token: `token-${mints}` }
    })
    expect(await cache.get()).toBe('token-1')
    expect(await cache.get()).toBe('token-2')
    expect(mints).toBe(2)
  })
})

describe('a call refused for its token', () => {
  it('re-mints the token and retries once', async () => {
    const { ctx, bot } = await mountWecom()
    contexts.push(ctx)
    let mints = 0
    let sends = 0
    const calls = hookApi(
      ctx,
      answering({
        [GET_TOKEN]: () => jsonAnswer(tokenAnswer(`token-${++mints}`)),
        [SEND]: () => {
          sends += 1
          return sends === 1
            ? jsonAnswer({ errcode: 42001, errmsg: 'access_token expired' })
            : jsonAnswer({ errcode: 0, msgid: 'msg-1' })
        },
      }),
    )
    const answer = await bot.internal.messageSend(PAYLOAD)
    expect(answer.msgid).toBe('msg-1')
    expect(mints).toBe(2)
    expect(sends).toBe(2)
    // The refused call carried the stale token; the retry carries the one minted after the refusal.
    expect(callsTo(calls, SEND)[0]!.query.get('access_token')).toBe('token-1')
    expect(callsTo(calls, SEND)[1]!.query.get('access_token')).toBe('token-2')
  })

  it('gives up after the second refusal and classifies it as a permission failure', async () => {
    const { ctx, bot } = await mountWecom()
    contexts.push(ctx)
    const calls = hookApi(
      ctx,
      answering({
        [GET_TOKEN]: () => jsonAnswer(tokenAnswer('token-1')),
        [SEND]: () =>
          jsonAnswer({ errcode: 42001, errmsg: 'access_token expired' }),
      }),
    )
    const error = await bot.internal
      .messageSend(PAYLOAD)
      .catch((cause: unknown) => cause)
    expect(error).toBeInstanceOf(WecomApiError)
    expect((error as WecomApiError).errcode).toBe(42001)
    expect(callsTo(calls, SEND)).toHaveLength(2)
    expect(bot.classify(error)).toMatchObject({
      kind: 'permission',
      published: 'no',
    })
  })
})
