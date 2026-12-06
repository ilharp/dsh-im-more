import type { Context } from '@deepseek-ai/cordis'
import { h } from '@deepseek-ai/cordis-plugin-im-core'
import type { Target } from '@deepseek-ai/cordis-plugin-im-core'
import { afterEach, describe, expect, it } from 'vitest'
import { mountOnline, waitFor } from './fixtures.ts'
import type { Call, Mounted } from './fixtures.ts'

const contexts: Context[] = []

afterEach(async () => {
  for (const ctx of contexts.splice(0)) await ctx.fiber.dispose()
})

function track(mounted: Mounted): Mounted {
  contexts.push(mounted.ctx)
  return mounted
}

/** A group chat on the fake server. */
function target(overrides: Partial<Target> = {}): Target {
  return { chat: { id: '200', type: 'group' }, ...overrides }
}

/** The message POSTs the adapter made. */
function posts(calls: readonly Call[]): Call[] {
  return calls.filter(
    (call) => call.method === 'POST' && call.path === '/channels/200/messages',
  )
}

describe('sending messages', () => {
  it('publishes a text message with the escaped markdown body', async () => {
    const mounted = track(await mountOnline())
    await mounted.bot.send(target(), h('p', 'hello ', h('b', 'world')))
    const post = posts(mounted.calls)[0]!
    expect(post.body).toEqual({ content: 'hello **world**' })
  })

  it('uploads an attachment as multipart with its placeholder', async () => {
    const mounted = track(await mountOnline())
    mounted.bot.upload = async (ref) => ({
      key: ref.meta.name ?? 'picture.png',
      extra: { data: new Uint8Array([7, 8, 9]), mime: 'image/png' },
    })
    await mounted.bot.send(
      target(),
      h('img', { src: 'https://example.com/picture.png' }),
    )
    const post = posts(mounted.calls)[0]!
    expect(post.form).toBeDefined()
    const payload = JSON.parse(String(post.form!.get('payload_json'))) as {
      attachments: { id: number; filename: string }[]
    }
    expect(payload.attachments).toEqual([{ id: 0, filename: 'picture.png' }])
    const file = post.form!.get('files[0]') as File
    expect(file.name).toBe('picture.png')
  })

  it('carries the quote on the first platform message only', async () => {
    const mounted = track(await mountOnline())
    await mounted.bot.send(target(), [
      h('quote', { id: '900' }),
      h('p', 'x'.repeat(4_500)),
    ])
    const sent = posts(mounted.calls)
    expect(sent).toHaveLength(3)
    expect(sent[0]!.body?.message_reference).toEqual({
      message_id: '900',
      fail_if_not_exists: false,
    })
    expect(sent[1]!.body?.message_reference).toBeUndefined()
    expect(sent[2]!.body?.message_reference).toBeUndefined()
  })

  it('lays buttons into action rows of five', async () => {
    const mounted = track(await mountOnline())
    const buttons = Array.from({ length: 7 }, (_, index) =>
      h(
        'button',
        { type: 'action', id: `btn-${index}`, onClick: () => {} },
        `B${index}`,
      ),
    )
    await mounted.bot.send(target(), h('button-group', ...buttons))
    const rows = posts(mounted.calls)[0]!.body?.components as {
      components: unknown[]
    }[]
    expect(rows).toHaveLength(2)
    expect(rows[0]!.components).toHaveLength(5)
    expect(rows[1]!.components).toHaveLength(2)
  })

  it('degrades the rows past the fifth and reports it', async () => {
    const mounted = track(await mountOnline())
    const groups = Array.from({ length: 6 }, (_, index) =>
      h(
        'button-group',
        h(
          'button',
          { type: 'action', id: `btn-${index}`, onClick: () => {} },
          `B${index}`,
        ),
      ),
    )
    const result = await mounted.bot.send(target(), [
      h('p', 'choose'),
      ...groups,
    ])
    const sent = posts(mounted.calls)
    expect((sent[0]!.body!.components as unknown[]).length).toBe(5)
    // The sixth group has no row left: its button becomes a text line of its own message.
    expect(
      sent.some((post) => String(post.body?.content).includes('[B5]')),
    ).toBe(true)
    expect(
      result.report.degraded.some(
        (entry) => entry.tag === 'button' && entry.via === 'text',
      ),
    ).toBe(true)
  })

  it('splits a body longer than 2000 characters', async () => {
    const mounted = track(await mountOnline())
    await mounted.bot.send(target(), h('p', 'a'.repeat(2_001)))
    const sent = posts(mounted.calls)
    expect(sent).toHaveLength(2)
    expect((sent[0]!.body!.content as string).length).toBe(2_000)
    expect((sent[1]!.body!.content as string).length).toBe(1)
  })

  it('closes and reopens a code fence at a cut', async () => {
    const mounted = track(await mountOnline())
    await mounted.bot.send(
      target(),
      h('pre', { lang: 'ts' }, 'line\n'.repeat(700)),
    )
    const sent = posts(mounted.calls)
    expect(sent.length).toBe(2)
    expect((sent[0]!.body!.content as string).endsWith('\n```')).toBe(true)
    expect((sent[1]!.body!.content as string).startsWith('```ts\n')).toBe(true)
  })

  it('sends an audio element as a voice message with no body', async () => {
    const mounted = track(await mountOnline())
    mounted.bot.upload = async () => ({
      key: 'voice.opus',
      extra: { data: new Uint8Array([1]), mime: 'audio/ogg' },
    })
    await mounted.bot.send(
      target(),
      h('audio', { src: 'https://example.com/voice.opus', duration: 3_000 }),
    )
    const post = posts(mounted.calls)[0]!
    const payload = JSON.parse(String(post.form!.get('payload_json'))) as {
      content?: string
      flags: number
      attachments: {
        id: number
        filename: string
        duration_secs: number
        waveform: string
      }[]
    }
    expect(payload.content).toBeUndefined()
    // IS_VOICE_MESSAGE is 1 << 13.
    expect(payload.flags).toBe(8_192)
    expect(payload.attachments[0]).toMatchObject({
      id: 0,
      filename: 'voice.opus',
      duration_secs: 3_000,
    })
    expect(payload.attachments[0]!.waveform).toBe('')
  })

  it('ignores thread: true, which an inbound Discord message cannot name', async () => {
    const mounted = track(await mountOnline())
    await mounted.bot.send(
      target({ thread: true }),
      h('p', 'follow the referrer'),
    )
    expect(posts(mounted.calls)[0]!.path).toBe('/channels/200/messages')
  })

  it('posts into an explicit thread of the chat', async () => {
    const mounted = track(
      await mountOnline({
        answer: async (call) =>
          call.path === '/channels/555'
            ? Response.json({
                id: '555',
                type: 11,
                guild_id: '300',
                parent_id: '200',
              })
            : undefined,
      }),
    )
    await mounted.bot.send(target({ thread: '555' }), h('p', 'in the thread'))
    expect(
      mounted.calls.some(
        (call) =>
          call.method === 'POST' && call.path === '/channels/555/messages',
      ),
    ).toBe(true)
  })

  it('refuses an explicit thread of another channel', async () => {
    const mounted = track(
      await mountOnline({
        answer: async (call) =>
          call.path === '/channels/555'
            ? Response.json({
                id: '555',
                type: 11,
                guild_id: '300',
                parent_id: '999',
              })
            : undefined,
      }),
    )
    const error = await mounted.bot
      .send(target({ thread: '555' }), h('p', 'wrong channel'))
      .catch((reason: unknown) => reason)
    expect((error as { kind?: string }).kind).toBe('invalid')
    expect((error as { published?: string }).published).toBe('no')
    expect(
      mounted.calls.some((call) => call.path === '/channels/555/messages'),
    ).toBe(false)
  })

  it('reports an answer without a message id as an unknown outcome', async () => {
    const mounted = track(
      await mountOnline({
        answer: async (call) =>
          call.path === '/channels/200/messages' && call.method === 'POST'
            ? Response.json({})
            : undefined,
      }),
    )
    const error = await mounted.bot
      .send(target(), h('p', 'no receipt'))
      .catch((reason: unknown) => reason)
    expect((error as { kind?: string }).kind).toBe('invalid')
    expect((error as { published?: string }).published).toBe('unknown')
  })
})

describe('message handle', () => {
  it('records the platform id, the channel and the attachment names on the part', async () => {
    const mounted = track(await mountOnline())
    mounted.bot.upload = async () => ({
      key: 'note.txt',
      extra: { data: new Uint8Array([1]) },
    })
    const result = await mounted.bot.send(
      target(),
      h('file', { src: 'https://example.com/note.txt' }),
    )
    const part = result.handle.parts[0]!
    expect(part.id).toBe('901')
    expect(part.kind).toBe('message')
    expect(part.referrer).toEqual({ channelId: '200', messageId: '901' })
    expect(part.raw).toEqual({ files: ['note.txt'], components: false })
    await waitFor(
      () => mounted.calls.some((call) => call.method === 'POST'),
      'the send',
    )
  })
})
