import type { Context } from '@deepseek-ai/cordis'
import { PlatformError } from '@deepseek-ai/cordis-plugin-im-core'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { MatrixApiError } from '../src/errors.ts'
import {
  answering,
  hookApi,
  jsonAnswer,
  mountMatrix,
  SELF_ID,
  syncAnswer,
} from './mount.ts'

const contexts: Context[] = []

afterEach(async () => {
  for (const ctx of contexts.splice(0)) await ctx.fiber.dispose()
})

const REGISTER = '/_matrix/client/v3/register'
const PROFILE = `/_matrix/client/v3/profile/${SELF_ID}`

/** Answer identity and the empty bootstrap sync. */
function connectAnswers() {
  return answering({
    [REGISTER]: () => jsonAnswer({ user_id: SELF_ID, access_token: 'token-1' }),
    [PROFILE]: () => jsonAnswer({ displayname: 'Bot' }),
    '/_matrix/client/v3/sync': () => jsonAnswer(syncAnswer()),
  })
}

describe('plugin wiring', () => {
  it('registers itself under the virtual user with the single html mode', async () => {
    const { ctx, bot } = await mountMatrix()
    contexts.push(ctx)
    expect(bot.id).toBe(`matrix:${SELF_ID}`)
    expect(bot.platform).toBe('matrix')
    expect(bot.adapterName).toBe('matrix')
    expect(bot.selfId).toBe(SELF_ID)
    expect(Object.keys(bot.modes)).toEqual(['html'])
    expect(bot.modeOrder).toEqual(['html'])
    expect(ctx.bots.some((candidate) => candidate.id === bot.id)).toBe(true)
    expect(ctx.satori.toJSON().logins.map((login) => login.id)).toContain(
      `matrix:${SELF_ID}`,
    )
  })

  it('connects into the online state with the profile identity', async () => {
    const { ctx, bot } = await mountMatrix({}, { webServer: true })
    contexts.push(ctx)
    hookApi(ctx, connectAnswers())
    await bot.connect()
    expect(bot.status).toBe(1)
    expect(bot.user).toMatchObject({ id: SELF_ID, name: 'Bot', isBot: true })
  })

  it('logs a connect failure and stays offline', async () => {
    const { ctx, bot } = await mountMatrix()
    contexts.push(ctx)
    const error = vi.spyOn(ctx.logger, 'error')
    hookApi(ctx, connectAnswers())
    await expect(bot.connect()).rejects.toThrow(/webServer/)
    expect(
      error.mock.calls.some((call: unknown[]) =>
        String(call[0]).includes('connect failed'),
      ),
    ).toBe(true)
    expect(bot.isActive).toBe(false)
  })

  it('registers the /media internal route with the bot and releases it on dispose', async () => {
    const { ctx, bot } = await mountMatrix()
    contexts.push(ctx)
    expect(bot._internalRouter.routes).toHaveLength(1)
    await ctx.fiber.dispose()
    expect(bot._internalRouter.routes).toHaveLength(0)
  })

  it('takes the bot offline when the user token is rejected', async () => {
    const { ctx, bot } = await mountMatrix()
    contexts.push(ctx)
    bot.online()
    hookApi(ctx, () =>
      jsonAnswer(
        { errcode: 'M_UNKNOWN_TOKEN', error: 'gone' },
        { status: 401 },
      ),
    )
    await expect(
      bot.sendPayload(
        { kind: 'text', roomId: '!room:matrix.test', body: 'x', mentions: {} },
        { chat: { id: '!room:matrix.test', type: 'group' } },
        { index: 0, options: {}, previous: [] },
      ),
    ).rejects.toThrow()
    expect(bot.status).toBe(0)
  })

  it('passes a PlatformError through and classifies its own failures', async () => {
    const { ctx, bot } = await mountMatrix()
    contexts.push(ctx)
    const original = new PlatformError('permission', 'no', { published: 'no' })
    expect(bot.classify(original)).toBe(original)
    expect(
      bot.classify(
        new MatrixApiError('x', { status: 404, errcode: 'M_NOT_FOUND' }),
      ),
    ).toMatchObject({
      kind: 'not-found',
      published: 'no',
    })
  })
})
