import { Context, Service } from '@deepseek-ai/cordis'
import Http from '@deepseek-ai/cordis-plugin-http'
import { Satori } from '@deepseek-ai/cordis-plugin-im-core'
import type { Session } from '@deepseek-ai/cordis-plugin-im-core'
import type { IncomingMessage, ServerResponse } from 'node:http'
import { Readable } from 'node:stream'
import { describe, expect, it, vi } from 'vitest'
import { TelegramApiError } from '../src/errors.ts'
import { Config, TelegramBot } from '../src/adapter.ts'
import type { TelegramConfig } from '../src/adapter.ts'
import { deriveWebhookSecret } from '../src/secret.ts'
import type { SetWebhookPayload, Update } from '../src/types/index.ts'
import { TelegramWebhook } from '../src/webhook.ts'

interface RegisteredRoute {
  kind: string
  path: string
  auth: string
  handler: (
    request: IncomingMessage,
    response: ServerResponse,
  ) => void | Promise<void>
}

class FakeWebServer extends Service {
  readonly routes: RegisteredRoute[] = []
  constructor(ctx: Context) {
    super(ctx, 'webServer')
  }
  register(route: RegisteredRoute): () => void {
    this.routes.push(route)
    return () => {
      const index = this.routes.indexOf(route)
      if (index >= 0) this.routes.splice(index, 1)
    }
  }
}

function fakeResponse() {
  const state = { status: 0, body: '', headersSent: false }
  const response = {
    writeHead(status: number) {
      state.status = status
      state.headersSent = true
      return response
    },
    end(body?: string) {
      state.body = body ?? ''
    },
    get headersSent() {
      return state.headersSent
    },
  } as unknown as ServerResponse
  return { response, state }
}

function fakeRequest(
  body: string,
  secret: string | undefined,
): IncomingMessage {
  const request = Readable.from([
    Buffer.from(body),
  ]) as unknown as IncomingMessage
  request.method = 'POST'
  request.headers =
    secret === undefined ? {} : { 'x-telegram-bot-api-secret-token': secret }
  return request
}

const update: Update = {
  update_id: 1,
  message: {
    message_id: 10,
    date: 1_700_000_000,
    chat: { id: 5, type: 'private', first_name: 'Ann' },
    from: { id: 7, is_bot: false, first_name: 'Ann' },
    text: 'hello',
  },
}

describe('webhook transport', () => {
  it('registers the route, derives the secret and hands the update to receive', async () => {
    const ctx = new Context()
    await ctx.plugin(Http)
    await ctx.plugin(Satori)
    const webServer = new FakeWebServer(ctx)
    const config = Config({
      token: '123456:secret',
      transport: 'webhook',
      webhook: { publicUrl: 'https://example.com' },
    } as TelegramConfig)
    const bot = new TelegramBot(ctx, config)
    const calls: SetWebhookPayload[] = []
    bot.internal.setWebhook = async (payload: SetWebhookPayload) => {
      calls.push(payload)
      return true
    }
    const received: Session[] = []
    bot.receive = async (session: Session) => {
      received.push(session)
    }

    const webhook = new TelegramWebhook(bot)
    await webhook.start()

    expect(webServer.routes).toHaveLength(1)
    expect(webServer.routes[0]?.path).toBe('/telegram/webhook')
    expect(webServer.routes[0]?.auth).toBe('anonymous')
    expect(calls).toHaveLength(1)
    expect(calls[0]?.secret_token).toBe(deriveWebhookSecret('123456:secret'))
    expect(calls[0]?.url).toBe('https://example.com/telegram/webhook')

    const { response, state } = fakeResponse()
    await webServer.routes[0]!.handler(
      fakeRequest(JSON.stringify(update), deriveWebhookSecret('123456:secret')),
      response,
    )
    expect(state.status).toBe(200)
    expect(received).toHaveLength(1)
    expect(received[0]?.message?.id).toBe('10')
    await webhook.stop()
    await ctx.fiber.dispose()
  })

  it('rejects a wrong or missing secret without touching intake', async () => {
    const ctx = new Context()
    await ctx.plugin(Http)
    await ctx.plugin(Satori)
    const webServer = new FakeWebServer(ctx)
    const config = Config({
      token: '123456:secret',
      transport: 'webhook',
      webhook: { publicUrl: 'https://example.com' },
    } as TelegramConfig)
    const bot = new TelegramBot(ctx, config)
    bot.internal.setWebhook = async () => true
    let calls = 0
    bot.receive = async () => {
      calls += 1
    }
    const webhook = new TelegramWebhook(bot)
    await webhook.start()

    const wrong = fakeResponse()
    await webServer.routes[0]!.handler(
      fakeRequest(JSON.stringify(update), 'nope'),
      wrong.response,
    )
    expect(wrong.state.status).toBe(401)
    expect(calls).toBe(0)

    const missing = fakeResponse()
    await webServer.routes[0]!.handler(
      fakeRequest(JSON.stringify(update), undefined),
      missing.response,
    )
    expect(missing.state.status).toBe(401)
    expect(calls).toBe(0)
    await webhook.stop()
    await ctx.fiber.dispose()
  })

  it('logs the missing webServer and keeps the polling hint', async () => {
    const ctx = new Context()
    await ctx.plugin(Http)
    await ctx.plugin(Satori)
    const errors = vi.spyOn(ctx.logger, 'error')
    const bot = new TelegramBot(
      ctx,
      Config({
        token: '123456:secret',
        transport: 'webhook',
        webhook: { publicUrl: 'https://example.com' },
      } as TelegramConfig),
    )
    const webhook = new TelegramWebhook(bot)
    await expect(webhook.start()).rejects.toThrow(/webServer.*polling/)
    expect(errors).toHaveBeenCalledWith(
      expect.stringContaining('profile-provided webServer'),
    )
    await ctx.fiber.dispose()
  })

  it('logs a failed setWebhook and releases the route', async () => {
    const ctx = new Context()
    await ctx.plugin(Http)
    await ctx.plugin(Satori)
    const webServer = new FakeWebServer(ctx)
    const errors = vi.spyOn(ctx.logger, 'error')
    const bot = new TelegramBot(
      ctx,
      Config({
        token: '123456:secret',
        transport: 'webhook',
        webhook: { publicUrl: 'https://example.com' },
      } as TelegramConfig),
    )
    bot.internal.setWebhook = async () => {
      throw new TelegramApiError(
        'telegram setWebhook answered 401: Unauthorized',
        {
          method: 'setWebhook',
          status: 401,
          errorCode: 401,
        },
      )
    }
    const webhook = new TelegramWebhook(bot)
    await expect(webhook.start()).rejects.toThrow(
      'telegram setWebhook answered 401: Unauthorized',
    )
    expect(webServer.routes).toHaveLength(0)
    expect(errors).toHaveBeenCalledWith(
      'telegram: setWebhook failed: %s',
      'telegram setWebhook answered 401: Unauthorized',
    )
    await ctx.fiber.dispose()
  })
})
