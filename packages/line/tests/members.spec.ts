import type { Context } from '@deepseek-ai/cordis'
import { afterEach, describe, expect, it } from 'vitest'
import { LineApiError } from '../src/adapter.ts'
import {
  answering,
  GROUP_ID,
  hookApi,
  jsonAnswer,
  mountLine,
  ROOM_ID,
  USER_ID,
} from './mount.ts'

const contexts: Context[] = []

afterEach(async () => {
  for (const ctx of contexts.splice(0)) await ctx.fiber.dispose()
})

const GROUP_PATH = `/v2/bot/group/${GROUP_ID}/members/ids`
const ROOM_PATH = `/v2/bot/room/${ROOM_ID}/members/ids`

/** Mount an adapter whose member endpoints answer one page. */
async function mountMembers(page: unknown = { memberIds: [] }) {
  const mounted = await mountLine()
  contexts.push(mounted.ctx)
  const calls = hookApi(
    mounted.ctx,
    answering({
      [GROUP_PATH]: () => jsonAnswer(page),
      [ROOM_PATH]: () => jsonAnswer(page),
    }),
  )
  return { ...mounted, calls }
}

/** One member error answer. */
function refuse(status: number) {
  return () => jsonAnswer({ message: 'Not authorized' }, { status })
}

describe('chat members', () => {
  it('lists a group through its member ids endpoint', async () => {
    const { bot, calls } = await mountMembers({
      memberIds: ['U1', 'U2'],
    })
    const page = await bot.members({ id: `group:${GROUP_ID}`, type: 'group' })
    expect(calls[0]!.path).toBe(GROUP_PATH)
    expect(calls[0]!.method).toBe('GET')
    expect(page.data).toEqual([{ id: 'U1' }, { id: 'U2' }])
  })

  it('lists a multi-person chat through its member ids endpoint', async () => {
    const { bot, calls } = await mountMembers({ memberIds: ['U3'] })
    const page = await bot.members({ id: `room:${ROOM_ID}`, type: 'group' })
    expect(calls[0]!.path).toBe(ROOM_PATH)
    expect(page.data).toEqual([{ id: 'U3' }])
  })

  it('passes the cursor as the start parameter and returns the next one', async () => {
    const { bot, calls } = await mountMembers({
      memberIds: ['U1'],
      next: 'cursor-2',
    })
    const page = await bot.members(
      { id: `group:${GROUP_ID}`, type: 'group' },
      'cursor-1',
      100,
    )
    expect(calls[0]!.query.get('start')).toBe('cursor-1')
    expect(page.next).toBe('cursor-2')
  })

  it('answers a direct chat without a request', async () => {
    const { bot, calls } = await mountMembers()
    const page = await bot.members({ id: `user:${USER_ID}`, type: 'direct' })
    expect(calls).toHaveLength(0)
    expect(page).toEqual({ data: [{ id: USER_ID }] })
  })

  it('classifies a refused member list as a permission failure', async () => {
    const mounted = await mountLine()
    contexts.push(mounted.ctx)
    hookApi(mounted.ctx, answering({ [GROUP_PATH]: refuse(403) }))
    const error = await mounted.bot
      .members({ id: `group:${GROUP_ID}`, type: 'group' })
      .catch((caught: unknown) => caught)
    expect(error).toBeInstanceOf(LineApiError)
    expect(mounted.bot.classify(error)).toMatchObject({
      kind: 'permission',
      published: 'no',
    })
  })

  it('returns member references with nothing but their ids', async () => {
    const { bot } = await mountMembers({ memberIds: ['U1'] })
    const page = await bot.members({ id: `group:${GROUP_ID}`, type: 'group' })
    expect(page.data).toEqual([{ id: 'U1' }])
  })
})
