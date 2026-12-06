import type { Context } from '@deepseek-ai/cordis'
import { afterEach, describe, expect, it } from 'vitest'
import { GATEWAY_URL, mountOnline, mountPlugin } from './fixtures.ts'
import type { Call, Mounted } from './fixtures.ts'

const contexts: Context[] = []

afterEach(async () => {
  for (const ctx of contexts.splice(0)) await ctx.fiber.dispose()
})

function track(mounted: Mounted): Mounted {
  contexts.push(mounted.ctx)
  return mounted
}

/** One call by method and path. */
function call(
  calls: readonly Call[],
  method: string,
  path: string,
): Call | undefined {
  return calls.find((item) => item.method === method && item.path === path)
}

describe('the generated API surface', () => {
  it('routes the read, write and delete endpoints of a message', async () => {
    const mounted = track(await mountOnline())
    await mounted.bot.internal.getChannelMessage('200', '900')
    expect(
      call(mounted.calls, 'GET', '/channels/200/messages/900'),
    ).toBeDefined()
    await mounted.bot.internal.createMessage('200', { content: 'hi' })
    expect(call(mounted.calls, 'POST', '/channels/200/messages')?.body).toEqual(
      { content: 'hi' },
    )
    await mounted.bot.internal.editMessage('200', '900', { content: 'edited' })
    expect(
      call(mounted.calls, 'PATCH', '/channels/200/messages/900')?.body,
    ).toEqual({ content: 'edited' })
    await mounted.bot.internal.deleteMessage('200', '900')
    expect(
      call(mounted.calls, 'DELETE', '/channels/200/messages/900'),
    ).toBeDefined()
  })

  it('sends the gateway lookup, the interaction response and the member page', async () => {
    const mounted = track(await mountOnline())
    const gateway = await mounted.bot.internal.getGatewayBot()
    expect(gateway.url).toBe(GATEWAY_URL)
    await mounted.bot.internal.createInteractionResponse('700', 'token', {
      type: 6,
    })
    expect(
      call(mounted.calls, 'POST', '/interactions/700/token/callback')?.body,
    ).toEqual({ type: 6 })
    await mounted.bot.internal.listGuildMembers('300', {
      limit: 3,
      after: '10002',
    })
    const members = call(mounted.calls, 'GET', '/guilds/300/members')
    expect(members?.query.get('limit')).toBe('3')
    expect(members?.query.get('after')).toBe('10002')
  })

  it('keeps every method of the migrated type tree callable', async () => {
    const mounted = track(await mountPlugin())
    const internal = mounted.bot.internal as unknown as Record<string, unknown>
    for (const method of [
      'getChannel',
      'getGuild',
      'getUser',
      'getCurrentUser',
      'createReaction',
      'deleteOwnReaction',
      'createWebhook',
      'getChannelWebhooks',
      'startThreadFromMessage',
      'listGuildMembers',
      'bulkOverwriteGlobalApplicationCommands',
      'modifyChannel',
      'getGateway',
      'getGatewayBot',
    ]) {
      expect(typeof internal[method], method).toBe('function')
    }
  })
})
