import type { Context } from '@deepseek-ai/cordis'
import { afterEach, describe, expect, it } from 'vitest'
import { failure, json, message, mountOnline } from './fixtures.ts'
import type { Mounted } from './fixtures.ts'

const contexts: Context[] = []

afterEach(async () => {
  for (const ctx of contexts.splice(0)) await ctx.fiber.dispose()
})

function track(mounted: Mounted): Mounted {
  contexts.push(mounted.ctx)
  return mounted
}

describe('reading one message', () => {
  it('decodes the message of a channel read', async () => {
    const mounted = track(
      await mountOnline({
        answer: async (call) =>
          call.path === '/channels/200/messages/900'
            ? json(
                message({
                  content: 'stored earlier',
                  timestamp: '2026-11-30T01:02:03.000Z',
                }),
              )
            : undefined,
      }),
    )
    const read = await mounted.bot.getMessage(
      { id: '200', type: 'group' },
      '900',
    )
    expect(read.id).toBe('900')
    expect(read.chat).toEqual({ id: '200', type: 'group' })
    expect(read.time).toBe(Date.parse('2026-11-30T01:02:03.000Z'))
    const text = read.content.children.map((child) => child.toString()).join('')
    expect(text).toContain('stored earlier')
  })

  it('refuses an answer of another channel', async () => {
    const mounted = track(
      await mountOnline({
        answer: async (call) =>
          call.path === '/channels/200/messages/900'
            ? json(message({ channel_id: '999' }))
            : undefined,
      }),
    )
    const error = await mounted.bot
      .getMessage({ id: '200', type: 'group' }, '900')
      .catch((reason: unknown) => reason)
    expect((error as { kind?: string }).kind).toBe('invalid')
    expect((error as { message?: string }).message).toContain('not "200"')
  })

  it('reports a deleted message as not-found', async () => {
    const mounted = track(
      await mountOnline({
        answer: async (call) =>
          call.path === '/channels/200/messages/900'
            ? failure(404, 10008, 'Unknown Message')
            : undefined,
      }),
    )
    const error = await mounted.bot
      .getMessage({ id: '200', type: 'group' }, '900')
      .catch((reason: unknown) => reason)
    expect((error as { kind?: string }).kind).toBe('not-found')
    expect((error as { published?: string }).published).toBe('no')
  })
})
