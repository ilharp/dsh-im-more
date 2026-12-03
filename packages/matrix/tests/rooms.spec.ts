import type { Context } from '@deepseek-ai/cordis'
import { afterEach, describe, expect, it, vi } from 'vitest'
import {
  answering,
  captureSessions,
  hookApi,
  jsonAnswer,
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

const SYNC = '/_matrix/client/v3/sync'
const JOIN = `/_matrix/client/v3/join/${ROOM_ID}`

/** One joined room answer with the given state events and summary. */
function joinedRoom(
  stateEvents: ReturnType<typeof matrixEvent>[],
  count?: number,
) {
  return {
    join: {
      [ROOM_ID]: {
        state: { events: stateEvents },
        ...(count === undefined
          ? {}
          : { summary: { 'm.joined_member_count': count } }),
      },
    },
  }
}

describe('room enumeration', () => {
  it('asks for full_state once and never keeps a next_batch cursor', async () => {
    const { ctx, bot } = await mountMatrix()
    contexts.push(ctx)
    const calls = hookApi(ctx, () => jsonAnswer(syncAnswer()))
    await bot.refreshRooms()
    expect(calls).toHaveLength(1)
    expect(calls[0]!.query.get('full_state')).toBe('true')
    expect(calls[0]!.query.get('since')).toBeNull()
  })

  it('never delivers the bootstrap timeline', async () => {
    const { ctx, bot } = await mountMatrix()
    contexts.push(ctx)
    hookApi(ctx, () =>
      jsonAnswer(
        syncAnswer({
          rooms: {
            join: {
              [ROOM_ID]: {
                state: { events: [] },
                timeline: { events: [textEvent('historical message')] },
              },
            },
          },
        }),
      ),
    )
    const sessions = captureSessions(bot)
    await bot.refreshRooms()
    expect(sessions).toEqual([])
  })

  it('caches the room name, joined members and summary count', async () => {
    const { ctx, bot } = await mountMatrix()
    contexts.push(ctx)
    hookApi(ctx, () =>
      jsonAnswer(
        syncAnswer({
          rooms: joinedRoom([
            matrixEvent({
              type: 'm.room.name',
              state_key: '',
              content: { name: 'Project room' },
            }),
            memberEvent(SELF_ID, 'join', {
              content: { membership: 'join', displayname: 'Bot' },
            }),
            memberEvent('@alice:matrix.test', 'join', {
              content: { membership: 'join', displayname: 'Alice' },
            }),
          ]),
        }),
      ),
    )
    await bot.refreshRooms()
    expect(bot.rooms.nameOf(ROOM_ID)).toBe('Project room')
    expect(bot.rooms.displayNameOf(ROOM_ID, '@alice:matrix.test')).toBe('Alice')
    expect(bot.rooms.isDirect(ROOM_ID, SELF_ID)).toBe(true)
  })

  it('takes the direct marker from the account data', async () => {
    const { ctx, bot } = await mountMatrix()
    contexts.push(ctx)
    hookApi(ctx, () =>
      jsonAnswer(
        syncAnswer({
          account_data: {
            events: [
              matrixEvent({
                type: 'm.direct',
                content: { '@alice:matrix.test': [ROOM_ID] },
              }),
            ],
          },
          rooms: joinedRoom([
            memberEvent(SELF_ID, 'join'),
            memberEvent('@alice:matrix.test', 'join'),
            memberEvent('@bob:matrix.test', 'join'),
          ]),
        }),
      ),
    )
    await bot.refreshRooms()
    expect(bot.rooms.isDirect(ROOM_ID, SELF_ID)).toBe(true)
  })

  it('records the encryption marker', async () => {
    const { ctx, bot } = await mountMatrix()
    contexts.push(ctx)
    hookApi(ctx, () =>
      jsonAnswer(
        syncAnswer({
          rooms: joinedRoom([
            matrixEvent({
              type: 'm.room.encryption',
              state_key: '',
              content: { algorithm: 'm.megolm.v1.aes-sha2' },
            }),
          ]),
        }),
      ),
    )
    await bot.refreshRooms()
    expect(bot.rooms.isEncrypted(ROOM_ID)).toBe(true)
  })

  it('joins an invited room and refreshes the state once', async () => {
    const { ctx, bot } = await mountMatrix()
    contexts.push(ctx)
    let syncs = 0
    const calls = hookApi(ctx, (call) => {
      if (call.path === SYNC) {
        const body =
          syncs++ === 0
            ? syncAnswer({
                rooms: {
                  invite: {
                    [ROOM_ID]: {
                      invite_state: {
                        events: [
                          memberEvent(SELF_ID, 'invite', {
                            content: {
                              membership: 'invite',
                              displayname: 'Project room',
                            },
                          }),
                        ],
                      },
                    },
                  },
                },
              })
            : syncAnswer({ rooms: joinedRoom([]) })
        return jsonAnswer(body)
      }
      if (call.path === JOIN) return jsonAnswer({ room_id: ROOM_ID })
      throw new Error(`unexpected ${call.path}`)
    })
    await bot.refreshRooms()
    expect(calls.filter((call) => call.path === SYNC)).toHaveLength(2)
    expect(calls.some((call) => call.path === JOIN)).toBe(true)
  })

  it('does not join an invitation when autoJoin is off', async () => {
    const { ctx, bot } = await mountMatrix({ autoJoin: false })
    contexts.push(ctx)
    const calls = hookApi(ctx, () =>
      jsonAnswer(
        syncAnswer({
          rooms: {
            invite: {
              [ROOM_ID]: {
                invite_state: { events: [memberEvent(SELF_ID, 'invite')] },
              },
            },
          },
        }),
      ),
    )
    await bot.refreshRooms()
    expect(calls.some((call) => call.path === JOIN)).toBe(false)
  })

  it('refreshes the cache when the bot joins a room by a pushed member event', async () => {
    const { ctx, bot } = await mountMatrix()
    contexts.push(ctx)
    const calls = hookApi(ctx, () => jsonAnswer(syncAnswer()))
    await bot.decode(memberEvent(SELF_ID, 'join'))
    expect(calls.filter((call) => call.path === SYNC)).toHaveLength(1)
  })

  it('fails connect and logs when the bootstrap enumeration is refused', async () => {
    const { ctx, bot } = await mountMatrix({}, { webServer: true })
    contexts.push(ctx)
    const error = vi.spyOn(ctx.logger, 'error')
    hookApi(
      ctx,
      answering({
        '/_matrix/client/v3/register': () =>
          jsonAnswer({ user_id: SELF_ID, access_token: 'token-1' }),
        [`/_matrix/client/v3/profile/${SELF_ID}`]: () =>
          jsonAnswer({ displayname: 'Bot' }),
        [SYNC]: () =>
          jsonAnswer({ errcode: 'M_UNKNOWN', error: 'boom' }, { status: 500 }),
      }),
    )
    await expect(bot.connect()).rejects.toThrow()
    expect(
      error.mock.calls.some((call: unknown[]) =>
        String(call[0]).includes('connect failed'),
      ),
    ).toBe(true)
    expect(bot.isActive).toBe(false)
  })
})
