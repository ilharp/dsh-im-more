import { PlatformError } from '@deepseek-ai/cordis-plugin-im-core'
import { describe, expect, it } from 'vitest'
import {
  LineApiError,
  LINE_API_ORIGIN,
  LINE_DATA_ORIGIN,
} from '../src/adapter.ts'
import { downloadContent, invoke } from '../src/request.ts'
import { answering, bodyOf, hookApi, jsonAnswer, mountLine } from './mount.ts'

describe('the LINE REST transport', () => {
  it('authenticates every call with the bearer token', async () => {
    const { ctx, bot } = await mountLine()
    const calls = hookApi(ctx, () => jsonAnswer({ userId: 'U1' }))
    await invoke(bot.request, 'GET', '/v2/bot/info')
    expect(calls[0]!.headers.get('authorization')).toBe('Bearer channel-token')
    await ctx.fiber.dispose()
  })

  it('joins the documented API origin and the endpoint path', async () => {
    const { ctx, bot } = await mountLine()
    const calls = hookApi(ctx, () => jsonAnswer({}))
    await invoke(bot.request, 'GET', '/v2/bot/info')
    expect(LINE_API_ORIGIN).toBe('https://api.line.me')
    expect(calls[0]!.path).toBe('/v2/bot/info')
    await ctx.fiber.dispose()
  })

  it('sends a GET query and a POST JSON body in their own places', async () => {
    const { ctx, bot } = await mountLine()
    const calls = hookApi(
      ctx,
      answering({
        '/v2/bot/group/C1/members/ids': () => jsonAnswer({ memberIds: [] }),
        '/v2/bot/message/push': () => jsonAnswer({ sentMessages: [] }),
      }),
    )
    await invoke(bot.request, 'GET', '/v2/bot/group/C1/members/ids', {
      params: { start: 'cursor-1' },
    })
    await invoke(bot.request, 'POST', '/v2/bot/message/push', {
      data: { to: 'U1', messages: [] },
    })
    expect(calls[0]!.query.get('start')).toBe('cursor-1')
    expect(calls[1]!.headers.get('content-type')).toBe('application/json')
    expect(bodyOf(calls[1]!)).toEqual({ to: 'U1', messages: [] })
    await ctx.fiber.dispose()
  })

  it('unwraps a JSON answer', async () => {
    const { ctx, bot } = await mountLine()
    hookApi(ctx, () => jsonAnswer({ userId: 'U1', displayName: 'Bot' }))
    await expect(invoke(bot.request, 'GET', '/v2/bot/info')).resolves.toEqual({
      userId: 'U1',
      displayName: 'Bot',
    })
    await ctx.fiber.dispose()
  })

  it('reports an answer that carried no JSON', async () => {
    const { ctx, bot } = await mountLine()
    hookApi(
      ctx,
      () => new Response('<html>bad gateway</html>', { status: 502 }),
    )
    await expect(
      invoke(bot.request, 'GET', '/v2/bot/info'),
    ).rejects.toMatchObject({
      name: 'LineApiError',
      status: 502,
      nonJson: true,
    })
    await ctx.fiber.dispose()
  })

  it('reads both documented error envelopes', async () => {
    const { ctx, bot } = await mountLine()
    const calls = hookApi(ctx, (call) => {
      if (call.path.endsWith('/push')) {
        return jsonAnswer(
          {
            message: 'The request body is invalid',
            details: [{ property: 'messages[0].text', message: 'too long' }],
          },
          { status: 400 },
        )
      }
      return jsonAnswer(
        { error: 'invalid_request', error_description: 'not a valid token' },
        { status: 401 },
      )
    })
    await expect(
      invoke(bot.request, 'POST', '/v2/bot/message/push', { data: {} }),
    ).rejects.toMatchObject({
      status: 400,
      platformMessage: 'The request body is invalid',
      details: [{ property: 'messages[0].text', message: 'too long' }],
    })
    await expect(
      invoke(bot.request, 'GET', '/v2/bot/info'),
    ).rejects.toMatchObject({
      status: 401,
      error: 'invalid_request',
      platformMessage: 'not a valid token',
    })
    expect(calls).toHaveLength(2)
    await ctx.fiber.dispose()
  })

  it('rethrows the caller cancellation as itself', async () => {
    const { ctx, bot } = await mountLine()
    let requests = 0
    hookApi(ctx, () => {
      requests += 1
      return jsonAnswer({})
    })
    const controller = new AbortController()
    controller.abort()
    await expect(
      invoke(bot.request, 'GET', '/v2/bot/info', {
        signal: controller.signal,
      }),
    ).rejects.toMatchObject({ name: 'AbortError' })
    expect(requests).toBe(0)
    await ctx.fiber.dispose()
  })

  it('wraps a transport failure with no answer', async () => {
    const { ctx, bot } = await mountLine()
    hookApi(ctx, () => {
      throw new Error('socket hang up')
    })
    const error = await invoke(bot.request, 'GET', '/v2/bot/info').catch(
      (caught: unknown) => caught,
    )
    expect(error).toBeInstanceOf(LineApiError)
    expect((error as LineApiError).status).toBeUndefined()
    await ctx.fiber.dispose()
  })

  it('downloads content from the data origin and returns the raw answer', async () => {
    const { ctx, bot } = await mountLine()
    const calls = hookApi(
      ctx,
      () =>
        new Response(new Uint8Array([1, 2, 3]), {
          status: 200,
          headers: { 'content-type': 'image/png' },
        }),
    )
    const response = await downloadContent(bot.request, 'msg-1')
    expect(LINE_DATA_ORIGIN).toBe('https://api-data.line.me')
    expect(calls[0]!.path).toBe('/v2/bot/message/msg-1/content')
    expect(calls[0]!.headers.get('authorization')).toBe('Bearer channel-token')
    expect(response.status).toBe(200)
    expect(response.headers.get('content-type')).toBe('image/png')
    expect(new Uint8Array(await response.arrayBuffer())).toEqual(
      new Uint8Array([1, 2, 3]),
    )
    await ctx.fiber.dispose()
  })

  it('keeps an already classified platform error', async () => {
    const { ctx, bot } = await mountLine()
    hookApi(ctx, () => {
      throw new Error('unused')
    })
    const classified = new PlatformError('permission', 'nope', {
      published: 'no',
    })
    expect(bot.classify(classified)).toBe(classified)
    await ctx.fiber.dispose()
  })
})
