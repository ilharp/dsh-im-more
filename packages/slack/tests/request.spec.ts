import { Context } from '@deepseek-ai/cordis'
import Http from '@deepseek-ai/cordis-plugin-http'
import { afterEach, describe, expect, it } from 'vitest'
import {
  callApi,
  createSlackApi,
  downloadFile,
  isSlackFileUrl,
  putUploadBytes,
  retryAfterOf,
  SlackApiError,
} from '../src/adapter.ts'
import type { SlackApi } from '../src/adapter.ts'
import { answering, hookApi, jsonAnswer } from './mount.ts'

const contexts: Context[] = []

afterEach(async () => {
  for (const ctx of contexts.splice(0)) await ctx.fiber.dispose()
})

/** A context whose `http` service is answered by the test. */
async function mountHttp() {
  const ctx = new Context()
  contexts.push(ctx)
  await ctx.plugin(Http)
  const api = createSlackApi(ctx, {
    apiBaseUrl: 'https://slack.test/api',
    botToken: 'xoxb-bot',
    token: 'xapp-app',
  })
  return { ctx, api }
}

/** The `SlackApiError` a call rejected with. */
async function rejection(run: Promise<unknown>): Promise<SlackApiError> {
  try {
    await run
  } catch (error) {
    if (error instanceof SlackApiError) return error
    throw error
  }
  throw new Error('the call should have failed')
}

describe('callApi', () => {
  it('sends a GET with the bot token', async () => {
    const { ctx, api } = await mountHttp()
    const calls = hookApi(ctx, () => jsonAnswer({ ok: true, user_id: 'U0BOT' }))
    const answer = await callApi<{ ok?: boolean; user_id?: string }>(
      api,
      'authTest',
    )
    expect(answer.user_id).toBe('U0BOT')
    expect(calls[0]).toMatchObject({
      method: 'GET',
      path: '/api/auth.test',
    })
    expect(calls[0]!.headers.get('authorization')).toBe('Bearer xoxb-bot')
  })

  it('sends a JSON body to a method that accepts JSON', async () => {
    const { ctx, api } = await mountHttp()
    const calls = hookApi(ctx, () => jsonAnswer({ ok: true, ts: '1.000100' }))
    await callApi(api, 'chatPostMessage', { channel: 'C1', text: 'hi' })
    expect(calls[0]!.headers.get('content-type')).toBe('application/json')
    expect(JSON.parse(calls[0]!.body as string)).toEqual({
      channel: 'C1',
      text: 'hi',
    })
  })

  it('sends a form body with the app-level token to apps.connections.open', async () => {
    const { ctx, api } = await mountHttp()
    const calls = hookApi(ctx, () =>
      jsonAnswer({ ok: true, url: 'wss://example.test/link' }),
    )
    await callApi(api, 'appsConnectionsOpen', {}, { app: true })
    expect(calls[0]!.headers.get('authorization')).toBe('Bearer xapp-app')
    expect(calls[0]!.headers.get('content-type')).toBe(
      'application/x-www-form-urlencoded',
    )
    expect(calls[0]!.body).toBeInstanceOf(URLSearchParams)
  })

  it('passes bytes through without credentials', async () => {
    const { ctx, api } = await mountHttp()
    const calls = hookApi(ctx, () => new Response('OK - 3'))
    await putUploadBytes(
      api,
      { uploadUrl: 'https://files.slack.com/upload/v1/abc', fileId: 'F1' },
      new Uint8Array([1, 2, 3]),
    )
    expect(calls[0]!.method).toBe('POST')
    expect(calls[0]!.headers.get('content-type')).toBe(
      'application/octet-stream',
    )
    expect(calls[0]!.headers.get('authorization')).toBeNull()
    expect(calls[0]!.body).toEqual(new Uint8Array([1, 2, 3]))
  })

  it('refuses an upload the platform rejected', async () => {
    const { ctx, api } = await mountHttp()
    hookApi(ctx, () => new Response('nope', { status: 500 }))
    const error = await rejection(
      putUploadBytes(
        api,
        { uploadUrl: 'https://files.slack.com/upload/v1/abc', fileId: 'F1' },
        new Uint8Array([1]),
      ),
    )
    expect(error.status).toBe(500)
  })

  it('throws for an ok: false envelope and keeps the code', async () => {
    const { ctx, api } = await mountHttp()
    hookApi(ctx, () => jsonAnswer({ ok: false, error: 'invalid_auth' }))
    const error = await rejection(
      callApi(api, 'chatPostMessage', { channel: 'C1', text: 'hi' }),
    )
    expect(error.code).toBe('invalid_auth')
    expect(error.message).toContain('chat.postMessage')
  })

  it('reports an answer without an envelope with its status', async () => {
    const { ctx, api } = await mountHttp()
    hookApi(
      ctx,
      () => new Response('<html>bad gateway</html>', { status: 502 }),
    )
    const error = await rejection(callApi(api, 'chatPostMessage', {}))
    expect(error.status).toBe(502)
    expect(error.code).toBeUndefined()
  })

  it('accepts an answer that carries a warning', async () => {
    const { ctx, api } = await mountHttp()
    hookApi(ctx, () =>
      jsonAnswer({ ok: true, ts: '1.000100', warning: 'message_truncated' }),
    )
    const answer = await callApi<{ ok?: boolean; ts?: string }>(
      api,
      'chatPostMessage',
      {
        channel: 'C1',
        text: 'hi',
      },
    )
    expect(answer.ts).toBe('1.000100')
  })

  it('reports a transport failure without a status', async () => {
    const { ctx, api } = await mountHttp()
    hookApi(ctx, () => {
      throw new Error('socket hang up')
    })
    const error = await rejection(callApi(api, 'chatPostMessage', {}))
    expect(error.status).toBe(0)
  })
})

