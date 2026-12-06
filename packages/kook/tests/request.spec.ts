import { Context } from '@deepseek-ai/cordis'
import Http from '@deepseek-ai/cordis-plugin-http'
import { afterEach, describe, expect, it } from 'vitest'
import { createKookRequest, invoke, KookApiError } from '../src/adapter.ts'

const contexts: Context[] = []
const apiBaseUrl = 'https://kook.test/api/v3'

afterEach(async () => {
  for (const ctx of contexts.splice(0)) await ctx.fiber.dispose()
})

/** One recorded request. */
interface Call {
  method: string
  path: string
  query: URLSearchParams
  body: unknown
  headers: Headers
}

/** A context whose `http` service is answered by the test. */
async function mountHttp(answer: (call: Call) => Response | Promise<Response>) {
  const ctx = new Context()
  contexts.push(ctx)
  await ctx.plugin(Http)
  const calls: Call[] = []
  ctx.on('http/fetch', async (url, init) => {
    const call: Call = {
      method: init.method ?? 'GET',
      path: url.pathname,
      query: url.searchParams,
      body: init.body,
      headers: new Headers(init.headers as Record<string, string> | undefined),
    }
    calls.push(call)
    return await answer(call)
  })
  return {
    ctx,
    calls,
    request: createKookRequest(ctx, apiBaseUrl, 'kook-token'),
  }
}

/** The `KookApiError` a call rejected with. */
async function rejection(run: Promise<unknown>): Promise<KookApiError> {
  try {
    await run
  } catch (error) {
    if (error instanceof KookApiError) return error
    throw error
  }
  throw new Error('the call should have failed')
}

describe('invoke', () => {
  it('sends GET parameters as the query and the bot token as the header', async () => {
    const { request, calls } = await mountHttp(() =>
      Response.json({ code: 0, data: { id: 'm1' } }),
    )
    await invoke(request, 'GET', '/message/view', { msg_id: 'm1' })
    expect(calls[0]).toMatchObject({
      method: 'GET',
      path: '/api/v3/message/view',
    })
    expect(calls[0]!.query.get('msg_id')).toBe('m1')
    expect(calls[0]!.headers.get('authorization')).toBe('Bot kook-token')
  })

  it('sends a POST payload as JSON', async () => {
    const { request, calls } = await mountHttp(() =>
      Response.json({ code: 0, data: {} }),
    )
    await invoke(request, 'POST', '/message/create', {
      target_id: 'c1',
      content: 'hi',
    })
    expect(calls[0]!.headers.get('content-type')).toBe('application/json')
    expect(JSON.parse(calls[0]!.body as string)).toEqual({
      target_id: 'c1',
      content: 'hi',
    })
  })

  it('unwraps the envelope data', async () => {
    const { request } = await mountHttp(() =>
      Response.json({
        code: 0,
        message: '操作成功',
        data: { url: 'https://cdn.test/x.png' },
      }),
    )
    await expect(invoke(request, 'GET', '/gateway/index')).resolves.toEqual({
      url: 'https://cdn.test/x.png',
    })
  })

  it('throws a KookApiError for a non-zero business code', async () => {
    const { request } = await mountHttp(() =>
      Response.json({ code: 50001, message: '找不到资源' }, { status: 400 }),
    )
    const error = await rejection(
      invoke(request, 'POST', '/message/create', {}),
    )
    expect(error).toMatchObject({ status: 400, code: 50001 })
    expect(error.message).toContain('找不到资源')
  })

  it('reports the rate-limit headers of a 429 answer', async () => {
    const { request } = await mountHttp(() =>
      Response.json(
        { code: 429 },
        { status: 429, headers: { 'x-rate-limit-reset': '2' } },
      ),
    )
    const error = await rejection(
      invoke(request, 'POST', '/message/create', {}),
    )
    expect(error.retryAfterMs).toBe(2_000)
    expect(error.status).toBe(429)
  })

  it('reports an answer without a JSON envelope', async () => {
    const { request } = await mountHttp(
      () => new Response('Bad Gateway', { status: 502 }),
    )
    const error = await rejection(
      invoke(request, 'POST', '/message/create', {}),
    )
    expect(error.status).toBe(502)
    expect(error.message).toContain('without a JSON envelope')
  })

  it('passes a multipart body through', async () => {
    const { request, calls } = await mountHttp(() =>
      Response.json({ code: 0, data: { url: 'https://cdn.test/x.png' } }),
    )
    const form = new FormData()
    form.append(
      'file',
      new Blob([new Uint8Array([1, 2, 3])], { type: 'image/png' }),
      'x.png',
    )
    await invoke(request, 'POST', '/asset/create', form)
    const body = calls[0]!.body as FormData
    expect(typeof body.get).toBe('function')
    expect(body.get('file')).toBeInstanceOf(Blob)
  })

  it('rethrows the abort reason of an already cancelled request', async () => {
    const { request, calls } = await mountHttp(() =>
      Response.json({ code: 0, data: {} }),
    )
    const controller = new AbortController()
    const reason = new DOMException('The operation was aborted', 'AbortError')
    controller.abort(reason)
    await expect(
      invoke(request, 'POST', '/message/create', {}, controller.signal),
    ).rejects.toBe(reason)
    expect(calls).toHaveLength(0)
  })
})
