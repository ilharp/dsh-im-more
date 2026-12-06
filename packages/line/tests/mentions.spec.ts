import type { Context } from '@deepseek-ai/cordis'
import { afterEach, describe, expect, it } from 'vitest'
import { decodeEvent } from '../src/adapter.ts'
import type { TextEventMessage } from '../src/types/index.ts'
import {
  groupSource,
  GROUP_ID,
  messageEvent,
  mountLine,
  SELF_ID,
  textMessage,
  USER_ID,
} from './mount.ts'

const contexts: Context[] = []

afterEach(async () => {
  for (const ctx of contexts.splice(0)) await ctx.fiber.dispose()
})

/** One text message with the given mentionees, mentioning `@Alice` at position 0. */
function mentioned(
  mentionees: NonNullable<
    NonNullable<TextEventMessage['mention']>
  >['mentionees'],
): TextEventMessage {
  return textMessage('@Alice hi', { mention: { mentionees } })
}

describe('inbound mentions', () => {
  it('takes the platform isSelf flag as the mention of the bot', async () => {
    const { ctx, bot } = await mountLine()
    contexts.push(ctx)
    const session = decodeEvent(
      bot,
      messageEvent(
        mentioned([
          { index: 0, length: 6, type: 'user', userId: USER_ID, isSelf: true },
        ]),
      ),
    )
    expect(session?.message?.mentions.self).toBe(true)
  })

  it('does not fall back to the id when the payload says isSelf is false', async () => {
    const { ctx, bot } = await mountLine()
    contexts.push(ctx)
    const session = decodeEvent(
      bot,
      messageEvent(
        mentioned([
          {
            index: 0,
            length: 6,
            type: 'user',
            userId: SELF_ID,
            isSelf: false,
          },
        ]),
      ),
    )
    expect(session?.message?.mentions.self).toBe(false)
  })

  it('falls back to the bot id when the payload carries no isSelf', async () => {
    const { ctx, bot } = await mountLine()
    contexts.push(ctx)
    const session = decodeEvent(
      bot,
      messageEvent(
        mentioned([{ index: 0, length: 6, type: 'user', userId: SELF_ID }]),
      ),
    )
    expect(session?.message?.mentions.self).toBe(true)
  })

  it('reports a mention of everyone', async () => {
    const { ctx, bot } = await mountLine()
    contexts.push(ctx)
    const session = decodeEvent(
      bot,
      messageEvent(
        textMessage('@All hi', {
          mention: { mentionees: [{ index: 0, length: 4, type: 'all' }] },
        }),
      ),
    )
    expect(session?.message?.mentions).toMatchObject({
      self: false,
      all: true,
      users: [],
    })
  })

  it('collects the users a message mentions, with their ids', async () => {
    const { ctx, bot } = await mountLine()
    contexts.push(ctx)
    const session = decodeEvent(
      bot,
      messageEvent(
        textMessage('@Alice and @Bob', {
          mention: {
            mentionees: [
              { index: 0, length: 6, type: 'user', userId: 'Ualice' },
              { index: 11, length: 4, type: 'user' },
              { index: 13, length: 2, type: 'all' },
            ],
          },
        }),
      ),
    )
    expect(session?.message?.mentions.users).toEqual([
      { id: 'Ualice', name: 'Alice' },
    ])
  })

  it('collapses a group sender the payload does not name to anonymous', async () => {
    const { ctx, bot } = await mountLine()
    contexts.push(ctx)
    const session = decodeEvent(
      bot,
      messageEvent(textMessage('hi'), groupSource(GROUP_ID, null)),
    )
    expect(session?.message?.sender).toEqual({ id: 'anonymous' })
  })

  it('reports no mention when the message carries no mention object', async () => {
    const { ctx, bot } = await mountLine()
    contexts.push(ctx)
    const session = decodeEvent(bot, messageEvent(textMessage('hi')))
    expect(session?.message?.mentions).toEqual({
      self: false,
      all: false,
      users: [],
    })
  })
})
