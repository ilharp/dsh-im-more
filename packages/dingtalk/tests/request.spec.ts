import { describe, expect, it } from 'vitest'
import { AccessTokenCache, endpointOf, invoke } from '../src/adapter.ts'
import type { Config as DingtalkConfig } from '../src/adapter.ts'
import {
  answering,
  bodyOf,
  hookApi,
  jsonAnswer,
  mountDingtalk,
  TOKEN_PATH,
} from './mount.ts'

/** A configuration with the default roots. */
const config = {
  apiBaseUrl: 'https://api.dingtalk.com',
  oapiBaseUrl: 'https://oapi.dingtalk.com',
} as DingtalkConfig

describe('endpoint resolution', () => {
  it('puts the version segment in front of a generated route path', () => {
    expect(endpointOf(config, 'api', '/robot/groupMessages/send')).toBe(
      'https://api.dingtalk.com/v1.0/robot/groupMessages/send',
    )
  })

  it('keeps a path that already names the version', () => {
    expect(endpointOf(config, 'api', '/v1.0/gateway/connections/open')).toBe(
      'https://api.dingtalk.com/v1.0/gateway/connections/open',
    )
  })

  it('uses the legacy root for an oapi path', () => {
    expect(endpointOf(config, 'oapi', '/media/upload')).toBe(
      'https://oapi.dingtalk.com/media/upload',
    )
  })

  it('tolerates a trailing slash on either root', () => {
    expect(
      endpointOf(
        { ...config, apiBaseUrl: 'https://api.dingtalk.com/' },
        'api',
        '/a',
      ),
    ).toBe('https://api.dingtalk.com/v1.0/a')
    expect(
      endpointOf(
        { ...config, oapiBaseUrl: 'https://oapi.dingtalk.com/' },
        'oapi',
        '/b',
      ),
    ).toBe('https://oapi.dingtalk.com/b')
  })
})

describe('access token', () => {
  it('sends the token of the application in the documented header', async () => {
    const { ctx, bot } = await mountDingtalk()
    const calls = hookApi(
      ctx,
      answering({
        '/v1.0/robot/groupMessages/send': () =>
          jsonAnswer({ processQueryKey: 'pq-1' }),
      }),
    )
    await invoke(bot, 'api', 'POST', '/robot/groupMessages/send', {
      data: { robotCode: 'dingtest' },
    })
    expect(calls[0]!.path).toBe(TOKEN_PATH)
    expect(calls[1]!.headers.get('x-acs-dingtalk-access-token')).toBe('token-1')
    await ctx.fiber.dispose()
  })

  it('sends the token of the legacy surface as a query parameter', async () => {
    const { ctx, bot } = await mountDingtalk()
    const calls = hookApi(
      ctx,
      answering({
        '/media/upload': () => jsonAnswer({ errcode: 0, media_id: 'm1' }),
      }),
    )
    await invoke(bot, 'oapi', 'POST', '/media/upload', {})
    expect(calls[1]!.query.get('access_token')).toBe('token-1')
    await ctx.fiber.dispose()
  })

  it('does not authenticate the request that mints the token', async () => {
    const { ctx, bot } = await mountDingtalk()
    const calls = hookApi(ctx, answering({}))
    await bot.tokens.get()
    expect(calls[0]!.path).toBe(TOKEN_PATH)
    expect(calls[0]!.headers.get('x-acs-dingtalk-access-token')).toBeNull()
    await ctx.fiber.dispose()
  })

  it('caches the token and requests it once for concurrent callers', async () => {
    let issued = 0
    const cache = new AccessTokenCache(async () => {
      issued += 1
      return { accessToken: `token-${issued}`, expireIn: 7_200 }
    })
    const tokens = await Promise.all([cache.get(), cache.get(), cache.get()])
    expect(issued).toBe(1)
    expect(tokens).toEqual(['token-1', 'token-1', 'token-1'])
    await cache.get()
    expect(issued).toBe(1)
  })

  it('re-requests the token after it is invalidated', async () => {
    let issued = 0
    const cache = new AccessTokenCache(async () => {
      issued += 1
      return { accessToken: `token-${issued}`, expireIn: 7_200 }
    })
    expect(await cache.get()).toBe('token-1')
    cache.invalidate()
    expect(await cache.get()).toBe('token-2')
    expect(issued).toBe(2)
  })

  it('re-requests the token once its lifetime is nearly over', async () => {
    let issued = 0
    let now = 0
    const cache = new AccessTokenCache(
      async () => {
        issued += 1
        return { accessToken: `token-${issued}`, expireIn: 400 }
      },
      () => now,
    )
    expect(await cache.get()).toBe('token-1')
    now = 99_000
    expect(await cache.get()).toBe('token-1')
    now = 100_001
    expect(await cache.get()).toBe('token-2')
  })

  it('refuses an answer without a token', async () => {
    const cache = new AccessTokenCache(async () => ({ expireIn: 7_200 }))
    await expect(cache.get()).rejects.toThrow(/without a token/)
  })
})

