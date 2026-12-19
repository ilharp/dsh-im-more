import { createThreadChat, h } from '@deepseek-ai/cordis-plugin-im-core'
import type { SendContext, Target } from '@deepseek-ai/cordis-plugin-im-core'
import { describe, expect, it } from 'vitest'
import { answering, bodyOf, hookApi, jsonAnswer, mountSlack } from './mount.ts'

const target: Target = { chat: { id: 'C1', type: 'group' } }
const threadRoot = '1750000000.000001'
const part0: SendContext = { index: 0, options: {}, previous: [] }

/** An accepted `chat.postMessage` answer. */
function accepted(overrides: Record<string, unknown> = {}) {
  return jsonAnswer({
    ok: true,
    channel: 'C1',
    ts: '1750000000.000100',
    ...overrides,
  })
}

/** The answer of a shared file. */
function sharedFile(shares: unknown) {
  return jsonAnswer({
    ok: true,
    files: [{ id: 'F1', created: 1_700_000_000, shares }],
  })
}

describe('text messages', () => {
  it('sends the body with the channel and reports the published part', async () => {
    const { ctx, bot } = await mountSlack()
    const calls = hookApi(ctx, () => accepted())
    const result = await bot.send(target, h('p', 'hello'))
    expect(bodyOf(calls[0]!)).toEqual({ channel: 'C1', text: 'hello' })
    expect(result.handle.parts[0]).toMatchObject({
      id: '1750000000.000100',
      kind: 'message',
      time: 1_750_000_000_000,
      referrer: { channel: 'C1', ts: '1750000000.000100' },
    })
    expect(result.handle.parts[0]).not.toHaveProperty('thread')
    await ctx.fiber.dispose()
  })

  it('posts into the thread a thread-chat target names', async () => {
    const { ctx, bot } = await mountSlack()
    const calls = hookApi(ctx, () => accepted())
    await bot.send(
      { chat: createThreadChat(target.chat, threadRoot) },
      h('p', 'in thread'),
    )
    expect(bodyOf(calls[0]!)).toMatchObject({
      channel: 'C1',
      thread_ts: threadRoot,
    })
    await ctx.fiber.dispose()
  })

  it('broadcasts a thread reply when replyBroadcast is on', async () => {
    const { ctx, bot } = await mountSlack({ replyBroadcast: true })
    const calls = hookApi(ctx, () => accepted())
    await bot.send(
      { chat: createThreadChat(target.chat, threadRoot) },
      h('p', 'hi'),
    )
    expect(bodyOf(calls[0]!)).toMatchObject({
      channel: 'C1',
      thread_ts: threadRoot,
      reply_broadcast: true,
    })
    await ctx.fiber.dispose()
  })

  it('never broadcasts a message that is not in a thread', async () => {
    const { ctx, bot } = await mountSlack({ replyBroadcast: true })
    const calls = hookApi(ctx, () => accepted())
    await bot.send(target, h('p', 'hi'))
    expect(bodyOf(calls[0]!)).not.toHaveProperty('reply_broadcast')
    await ctx.fiber.dispose()
  })

  it('rejects thread-chat targets in chat mode before any request', async () => {
    const { ctx, bot } = await mountSlack({ threadScope: 'chat' })
    const calls = hookApi(ctx, () => accepted())
    await expect(
      bot.send({ chat: createThreadChat(target.chat, threadRoot) }, h('p', 'hi')),
    ).rejects.toMatchObject({ kind: 'invalid', published: 'no' })
    expect(calls).toHaveLength(0)
    await ctx.fiber.dispose()
  })

  it('carries a quote on the first part only', async () => {
    const { ctx, bot } = await mountSlack()
    const calls = hookApi(
      ctx,
      answering({
        '/api/chat.postMessage': () => accepted(),
        '/api/files.completeUploadExternal': () =>
          sharedFile({ public: { C1: [{ ts: '1750000000.000200' }] } }),
      }),
    )
    await bot.send(target, [
      h('quote', { id: 'quote-1' }),
      h('p', 'answer'),
      h('img', { src: 'https://example.com/media/pic.png' }),
    ])
    expect(bodyOf(calls[0]!)).toMatchObject({ thread_ts: 'quote-1' })
    expect(bodyOf(calls[1]!)).not.toHaveProperty('thread_ts')
    await ctx.fiber.dispose()
  })

  it('reports an answer without a timestamp as an unknown outcome', async () => {
    const { ctx, bot } = await mountSlack()
    hookApi(ctx, () => jsonAnswer({ ok: true, channel: 'C1' }))
    await expect(
      bot.sendPayload(
        { kind: 'message', channel: 'C1', text: 'hi' },
        target,
        part0,
      ),
    ).rejects.toMatchObject({ kind: 'invalid', published: 'unknown' })
    await ctx.fiber.dispose()
  })

  it('publishes a text part before the attachment that follows it', async () => {
    const { ctx, bot } = await mountSlack()
    const calls = hookApi(
      ctx,
      answering({
        '/api/chat.postMessage': () => accepted(),
        '/api/files.completeUploadExternal': () =>
          sharedFile({ public: { C1: [{ ts: '1750000000.000200' }] } }),
      }),
    )
    const result = await bot.send(target, [
      h('p', 'caption'),
      h('img', { src: 'https://example.com/media/pic.png' }),
    ])
    expect(calls.map((call) => call.path)).toEqual([
      '/api/chat.postMessage',
      '/api/files.completeUploadExternal',
    ])
    expect(result.handle.parts.map((part) => part.kind)).toEqual([
      'message',
      'file',
    ])
    await ctx.fiber.dispose()
  })

  it('shares a file into the channel and reads its message timestamp from the shares', async () => {
    const { ctx, bot } = await mountSlack()
    const calls = hookApi(ctx, () =>
      sharedFile({ public: { C1: [{ ts: '1750000000.000200' }] } }),
    )
    const part = await bot.sendPayload(
      { kind: 'file', channel: 'C1', fileId: 'F1', name: 'report.pdf' },
      target,
      part0,
    )
    expect(bodyOf(calls[0]!)).toEqual({
      files: JSON.stringify([{ id: 'F1', title: 'report.pdf' }]),
      channel_id: 'C1',
    })
    expect(part).toMatchObject({
      id: '1750000000.000200',
      kind: 'file',
      time: 1_700_000_000_000,
    })
    expect(part).not.toHaveProperty('thread')
    await ctx.fiber.dispose()
  })
})
