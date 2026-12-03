import type { Context } from '@deepseek-ai/cordis'
import { afterEach, describe, expect, it } from 'vitest'
import { MatrixApiError } from '../src/errors.ts'
import { hookApi, jsonAnswer, mountMatrix } from './mount.ts'

const contexts: Context[] = []

afterEach(async () => {
  for (const ctx of contexts.splice(0)) await ctx.fiber.dispose()
})

describe('MatrixClient', () => {
  it('joins the endpoint and the path without duplicating /_matrix', async () => {
    const { ctx, bot } = await mountMatrix({ endpoint: 'https://hs.example/' })
    contexts.push(ctx)
    expect(bot.endpoint).toBe('https://hs.example/_matrix')
    expect(bot.request.url('/client/v3/sync')).toBe(
      'https://hs.example/_matrix/client/v3/sync',
    )
    expect(bot.request.url('client/v3/sync')).toBe(
      'https://hs.example/_matrix/client/v3/sync',
    )
  })

  it('sends the user access token as a Bearer header', async () => {
    const { ctx, bot } = await mountMatrix()
    contexts.push(ctx)
    const calls = hookApi(ctx, () => jsonAnswer({ ok: true }))
    bot.request.setToken('user-token')
    await bot.request.get('/client/v3/joined_rooms')
    expect(calls[0]!.headers.get('authorization')).toBe('Bearer user-token')
  })

  it('encodes query parameters', async () => {
    const { ctx, bot } = await mountMatrix()
    contexts.push(ctx)
    const calls = hookApi(ctx, () => jsonAnswer({ next_batch: 's1' }))
    await bot.request.get('/client/v3/sync', {
      params: { full_state: true, filter: 'a b' },
    })
    expect(calls[0]!.query.get('full_state')).toBe('true')
    expect(calls[0]!.query.get('filter')).toBe('a b')
  })

  it('unwraps a JSON answer', async () => {
    const { ctx, bot } = await mountMatrix()
    contexts.push(ctx)
    hookApi(ctx, () => jsonAnswer({ event_id: '$e1' }))
    await expect(
      bot.request.put('/client/v3/rooms/x/send/m.room.message/1', {}),
    ).resolves.toEqual({ event_id: '$e1' })
  })

  it('refuses a non-JSON success answer', async () => {
    const { ctx, bot } = await mountMatrix()
    contexts.push(ctx)
    hookApi(
      ctx,
      () =>
        new Response('not json', {
          status: 200,
          headers: { 'content-type': 'text/plain' },
        }),
    )
    await expect(bot.request.get('/client/v3/sync')).rejects.toMatchObject({
      name: 'MatrixApiError',
      status: 200,
    })
  })

  it('carries status, errcode and the retry delay of a failure', async () => {
    const { ctx, bot } = await mountMatrix()
    contexts.push(ctx)
    hookApi(ctx, () =>
      jsonAnswer(
        {
          errcode: 'M_LIMIT_EXCEEDED',
          error: 'slow down',
          retry_after_ms: 1_500,
        },
        { status: 429 },
      ),
    )
    const error = await bot.request
      .get('/client/v3/sync')
      .catch((reason: unknown) => reason)
    expect(error).toBeInstanceOf(MatrixApiError)
    expect(error).toMatchObject({
      status: 429,
      errcode: 'M_LIMIT_EXCEEDED',
      error: 'slow down',
      retryAfterMs: 1_500,
    })
  })

  it('rethrows the abort reason of a cancelled call', async () => {
    const { ctx, bot } = await mountMatrix()
    contexts.push(ctx)
    hookApi(ctx, () => jsonAnswer({}))
    const controller = new AbortController()
    const reason = new DOMException('stop', 'AbortError')
    controller.abort(reason)
    await expect(
      bot.request.get('/client/v3/sync', { signal: controller.signal }),
    ).rejects.toBe(reason)
  })

  it('keeps register and login on the absolute ctx.http form', async () => {
    const { ctx, bot } = await mountMatrix()
    contexts.push(ctx)
    const calls = hookApi(ctx, (call) => {
      if (call.path.endsWith('/register')) {
        return jsonAnswer({
          user_id: '@dshbot:matrix.test',
          access_token: 'token-1',
        })
      }
      throw new Error(`unexpected ${call.path}`)
    })
    await bot.internal.register('dshbot', 'as-secret')
    expect(calls[0]!.path).toBe('/_matrix/client/v3/register')
    expect(calls[0]!.headers.get('authorization')).toBe('Bearer as-secret')
    expect(calls[0]!.headers.get('content-type')).toContain('application/json')
  })
})
