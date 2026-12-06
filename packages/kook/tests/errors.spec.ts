import { Context } from '@deepseek-ai/cordis'
import Http from '@deepseek-ai/cordis-plugin-http'
import { PlatformError } from '@deepseek-ai/cordis-plugin-im-core'
import { afterEach, describe, expect, it } from 'vitest'
import {
  classifyKookError,
  createKookRequest,
  invoke,
  KookApiError,
} from '../src/adapter.ts'

const contexts: Context[] = []

afterEach(async () => {
  for (const ctx of contexts.splice(0)) await ctx.fiber.dispose()
})

/** A context whose `http` service is answered by the test. */
async function mountHttp(
  answer: (url: URL, init: unknown) => Response | Promise<Response>,
) {
  const ctx = new Context()
  contexts.push(ctx)
  await ctx.plugin(Http)
  ctx.on('http/fetch', async (url, init) => await answer(url, init))
  return {
    ctx,
    request: createKookRequest(ctx, 'https://kook.test/api/v3', 'token'),
  }
}

/** The raw value a call rejected with. */
async function rawRejection(run: Promise<unknown>): Promise<unknown> {
  try {
    await run
  } catch (error) {
    return error
  }
  throw new Error('the call should have failed')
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

describe('HTTP status classification', () => {
  it('classifies a 429 with X-Rate-Limit-Reset as an unpublished rate limit', async () => {
    const { request } = await mountHttp(() =>
      Response.json(
        { code: 429, message: 'too many' },
        {
          status: 429,
          headers: { 'x-rate-limit-reset': '3' },
        },
      ),
    )
    const classified = classifyKookError(
      await rejection(invoke(request, 'POST', '/message/create', {})),
    )
    expect(classified).toMatchObject({
      kind: 'rate-limit',
      published: 'no',
      retryAfterMs: 3_000,
    })
  })

  it('prefers Retry-After over X-Rate-Limit-Reset', async () => {
    const { request } = await mountHttp(() =>
      Response.json(
        { code: 429 },
        {
          status: 429,
          headers: { 'retry-after': '5', 'x-rate-limit-reset': '3' },
        },
      ),
    )
    const classified = classifyKookError(
      await rejection(invoke(request, 'POST', '/message/create', {})),
    )
    expect(classified.retryAfterMs).toBe(5_000)
  })

  it('classifies 401 and 403 as refused permissions', async () => {
    for (const status of [401, 403]) {
      const { request } = await mountHttp(() =>
        Response.json({ code: status }, { status }),
      )
      const classified = classifyKookError(
        await rejection(invoke(request, 'POST', '/message/create', {})),
      )
      expect(classified).toMatchObject({ kind: 'permission', published: 'no' })
    }
  })

  it('classifies 404 as not-found', async () => {
    const { request } = await mountHttp(() =>
      Response.json({ code: 404 }, { status: 404 }),
    )
    const classified = classifyKookError(
      await rejection(invoke(request, 'GET', '/message/view', {})),
    )
    expect(classified).toMatchObject({ kind: 'not-found', published: 'no' })
  })

  it('classifies an argument refusal as invalid', async () => {
    const { request } = await mountHttp(() =>
      Response.json({ code: 400, message: 'bad' }, { status: 400 }),
    )
    const classified = classifyKookError(
      await rejection(invoke(request, 'POST', '/message/create', {})),
    )
    expect(classified).toMatchObject({ kind: 'invalid', published: 'no' })
  })

  it('leaves a 5xx answer unknown, because the platform may have acted', async () => {
    const { request } = await mountHttp(() =>
      Response.json({ message: 'gateway' }, { status: 503 }),
    )
    const classified = classifyKookError(
      await rejection(invoke(request, 'POST', '/message/create', {})),
    )
    expect(classified).toMatchObject({
      kind: 'retryable',
      published: 'unknown',
    })
  })
})

describe('transport classification', () => {
  it('classifies a transport failure as retryable with an unknown outcome', async () => {
    const { request } = await mountHttp(() => {
      throw new TypeError('fetch failed')
    })
    const classified = classifyKookError(
      await rejection(invoke(request, 'POST', '/message/create', {})),
    )
    expect(classified).toMatchObject({
      kind: 'retryable',
      published: 'unknown',
    })
  })

  it('classifies a cancelled request as fatal', async () => {
    const { request } = await mountHttp(() =>
      Response.json({ code: 0, data: {} }),
    )
    const controller = new AbortController()
    controller.abort(
      new DOMException('The operation was aborted', 'AbortError'),
    )
    const classified = classifyKookError(
      await rawRejection(
        invoke(request, 'POST', '/message/create', {}, controller.signal),
      ),
    )
    expect(classified).toMatchObject({ kind: 'fatal', published: 'unknown' })
  })
})

describe('business code classification', () => {
  it('classifies a non-zero code carried by a 4xx answer as an unpublished refusal', async () => {
    const { request } = await mountHttp(() =>
      Response.json({ code: 40000, message: '找不到资源' }, { status: 400 }),
    )
    const error = await rejection(
      invoke(request, 'POST', '/message/create', {}),
    )
    expect(error.code).toBe(40000)
    expect(classifyKookError(error)).toMatchObject({
      kind: 'invalid',
      published: 'no',
    })
  })

  it('classifies a non-zero code carried by a 2xx answer as an unpublished refusal', async () => {
    const { request } = await mountHttp(() =>
      Response.json({ code: 50001, message: 'unexpected' }, { status: 200 }),
    )
    const error = await rejection(
      invoke(request, 'POST', '/message/create', {}),
    )
    expect(classifyKookError(error)).toMatchObject({
      kind: 'invalid',
      published: 'no',
    })
  })
})

describe('gateway code classification', () => {
  it('classifies the four permanent HELLO codes as permissions', () => {
    for (const code of [40100, 40101, 40102, 40103]) {
      const classified = classifyKookError(
        new KookApiError(`hello ${code}`, { code }),
      )
      expect(classified).toMatchObject({
        kind: 'permission',
        published: 'no',
        code,
      })
    }
  })

  it('classifies the three resume codes as fatal', () => {
    for (const code of [40106, 40107, 40108]) {
      const classified = classifyKookError(
        new KookApiError(`reconnect ${code}`, { code }),
      )
      expect(classified).toMatchObject({ kind: 'fatal', published: 'no', code })
    }
  })

  it('does not guess an undocumented gateway code', () => {
    const classified = classifyKookError(
      new KookApiError('hello 40000', { code: 40000 }),
    )
    expect(classified).toMatchObject({ kind: 'invalid', published: 'no' })
  })

  it('passes an already classified error through', () => {
    const original = new PlatformError('invalid', 'nope', { published: 'no' })
    expect(classifyKookError(original)).toBe(original)
    expect(classifyKookError(new Error('boom'))).toMatchObject({
      kind: 'retryable',
      published: 'unknown',
    })
  })
})
