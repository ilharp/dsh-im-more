import { Context } from '@deepseek-ai/cordis'
import Http from '@deepseek-ai/cordis-plugin-http'
import { Satori, Status } from '@deepseek-ai/cordis-plugin-im-core'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { Config, DiscordBot } from '../src/adapter.ts'
import type { DiscordConfig } from '../src/adapter.ts'
import {
  API,
  SELF,
  handshake,
  mountOnline,
  mountPlugin,
  mountRaw,
  waitFor,
  waitForSocket,
} from './fixtures.ts'

const contexts: Context[] = []

afterEach(async () => {
  for (const ctx of contexts.splice(0)) await ctx.fiber.dispose()
})

function track(ctx: Context): void {
  contexts.push(ctx)
}

/** A configuration the schema would have rejected, for the checks `connect()` performs itself. */
function rawConfig(overrides: Partial<DiscordConfig> = {}): DiscordConfig {
  return {
    token: 'bot-token',
    selfId: '10001',
    intents: 46_592,
    apiBaseUrl: API,
    ws: { retryTimes: 0, retryInterval: 1, retryLazy: 1 },
    stream: { intervalMs: 1_000 },
    linkPreview: true,
    ...overrides,
  }
}

describe('plugin lifecycle', () => {
  it('loads as a service, verifies the account and reports online', async () => {
    const mounted = await mountPlugin()
    track(mounted.ctx)
    // The identity read runs before the loop dials, so the user is known while the socket is still connecting.
    expect(mounted.bot.id).toBe('discord:10001')
    expect(mounted.bot.selfId).toBe('10001')
    expect(mounted.bot.user).toEqual({
      id: '10001',
      name: 'DSH Bot',
      isBot: true,
    })
    expect(mounted.bot.status).toBe(Status.CONNECT)
    const socket = await waitForSocket(mounted)
    await handshake(socket)
    await waitFor(
      () => mounted.bot.status === Status.ONLINE,
      'the bot to come online',
    )
  })

  it('applies its schema to a raw config a profile row supplies', async () => {
    const ctx = new Context()
    track(ctx)
    await ctx.plugin(Http)
    await ctx.plugin(Satori)
    ctx.on(
      'http/fetch',
      async () =>
        new Response(JSON.stringify(SELF), {
          status: 200,
          headers: { 'content-type': 'application/json' },
        }),
    )
    ctx.on(
      'http/websocket',
      (() =>
        new (class extends EventTarget {
          url = 'wss://gateway.test'
          readyState = 0
          binaryType = 'blob'
          close() {}
          send() {}
        })()) as never,
    )
    // A Loader row hands the patch config as written; only the class's static Config fills the defaults.
    await ctx.plugin(DiscordBot, {
      token: 'bot-token',
      selfId: '10001',
      apiBaseUrl: API,
    } as DiscordConfig)
    const bot = ctx.bots.find((candidate) => candidate instanceof DiscordBot)
    expect(bot?.config.linkPreview).toBe(true)
    expect(bot?.config.stream.intervalMs).toBe(1_000)
    expect(bot?.config.intents).toBe(46_592)
    expect(bot?.config.ws.retryLazy).toBe(60_000)
  })

  it('returns from connect before the first socket opens', async () => {
    const mounted = await mountPlugin()
    track(mounted.ctx)
    const socket = await waitForSocket(mounted)
    expect(socket.readyState).toBe(0)
    expect(mounted.bot.status).toBe(Status.CONNECT)
  })

  it('refuses an empty token from connect and stays offline', async () => {
    const { ctx, bot } = await mountRaw(rawConfig({ token: '' }))
    // The context `mountRaw` built has to be the one disposed: a stray context keeps its own services alive.
    track(ctx)
    expect(bot.status).toBe(Status.OFFLINE)
    expect((bot.error as Error).message).toContain('token is empty')
  })

  it('refuses a selfId that is not a snowflake from connect', async () => {
    const { ctx, bot } = await mountRaw(rawConfig({ selfId: 'dsh-bot' }))
    track(ctx)
    expect(bot.status).toBe(Status.OFFLINE)
    expect((bot.error as Error).message).toContain('selfId must be')
  })

  it('refuses an API base URL that is not http(s)', async () => {
    const { ctx, bot } = await mountRaw(
      rawConfig({ apiBaseUrl: 'wss://discord.test/api/v10' }),
    )
    track(ctx)
    expect(bot.status).toBe(Status.OFFLINE)
    expect((bot.error as Error).message).toContain('must use http:')
  })

  it('refuses a token of another account before the loop starts', async () => {
    const others = { ...SELF, id: '99999' }
    const mounted = await mountPlugin({
      answer: async (call) =>
        call.path === '/users/@me'
          ? new Response(JSON.stringify(others), {
              headers: { 'content-type': 'application/json' },
            })
          : undefined,
    })
    track(mounted.ctx)
    await waitFor(
      () => mounted.bot.status === Status.OFFLINE,
      'the bot to report offline',
    )
    expect((mounted.bot.error as Error).message).toContain(
      'configured for 10001',
    )
    expect(mounted.sockets).toHaveLength(0)
  })

  it('starts the loop anyway when the identity read fails in transport', async () => {
    let failed = 0
    const mounted = await mountPlugin({
      answer: async (call) => {
        if (call.path !== '/users/@me' || failed++ > 0) return undefined
        return new Response('gateway timeout', { status: 503 })
      },
    })
    track(mounted.ctx)
    const socket = await waitForSocket(mounted)
    await handshake(socket)
    await waitFor(
      () => mounted.bot.status === Status.ONLINE,
      'the bot to come online',
    )
    expect(mounted.bot.user).toEqual({
      id: '10001',
      name: 'DSH Bot',
      isBot: true,
    })
  })

  it('takes the bot offline when Ready names another account', async () => {
    const mounted = await mountPlugin()
    track(mounted.ctx)
    const errors = vi.spyOn(mounted.ctx.logger, 'error')
    const socket = await waitForSocket(mounted)
    await handshake(socket, { ready: false })
    socket.receive({
      op: 0,
      t: 'READY',
      s: 1,
      d: {
        session_id: 'session-1',
        resume_gateway_url: 'wss://resume.test',
        user: { ...SELF, id: '99999' },
      },
    })
    await waitFor(
      () => mounted.bot.status === Status.OFFLINE,
      'the bot to report offline',
    )
    expect(
      errors.mock.calls.some((call) =>
        call.some((arg) => String(arg).includes('configured for 10001')),
      ),
    ).toBe(true)
    // The loop stopped: a live one redials within the 5 ms retry interval, so a short window proves it. A stalled
    // event loop can only delay such a redial, never produce one.
    const sockets = mounted.sockets.length
    await new Promise((resolve) => setTimeout(resolve, 60))
    expect(mounted.sockets.length).toBe(sockets)
  })

  it('closes the socket and stops the heartbeat on disconnect', async () => {
    const mounted = await mountOnline()
    track(mounted.ctx)
    const socket = mounted.sockets[0]!
    expect(mounted.bot.status).toBe(Status.ONLINE)
    await mounted.bot.stop()
    expect(socket.closed).toBe(true)
    expect(socket.closeCode).toBe(1000)
    expect(mounted.bot.status).toBe(Status.OFFLINE)
  })

  it('exposes the full Discord API surface on bot.internal', async () => {
    const mounted = await mountPlugin()
    track(mounted.ctx)
    expect(typeof mounted.bot.internal.getChannelMessage).toBe('function')
    expect(typeof mounted.bot.internal.createInteractionResponse).toBe(
      'function',
    )
    expect(typeof mounted.bot.internal.listGuildMembers).toBe('function')
    expect(mounted.bot.config.apiBaseUrl).toBe(API)
    expect(Config({ token: 'x', selfId: '1' } as DiscordConfig).token).toBe('x')
  })
})
