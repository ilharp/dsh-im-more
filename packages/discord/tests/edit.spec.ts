import type { Context } from '@deepseek-ai/cordis'
import { h } from '@deepseek-ai/cordis-plugin-im-core'
import type { MessageHandle, Target } from '@deepseek-ai/cordis-plugin-im-core'
import { afterEach, describe, expect, it } from 'vitest'
import { createMarkdownMode } from '../src/modes/markdown.ts'
import { failure, mountOnline, waitFor } from './fixtures.ts'
import type { Call, Mounted } from './fixtures.ts'

const contexts: Context[] = []

afterEach(async () => {
  for (const ctx of contexts.splice(0)) await ctx.fiber.dispose()
})

function track(mounted: Mounted): Mounted {
  contexts.push(mounted.ctx)
  return mounted
}

function target(): Target {
  return { chat: { id: '200', type: 'group' } }
}

/** Publish one text message and return its handle, with the send already recorded. */
async function published(mounted: Mounted): Promise<MessageHandle> {
  const result = await mounted.bot.send(target(), h('p', 'first'))
  return result.handle
}

/** The edits the adapter made. */
function patches(calls: readonly Call[]): Call[] {
  return calls.filter((call) => call.method === 'PATCH')
}

describe('editing messages', () => {
  it('patches only the content and the components', async () => {
    const mounted = track(await mountOnline())
    const handle = await published(mounted)
    await mounted.bot.edit(handle, h('p', 'second'))
    const patch = patches(mounted.calls)[0]!
    expect(patch.path).toBe('/channels/200/messages/901')
    expect(patch.body).toEqual({ content: 'second' })
    expect(handle.edits).toBe(1)
  })

  it('refuses an edit that would replace the attachments', async () => {
    const mounted = track(await mountOnline())
    mounted.bot.upload = async (ref) => ({
      key: ref.src.endsWith('note.txt') ? 'note.txt' : 'other.txt',
      extra: { data: new Uint8Array([1]) },
    })
    const result = await mounted.bot.send(
      target(),
      h('file', { src: 'https://example.com/note.txt' }),
    )
    const error = await mounted.bot
      .edit(result.handle, h('file', { src: 'https://example.com/other.txt' }))
      .catch((reason: unknown) => reason)
    expect((error as { kind?: string }).kind).toBe('invalid')
    expect((error as { published?: string }).published).toBe('no')
    expect(patches(mounted.calls)).toHaveLength(0)
  })

  it('keeps the attachments of a text edit', async () => {
    const mounted = track(await mountOnline())
    mounted.bot.upload = async () => ({
      key: 'note.txt',
      extra: { data: new Uint8Array([1]) },
    })
    const result = await mounted.bot.send(
      target(),
      h('file', { src: 'https://example.com/note.txt' }),
    )
    await mounted.bot.edit(result.handle, h('p', 'caption only'))
    // The edit names no `attachments` array, which Discord keeps as they are.
    expect(patches(mounted.calls)[0]!.body).toEqual({ content: 'caption only' })
  })
})

describe('edit failures', () => {
  it('classifies a 404 as not-found without publishing anything', async () => {
    const mounted = track(
      await mountOnline({
        answer: async (call) =>
          call.method === 'PATCH'
            ? failure(404, 10008, 'Unknown Message')
            : undefined,
      }),
    )
    const handle = await published(mounted)
    const error = await mounted.bot
      .edit(handle, h('p', 'missing'))
      .catch((reason: unknown) => reason)
    expect((error as { kind?: string }).kind).toBe('not-found')
    expect((error as { published?: string }).published).toBe('no')
  })

  it('classifies 30046 as limit', async () => {
    const mounted = track(
      await mountOnline({
        answer: async (call) =>
          call.method === 'PATCH'
            ? failure(400, 30046, 'edit limit')
            : undefined,
      }),
    )
    const handle = await published(mounted)
    const error = await mounted.bot
      .edit(handle, h('p', 'too many edits'))
      .catch((reason: unknown) => reason)
    expect((error as { kind?: string }).kind).toBe('limit')
    expect((error as { published?: string }).published).toBe('no')
  })

  it('classifies a 403 as permission', async () => {
    const mounted = track(
      await mountOnline({
        answer: async (call) =>
          call.method === 'PATCH'
            ? failure(403, 50013, 'Missing Permissions')
            : undefined,
      }),
    )
    const handle = await published(mounted)
    const error = await mounted.bot
      .edit(handle, h('p', 'not allowed'))
      .catch((reason: unknown) => reason)
    expect((error as { kind?: string }).kind).toBe('permission')
  })
})

describe('streaming', () => {
  it('declares the configured edit interval and no edit budget', () => {
    const mode = createMarkdownMode({
      linkPreview: true,
      streamIntervalMs: 1_000,
    })
    expect(mode.limits['limit.stream.interval']).toBe(1_000)
    // Discord documents no edit budget, so the scheduler is throttled by the interval only.
    expect(mode.limits['limit.update.count']).toBeUndefined()
  })

  it('opens with a send, edits on every tick and closes with the final state', async () => {
    // A five-millisecond platform interval keeps the tick deterministic; the production default is covered by the
    // configuration and limits tests, not by waiting a real second here.
    const mounted = track(
      await mountOnline({ config: { stream: { intervalMs: 5 } } }),
    )
    const stream = mounted.bot.stream(target(), {
      intervalMs: 5,
      firstDelayMs: 1,
    })
    stream.update(h('p', 'one'))
    await waitFor(
      () => mounted.calls.some((call) => call.method === 'POST'),
      'the opening send',
    )
    stream.update(h('p', 'two'))
    await waitFor(() => patches(mounted.calls).length >= 1, 'the first edit')
    const result = await stream.close(h('p', 'three'))
    expect(result.handle.parts[0]!.id).toBe('901')
    const bodies = patches(mounted.calls).map((call) => call.body?.content)
    expect(bodies.at(-1)).toBe('three')
    expect(mounted.calls.filter((call) => call.method === 'POST')).toHaveLength(
      1,
    )
  })

  it('refuses a media state the streamed message cannot take', async () => {
    const mounted = track(
      await mountOnline({ config: { stream: { intervalMs: 5 } } }),
    )
    let uploads = 0
    mounted.bot.upload = async () => {
      uploads += 1
      return {
        key: 'shot.png',
        extra: { data: new Uint8Array([1]), mime: 'image/png' },
      }
    }
    const stream = mounted.bot.stream(target(), {
      intervalMs: 5,
      firstDelayMs: 1,
    })
    stream.update(h('p', 'rendering'))
    await waitFor(
      () => mounted.calls.some((call) => call.method === 'POST'),
      'the opening send',
    )
    const media = [
      h('p', 'done'),
      h('img', { src: 'https://example.com/shot.png' }),
    ]
    stream.update(media)
    // An edit cannot add an attachment to a published message: the state is refused, and the close reports it.
    const error = await stream.close(media).catch((reason: unknown) => reason)
    expect((error as { kind?: string }).kind).toBe('invalid')
    expect((error as { published?: string }).published).toBe('no')
    expect(uploads).toBe(1)
    expect(patches(mounted.calls)).toHaveLength(0)
  })
})
