import type { Context } from '@deepseek-ai/cordis'
import { afterEach, describe, expect, it } from 'vitest'
import { classifyMilkyError, MilkyApiError } from '../src/errors.ts'
import type { MilkyConfig } from '../src/adapter.ts'
import { invoke } from '../src/request.ts'
import { identityAnswer, mountPlugin, ok } from './fixtures.ts'
import type { ApiAnswer, ApiCall } from './fixtures.ts'

const contexts: Context[] = []

afterEach(async () => {
  for (const ctx of contexts.splice(0)) await ctx.fiber.dispose()
})

async function mounted(
  answer: ApiAnswer = identityAnswer(),
  overrides: Partial<MilkyConfig> = {},
) {
  const mounted = await mountPlugin(overrides, answer)
  contexts.push(mounted.ctx)
  return mounted
}

describe('API request shape', () => {
  it('posts JSON to <origin>/api/<name> and returns the envelope data', async () => {
    const { bot, calls } = await mounted()
    const login = await bot.internal.getLoginInfo()
    expect(login).toEqual({ uin: 10001, nickname: 'Bot' })
    expect(calls).toHaveLength(1)
    expect(calls[0]?.url.href).toBe('http://127.0.0.1:3000/api/get_login_info')
    expect(calls[0]?.url.pathname).toBe('/api/get_login_info')
    expect(calls[0]?.body).toEqual({})
    expect(calls[0]?.headers.get('content-type')).toBe('application/json')
    expect(calls[0]?.headers.get('authorization')).toBeNull()
  })

  it('sends the bearer token when one is configured', async () => {
    const { bot, calls } = await mounted(identityAnswer(), {
      token: 'secret-token',
    })
    await bot.internal.getLoginInfo()
    expect(calls[0]?.headers.get('authorization')).toBe('Bearer secret-token')
  })

  it('sends the parameters of a call as the JSON body', async () => {
    const base = identityAnswer() as (
      call: ApiCall,
    ) => Response | Promise<Response>
    const answer: ApiAnswer = (call) =>
      call.api === 'send_group_message'
        ? ok({ message_seq: 5, time: 10 })
        : base(call)
    const { bot, calls } = await mounted(answer)
    await bot.internal.sendGroupMessage(123456, [
      { type: 'text', data: { text: 'hi' } },
    ])
    expect(calls[0]?.body).toEqual({
      group_id: 123456,
      message: [{ type: 'text', data: { text: 'hi' } }],
    })
  })
})

describe('API failures', () => {
  it('reports an HTTP 401 as a MilkyApiError with its status', async () => {
    const { bot } = await mounted(
      () => new Response('unauthorized', { status: 401 }),
    )
    const error = await bot.internal.getLoginInfo().catch((error) => error)
    expect(error).toBeInstanceOf(MilkyApiError)
    expect(error).toMatchObject({ api: 'get_login_info', httpStatus: 401 })
    expect(classifyMilkyError(error)).toMatchObject({
      kind: 'permission',
      published: 'no',
    })
  })

  it('reports HTTP 404 and 415 as fatal answers', async () => {
    const { bot } = await mounted(
      (call) =>
        new Response(null, {
          status: call.api === 'get_login_info' ? 404 : 415,
        }),
    )
    const missing = await bot.internal.getLoginInfo().catch((error) => error)
    const unsupported = await bot.internal
      .sendGroupMessage(123456, [])
      .catch((error) => error)
    expect(classifyMilkyError(missing)).toMatchObject({
      kind: 'fatal',
      published: 'no',
    })
    expect(classifyMilkyError(unsupported)).toMatchObject({
      kind: 'fatal',
      published: 'no',
    })
  })

  it('reports a failed envelope with its retcode and message', async () => {
    const { bot } = await mounted(() =>
      Response.json({
        status: 'failed',
        retcode: -403,
        data: {},
        message: 'not logged in',
      }),
    )
    const error = await bot.internal.getLoginInfo().catch((error) => error)
    expect(error).toBeInstanceOf(MilkyApiError)
    expect(error).toMatchObject({ status: 'failed', retcode: -403 })
    expect((error as Error).message).toContain('not logged in')
    expect(classifyMilkyError(error)).toMatchObject({
      kind: 'permission',
      published: 'no',
    })
  })

  it('reports a 200 answer that is not JSON as an incomplete receipt', async () => {
    const { bot } = await mounted(
      () =>
        new Response('<html>nope</html>', {
          status: 200,
          headers: { 'content-type': 'text/html' },
        }),
    )
    const error = await bot.internal.getLoginInfo().catch((error) => error)
    expect(classifyMilkyError(error)).toMatchObject({
      kind: 'invalid',
      published: 'unknown',
    })
  })

  it('reports a transport failure as a retryable unknown outcome', async () => {
    const { bot } = await mounted(() => {
      throw new Error('ECONNREFUSED')
    })
    const error = await bot.internal.getLoginInfo().catch((error) => error)
    expect(error).toBeInstanceOf(MilkyApiError)
    expect((error as MilkyApiError).httpStatus).toBeUndefined()
    expect(classifyMilkyError(error)).toMatchObject({
      kind: 'retryable',
      published: 'unknown',
    })
  })

  it('never writes the token into an error message', async () => {
    const { bot } = await mounted(() => new Response('no', { status: 401 }), {
      token: 'super-secret',
    })
    const error = (await bot.internal
      .getLoginInfo()
      .catch((error) => error)) as Error
    expect(error.message).not.toContain('super-secret')
  })
})

describe('cancellation', () => {
  it('rejects with the reason of an aborted signal', async () => {
    const { bot } = await mounted(async () => {
      throw new DOMException('The operation was aborted', 'AbortError')
    })
    const controller = new AbortController()
    controller.abort(new DOMException('caller aborted', 'AbortError'))
    const error = await invoke(
      bot.request,
      'anything',
      {},
      controller.signal,
    ).catch((error) => error)
    expect((error as Error).name).toBe('AbortError')
    expect(classifyMilkyError(error)).toMatchObject({
      kind: 'fatal',
      published: 'unknown',
    })
  })
})
