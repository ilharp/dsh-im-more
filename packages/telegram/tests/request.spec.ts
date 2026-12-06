import { Context } from '@deepseek-ai/cordis'
import Http from '@deepseek-ai/cordis-plugin-http'
import { afterEach, describe, expect, it } from 'vitest'
import { classifyTelegramError, TelegramApiError } from '../src/errors.ts'
import { createTelegramRequest, invoke } from '../src/request.ts'
import type { TelegramRequest } from '../src/request.ts'

/** One request the fake transport answered. */
interface Call {
  path: string
  method: string
  body: unknown
}

/** What the fake platform answers for one request. */
type Answer = (call: Call) => Response | Promise<Response>

const contexts: Context[] = []
const token = '123456:secret'
const base = 'https://api.telegram.test'

afterEach(async () => {
  for (const ctx of contexts.splice(0)) await ctx.fiber.dispose()
})

/** Mount the HTTP service and route every request through `answer`, so no test touches the network. */
async function mountHttp(answer: Answer): Promise<Context> {
  const ctx = new Context()
  contexts.push(ctx)
  await ctx.plugin(Http)
  ctx.on(
    'http/fetch',
    async (url, init) =>
      await answer({
        path: url.pathname,
        method: init.method ?? 'GET',
        body: init.body,
      }),
  )
  return ctx
}

/** Endpoints for one bot; the fake transport only reads the method from the path. */
function requestFor(ctx: Context): TelegramRequest {
  return createTelegramRequest(ctx, token, base, base)
}

/** The `TelegramApiError` a request rejected with. */
async function rejection(run: Promise<unknown>): Promise<TelegramApiError> {
  try {
    await run
  } catch (error) {
    if (error instanceof TelegramApiError) return error
    throw error
  }
  throw new Error('the request should have failed')
}

/** The raw value a request rejected with. */
async function rawRejection(run: Promise<unknown>): Promise<unknown> {
  try {
    await run
  } catch (error) {
    return error
  }
  throw new Error('the request should have failed')
}

describe('invoke answers', () => {
  it('unwraps a JSON error envelope from a non-2xx answer', async () => {
    const ctx = await mountHttp(() =>
      Response.json(
        {
          ok: false,
          error_code: 429,
          description: 'Too Many Requests: retry after 3',
          parameters: { retry_after: 3 },
        },
        { status: 429 },
      ),
    )
    const error = await rejection(
      invoke(requestFor(ctx), 'sendMessage', { chat_id: 5 }),
    )
    expect(error).toMatchObject({
      method: 'sendMessage',
      status: 429,
      errorCode: 429,
      description: 'Too Many Requests: retry after 3',
      retryAfterMs: 3_000,
    })
    expect(classifyTelegramError(error)).toMatchObject({
      kind: 'rate-limit',
      published: 'no',
      retryAfterMs: 3_000,
    })
  })

  it('unwraps a JSON envelope carried by an HTTP failure', async () => {
    const envelope = Response.json(
      {
        ok: false,
        error_code: 400,
        description: 'Bad Request: chat not found',
      },
      { status: 400 },
    )
    const ctx = await mountHttp(() => {
      throw new Http.Error('Bad Request', 'STATUS_ERROR', envelope)
    })
    const error = await rejection(
      invoke(requestFor(ctx), 'sendMessage', { chat_id: 5 }),
    )
    expect(error).toMatchObject({
      method: 'sendMessage',
      status: 400,
      errorCode: 400,
      description: 'Bad Request: chat not found',
    })
  })

  it('reports a non-2xx JSON answer that is not an envelope', async () => {
    const ctx = await mountHttp(() =>
      Response.json({ message: 'gateway' }, { status: 502 }),
    )
    const error = await rejection(invoke(requestFor(ctx), 'sendMessage'))
    expect(error).toMatchObject({ method: 'sendMessage', status: 502 })
    expect(error.errorCode).toBeUndefined()
    expect(classifyTelegramError(error)).toMatchObject({
      kind: 'retryable',
      published: 'unknown',
    })
  })

  it('reports a non-2xx answer whose body is not JSON', async () => {
    const ctx = await mountHttp(
      () => new Response('Bad Gateway', { status: 502 }),
    )
    const error = await rejection(invoke(requestFor(ctx), 'sendMessage'))
    expect(error).toMatchObject({ method: 'sendMessage', status: 502 })
    expect(error.message).toContain('without a JSON envelope')
  })

  it('reports a 200 answer that is not a JSON envelope', async () => {
    const text = await mountHttp(() => new Response('ok', { status: 200 }))
    const notJson = await rejection(invoke(requestFor(text), 'sendMessage'))
    expect(notJson).toMatchObject({ status: 200 })
    expect(notJson.message).toContain('without a JSON envelope')

    const json = await mountHttp(() =>
      Response.json({ result: { message_id: 1 } }, { status: 200 }),
    )
    const missingOk = await rejection(invoke(requestFor(json), 'sendMessage'))
    expect(missingOk).toMatchObject({ status: 200 })
    expect(missingOk.errorCode).toBeUndefined()
  })
})

describe('invoke failures', () => {
  it('classifies a transport failure without a response as retryable and unknown', async () => {
    const ctx = await mountHttp(() => {
      throw new TypeError('fetch failed')
    })
    const error = await rejection(invoke(requestFor(ctx), 'sendMessage'))
    expect(error).toMatchObject({ method: 'sendMessage' })
    expect(error.status).toBeUndefined()
    expect(error.errorCode).toBeUndefined()
    expect(classifyTelegramError(error)).toMatchObject({
      kind: 'retryable',
      published: 'unknown',
    })
  })

  it('classifies a timeout as retryable and unknown', async () => {
    const ctx = await mountHttp(() => {
      throw new DOMException(
        'The operation was aborted due to timeout',
        'TimeoutError',
      )
    })
    const error = await rejection(invoke(requestFor(ctx), 'sendMessage'))
    expect(error).toMatchObject({ method: 'sendMessage' })
    expect(classifyTelegramError(error)).toMatchObject({
      kind: 'retryable',
      published: 'unknown',
    })
  })

  it('rethrows an already aborted request with its abort error', async () => {
    let requests = 0
    const ctx = await mountHttp(() => {
      requests += 1
      return Response.json({ ok: true, result: true })
    })
    const controller = new AbortController()
    controller.abort()
    const error = await rawRejection(
      invoke(requestFor(ctx), 'sendMessage', {}, controller.signal),
    )
    expect(error).toMatchObject({ name: 'AbortError' })
    expect(error).not.toBeInstanceOf(TelegramApiError)
    expect(classifyTelegramError(error)).toMatchObject({
      kind: 'fatal',
      published: 'unknown',
    })
    expect(requests).toBe(0)
  })

  it('sends a FormData payload as a multipart body', async () => {
    const bodies: unknown[] = []
    const ctx = await mountHttp((call) => {
      bodies.push(call.body)
      return Response.json({ ok: true, result: { message_id: 11 } })
    })
    // The HTTP service adopts a foreign `FormData` into undici's class; undici's own instance passes through as is.
    const form = new Http.undici.FormData()
    form.set('chat_id', '5')
    form.set('caption', 'hello')
    form.set(
      'photo',
      new Blob([new Uint8Array([1, 2, 3])], { type: 'image/png' }),
      'a.png',
    )
    const result = await invoke<{ message_id: number }>(
      requestFor(ctx),
      'sendPhoto',
      form,
    )
    expect(result.message_id).toBe(11)
    expect(bodies).toHaveLength(1)
    expect(bodies[0]).toBe(form)
    expect(form.get('photo')).toBeInstanceOf(Blob)
  })
})
