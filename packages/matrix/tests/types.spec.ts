import type { Context } from '@deepseek-ai/cordis'
import { afterEach, describe, expect, it } from 'vitest'
import { mountMatrix } from './mount.ts'
import { Internal } from '../src/types.ts'

const contexts: Context[] = []

afterEach(async () => {
  for (const ctx of contexts.splice(0)) await ctx.fiber.dispose()
})

/** Every method the migrated upstream client keeps. */
const METHODS = [
  'uploadFile',
  'sendTextMessage',
  'sendMediaMessage',
  'sendReaction',
  'getEvent',
  'redactEvent',
  'getProfile',
  'setDisplayName',
  'setAvatar',
  'createRoom',
  'joinRoom',
  'leaveRoom',
  'invite',
  'sync',
  'getState',
  'setState',
  'getJoinedRooms',
  'register',
  'login',
  'getAssetUrl',
] as const

describe('migrated types', () => {
  it('keeps every Client-Server method of the imported file', () => {
    const names = Object.getOwnPropertyNames(Internal.prototype).filter(
      (name) => name !== 'constructor',
    )
    for (const method of METHODS) expect(names).toContain(method)
    expect(names).toHaveLength(METHODS.length)
  })

  it('keeps the sampled method signatures and argument order', () => {
    expect(Internal.prototype.sendTextMessage.length).toBe(3)
    expect(Internal.prototype.sendMediaMessage.length).toBe(5)
    expect(Internal.prototype.sendReaction.length).toBe(3)
    expect(Internal.prototype.redactEvent.length).toBe(3)
    expect(Internal.prototype.sync.length).toBe(0)
    expect(Internal.prototype.register.length).toBe(2)
    expect(Internal.prototype.login.length).toBe(2)
  })

  it('builds the asset URL with one /_matrix and the authenticated endpoint', async () => {
    const { ctx, bot } = await mountMatrix()
    contexts.push(ctx)
    expect(bot.internal.getAssetUrl('mxc://server.test/media-id')).toBe(
      'https://matrix.test/_matrix/client/v1/media/download/server.test/media-id',
    )
    expect(
      bot.internal.getAssetUrl('mxc://server.test/media-id').match(/_matrix/g),
    ).toHaveLength(1)
  })
})
