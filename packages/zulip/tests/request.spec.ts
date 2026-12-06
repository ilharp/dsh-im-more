import type { Context } from '@deepseek-ai/cordis'
import { afterEach, describe, expect, it } from 'vitest'
import {
  invoke,
  retryAfterOf,
  uploadBytes,
  ZulipApiError,
} from '../src/adapter.ts'
import { answering, hookApi, jsonAnswer, mountZulip } from './mount.ts'

const contexts: Context[] = []

afterEach(async () => {
  for (const ctx of contexts.splice(0)) await ctx.fiber.dispose()
})

describe('request transport', () => {
  it('joins the base URL and the path under /api/v1', async () => {
    const { ctx, bot } = await mountZulip()
    contexts.push(ctx)
    const calls = hookApi(
      ctx,
      answering({
        '/api/v1/users/me': () =>
          jsonAnswer({ result: 'success', user_id: 31 }),
      }),
    )
    expect(await invoke(bot.request, 'GET', 'users/me')).toMatchObject({
      user_id: 31,
    })
    expect(calls[0]!.path).toBe('/api/v1/users/me')
    expect(calls[0]!.method).toBe('GET')
  })

  it('sends the Basic credentials and a recognisable user agent', async () => {
    const { ctx, bot } = await mountZulip()
    contexts.push(ctx)
    const calls = hookApi(
      ctx,
      answering({
        '/api/v1/users/me': () => jsonAnswer({ result: 'success' }),
      }),
    )
    await invoke(bot.request, 'GET', 'users/me')
    const expected = Buffer.from('bot@example.test:test-key').toString('base64')
    expect(calls[0]!.headers.get('authorization')).toBe(`Basic ${expected}`)
    expect(calls[0]!.headers.get('user-agent')).toBe('dsh-im-zulip/0.1.0')
  })

  it('encodes GET parameters as the query string', async () => {
    const { ctx, bot } = await mountZulip()
    contexts.push(ctx)
    const calls = hookApi(
      ctx,
      answering({
        '/api/v1/events': () => jsonAnswer({ result: 'success', events: [] }),
      }),
    )
    await invoke(bot.request, 'GET', 'events', {
      params: { queue_id: 'q1', last_event_id: 7, dont_block: false },
    })
    expect(Object.fromEntries(calls[0]!.query)).toEqual({
      queue_id: 'q1',
      last_event_id: '7',
      dont_block: 'false',
    })
  })

  it('encodes DELETE parameters as the query string', async () => {
    const { ctx, bot } = await mountZulip()
    contexts.push(ctx)
    const calls = hookApi(
      ctx,
      answering({
        '/api/v1/events': () => jsonAnswer({ result: 'success' }),
      }),
    )
    await invoke(bot.request, 'DELETE', 'events', {
      params: { queue_id: 'q1' },
    })
    expect(calls[0]!.method).toBe('DELETE')
    expect(calls[0]!.body).toBeUndefined()
    expect(Object.fromEntries(calls[0]!.query)).toEqual({ queue_id: 'q1' })
  })

  it('encodes POST data as a form body', async () => {
    const { ctx, bot } = await mountZulip()
    contexts.push(ctx)
    const calls = hookApi(
      ctx,
      answering({
        '/api/v1/messages': () => jsonAnswer({ result: 'success', id: 42 }),
      }),
    )
    await invoke(bot.request, 'POST', 'messages', {
      data: { type: 'stream', to: 9, topic: 'announce', content: '**hi**' },
    })
    expect(calls[0]!.headers.get('content-type')).toContain(
      'application/x-www-form-urlencoded',
    )
    expect(
      Object.fromEntries((calls[0]!.body as URLSearchParams).entries()),
    ).toEqual({
      type: 'stream',
      to: '9',
      topic: 'announce',
      content: '**hi**',
    })
  })

  it('encodes arrays and booleans the way the API expects them', async () => {
    const { ctx, bot } = await mountZulip()
    contexts.push(ctx)
    const calls = hookApi(
      ctx,
      answering({
        '/api/v1/messages': () => jsonAnswer({ result: 'success', id: 42 }),
      }),
    )
    await invoke(bot.request, 'POST', 'messages', {
      data: { to: ['4', '7'], all_public_streams: true },
    })
    expect(
      Object.fromEntries((calls[0]!.body as URLSearchParams).entries()),
    ).toEqual({
      to: '["4","7"]',
      all_public_streams: 'true',
    })
  })

  it('returns the parsed JSON envelope', async () => {
    const { ctx, bot } = await mountZulip()
    contexts.push(ctx)
    hookApi(
      ctx,
      answering({
        '/api/v1/users': () =>
          jsonAnswer({ result: 'success', members: [{ user_id: 1 }] }),
      }),
    )
    expect(await invoke(bot.request, 'GET', 'users')).toEqual({
      result: 'success',
      members: [{ user_id: 1 }],
    })
  })

  it('reports a non-JSON answer as a ZulipApiError with its status', async () => {
    const { ctx, bot } = await mountZulip()
    contexts.push(ctx)
    hookApi(
      ctx,
      answering({
        '/api/v1/events': () =>
          new Response('<html>proxy error</html>', {
            status: 200,
            headers: { 'content-type': 'text/html' },
          }),
      }),
    )
    const error = await invoke(bot.request, 'GET', 'events').catch(
      (failure: unknown) => failure,
    )
    expect(error).toBeInstanceOf(ZulipApiError)
    expect((error as ZulipApiError).status).toBe(200)
  })

  it('carries the status and the error envelope of a refusal', async () => {
    const { ctx, bot } = await mountZulip()
    contexts.push(ctx)
    hookApi(
      ctx,
      answering({
        '/api/v1/messages': () =>
          jsonAnswer(
            {
              result: 'error',
              msg: 'Invalid API key',
              code: 'INVALID_API_KEY',
            },
            { status: 401 },
          ),
      }),
    )
    const error = await invoke(bot.request, 'POST', 'messages', {
      data: { content: 'hi' },
    }).catch((failure: unknown) => failure)
    expect(error).toBeInstanceOf(ZulipApiError)
    const failure = error as ZulipApiError
    expect(failure.status).toBe(401)
    expect(failure.code).toBe('INVALID_API_KEY')
    expect(failure.body).toMatchObject({
      result: 'error',
      msg: 'Invalid API key',
    })
  })

  it('refuses a 2xx answer whose envelope says error', async () => {
    const { ctx, bot } = await mountZulip()
    contexts.push(ctx)
    hookApi(
      ctx,
      answering({
        '/api/v1/messages': () =>
          jsonAnswer({ result: 'error', msg: 'no', code: 'BAD_REQUEST' }),
      }),
    )
    await expect(
      invoke(bot.request, 'POST', 'messages'),
    ).rejects.toBeInstanceOf(ZulipApiError)
  })

  it('propagates an abort without wrapping it', async () => {
    const { ctx, bot } = await mountZulip()
    contexts.push(ctx)
    hookApi(ctx, answering({}))
    const controller = new AbortController()
    controller.abort()
    await expect(
      invoke(bot.request, 'GET', 'users/me', {}, controller.signal),
    ).rejects.toBe(controller.signal.reason)
  })

  it('wraps a transport failure and does not retry it', async () => {
    const { ctx, bot } = await mountZulip()
    contexts.push(ctx)
    const calls = hookApi(ctx, () => {
      throw new Error('connect ECONNREFUSED')
    })
    const error = await invoke(bot.request, 'GET', 'users/me').catch(
      (failure: unknown) => failure,
    )
    expect(error).toBeInstanceOf(ZulipApiError)
    expect((error as ZulipApiError).status).toBe(0)
    expect((error as ZulipApiError).message).toContain('ECONNREFUSED')
    expect(calls.length).toBe(1)
  })

  it('reads retry-after from the header first, then from the body', () => {
    const header = new Response('', {
      status: 429,
      headers: { 'retry-after': '1.5' },
    })
    expect(retryAfterOf(header, undefined)).toBe(1_500)
    const body = new Response('', { status: 429 })
    expect(retryAfterOf(body, { 'retry-after': 2 })).toBe(2_000)
    expect(retryAfterOf(body, {})).toBeUndefined()
  })

  it('uploads bytes as the single multipart field file', async () => {
    const { ctx, bot } = await mountZulip()
    contexts.push(ctx)
    const calls = hookApi(
      ctx,
      answering({
        '/api/v1/user_uploads': () =>
          jsonAnswer({ result: 'success', uri: '/user_uploads/1/ab/file.txt' }),
      }),
    )
    const uri = await uploadBytes(
      bot.request,
      new TextEncoder().encode('hello'),
      'note.txt',
      'text/plain',
    )
    expect(uri).toBe('/user_uploads/1/ab/file.txt')
    expect(calls[0]!.method).toBe('POST')
    const form = calls[0]!.body as { get(name: string): unknown }
    const file = form.get('file') as {
      name?: string
      type?: string
      text(): Promise<string>
    }
    expect(file.name).toBe('note.txt')
    expect(file.type).toBe('text/plain')
    expect(await file.text()).toBe('hello')
  })
})
