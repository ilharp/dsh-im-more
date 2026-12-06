import type { Context } from '@deepseek-ai/cordis'
import { afterEach, describe, expect, it } from 'vitest'
import { identityAnswer, mountPlugin, ok } from './fixtures.ts'
import type { ApiAnswer, ApiCall } from './fixtures.ts'

const contexts: Context[] = []

afterEach(async () => {
  for (const ctx of contexts.splice(0)) await ctx.fiber.dispose()
})

/** Answer the routes of one test, falling back to the login handshake. */
function withIdentity(
  handler: (call: ApiCall) => Response | undefined,
): ApiAnswer {
  const base = identityAnswer()
  return async (call) => {
    const handled = handler(call)
    if (handled !== undefined) return handled
    return typeof base === 'function' ? await base(call) : base
  }
}

async function mounted(answer: ApiAnswer) {
  const mounted = await mountPlugin({}, answer)
  contexts.push(mounted.ctx)
  return mounted
}

/** Fetch one `satori:` internal URL as the host's media reader would. */
function internalGet(ctx: Context, url: string) {
  return ctx.http.get(url, { responseType: (raw: globalThis.Response) => raw })
}

/** Status code the transport reported for a refused internal route (it wraps the route's message). */
async function refusalOf(pending: Promise<unknown>): Promise<number> {
  const error = await pending.then(
    () => {
      throw new Error('the route was served')
    },
    (error: unknown) => error,
  )
  const cause = error instanceof Error ? error.cause : undefined
  const message =
    cause instanceof Error
      ? cause.message
      : error instanceof Error
        ? error.message
        : ''
  const match = /status code: (\d+)/.exec(message)
  if (match === null) throw new Error(`no status code in "${message}"`)
  return Number(match[1])
}

describe('internal media routes', () => {
  it('serves a message resource by exchanging resource_id for a temporary URL', async () => {
    const { bot, ctx, calls } = await mounted(
      withIdentity((call) => {
        if (
          call.url.hostname === 'cdn.example' &&
          call.url.pathname === '/data'
        ) {
          return new Response('png-bytes', {
            status: 200,
            headers: { 'content-type': 'image/png' },
          })
        }
        if (call.api === 'get_resource_temp_url')
          return ok({ url: 'https://cdn.example/data' })
        return undefined
      }),
    )
    const response = await internalGet(
      ctx,
      bot.getInternalUrl('/resources/res-1'),
    )
    expect(response.status).toBe(200)
    expect(response.headers.get('content-type')).toBe('image/png')
    expect(await response.text()).toBe('png-bytes')
    expect(
      calls.find((call) => call.api === 'get_resource_temp_url')?.body,
    ).toEqual({ resource_id: 'res-1' })
  })

  it('answers 502 when the resource cannot be resolved', async () => {
    const { bot, ctx } = await mounted(
      withIdentity((call) => {
        if (call.api === 'get_resource_temp_url') return ok({ url: '' })
        return undefined
      }),
    )
    expect(
      await refusalOf(
        internalGet(ctx, bot.getInternalUrl('/resources/missing')),
      ),
    ).toBe(502)
  })

  it('serves a group file through the group download URL', async () => {
    const { bot, ctx, calls } = await mounted(
      withIdentity((call) => {
        if (
          call.url.hostname === 'cdn.example' &&
          call.url.pathname === '/file'
        )
          return new Response('file-bytes', { status: 200 })
        if (call.api === 'get_group_file_download_url')
          return ok({ download_url: 'https://cdn.example/file' })
        return undefined
      }),
    )
    const response = await internalGet(
      ctx,
      bot.getInternalUrl('/files/group/123456/file-1'),
    )
    expect(await response.text()).toBe('file-bytes')
    expect(
      calls.find((call) => call.api === 'get_group_file_download_url')?.body,
    ).toEqual({
      group_id: 123456,
      file_id: 'file-1',
    })
  })

  it('serves a private file with its hash and refuses one without it', async () => {
    const { bot, ctx, calls } = await mounted(
      withIdentity((call) => {
        if (
          call.url.hostname === 'cdn.example' &&
          call.url.pathname === '/private'
        )
          return new Response('private-bytes', { status: 200 })
        if (call.api === 'get_private_file_download_url')
          return ok({ download_url: 'https://cdn.example/private' })
        return undefined
      }),
    )
    const withHash = bot.getInternalUrl('/files/private/20002/file-2', {
      hash: 'hash-2',
    })
    const response = await internalGet(ctx, withHash)
    expect(await response.text()).toBe('private-bytes')
    expect(
      calls.find((call) => call.api === 'get_private_file_download_url')?.body,
    ).toEqual({
      user_id: 20002,
      file_id: 'file-2',
      file_hash: 'hash-2',
    })
    const withoutHash = bot.getInternalUrl('/files/private/20002/file-2')
    expect(await refusalOf(internalGet(ctx, withoutHash))).toBe(400)
  })
})
