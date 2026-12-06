import { describe, expect, it } from 'vitest'
import { Internal, Slack } from '../src/adapter.ts'
import { bodyOf, hookApi, jsonAnswer, mountSlack } from './mount.ts'

/** A mounted bot whose migrated client is exercised directly. */
async function mountClient(answer = () => jsonAnswer({ ok: true })) {
  const mounted = await mountSlack()
  const calls = hookApi(mounted.ctx, answer)
  return { ...mounted, calls }
}

describe('the migrated API surface', () => {
  it('keeps every documented method of the migrated declarations', async () => {
    const { ctx, bot } = await mountSlack()
    expect(bot.internal).toBeInstanceOf(Internal)
    for (const name of [
      'chatPostMessage',
      'chatUpdate',
      'chatDelete',
      'conversationsHistory',
      'usersList',
      'filesUpload',
      'filesInfo',
      'reactionsAdd',
      'reactionsRemove',
      'authTest',
    ] as const) {
      expect(typeof bot.internal[name]).toBe('function')
    }
    // The declarations themselves stay exported for plugin authors.
    expect(typeof Slack.Token.BOT).toBe('number')
    await ctx.fiber.dispose()
  })

  it('sends a JSON body to a method the table marks as JSON', async () => {
    const { ctx, bot, calls } = await mountClient(() =>
      jsonAnswer({ ok: true, channel: 'C1', ts: '1.000100' }),
    )
    await bot.internal.chatPostMessage(Slack.Token.BOT, {
      channel: 'C1',
      text: 'hi',
    })
    expect(calls[0]!.path).toBe('/api/chat.postMessage')
    expect(calls[0]!.headers.get('content-type')).toBe(
      'application/json; charset=utf-8',
    )
    expect(JSON.parse(calls[0]!.body as string)).toEqual({
      channel: 'C1',
      text: 'hi',
    })
    await ctx.fiber.dispose()
  })

  it('sends a form body to a method the table marks as a form', async () => {
    const { ctx, bot, calls } = await mountClient(() =>
      jsonAnswer({ ok: true, file: { id: 'F1' } }),
    )
    await bot.internal.filesUpload(Slack.Token.BOT, { channels: 'C1' })
    expect(calls[0]!.path).toBe('/api/files.upload')
    expect(calls[0]!.headers.get('content-type')).toBe(
      'application/x-www-form-urlencoded',
    )
    expect(calls[0]!.body).toBeInstanceOf(URLSearchParams)
    expect(bodyOf(calls[0]!)).toEqual({ channels: 'C1' })
    await ctx.fiber.dispose()
  })

  it('answers the parsed envelope without throwing on ok: false', async () => {
    const { ctx, bot } = await mountClient(() =>
      jsonAnswer({ ok: false, error: 'invalid_auth' }),
    )
    await expect(
      bot.internal.chatPostMessage(Slack.Token.BOT, {
        channel: 'C1',
        text: 'x',
      }),
    ).resolves.toEqual({ ok: false, error: 'invalid_auth' })
    await ctx.fiber.dispose()
  })

  it('passes GET parameters in the order the declaration documents', async () => {
    const { ctx, bot, calls } = await mountClient(() =>
      jsonAnswer({ ok: true, messages: [] }),
    )
    await bot.internal.conversationsHistory(Slack.Token.BOT, {
      channel: 'C1',
      oldest: 1_750_000_000.0001,
      limit: 1,
      inclusive: true,
    })
    expect(calls[0]!.method).toBe('GET')
    expect(calls[0]!.path).toBe('/api/conversations.history')
    expect(calls[0]!.query.get('channel')).toBe('C1')
    expect(calls[0]!.query.get('oldest')).toBe('1750000000.0001')
    expect(calls[0]!.query.get('inclusive')).toBe('true')
    await ctx.fiber.dispose()
  })
})
