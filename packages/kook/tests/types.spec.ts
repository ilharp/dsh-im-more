import type { Context } from '@deepseek-ai/cordis'
import { afterEach, describe, expect, it } from 'vitest'
import { Internal } from '../src/adapter.ts'
import { answering, envelope, hookApi, mountKook } from './mount.ts'

const contexts: Context[] = []

afterEach(async () => {
  for (const ctx of contexts.splice(0)) await ctx.fiber.dispose()
})

/** The JSON body of one request. */
function posted(call: { body: unknown }): Record<string, unknown> {
  return JSON.parse(call.body as string) as Record<string, unknown>
}

describe('migrated KOOK API surface', () => {
  it('keeps the documented routes and parameter placement', async () => {
    const { ctx, bot } = await mountKook()
    contexts.push(ctx)
    const calls = hookApi(
      ctx,
      answering({
        '/api/v3/gateway/index': () =>
          envelope({ url: 'wss://gateway.test/ws' }),
        '/api/v3/message/view': () => envelope({ id: 'm1' }),
        '/api/v3/message/create': () =>
          envelope({ msg_id: 'm2', msg_timestamp: 1, nonce: '' }),
        '/api/v3/direct-message/create': () =>
          envelope({ msg_id: 'm3', msg_timestamp: 1, nonce: '' }),
        '/api/v3/guild/user-list': () => envelope({ items: [] }),
        '/api/v3/channel/view': () => envelope({ id: 'c1' }),
      }),
    )

    await bot.internal.getGateway({ compress: 0 })
    await bot.internal.getMessageView({ msg_id: 'm1' })
    await bot.internal.createMessage({
      type: 9,
      target_id: 'c1',
      content: 'hi',
    })
    await bot.internal.createDirectMessage({
      chat_code: 'a'.repeat(32),
      type: 9,
      content: 'hi',
    })
    await bot.internal.getGuildUserList({ guild_id: 'g1', page: 2 })
    await bot.internal.getChannelView({ target_id: 'c1' })

    expect(calls.map((call) => `${call.method} ${call.path}`)).toEqual([
      'GET /api/v3/gateway/index',
      'GET /api/v3/message/view',
      'POST /api/v3/message/create',
      'POST /api/v3/direct-message/create',
      'GET /api/v3/guild/user-list',
      'GET /api/v3/channel/view',
    ])
    expect(calls[0]!.query.get('compress')).toBe('0')
    expect(calls[1]!.query.get('msg_id')).toBe('m1')
    expect(posted(calls[2]!)).toEqual({
      type: 9,
      target_id: 'c1',
      content: 'hi',
    })
    expect(posted(calls[3]!)).toEqual({
      chat_code: 'a'.repeat(32),
      type: 9,
      content: 'hi',
    })
    expect(calls[4]!.query.get('page')).toBe('2')
    expect(calls[5]!.query.get('target_id')).toBe('c1')
  })

  it('registers all 73 documented methods on Internal', () => {
    const names = Object.getOwnPropertyNames(Internal.prototype).filter(
      (name) => name !== 'constructor',
    )
    expect(names).toHaveLength(73)
    for (const name of [
      'getGuildList',
      'getMessageView',
      'createMessage',
      'createDirectMessage',
      'getGuildUserList',
      'getChannelView',
      'getGateway',
      'createAsset',
      'getUserMe',
    ]) {
      expect(
        typeof Object.getOwnPropertyDescriptor(Internal.prototype, name)?.value,
      ).toBe('function')
    }
  })
})
