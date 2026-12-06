import type { Context } from '@deepseek-ai/cordis'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { classifyZulipError, deletePart } from '../src/adapter.ts'
import { answering, hookApi, jsonAnswer, mountZulip, TARGET } from './mount.ts'

const contexts: Context[] = []

afterEach(async () => {
  for (const ctx of contexts.splice(0)) await ctx.fiber.dispose()
})

/** Mount and record deletes. */
async function mountDeleting(answer = () => jsonAnswer({ result: 'success' })) {
  const mounted = await mountZulip()
  contexts.push(mounted.ctx)
  const calls = hookApi(
    mounted.ctx,
    answering({ '/api/v1/messages/42': answer }),
  )
  const handle = mounted.bot.handleOf({ id: '42', chat: TARGET.chat })
  return { ...mounted, calls, handle }
}

describe('deleting messages', () => {
  it('calls DELETE /messages/{id}', async () => {
    const { bot, calls, handle } = await mountDeleting()
    await deletePart(bot, handle.parts[0]!, handle)
    expect(calls[0]).toMatchObject({
      method: 'DELETE',
      path: '/api/v1/messages/42',
    })
    expect(calls[0]!.body).toBeUndefined()
  })

  it('classifies a platform refusal as an invalid certainty', async () => {
    const { bot, handle } = await mountDeleting(() =>
      jsonAnswer(
        { result: 'error', msg: 'Invalid message(s)', code: 'BAD_REQUEST' },
        { status: 400 },
      ),
    )
    const error = await deletePart(bot, handle.parts[0]!, handle).catch(
      (failure: unknown) => failure,
    )
    expect(classifyZulipError(error)).toMatchObject({
      kind: 'invalid',
      published: 'no',
    })
  })

  it('only logs a warning when bot.delete cannot remove the message', async () => {
    const { ctx, bot, handle } = await mountDeleting(() =>
      jsonAnswer(
        { result: 'error', msg: 'Invalid message(s)', code: 'BAD_REQUEST' },
        { status: 400 },
      ),
    )
    const warnings = vi.spyOn(ctx.logger, 'warn')
    await expect(bot.delete(handle)).resolves.toBeUndefined()
    expect(
      warnings.mock.calls.some((call) =>
        String(call[0]).includes('did not delete'),
      ),
    ).toBe(true)
  })
})
