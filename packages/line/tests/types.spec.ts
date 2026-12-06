import { describe, expect, it } from 'vitest'
import { Internal } from '../src/adapter.ts'
import type { PushMessageRequest, WebhookEvent } from '../src/types/index.ts'
import { answering, bodyOf, hookApi, jsonAnswer, mountLine } from './mount.ts'

/**
 * The migrated `WebhookEvent` union covers the documented event families.
 *
 * The annotation is the test: a removed member fails to compile.
 */
const EVENT_TYPES: Record<WebhookEvent['type'], true> = {
  message: true,
  unsend: true,
  follow: true,
  unfollow: true,
  join: true,
  leave: true,
  memberJoined: true,
  memberLeft: true,
  postback: true,
  edit: true,
  beacon: true,
  accountLink: true,
  videoPlayComplete: true,
  delivery: true,
  module: true,
  botSuspended: true,
  botResumed: true,
  pnpDelivery: true,
  audienceMatch: true,
  activated: true,
  deactivated: true,
}

/** The wire methods the adapter itself calls. */
const USED_METHODS = [
  'getBotInfo',
  'pushMessage',
  'setWebhookEndpoint',
  'getWebhookEndpoint',
  'getGroupMembersIds',
  'getRoomMembersIds',
] as const

describe('the migrated event types', () => {
  it('covers every documented webhook event family', () => {
    expect(Object.keys(EVENT_TYPES)).toHaveLength(21)
    expect(EVENT_TYPES.edit).toBe(true)
  })
})

describe('the migrated REST surface', () => {
  it('keeps all 66 generated operations on the prototype', async () => {
    const { ctx, bot } = await mountLine()
    for (const name of USED_METHODS) {
      expect(
        typeof (bot.internal as unknown as Record<string, unknown>)[name],
      ).toBe('function')
    }
    expect(bot.internal).toBeInstanceOf(Internal)
    // 66 `(path, verb)` pairs of the generated route table.
    const methods = Object.getOwnPropertyNames(Internal.prototype).filter(
      (name) => name !== 'constructor' && name !== 'define',
    )
    expect(methods).toHaveLength(66)
    await ctx.fiber.dispose()
  })

  it('calls a POST endpoint with its documented path and JSON body', async () => {
    const { ctx, bot } = await mountLine()
    const calls = hookApi(
      ctx,
      answering({
        '/v2/bot/message/push': () =>
          jsonAnswer({ sentMessages: [{ id: 'sent-1' }] }),
      }),
    )
    const body: PushMessageRequest = {
      to: 'U1111111111111111111111111111111',
      messages: [{ type: 'text', text: 'hello' }],
    }
    const answer = await bot.internal.pushMessage(body)
    expect(answer.sentMessages[0]?.id).toBe('sent-1')
    expect(calls[0]!.method).toBe('POST')
    expect(calls[0]!.path).toBe('/v2/bot/message/push')
    expect(bodyOf(calls[0]!)).toEqual(body)
    await ctx.fiber.dispose()
  })

  it('puts a GET argument into the query string instead of the body', async () => {
    const { ctx, bot } = await mountLine()
    const calls = hookApi(
      ctx,
      answering({
        '/v2/bot/group/C2222222222222222222222222222222/members/ids': () =>
          jsonAnswer({ memberIds: [] }),
      }),
    )
    await bot.internal.getGroupMembersIds('C2222222222222222222222222222222', {
      start: 'cursor-1',
    })
    expect(calls[0]!.method).toBe('GET')
    expect(calls[0]!.query.get('start')).toBe('cursor-1')
    expect(calls[0]!.body).toBeUndefined()
    await ctx.fiber.dispose()
  })

  it('fills path parameters positionally and reports a wrong argument count', async () => {
    const { ctx, bot } = await mountLine()
    const calls = hookApi(
      ctx,
      answering({
        '/v2/bot/message/msg-1/content/preview': () => jsonAnswer({}),
      }),
    )
    await bot.internal.getMessageContentPreview('msg-1')
    expect(calls[0]!.path).toBe('/v2/bot/message/msg-1/content/preview')
    expect(calls[0]!.method).toBe('GET')
    await expect(
      Reflect.apply(bot.internal.getGroupMembersIds, bot.internal, [
        'C2222222222222222222222222222222',
        { start: 'a' },
        { start: 'b' },
      ]),
    ).rejects.toThrow('too many arguments')
    await ctx.fiber.dispose()
  })
})
