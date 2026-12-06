import type { Context } from '@deepseek-ai/cordis'
import { afterEach, describe, expect, it } from 'vitest'
import { decodeChange } from '../src/adapter.ts'
import type { MessageBody } from '../src/adapter.ts'
import {
  buttonReply,
  changeOf,
  listReply,
  mountWhatsapp,
  PHONE_NUMBER_ID,
  reactionMessage,
  templateButton,
  valueOf,
  WA_ID,
  WA_NAME,
} from './mount.ts'

const contexts: Context[] = []

afterEach(async () => {
  for (const ctx of contexts.splice(0)) await ctx.fiber.dispose()
})

/** Decode one message into the session it publishes. */
async function decodeOne(message: MessageBody) {
  const { ctx, bot } = await mountWhatsapp()
  contexts.push(ctx)
  const sessions = decodeChange(bot, changeOf(valueOf([message])))
  expect(sessions).toHaveLength(1)
  return sessions[0]!
}

describe('inbound interactions and reactions', () => {
  it('decodes a reply button as a button interaction', async () => {
    const session = await decodeOne(buttonReply('btn-1', 'Yes'))
    expect(session.type).toBe('interaction/button')
    expect(session.button).toMatchObject({
      id: 'btn-1',
      user: { id: WA_ID, name: WA_NAME },
      chat: { id: WA_ID, type: 'direct' },
      referrer: {
        waId: WA_ID,
        messageId: 'wamid.button',
        phoneNumberId: PHONE_NUMBER_ID,
      },
    })
  })

  it('decodes a list pick as a select interaction', async () => {
    const session = await decodeOne(listReply('row-1', 'Third option'))
    expect(session.type).toBe('interaction/select')
    expect(session.select).toMatchObject({
      id: 'row-1',
      values: ['Third option'],
      chat: { id: WA_ID, type: 'direct' },
    })
  })

  it('decodes a template quick reply as a button interaction named by its payload', async () => {
    const withPayload = await decodeOne(templateButton('stop-all', 'Stop'))
    expect(withPayload.type).toBe('interaction/button')
    expect(withPayload.button?.id).toBe('stop-all')
    const withoutPayload = await decodeOne(templateButton(undefined, 'Stop'))
    expect(withoutPayload.button?.id).toBe('Stop')
  })

  it('decodes an added reaction with its emoji, message and author', async () => {
    const session = await decodeOne(reactionMessage('wamid.earlier', '🎉'))
    expect(session.type).toBe('reaction-added')
    expect(session.reaction).toMatchObject({
      emoji: '🎉',
      message: { id: 'wamid.earlier', chat: { id: WA_ID, type: 'direct' } },
      user: { id: WA_ID, name: WA_NAME },
    })
  })

  it('decodes an empty emoji as a removed reaction', async () => {
    const session = await decodeOne(reactionMessage('wamid.earlier', ''))
    expect(session.type).toBe('reaction-removed')
    expect(session.reaction?.emoji).toBe('')
  })

  it('names the answered message from the interaction context', async () => {
    const session = await decodeOne(
      buttonReply('btn-1', 'Yes', { from: WA_ID, id: 'wamid.prompt' }),
    )
    expect(session.button?.message).toEqual({
      id: 'wamid.prompt',
      chat: { id: WA_ID, type: 'direct' },
    })
    // A reply without a context answers its own message.
    const bare = await decodeOne(buttonReply('btn-2', 'No'))
    expect(bare.button?.message?.id).toBe('wamid.button')
  })
})
