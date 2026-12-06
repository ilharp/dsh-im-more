import type { Context } from '@deepseek-ai/cordis'
import { afterEach, describe, expect, it } from 'vitest'
import { Internal, Zulip } from '../src/adapter.ts'
import { answering, formOf, hookApi, jsonAnswer, mountZulip } from './mount.ts'

const contexts: Context[] = []

afterEach(async () => {
  for (const ctx of contexts.splice(0)) await ctx.fiber.dispose()
})

/** Answers every read the adapter can make while exercising the generated client. */
function clientAnswers() {
  return answering({
    '/api/v1/users/me': () => jsonAnswer({ result: 'success', user_id: 31 }),
    '/api/v1/messages/42': () =>
      jsonAnswer({ result: 'success', message: { id: 42 }, raw_content: 'hi' }),
    '/api/v1/messages/42/reactions': () => jsonAnswer({ result: 'success' }),
    '/api/v1/user_uploads/1/ab/cd/file.txt': () =>
      jsonAnswer({
        result: 'success',
        url: '/user_uploads/1/ab/cd/file.txt?token=1',
      }),
    '/api/v1/messages': () => jsonAnswer({ result: 'success', id: 43 }),
    '/api/v1/events': () => jsonAnswer({ result: 'success', events: [] }),
  })
}

describe('the migrated API surface', () => {
  it('keeps all 96 generated methods', async () => {
    const { ctx, bot } = await mountZulip()
    contexts.push(ctx)
    const names = Object.getOwnPropertyNames(Internal.prototype).filter(
      (name) => name !== 'constructor',
    )
    expect(names.length).toBe(96)
    for (const name of [
      'registerQueue',
      'getEvents',
      'sendMessage',
      'updateMessage',
      'getFileTemporaryUrl',
      'getOwnUser',
      'getStreamById',
      'getStreamId',
      'addReaction',
      'removeReaction',
    ]) {
      expect(typeof bot.internal[name as keyof Internal]).toBe('function')
    }
  })

  it('keeps the documented parameter order of the operations the adapter uses', async () => {
    const { ctx, bot } = await mountZulip()
    contexts.push(ctx)
    const calls = hookApi(ctx, clientAnswers())
    await bot.internal.addReaction('42', { emoji_name: 'tada' })
    await bot.internal.getFileTemporaryUrl('1', 'ab/cd/file.txt')
    await bot.internal.getEvents({ queue_id: 'q1', last_event_id: 7 })
    expect(calls.map((call) => call.path)).toEqual([
      '/api/v1/messages/42/reactions',
      '/api/v1/user_uploads/1/ab/cd/file.txt',
      '/api/v1/events',
    ])
    expect(formOf(calls[0]!)).toEqual({ emoji_name: 'tada' })
    expect(Object.fromEntries(calls[1]!.query)).toEqual({})
    expect(Object.fromEntries(calls[2]!.query)).toEqual({
      queue_id: 'q1',
      last_event_id: '7',
    })
  })

  it('keeps the GET→params / everything-else→data convention of the route table', async () => {
    const { ctx, bot } = await mountZulip()
    contexts.push(ctx)
    const calls = hookApi(ctx, clientAnswers())
    await bot.internal.getMessage('42', { apply_markdown: false })
    await bot.internal.sendMessage({
      type: 'stream',
      to: '9',
      topic: 'announce',
      content: 'hi',
    })
    expect(calls[0]!.method).toBe('GET')
    expect(calls[0]!.body).toBeUndefined()
    expect(Object.fromEntries(calls[0]!.query)).toEqual({
      apply_markdown: 'false',
    })
    expect(calls[1]!.method).toBe('POST')
    expect(calls[1]!.query.get('queue_id')).toBeNull()
    expect(formOf(calls[1]!)).toMatchObject({
      type: 'stream',
      to: '9',
      content: 'hi',
    })
  })

  it('exports the generated declarations to plugin authors', async () => {
    const { ctx, bot } = await mountZulip()
    contexts.push(ctx)
    expect(bot.internal).toBeInstanceOf(Internal)
    // The `types/` directory is exported as a namespace so a plugin author can reach the whole generated surface.
    expect(typeof Zulip.Internal).toBe('function')
    expect(bot.internal).toBeInstanceOf(Zulip.Internal)
  })
})
