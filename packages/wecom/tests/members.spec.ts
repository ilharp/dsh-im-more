import type { Context } from '@deepseek-ai/cordis'
import { afterEach, describe, expect, it } from 'vitest'
import { WecomApiError } from '../src/adapter.ts'
import {
  answering,
  callsTo,
  hookApi,
  jsonAnswer,
  mountWecom,
  TARGET,
  USER_ID,
} from './mount.ts'
import type { ApiCall } from './mount.ts'

const contexts: Context[] = []

afterEach(async () => {
  for (const ctx of contexts.splice(0)) await ctx.fiber.dispose()
})

const GET_TOKEN = '/cgi-bin/gettoken'
const USER_GET = '/cgi-bin/user/get'

/** One mounted adapter whose member read answers with `user`. */
async function mount(
  user: (call: ApiCall) => Response | Promise<Response> = () =>
    jsonAnswer({
      errcode: 0,
      errmsg: 'ok',
      userid: USER_ID,
      name: '张三',
    }),
) {
  const mounted = await mountWecom()
  contexts.push(mounted.ctx)
  const calls = hookApi(
    mounted.ctx,
    answering({
      [GET_TOKEN]: () =>
        jsonAnswer({ errcode: 0, access_token: 'token-1', expires_in: 7_200 }),
      [USER_GET]: user,
    }),
  )
  return { ...mounted, calls }
}

describe('the members of a direct chat', () => {
  it('reads the peer once and answers a single page', async () => {
    const { bot, calls } = await mount()
    const page = await bot.members(TARGET.chat)
    expect(page).toEqual({
      data: [{ id: USER_ID, name: '张三', isBot: false }],
    })
    expect(page.next).toBeUndefined()
    expect(callsTo(calls, USER_GET)[0]!.query.get('userid')).toBe(USER_ID)
    expect(callsTo(calls, USER_GET)[0]!.query.get('access_token')).toBe(
      'token-1',
    )
  })

  it('keeps the chat id when the platform never names the member back', async () => {
    const { bot } = await mount(() => jsonAnswer({ errcode: 0, name: '张三' }))
    const page = await bot.members(TARGET.chat)
    expect(page.data).toEqual([{ id: USER_ID, name: '张三', isBot: false }])
  })

  it('reports a member the application may not see as not-found with nothing published', async () => {
    const { bot } = await mount(() =>
      jsonAnswer({ errcode: 40003, errmsg: 'invalid userid' }),
    )
    const error = await bot
      .members(TARGET.chat)
      .catch((cause: unknown) => cause)
    expect(error).toBeInstanceOf(WecomApiError)
    // The platform read is classified by the adapter hook the host calls, so `im_members` reports a permission failure.
    expect(bot.classify(error)).toMatchObject({
      kind: 'not-found',
      published: 'no',
      code: 40003,
    })
  })
})
