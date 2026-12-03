import type { Context } from '@deepseek-ai/cordis'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { MatrixAppService } from '../src/as.ts'
import type { FakeWebServer } from './mount.ts'
import {
  answering,
  EMPTY_TRANSACTION,
  fakeRequest,
  fakeResponse,
  hookApi,
  jsonAnswer,
  messageEvent,
  mountMatrix,
  SELF_ID,
  syncAnswer,
  textEvent,
} from './mount.ts'

const contexts: Context[] = []

afterEach(async () => {
  for (const ctx of contexts.splice(0)) await ctx.fiber.dispose()
})

const AUTHORIZATION = { authorization: 'Bearer hs-secret' }
const REGISTER = '/_matrix/client/v3/register'
const PROFILE = `/_matrix/client/v3/profile/${SELF_ID}`
const SYNC = '/_matrix/client/v3/sync'
const ROUTE = '/matrix/_matrix/app/v1/transactions/txn-1'

/** Answer identity and the empty bootstrap sync. */
function connectAnswers() {
  return answering({
    [REGISTER]: () => jsonAnswer({ user_id: SELF_ID, access_token: 'token-1' }),
    [PROFILE]: () => jsonAnswer({ displayname: 'Bot' }),
    [SYNC]: () => jsonAnswer(syncAnswer()),
  })
}

/** Deliver one request through the registered prefix route. */
async function deliver(
  webServer: FakeWebServer,
  options: {
    path?: string
    method?: string
    headers?: Record<string, string>
    body?: string
  } = {},
) {
  const route = webServer.routes[0]
  expect(route).toBeDefined()
  const { response, state } = fakeResponse()
  await route!.handler(
    fakeRequest(
      options.body ?? EMPTY_TRANSACTION,
      options.headers ?? AUTHORIZATION,
      options.method ?? 'PUT',
      options.path ?? ROUTE,
    ),
    response,
  )
  return state
}

