import type { Context } from '@deepseek-ai/cordis'
import { PlatformError } from '@deepseek-ai/cordis-plugin-im-core'
import { afterEach, describe, expect, it } from 'vitest'
import {
  GROUP_TARGET,
  hookApi,
  jsonAnswer,
  matrixEvent,
  memberEvent,
  messageEvent,
  mountMatrix,
  ROOM_ID,
  SELF_ID,
} from './mount.ts'

const contexts: Context[] = []

afterEach(async () => {
  for (const ctx of contexts.splice(0)) await ctx.fiber.dispose()
})

/** The room state the member reads see. */
function stateAnswer(): Response {
  return jsonAnswer([
    memberEvent(SELF_ID, 'join', {
      content: { membership: 'join', displayname: 'Bot' },
    }),
    memberEvent('@alice:matrix.test', 'join', {
      content: { membership: 'join', displayname: 'Alice' },
    }),
    memberEvent('@bob:matrix.test', 'leave', {
      content: { membership: 'leave', displayname: 'Bob' },
    }),
  ])
}

describe('members and message reads', () => {
  it('filters the room state to joined memberships', async () => {
    const { ctx, bot } = await mountMatrix()
    contexts.push(ctx)
    hookApi(ctx, () => stateAnswer())
    const page = await bot.members(GROUP_TARGET.chat)
    expect(page.data.map((user) => user.id)).toEqual([
      SELF_ID,
      '@alice:matrix.test',
    ])
  })

  it('reports the id, display name and bot flag of each member', async () => {
    const { ctx, bot } = await mountMatrix()
    contexts.push(ctx)
    hookApi(ctx, () => stateAnswer())
    const page = await bot.members(GROUP_TARGET.chat)
    expect(page.data[0]).toMatchObject({
      id: SELF_ID,
      name: 'Bot',
      isBot: true,
    })
    expect(page.data[1]).toMatchObject({
      id: '@alice:matrix.test',
      name: 'Alice',
      isBot: false,
    })
  })

  it('always reports no next cursor', async () => {
    const { ctx, bot } = await mountMatrix()
    contexts.push(ctx)
    hookApi(ctx, () => stateAnswer())
    const page = await bot.members(GROUP_TARGET.chat)
    expect(page.next).toBeUndefined()
  })

  it('truncates the page to the requested limit', async () => {
    const { ctx, bot } = await mountMatrix()
    contexts.push(ctx)
    hookApi(ctx, () => stateAnswer())
    const page = await bot.members(GROUP_TARGET.chat, undefined, 1)
    expect(page.data).toHaveLength(1)
    expect(page.data[0]!.id).toBe(SELF_ID)
  })

  it('reads one message for the requested chat and caches the sender name', async () => {
    const { ctx, bot } = await mountMatrix()
    contexts.push(ctx)
    bot.rooms.applyMember(ROOM_ID, '@alice:matrix.test', 'join', 'Alice')
    const event = messageEvent(
      { msgtype: 'm.text', body: 'hello' },
      { event_id: '$msg-1' },
    )
    hookApi(ctx, () => jsonAnswer(event))
    const message = await bot.getMessage(
      { id: ROOM_ID, type: 'direct' },
      '$msg-1',
    )
    expect(message.chat).toMatchObject({ id: ROOM_ID, type: 'direct' })
    expect(message.sender).toMatchObject({
      id: '@alice:matrix.test',
      name: 'Alice',
    })
    expect(message.id).toBe('$msg-1')
  })

  it('reports a redacted event as not-found', async () => {
    const { ctx, bot } = await mountMatrix()
    contexts.push(ctx)
    hookApi(ctx, () =>
      jsonAnswer(
        matrixEvent({ type: 'm.room.message', content: {}, event_id: '$gone' }),
      ),
    )
    const error = await bot
      .getMessage(GROUP_TARGET.chat, '$gone')
      .catch((reason: unknown) => reason)
    expect(error).toBeInstanceOf(PlatformError)
    expect(error).toMatchObject({ kind: 'not-found', published: 'no' })
  })
})
