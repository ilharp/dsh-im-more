import { Context } from '@deepseek-ai/cordis'
import Http from '@deepseek-ai/cordis-plugin-http'
import { Satori, Status } from '@deepseek-ai/cordis-plugin-im-core'
import type { WebSocket } from '@deepseek-ai/cordis-plugin-im-core'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { MilkyConfigError, MilkyIdentityError } from '../src/errors.ts'
import { Config, MilkyBot } from '../src/adapter.ts'
import {
  identityAnswer,
  mountPlugin,
  ok,
  Socket,
  waitFor,
  waitForSocket,
} from './fixtures.ts'
import type { ApiAnswer } from './fixtures.ts'

const contexts: Context[] = []

afterEach(async () => {
  for (const ctx of contexts.splice(0)) await ctx.fiber.dispose()
})

function track(ctx: Context): void {
  contexts.push(ctx)
}

describe('plugin lifecycle', () => {
  it('loads as a service, verifies the account and reports online', async () => {
    const mounted = await mountPlugin()
    track(mounted.ctx)
    expect(mounted.bot.id).toBe('milky:10001')
    expect(mounted.bot.selfId).toBe('10001')
    expect(mounted.bot.status).toBe(Status.CONNECT)
    const socket = await waitForSocket(mounted)
    socket.open()
    await waitFor(
      () => mounted.bot.status === Status.ONLINE,
      'the bot to come online',
    )
    expect(mounted.bot.user).toEqual({ id: '10001', name: 'Bot' })
  })

  it('applies its schema to a raw config a profile row supplies', async () => {
    const ctx = new Context()
    track(ctx)
    await ctx.plugin(Http)
    await ctx.plugin(Satori)
    const sockets: Socket[] = []
    ctx.on('http/websocket', (() => {
      const socket = new Socket()
      sockets.push(socket)
      return socket as unknown as WebSocket
    }) as never)
    // A Loader row hands the patch config as written; only the class's static Config fills the defaults.
    await ctx.plugin(MilkyBot, {
      endpoint: 'http://127.0.0.1:3000',
      selfId: '10001',
    } as never)
    const bot = ctx.bots.find((candidate) => candidate instanceof MilkyBot)
    expect(bot?.config.endpoint).toBe('http://127.0.0.1:3000')
    expect(bot?.config.token).toBe('')
    expect(bot?.config.ws).toEqual({
      retryTimes: 6,
      retryIntervalMs: 5_000,
      retryLazyMs: 60_000,
    })
    expect(sockets).toHaveLength(1)
    expect(
      Config({ endpoint: 'http://127.0.0.1:3000', selfId: '10001' } as never).ws
        .retryLazyMs,
    ).toBe(60_000)
  })

  it('returns from connect before the first socket opens', async () => {
    const mounted = await mountPlugin()
    track(mounted.ctx)
    expect(mounted.sockets).toHaveLength(1)
    expect(mounted.sockets[0]!.readyState).toBe(0)
    expect(mounted.bot.status).toBe(Status.CONNECT)
  })

  it('stays offline with the configuration error when the endpoint is not an http URL', async () => {
    const mounted = await mountPlugin({ endpoint: 'ws://127.0.0.1:3000' })
    track(mounted.ctx)
    expect(mounted.bot.status).toBe(Status.OFFLINE)
    expect(mounted.bot.error).toBeInstanceOf(MilkyConfigError)
    expect(mounted.sockets).toHaveLength(0)
  })

  it('keeps the plugin loaded when the transport answers 500 for the identity read', async () => {
    const failing: ApiAnswer = () => new Response('boom', { status: 500 })
    const mounted = await mountPlugin({}, failing)
    track(mounted.ctx)
    const socket = await waitForSocket(mounted)
    socket.open()
    await waitFor(
      () => mounted.bot.status === Status.RECONNECT,
      'a reconnect state',
    )
    expect(mounted.bot.error).toBeUndefined()
  })

  it('goes offline and stops the loop when the endpoint is logged into another account', async () => {
    const mounted = await mountPlugin(
      {},
      identityAnswer({ uin: 99999, nickname: 'Other' }),
    )
    track(mounted.ctx)
    const errors = vi.spyOn(mounted.ctx.logger, 'error')
    const socket = await waitForSocket(mounted)
    socket.open()
    await waitFor(
      () => mounted.bot.status === Status.OFFLINE,
      'the account mismatch to stop the bot',
    )
    expect(mounted.bot.error).toBeInstanceOf(MilkyIdentityError)
    expect(
      errors.mock.calls.some((call) =>
        call.some((arg) => String(arg).includes('logged into account')),
      ),
    ).toBe(true)
    const count = mounted.sockets.length
    await new Promise((resolve) => setTimeout(resolve, 40))
    expect(mounted.sockets.length).toBe(count)
  })

  it('warns about an endpoint that does not implement Milky 1.x', async () => {
    const answer: ApiAnswer = (call) => {
      if (call.api === 'get_login_info')
        return ok({ uin: 10001, nickname: 'Bot' })
      return ok({
        impl_name: 'NapCat',
        impl_version: '9',
        qq_protocol_version: '9',
        qq_protocol_type: 'linux',
        milky_version: '2.0',
      })
    }
    const mounted = await mountPlugin({}, answer)
    track(mounted.ctx)
    const warns = vi.spyOn(mounted.ctx.logger, 'warn')
    const socket = await waitForSocket(mounted)
    socket.open()
    await waitFor(
      () => mounted.bot.status === Status.ONLINE,
      'the bot to come online',
    )
    expect(
      warns.mock.calls.some((call) =>
        call.some((arg) => String(arg).includes('targets 1.x')),
      ),
    ).toBe(true)
  })

  it('registers the two internal media routes', async () => {
    const mounted = await mountPlugin()
    track(mounted.ctx)
    const names = mounted.bot._internalRouter.routes.map((route) =>
      route.keys.map((key) => key.name),
    )
    expect(names).toEqual([['resourceId'], ['scene', 'peer', 'fileId']])
  })
})
