import type { Context } from '@deepseek-ai/cordis'
import { afterEach, describe, expect, it } from 'vitest'
import { decodeMessage } from '../src/adapter.ts'
import type { WecomCardReferrer } from '../src/adapter.ts'
import {
  AGENT_ID,
  messageFields,
  mountWecom,
  TIMESTAMP,
  USER_ID,
} from './mount.ts'

const contexts: Context[] = []

afterEach(async () => {
  for (const ctx of contexts.splice(0)) await ctx.fiber.dispose()
})

/** Decode one card click of a fixture. */
async function decodeClick(overrides: Record<string, string> = {}) {
  const { ctx, bot } = await mountWecom()
  contexts.push(ctx)
  const fields = messageFields({
    MsgType: 'event',
    Event: 'template_card_event',
    EventKey: 'btn-stop',
    TaskId: 'task-1',
    CardType: 'button_interaction',
    ResponseCode: 'resp-1',
    ...overrides,
  })
  // A click carries no message id of its own.
  delete fields.MsgId
  const session = decodeMessage(bot, fields)
  if (session === undefined) throw new Error('the click did not decode')
  return { session, fields }
}

describe('a template card click', () => {
  it('becomes an interaction/button session with a composed id', async () => {
    const { session } = await decodeClick()
    expect(session.type).toBe('interaction/button')
    expect(session.event.id).toBe(`task-1:btn-stop:${TIMESTAMP}`)
    expect(session.timestamp).toBe(TIMESTAMP * 1_000)
  })

  it('carries the button key as the callback id and no payload of its own', async () => {
    const { session } = await decodeClick()
    expect(session.button!.id).toBe('btn-stop')
    expect(session.button!.data).toBeUndefined()
  })

  it('names the clicking member as the user and the direct chat as the conversation', async () => {
    const { session } = await decodeClick()
    expect(session.button!.user).toEqual({ id: USER_ID, isBot: false })
    expect(session.button!.chat).toEqual({ id: USER_ID, type: 'direct' })
  })

  it('keeps the card context in the referrer', async () => {
    const { session } = await decodeClick()
    const referrer = session.button!.referrer as WecomCardReferrer
    expect(referrer).toEqual({
      taskId: 'task-1',
      cardType: 'button_interaction',
      responseCode: 'resp-1',
      userId: USER_ID,
      agentId: AGENT_ID,
    })
  })

  it('claims no message and no answer, because the click carries neither', async () => {
    const { session } = await decodeClick()
    expect(session.button!.message).toBeUndefined()
    expect(session.button!.respond).toBeUndefined()
    expect(session.button!.time).toBeGreaterThan(0)
  })

  it('ignores the selected items of a voting card', async () => {
    const { session } = await decodeClick({
      CardType: 'vote_interaction',
      SelectedItems: '{"question_key":"q1","option_ids":["o1"]}',
    })
    expect(session.button!.id).toBe('btn-stop')
    expect((session.button!.referrer as WecomCardReferrer).cardType).toBe(
      'vote_interaction',
    )
  })

  it('keeps the decrypted fields as the raw payload', async () => {
    const { session, fields } = await decodeClick()
    expect(session.event.raw).toEqual(fields)
  })
})
