import type { Context } from '@deepseek-ai/cordis'
import {
  h,
  PartialSendError,
  PlatformError,
} from '@deepseek-ai/cordis-plugin-im-core'
import type { SendContext, SentPart } from '@deepseek-ai/cordis-plugin-im-core'
import { createHash } from 'node:crypto'
import { afterEach, describe, expect, it } from 'vitest'
import type {
  MatrixMediaPayload,
  MatrixTextPayload,
} from '../src/modes/shared.ts'
import { idempotentSend } from '../src/send.ts'
import {
  bodyOf,
  GROUP_TARGET,
  hookApi,
  jsonAnswer,
  mountMatrix,
  ROOM_ID,
} from './mount.ts'

const contexts: Context[] = []

afterEach(async () => {
  for (const ctx of contexts.splice(0)) await ctx.fiber.dispose()
})

/** One send context for a direct `sendPayload` call. */
function sendContext(overrides: Partial<SendContext> = {}): SendContext {
  return { index: 0, options: {}, previous: [], ...overrides }
}

/** One text payload. */
function textPayload(
  overrides: Partial<MatrixTextPayload> = {},
): MatrixTextPayload {
  return {
    kind: 'text',
    roomId: ROOM_ID,
    body: 'hello',
    html: '<p>hello</p>',
    mentions: {},
    ...overrides,
  }
}

/** One media payload. */
function mediaPayload(
  overrides: Partial<MatrixMediaPayload> = {},
): MatrixMediaPayload {
  return {
    kind: 'media',
    roomId: ROOM_ID,
    msgtype: 'm.file',
    url: 'mxc://matrix.test/media-id',
    body: 'report.pdf',
    info: { mimetype: 'application/pdf', size: 3 },
    mentions: {},
    ...overrides,
  }
}

