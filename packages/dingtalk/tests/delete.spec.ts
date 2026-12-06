import type {
  MessageHandle,
  SentPart,
  Target,
} from '@deepseek-ai/cordis-plugin-im-core'
import { describe, expect, it, vi } from 'vitest'
import {
  answering,
  bodyOf,
  hookApi,
  jsonAnswer,
  mountDingtalk,
} from './mount.ts'

const group: Target = { chat: { id: 'cid-1', type: 'group' } }
const direct: Target = { chat: { id: 'staff-1', type: 'direct' } }

/** The path of the group recall endpoint. */
const GROUP_RECALL = '/v1.0/robot/groupMessages/recall'
/** The path of the single-chat recall endpoint. */
const DIRECT_RECALL = '/v1.0/robot/otoMessages/batchRecall'

/** A handle holding one published message. */
function handleOf(target: Target, createdAt = Date.now()): MessageHandle {
  return {
    bot: 'dingtalk:dingtest',
    target,
    mode: 'markdown',
    parts: [{ id: 'pq-1', kind: 'message', time: createdAt }],
    createdAt,
    edits: 0,
    content: { type: 'message', attrs: {}, children: [] },
  }
}

/** One published part. */
const part: SentPart = { id: 'pq-1', kind: 'message', time: Date.now() }

describe('group recalls', () => {
  it('posts the process query key with the conversation id', async () => {
    const { ctx, bot } = await mountDingtalk()
    const calls = hookApi(
      ctx,
      answering({
        [GROUP_RECALL]: () =>
          jsonAnswer({ successResult: ['pq-1'], failedResult: [] }),
      }),
    )
    await bot.delete(handleOf(group))
    expect(bodyOf(calls[1]!)).toEqual({
      robotCode: 'dingtest',
      openConversationId: 'cid-1',
      processQueryKeys: ['pq-1'],
    })
    await ctx.fiber.dispose()
  })

  it('logs a recall the platform did not accept instead of throwing', async () => {
    const { ctx, bot } = await mountDingtalk()
    const warn = vi.spyOn(ctx.logger, 'warn')
    hookApi(
      ctx,
      answering({
        [GROUP_RECALL]: () =>
          jsonAnswer({ successResult: [], failedResult: ['pq-1'] }),
      }),
    )
    await expect(bot.delete(handleOf(group))).resolves.toBeUndefined()
    const logged = warn.mock.calls
      .map((args) => args.map(String).join(' '))
      .join(' | ')
    // The recall failure is reported, then the deletion reports that the message stands.
    expect(logged).toContain('recall failed')
    expect(logged).toContain('did not delete')
    await ctx.fiber.dispose()
  })
})

describe('single-chat recalls', () => {
  it('posts the process query key without a conversation id', async () => {
    const { ctx, bot } = await mountDingtalk()
    const calls = hookApi(
      ctx,
      answering({
        [DIRECT_RECALL]: () =>
          jsonAnswer({ successResult: ['pq-1'], failedResult: [] }),
      }),
    )
    await bot.delete(handleOf(direct))
    expect(bodyOf(calls[1]!)).toEqual({
      robotCode: 'dingtest',
      processQueryKeys: ['pq-1'],
    })
    await ctx.fiber.dispose()
  })
})

describe('the deletion window', () => {
  it('does not call the platform for a message older than 24 hours', async () => {
    const { ctx, bot } = await mountDingtalk()
    const calls = hookApi(ctx, answering({}))
    await bot.delete(handleOf(group, Date.now() - 25 * 60 * 60 * 1_000))
    expect(calls).toHaveLength(0)
    await ctx.fiber.dispose()
  })

  it('declares the 24 hour window on the mode', async () => {
    const { ctx, bot } = await mountDingtalk()
    expect(bot.modes.markdown.limits['limit.delete.window']).toBe(
      24 * 60 * 60 * 1_000,
    )
    await ctx.fiber.dispose()
  })
})

describe('a refused recall', () => {
  it('classifies a platform refusal as an unpublished not-found', async () => {
    const { ctx, bot } = await mountDingtalk()
    hookApi(
      ctx,
      answering({
        [GROUP_RECALL]: () =>
          jsonAnswer(
            {
              code: 'invalid.processQueryKey',
              message: 'bad key',
            },
            { status: 400 },
          ),
      }),
    )
    const { deletePart } = await import('../src/adapter.ts')
    const failure = await deletePart(
      { internal: bot.internal, config: bot.config },
      part,
      handleOf(group),
    ).catch((error: unknown) => error)
    expect(bot.classify(failure)).toMatchObject({
      kind: 'not-found',
      published: 'no',
    })
    await ctx.fiber.dispose()
  })

  it('is a logged no-op when the adapter cannot delete at all', async () => {
    const { ctx, bot } = await mountDingtalk()
    const warn = vi.spyOn(ctx.logger, 'warn')
    Reflect.set(bot, 'deletePart', undefined)
    await bot.delete(handleOf(group))
    expect(String(warn.mock.calls[0]?.[0])).toContain('did not delete')
    await ctx.fiber.dispose()
  })
})
