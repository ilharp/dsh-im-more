import type { Context } from '@deepseek-ai/cordis'
import { afterEach, describe, expect, it, vi } from 'vitest'
import type { MessageRef } from '@deepseek-ai/cordis-plugin-im-core'
import { WhatsappApiError } from '../src/adapter.ts'
import {
  bodyOf,
  hookApi,
  jsonAnswer,
  mountWhatsapp,
  PHONE_NUMBER_ID,
  SYSTEM_TOKEN,
  WA_ID,
} from './mount.ts'

const contexts: Context[] = []

afterEach(async () => {
  for (const ctx of contexts.splice(0)) await ctx.fiber.dispose()
})

/** The message one reaction fixture refers to. */
const MESSAGE: MessageRef = {
  id: 'wamid.react',
  chat: { id: WA_ID, type: 'direct' },
}

/** Mount an adapter whose reaction endpoint records the request. */
async function mounted(
  answer: () => Response = () =>
    jsonAnswer({ messages: [{ id: 'wamid.reaction' }] }),
) {
  const mounted = await mountWhatsapp()
  contexts.push(mounted.ctx)
  const calls = hookApi(mounted.ctx, (call) => {
    if (call.path === `/${PHONE_NUMBER_ID}/messages`) return answer()
    throw new Error(`unexpected call ${call.method} ${call.path}`)
  })
  return { ...mounted, calls }
}

describe('reactions', () => {
  it('adds a reaction with the documented request body', async () => {
    const { bot, calls } = await mounted()
    await bot.createReaction(MESSAGE, '👍')
    expect(calls).toHaveLength(1)
    expect(calls[0]!.headers.get('authorization')).toBe(
      `Bearer ${SYSTEM_TOKEN}`,
    )
    expect(bodyOf(calls[0]!)).toEqual({
      messaging_product: 'whatsapp',
      to: WA_ID,
      recipient_type: 'individual',
      type: 'reaction',
      reaction: { message_id: 'wamid.react', emoji: '👍' },
    })
  })

  it('removes a reaction with an empty emoji', async () => {
    const { bot, calls } = await mounted()
    await bot.deleteReaction(MESSAGE, '👍')
    expect(bodyOf(calls[0]!)).toMatchObject({
      type: 'reaction',
      reaction: { emoji: '' },
    })
  })

  it('classifies a refused reaction and names a revoked token in the log', async () => {
    const { ctx, bot } = await mounted(() =>
      jsonAnswer(
        { error: { message: 'Invalid OAuth access token', code: 190 } },
        { status: 401 },
      ),
    )
    const errors = vi.spyOn(ctx.logger, 'error')
    const caught = await bot
      .createReaction(MESSAGE, '👍')
      .catch((error: unknown) => error)
    expect(caught).toBeInstanceOf(WhatsappApiError)
    expect(bot.classify(caught)).toMatchObject({
      kind: 'permission',
      published: 'no',
      code: 190,
    })
    expect(errors).toHaveBeenCalledWith(
      expect.stringContaining('system user token was rejected'),
      expect.any(String),
    )
  })
})