describe('send', () => {
  it('builds the six text event fields', async () => {
    const { ctx, bot } = await mountMatrix()
    contexts.push(ctx)
    let sent: Record<string, unknown> = {}
    hookApi(ctx, (call) => {
      sent = bodyOf(call)
      return jsonAnswer({ event_id: '$e1' })
    })
    await bot.sendPayload(
      textPayload({
        body: 'hello',
        html: '<p>hello</p>',
        mentions: { user_ids: ['@alice:matrix.test'] },
      }),
      GROUP_TARGET,
      sendContext(),
    )
    expect(sent).toEqual({
      msgtype: 'm.text',
      body: 'hello',
      format: 'org.matrix.custom.html',
      formatted_body: '<p>hello</p>',
      'm.mentions': { user_ids: ['@alice:matrix.test'] },
    })
  })

  it('builds the media event with url, filename and info', async () => {
    const { ctx, bot } = await mountMatrix()
    contexts.push(ctx)
    let sent: Record<string, unknown> = {}
    let path = ''
    hookApi(ctx, (call) => {
      sent = bodyOf(call)
      path = call.path
      return jsonAnswer({ event_id: '$e2' })
    })
    await bot.sendPayload(mediaPayload(), GROUP_TARGET, sendContext())
    expect(path).toContain('/send/m.room.message/')
    expect(sent).toEqual({
      msgtype: 'm.file',
      body: 'report.pdf',
      filename: 'report.pdf',
      url: 'mxc://matrix.test/media-id',
      info: { mimetype: 'application/pdf', size: 3 },
      'm.mentions': {},
    })
  })

  it('always writes m.mentions', async () => {
    const { ctx, bot } = await mountMatrix()
    contexts.push(ctx)
    let sent: Record<string, unknown> = {}
    hookApi(ctx, (call) => {
      sent = bodyOf(call)
      return jsonAnswer({ event_id: '$e3' })
    })
    await bot.sendPayload(
      textPayload({ mentions: {} }),
      GROUP_TARGET,
      sendContext(),
    )
    expect(sent['m.mentions']).toEqual({})
  })

  it('derives the transaction id from the idempotency key', async () => {
    const { ctx, bot } = await mountMatrix()
    contexts.push(ctx)
    let path = ''
    hookApi(ctx, (call) => {
      path = call.path
      return jsonAnswer({ event_id: '$e4' })
    })
    await bot.sendPayload(
      textPayload(),
      GROUP_TARGET,
      sendContext({
        index: 1,
        options: { idempotencyKey: 'key' },
      }),
    )
    const expected = createHash('sha256')
      .update('key#1')
      .digest('hex')
      .slice(0, 32)
    expect(path.endsWith(`/send/m.room.message/${expected}`)).toBe(true)
  })

  it('uses the bot transaction counter without an idempotency key', async () => {
    const { ctx, bot } = await mountMatrix()
    contexts.push(ctx)
    bot.txnBase = 100
    bot.txnCounter = 0
    let path = ''
    hookApi(ctx, (call) => {
      path = call.path
      return jsonAnswer({ event_id: '$e5' })
    })
    await bot.sendPayload(textPayload(), GROUP_TARGET, sendContext())
    expect(path.endsWith('/send/m.room.message/100')).toBe(true)
  })

  it('reports idempotency only for a keyed send', () => {
    expect(idempotentSend(GROUP_TARGET, sendContext())).toBe(false)
    expect(
      idempotentSend(
        GROUP_TARGET,
        sendContext({ options: { idempotencyKey: 'key' } }),
      ),
    ).toBe(true)
  })

  it('publishes an event id and the part time', async () => {
    const { ctx, bot } = await mountMatrix()
    contexts.push(ctx)
    hookApi(ctx, () => jsonAnswer({ event_id: '$e6' }))
    const part: SentPart = await bot.sendPayload(
      textPayload({ thread: { root: '$root' } }),
      GROUP_TARGET,
      sendContext(),
    )
    expect(part).toMatchObject({
      id: '$e6',
      kind: 'message',
      referrer: { threadRoot: '$root' },
    })
    expect(part).not.toHaveProperty('thread')
    expect(typeof part.time).toBe('number')
  })

  it('refuses an answer without an event id as an unknown outcome', async () => {
    const { ctx, bot } = await mountMatrix()
    contexts.push(ctx)
    hookApi(ctx, () => jsonAnswer({}))
    const error = await bot
      .sendPayload(textPayload(), GROUP_TARGET, sendContext())
      .catch((reason: unknown) => reason)
    expect(error).toBeInstanceOf(PlatformError)
    expect(error).toMatchObject({ kind: 'invalid', published: 'unknown' })
  })

  it('sends the drafts in order', async () => {
    const { ctx, bot } = await mountMatrix()
    contexts.push(ctx)
    let index = 0
    const calls = hookApi(ctx, () => jsonAnswer({ event_id: `$e${++index}` }))
    await bot.send(GROUP_TARGET, [
      h('p', 'first'),
      h('img', { src: 'https://cdn.test/a.png', alt: 'a' }),
      h('p', 'last'),
    ])
    expect(calls).toHaveLength(3)
    expect(calls.map((call) => bodyOf(call).msgtype)).toEqual([
      'm.text',
      'm.image',
      'm.text',
    ])
    expect(calls.map((call) => bodyOf(call).body)).toEqual([
      'first',
      'a',
      'last',
    ])
  })

  it('throws the classified error for part 0 and PartialSendError for a later part', async () => {
    const first = await mountMatrix()
    contexts.push(first.ctx)
    hookApi(first.ctx, () =>
      jsonAnswer({ errcode: 'M_FORBIDDEN', error: 'no' }, { status: 403 }),
    )
    const direct = await first.bot
      .send(GROUP_TARGET, h('p', 'only'))
      .catch((reason: unknown) => reason)
    expect(direct).toBeInstanceOf(PlatformError)
    expect(direct).toMatchObject({ kind: 'permission', published: 'no' })

    const later = await mountMatrix()
    contexts.push(later.ctx)
    let calls = 0
    hookApi(later.ctx, () => {
      calls++
      if (calls === 1) return jsonAnswer({ event_id: '$ok' })
      return jsonAnswer(
        { errcode: 'M_FORBIDDEN', error: 'no' },
        { status: 403 },
      )
    })
    const partial = await later.bot
      .send(GROUP_TARGET, [
        h('p', 'first'),
        h('img', { src: 'https://cdn.test/b.png', alt: 'b' }),
      ])
      .catch((reason: unknown) => reason)
    expect(partial).toBeInstanceOf(PartialSendError)
  })
})
