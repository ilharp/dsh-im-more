import type { Context } from '@deepseek-ai/cordis'
import type {} from '@deepseek-ai/cordis-plugin-im-core'
import { afterEach, describe, expect, it, vi } from 'vitest'
import {
  answering,
  hookApi,
  jsonAnswer,
  mountZulip,
  tick,
  until,
} from './mount.ts'
import type { ApiCall } from './mount.ts'

const contexts: Context[] = []

afterEach(async () => {
  for (const ctx of contexts.splice(0)) await ctx.fiber.dispose()
})

/** Answer identity, registration and the event queue. */
function platformAnswers(
  identity: () => Response = () =>
    jsonAnswer({
      result: 'success',
      user_id: 31,
      full_name: 'Bot',
      is_bot: true,
    }),
) {
  return answering({
    '/api/v1/users/me': identity,
    '/api/v1/register': () =>
      jsonAnswer({
        result: 'success',
        queue_id: 'q1',
        last_event_id: 0,
        max_message_length: 10_000,
      }),
    '/api/v1/events': (call: ApiCall) =>
      call.method === 'DELETE'
        ? jsonAnswer({ result: 'success' })
        : new Promise<Response>((resolve) => {
            setTimeout(() => {
              resolve(
                jsonAnswer({
                  result: 'success',
                  events: [{ id: 1, type: 'heartbeat' }],
                }),
              )
            }, 5)
          }),
  })
}

describe('plugin wiring', () => {
  it('registers itself under the configured identity with the single mode', async () => {
    const { ctx, bot } = await mountZulip()
    contexts.push(ctx)
    expect(bot.id).toBe('zulip:bot@example.test')
    expect(bot.platform).toBe('zulip')
    expect(bot.adapterName).toBe('zulip')
    expect(Object.keys(bot.modes)).toEqual(['markdown'])
    expect(bot.modeOrder).toEqual(['markdown'])
    expect(ctx.bots.some((candidate) => candidate.id === bot.id)).toBe(true)
    expect(ctx.satori.toJSON().logins.map((login) => login.id)).toContain(
      'zulip:bot@example.test',
    )
  })

  it('resolves the platform identity and starts the queue on connect', async () => {
    const { ctx, bot } = await mountZulip()
    contexts.push(ctx)
    const calls = hookApi(ctx, platformAnswers())
    await bot.connect()
    expect(calls[0]!.path).toBe('/api/v1/users/me')
    expect(bot.selfId).toBe('31')
    expect(bot.user).toMatchObject({ id: '31', name: 'Bot', isBot: true })
    expect(bot.status).toBe(1)
    await until(() => calls.some((call) => call.path === '/api/v1/register'))
    await bot.disconnect()
  })

  it('fails to connect with a logged error when the credentials are refused', async () => {
    const { ctx, bot } = await mountZulip()
    contexts.push(ctx)
    const error = vi.spyOn(ctx.logger, 'error')
    hookApi(
      ctx,
      platformAnswers(() =>
        jsonAnswer(
          { result: 'error', msg: 'Invalid API key', code: 'INVALID_API_KEY' },
          { status: 401 },
        ),
      ),
    )
    await expect(bot.connect()).rejects.toBeInstanceOf(Error)
    expect(
      error.mock.calls.some((call: unknown[]) =>
        String(call[0]).includes('connect failed'),
      ),
    ).toBe(true)
    expect(bot.selfId).toBe('')
    expect(bot.isActive).toBe(false)
  })

  it('removes its queue on disconnect', async () => {
    const { ctx, bot } = await mountZulip()
    contexts.push(ctx)
    const calls = hookApi(ctx, platformAnswers())
    await bot.connect()
    await until(() =>
      calls.some(
        (call) => call.path === '/api/v1/events' && call.method === 'GET',
      ),
    )
    await bot.disconnect()
    const removal = calls.find(
      (call) => call.path === '/api/v1/events' && call.method === 'DELETE',
    )
    expect(removal?.query.get('queue_id')).toBe('q1')
    const requests = calls.filter(
      (call) => call.path === '/api/v1/events',
    ).length
    await tick(20)
    expect(calls.filter((call) => call.path === '/api/v1/events').length).toBe(
      requests,
    )
  })

  it('registers and releases the /media internal route with the bot', async () => {
    const { ctx, bot } = await mountZulip()
    contexts.push(ctx)
    bot.selfId = '31'
    expect(bot._internalRouter.routes).toHaveLength(1)
    const response = await ctx.satori.handleInternalRoute(
      new Request(bot.getInternalUrl('/media', { path: 'bad' })),
    )
    expect(response.status).toBe(404)
    await ctx.fiber.dispose()
    expect(bot._internalRouter.routes).toHaveLength(0)
  })
})