describe('file access', () => {
  it('reads Retry-After in milliseconds', () => {
    expect(
      retryAfterOf(new Response(null, { headers: { 'retry-after': '3' } })),
    ).toBe(3_000)
    expect(retryAfterOf(new Response(null))).toBeUndefined()
    expect(
      retryAfterOf(new Response(null, { headers: { 'retry-after': 'soon' } })),
    ).toBeUndefined()
  })

  it('accepts only Slack file hosts over https', () => {
    expect(isSlackFileUrl(new URL('https://files.slack.com/x.png'))).toBe(true)
    expect(isSlackFileUrl(new URL('https://slack.com/x.png'))).toBe(true)
    expect(
      isSlackFileUrl(new URL('https://files.slack.com.evil.example/x')),
    ).toBe(false)
    expect(isSlackFileUrl(new URL('https://evil-slack.com/x'))).toBe(false)
    expect(isSlackFileUrl(new URL('http://files.slack.com/x'))).toBe(false)
  })

  it('downloads with the bot token', async () => {
    const { ctx, api } = await mountHttp()
    const calls = hookApi(ctx, () => new Response(new Uint8Array([7])))
    const response = await downloadFile(
      api,
      'https://files.slack.com/files-pri/T1-F1/logo.png',
    )
    expect(response.status).toBe(200)
    expect(calls[0]!.headers.get('authorization')).toBe('Bearer xoxb-bot')
  })

  it('refuses to send the token to a foreign host', async () => {
    const { ctx, api } = await mountHttp()
    const calls = hookApi(ctx, answering({}))
    const error = await rejection(
      downloadFile(api, 'https://example.com/x.png'),
    )
    expect(error.message).toContain('refusing')
    expect(calls).toHaveLength(0)
  })
})

describe('api construction', () => {
  it('trims the trailing slash of the API root', async () => {
    const ctx = new Context()
    contexts.push(ctx)
    await ctx.plugin(Http)
    const api: SlackApi = createSlackApi(ctx, {
      apiBaseUrl: 'https://slack.test/api///',
      botToken: 'b',
      token: 'a',
    })
    expect(api.base).toBe('https://slack.test/api')
  })
})
