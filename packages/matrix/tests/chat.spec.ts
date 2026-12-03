import type { Context } from '@deepseek-ai/cordis'
import { afterEach, describe, expect, it } from 'vitest'
import {
  matrixEvent,
  memberEvent,
  mountMatrix,
  ROOM_ID,
  SELF_ID,
  syncAnswer,
  textEvent,
} from './mount.ts'

const contexts: Context[] = []

afterEach(async () => {
  for (const ctx of contexts.splice(0)) await ctx.fiber.dispose()
})

/** Decode one text event after applying a sync answer to the room cache. */
async function decodeWith(sync: ReturnType<typeof syncAnswer>) {
  const { ctx, bot } = await mountMatrix()
  contexts.push(ctx)
  bot.rooms.applySync(sync, SELF_ID)
  const session = await bot.decode(textEvent('hello'))
  expect(session).toBeDefined()
  return { ctx, bot, chat: session!.message!.chat }
}

describe('chat judgement', () => {
  it('reports the room id unchanged and uses the cached room name', async () => {
    const { chat } = await decodeWith(
      syncAnswer({
        rooms: {
          join: {
            [ROOM_ID]: {
              state: {
                events: [
                  matrixEvent({
                    type: 'm.room.name',
                    state_key: '',
                    content: { name: 'General' },
                  }),
                ],
              },
            },
          },
        },
      }),
    )
    expect(chat.id).toBe(ROOM_ID)
    expect(chat.name).toBe('General')
  })

  it('reports a room named by the bot account data as direct', async () => {
    const { chat } = await decodeWith(
      syncAnswer({
        account_data: {
          events: [
            matrixEvent({
              type: 'm.direct',
              content: { '@alice:matrix.test': [ROOM_ID] },
            }),
          ],
        },
        rooms: {
          join: {
            [ROOM_ID]: {
              state: {
                events: [
                  memberEvent(SELF_ID, 'join'),
                  memberEvent('@alice:matrix.test', 'join'),
                  memberEvent('@bob:matrix.test', 'join'),
                ],
              },
            },
          },
        },
      }),
    )
    expect(chat.type).toBe('direct')
  })

  it('reports a room whose summary counts two joined members as direct', async () => {
    const { chat } = await decodeWith(
      syncAnswer({
        rooms: {
          join: {
            [ROOM_ID]: {
              state: { events: [memberEvent(SELF_ID, 'join')] },
              summary: { 'm.joined_member_count': 2 },
            },
          },
        },
      }),
    )
    expect(chat.type).toBe('direct')
  })

  it('reports the observed self-and-one-other set as direct and anything else as a group', async () => {
    const direct = await decodeWith(
      syncAnswer({
        rooms: {
          join: {
            [ROOM_ID]: {
              state: {
                events: [
                  memberEvent(SELF_ID, 'join'),
                  memberEvent('@alice:matrix.test', 'join'),
                ],
              },
            },
          },
        },
      }),
    )
    expect(direct.chat.type).toBe('direct')

    const group = await decodeWith(
      syncAnswer({
        rooms: {
          join: {
            [ROOM_ID]: {
              state: {
                events: [
                  memberEvent(SELF_ID, 'join'),
                  memberEvent('@alice:matrix.test', 'join'),
                  memberEvent('@bob:matrix.test', 'join'),
                ],
              },
            },
          },
        },
      }),
    )
    expect(group.chat.type).toBe('group')
  })
})