describe('Application Service transport', () => {
  it('registers one anonymous prefix route at the configured path', async () => {
    const { ctx, bot } = await mountMatrix({}, { webServer: true })
    contexts.push(ctx)
    const webServer = ctx.get('webServer') as FakeWebServer
    const app = new MatrixAppService(bot)
    await app.start()
    expect(webServer.routes).toHaveLength(1)
    expect(webServer.routes[0]).toMatchObject({
      kind: 'prefix',
      path: '/matrix',
      auth: 'anonymous',
    })
    await app.stop()
  })

  it('answers a transaction only after every event reached intake', async () => {
    const { ctx, bot } = await mountMatrix({}, { webServer: true })
    contexts.push(ctx)
    const webServer = ctx.get('webServer') as FakeWebServer
    await new MatrixAppService(bot).start()
    const sessions: string[] = []
    bot.receive = async (session) => {
      sessions.push(session.type)
    }
    const state = await deliver(webServer, {
      body: JSON.stringify({
        events: [textEvent('one'), textEvent('two', { event_id: '$event-2' })],
      }),
    })
    expect(state.status).toBe(200)
    expect(JSON.parse(state.body)).toEqual({})
    expect(sessions).toEqual(['message', 'message'])
  })

  it('accepts the legacy transaction path', async () => {
    const { ctx, bot } = await mountMatrix({}, { webServer: true })
    contexts.push(ctx)
    const webServer = ctx.get('webServer') as FakeWebServer
    await new MatrixAppService(bot).start()
    let received = 0
    bot.receive = async () => {
      received++
    }
    const state = await deliver(webServer, {
      path: '/matrix/transactions/txn-legacy',
      body: JSON.stringify({ events: [textEvent('hi')] }),
    })
    expect(state.status).toBe(200)
    expect(received).toBe(1)
  })

  it('accepts the legacy query token and refuses contradicting credentials', async () => {
    const { ctx, bot } = await mountMatrix({}, { webServer: true })
    contexts.push(ctx)
    const webServer = ctx.get('webServer') as FakeWebServer
    await new MatrixAppService(bot).start()
    let received = 0
    bot.receive = async () => {
      received++
    }
    const query = await deliver(webServer, {
      path: `${ROUTE}?access_token=hs-secret`,
    })
    expect(query.status).toBe(200)
    expect(received).toBe(0)
    const conflict = await deliver(webServer, {
      path: `${ROUTE}?access_token=other`,
      headers: AUTHORIZATION,
    })
    expect(conflict.status).toBe(403)
    expect(received).toBe(0)
  })

  it('refuses a missing or wrong token without intake', async () => {
    const { ctx, bot } = await mountMatrix({}, { webServer: true })
    contexts.push(ctx)
    const webServer = ctx.get('webServer') as FakeWebServer
    await new MatrixAppService(bot).start()
    let received = 0
    bot.receive = async () => {
      received++
    }
    expect((await deliver(webServer, { headers: {} })).status).toBe(403)
    expect(
      (await deliver(webServer, { headers: { authorization: 'Bearer wrong' } }))
        .status,
    ).toBe(403)
    expect(received).toBe(0)
  })

  it('answers the users query for the virtual user only', async () => {
    const { ctx, bot } = await mountMatrix({}, { webServer: true })
    contexts.push(ctx)
    const webServer = ctx.get('webServer') as FakeWebServer
    await new MatrixAppService(bot).start()
    const self = await deliver(webServer, {
      path: `/matrix/_matrix/app/v1/users/${SELF_ID}`,
      method: 'GET',
    })
    expect(self.status).toBe(200)
    expect(JSON.parse(self.body)).toEqual({})
    const other = await deliver(webServer, {
      path: '/matrix/_matrix/app/v1/users/@other:matrix.test',
      method: 'GET',
    })
    expect(other.status).toBe(404)
    expect(JSON.parse(other.body).errcode).toBe('M_UNRECOGNIZED')
  })

  it('answers the rooms query and the ping', async () => {
    const { ctx, bot } = await mountMatrix({}, { webServer: true })
    contexts.push(ctx)
    const webServer = ctx.get('webServer') as FakeWebServer
    await new MatrixAppService(bot).start()
    expect(
      (
        await deliver(webServer, {
          path: '/matrix/_matrix/app/v1/rooms/%23alias:matrix.test',
          method: 'GET',
        })
      ).status,
    ).toBe(404)
    const ping = await deliver(webServer, {
      path: '/matrix/_matrix/app/v1/ping',
      method: 'POST',
    })
    expect(ping.status).toBe(200)
    expect(JSON.parse(ping.body)).toEqual({})
  })

  it('answers an unknown route with M_UNRECOGNIZED and a wrong method with 405', async () => {
    const { ctx, bot } = await mountMatrix({}, { webServer: true })
    contexts.push(ctx)
    const webServer = ctx.get('webServer') as FakeWebServer
    await new MatrixAppService(bot).start()
    const unknown = await deliver(webServer, {
      path: '/matrix/_matrix/app/v1/unknown',
      method: 'GET',
    })
    expect(unknown.status).toBe(404)
    expect(JSON.parse(unknown.body).errcode).toBe('M_UNRECOGNIZED')
    const wrong = await deliver(webServer, { path: ROUTE, method: 'POST' })
    expect(wrong.status).toBe(405)
    expect(wrong.headers.allow).toBe('PUT')
  })

  it('answers 500 when intake fails, so the homeserver redelivers', async () => {
    const { ctx, bot } = await mountMatrix({}, { webServer: true })
    contexts.push(ctx)
    const webServer = ctx.get('webServer') as FakeWebServer
    await new MatrixAppService(bot).start()
    bot.receive = async () => {
      throw new Error('store down')
    }
    const state = await deliver(webServer, {
      body: JSON.stringify({
        events: [
          textEvent('one'),
          messageEvent({ msgtype: 'm.image', url: 'mxc://srv/x' }),
        ],
      }),
    })
    expect(state.status).toBe(500)
    expect(state.body).toBe('')
  })

  it('processes a redelivered transaction again and leaves deduplication to the host', async () => {
    const { ctx, bot } = await mountMatrix({}, { webServer: true })
    contexts.push(ctx)
    const webServer = ctx.get('webServer') as FakeWebServer
    await new MatrixAppService(bot).start()
    let received = 0
    bot.receive = async () => {
      received++
    }
    const body = JSON.stringify({ events: [textEvent('once')] })
    expect((await deliver(webServer, { body })).status).toBe(200)
    expect((await deliver(webServer, { body })).status).toBe(200)
    expect(received).toBe(2)
  })

  it('fails connect with an actionable log when the profile provides no webServer', async () => {
    const { ctx, bot } = await mountMatrix()
    contexts.push(ctx)
    const error = vi.spyOn(ctx.logger, 'error')
    hookApi(ctx, connectAnswers())
    await expect(bot.connect()).rejects.toThrow(/webServer/)
    expect(
      error.mock.calls.some((call: unknown[]) =>
        String(call[0]).includes('webServer'),
      ),
    ).toBe(true)
  })

  it('releases the route on disconnect', async () => {
    const { ctx, bot } = await mountMatrix({}, { webServer: true })
    contexts.push(ctx)
    hookApi(ctx, connectAnswers())
    await bot.connect()
    const webServer = ctx.get('webServer') as FakeWebServer
    expect(webServer.routes).toHaveLength(1)
    await bot.disconnect()
    expect(webServer.routes).toHaveLength(0)
  })

  it('logs in, enumerates rooms and only then registers the route', async () => {
    const { ctx, bot } = await mountMatrix({}, { webServer: true })
    contexts.push(ctx)
    const webServer = ctx.get('webServer') as FakeWebServer
    const snapshots: { path: string; routes: number }[] = []
    hookApi(ctx, (call) => {
      snapshots.push({ path: call.path, routes: webServer.routes.length })
      if (call.path === REGISTER)
        return jsonAnswer({ user_id: SELF_ID, access_token: 'token-1' })
      if (call.path === PROFILE) return jsonAnswer({ displayname: 'Bot' })
      if (call.path === SYNC) return jsonAnswer(syncAnswer())
      throw new Error(`unexpected ${call.path}`)
    })
    await bot.connect()
    expect(snapshots.map((entry) => entry.path)).toEqual([
      REGISTER,
      PROFILE,
      SYNC,
    ])
    expect(snapshots.every((entry) => entry.routes === 0)).toBe(true)
    expect(webServer.routes).toHaveLength(1)
    expect(bot.status).toBe(1)
  })
})
