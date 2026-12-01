import type { Context } from '@deepseek-ai/cordis'
import { afterEach, describe, expect, it } from 'vitest'
import { DiscordApiError } from '../src/errors.ts'
import { invoke } from '../src/request.ts'
import { failure, json, mountRest } from './fixtures.ts'

const contexts: Context[] = []

afterEach(async () => {
  for (const ctx of contexts.splice(0)) await ctx.fiber.dispose()
})

async function mounted(answer?: Parameters<typeof mountRest>[0]) {
  const rest = await mountRest(answer)
  contexts.push(rest.ctx)
  return rest
}

describe('REST transport', () => {
  it('sends the bot authorization header and the adapter user agent', async () => {
    const { request, calls } = await mounted()
    await invoke(request, 'GET', '/users/@me')
    const call = calls[0]!
    expect(call.headers.get('authorization')).toBe('Bot bot-token')
    expect(call.headers.get('user-agent')).toContain('DiscordBot')
  })

  it('serializes a JSON POST body', async () => {
    const { request, calls } = await mounted()
    await invoke(request, 'POST', '/channels/200/messages', {
      data: { content: 'hi' },
    })
    const call = calls[0]!
    expect(call.method).toBe('POST')
    expect(call.headers.get('content-type')).toBe('application/json')
    expect(call.body).toEqual({ content: 'hi' })
  })

  it('sends a multipart body with payload_json and files[n]', async () => {
    const { request, calls } = await mounted()
    const form = new FormData()
    form.set('payload_json', JSON.stringify({ content: 'with a file' }))
    form.set(
      'files[0]',
      new Blob([new Uint8Array([1, 2, 3])], { type: 'text/plain' }),
      'note.txt',
    )
    await invoke(request, 'POST', '/channels/200/messages', { data: form })
    const call = calls[0]!
    expect(call.form).toBeDefined()
    expect(call.form!.get('payload_json')).toBe(
      JSON.stringify({ content: 'with a file' }),
    )
    const file = call.form!.get('files[0]')
    expect(file).toBeInstanceOf(Blob)
    expect((file as File).name).toBe('note.txt')
  })

  it('returns undefined for a 204 answer', async () => {
    const { request } = await mounted(() => new Response(null, { status: 204 }))
    await expect(
      invoke(request, 'DELETE', '/channels/200/messages/900'),
    ).resolves.toBeUndefined()
  })

  it('carries the JSON code and retry_after of a failed answer', async () => {
    const { request } = await mounted(() =>
      failure(429, 0, 'rate limited', 64.57),
    )
    const error = await invoke(request, 'POST', '/channels/200/messages').catch(
      (reason: unknown) => reason,
    )
    expect(error).toBeInstanceOf(DiscordApiError)
    expect((error as DiscordApiError).status).toBe(429)
    expect((error as DiscordApiError).retryAfterMs).toBeCloseTo(64_570)
  })

  it('falls back to the Retry-After header when the body names no delay', async () => {
    const { request } = await mounted(
      () =>
        new Response(JSON.stringify({ code: 0, message: 'slow down' }), {
          status: 429,
          headers: { 'content-type': 'application/json', 'retry-after': '2' },
        }),
    )
    const error = await invoke(request, 'POST', '/channels/200/messages').catch(
      (reason: unknown) => reason,
    )
    expect((error as DiscordApiError).retryAfterMs).toBe(2_000)
  })

  it('rethrows the abort reason unchanged', async () => {
    const { ctx, request } = await mounted()
    const controller = new AbortController()
    controller.abort(new Error('caller gave up'))
    const signal = controller.signal
    const error = await invoke(request, 'GET', '/users/@me', { signal }).catch(
      (reason: unknown) => reason,
    )
    expect(error).toBe(signal.reason)
    expect(ctx.http).toBeDefined()
  })

  it('builds the query string from params and drops empty ones', async () => {
    const { request, calls } = await mounted((call) =>
      json([call.query.get('after'), call.query.get('limit')]),
    )
    const result = await invoke<string[]>(
      request,
      'GET',
      '/guilds/300/members',
      {
        params: { after: '10002', limit: 10, query: undefined, nonce: null },
      },
    )
    expect(result).toEqual(['10002', '10'])
    expect(calls[0]!.query.has('query')).toBe(false)
    expect(calls[0]!.query.has('nonce')).toBe(false)
  })

  it('sends the body of a PATCH and the encoded path', async () => {
    const { request, calls } = await mounted()
    await invoke(request, 'PATCH', '/channels/200/messages/900', {
      data: { content: 'edited' },
    })
    expect(calls[0]!.method).toBe('PATCH')
    expect(calls[0]!.path).toBe('/channels/200/messages/900')
    expect(calls[0]!.body).toEqual({ content: 'edited' })
  })
})