describe('refusals', () => {
  it('refreshes the token and retries once after a 401', async () => {
    const { ctx, bot } = await mountDingtalk()
    let attempts = 0
    let tokens = 0
    const calls = hookApi(
      ctx,
      answering({
        [TOKEN_PATH]: () => {
          tokens += 1
          return jsonAnswer({ accessToken: `token-${tokens}`, expireIn: 7_200 })
        },
        '/v1.0/robot/groupMessages/send': () => {
          attempts += 1
          return attempts === 1
            ? jsonAnswer(
                { code: 'InvalidAuthentication', message: 'expired' },
                { status: 401 },
              )
            : jsonAnswer({ processQueryKey: 'pq-1' })
        },
      }),
    )
    const answer = await invoke<{ processQueryKey: string }>(
      bot,
      'api',
      'POST',
      '/robot/groupMessages/send',
      {},
    )
    expect(answer.processQueryKey).toBe('pq-1')
    expect(tokens).toBe(2)
    expect(calls.at(-1)!.headers.get('x-acs-dingtalk-access-token')).toBe(
      'token-2',
    )
    await ctx.fiber.dispose()
  })

  it('does not retry a second 401', async () => {
    const { ctx, bot } = await mountDingtalk()
    let attempts = 0
    hookApi(
      ctx,
      answering({
        '/v1.0/robot/groupMessages/send': () => {
          attempts += 1
          return jsonAnswer(
            { code: 'InvalidAuthentication', message: 'expired' },
            { status: 401 },
          )
        },
      }),
    )
    await expect(
      invoke(bot, 'api', 'POST', '/robot/groupMessages/send', {}),
    ).rejects.toMatchObject({ status: 401, code: 'InvalidAuthentication' })
    expect(attempts).toBe(2)
    await ctx.fiber.dispose()
  })

  it('unwraps an oapi errcode envelope into a failure', async () => {
    const { ctx, bot } = await mountDingtalk()
    hookApi(
      ctx,
      answering({
        '/media/upload': () =>
          jsonAnswer({ errcode: 40004, errmsg: 'bad media' }),
      }),
    )
    await expect(
      invoke(bot, 'oapi', 'POST', '/media/upload', {}),
    ).rejects.toMatchObject({ code: 40004 })
    await ctx.fiber.dispose()
  })

  it('unwraps a v1.0 code envelope into the fields the classifier reads', async () => {
    const { ctx, bot } = await mountDingtalk()
    hookApi(
      ctx,
      answering({
        '/v1.0/robot/groupMessages/send': () =>
          jsonAnswer(
            {
              code: 'invalidParameter.msgParam.invalid',
              message: 'bad',
              requestid: 'r-1',
            },
            { status: 400 },
          ),
      }),
    )
    await expect(
      invoke(bot, 'api', 'POST', '/robot/groupMessages/send', {}),
    ).rejects.toMatchObject({
      status: 400,
      code: 'invalidParameter.msgParam.invalid',
      requestid: 'r-1',
    })
    await ctx.fiber.dispose()
  })

  it('keeps a non-JSON answer as a typed failure with a body prefix', async () => {
    const { ctx, bot } = await mountDingtalk()
    hookApi(
      ctx,
      answering({
        '/v1.0/robot/groupMessages/send': () =>
          new Response('<html>rate limited</html>', {
            status: 200,
            headers: { 'content-type': 'text/html' },
          }),
      }),
    )
    const failure = await invoke(
      bot,
      'api',
      'POST',
      '/robot/groupMessages/send',
      {},
    ).catch((error: unknown) => error)
    expect(failure).toMatchObject({ nonJson: true, status: 200 })
    expect(bot.classify(failure)).toMatchObject({
      kind: 'retryable',
      published: 'unknown',
    })
    await ctx.fiber.dispose()
  })

  it('passes the request body and query through unchanged', async () => {
    const { ctx, bot } = await mountDingtalk()
    const calls = hookApi(
      ctx,
      answering({
        '/v1.0/robot/groupMessages/send': () =>
          jsonAnswer({ processQueryKey: 'pq-1' }),
      }),
    )
    await invoke(bot, 'api', 'POST', '/robot/groupMessages/send', {
      data: { a: 1 },
      params: { b: 'two' },
    })
    expect(bodyOf(calls[1]!)).toEqual({ a: 1 })
    expect(calls[1]!.query.get('b')).toBe('two')
    await ctx.fiber.dispose()
  })
})

describe('cancellation', () => {
  it('rejects with the cancellation itself', async () => {
    const { ctx, bot } = await mountDingtalk()
    const controller = new AbortController()
    const reason = new DOMException('aborted', 'AbortError')
    controller.abort(reason)
    hookApi(ctx, answering({}))
    await expect(
      invoke(bot, 'api', 'POST', '/robot/groupMessages/send', {
        signal: controller.signal,
      }),
    ).rejects.toBe(reason)
    await ctx.fiber.dispose()
  })
})
