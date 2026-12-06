import type { Context } from '@deepseek-ai/cordis'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { decodeDispatch } from '../src/decode.ts'
import {
  componentInteraction,
  failure,
  mountPlugin,
  waitFor,
} from './fixtures.ts'
import type { Mounted } from './fixtures.ts'

const contexts: Context[] = []

afterEach(async () => {
  vi.restoreAllMocks()
  for (const ctx of contexts.splice(0)) await ctx.fiber.dispose()
})

function track(mounted: Mounted): Mounted {
  contexts.push(mounted.ctx)
  return mounted
}

describe('component interactions', () => {
  it('acknowledges the interaction before it is delivered', async () => {
    const mounted = track(await mountPlugin())
    const session = await decodeDispatch(
      mounted.bot,
      componentInteraction({}) as never,
    )
    const acknowledge = mounted.calls.find(
      (call) => call.path === '/interactions/700/interaction-token/callback',
    )
    expect(acknowledge?.method).toBe('POST')
    // Type 6 is DEFERRED_UPDATE_MESSAGE: the click is acknowledged, the message is updated later.
    expect(acknowledge?.body).toEqual({ type: 6 })
    expect(session?.type).toBe('interaction/button')
  })

  it('decodes a button click with its control id and the message it belongs to', async () => {
    const mounted = track(await mountPlugin())
    const session = await decodeDispatch(
      mounted.bot,
      componentInteraction({
        custom_id: 'btn-stop',
        component_type: 2,
      }) as never,
    )
    const button = session!.button!
    expect(session!.event.id).toBe('interaction:700')
    expect(button.id).toBe('btn-stop')
    expect(button.message).toEqual({
      id: '900',
      chat: { id: '200', type: 'group' },
    })
    expect(button.user).toEqual({ id: '10002', name: 'alice', isBot: false })
    expect(button.chat).toEqual({ id: '200', type: 'group' })
    expect(button.bot).toBe(mounted.bot)
    expect(button.referrer).toEqual({
      channelId: '200',
      messageId: '900',
      guildId: '300',
    })
    // The platform has no toast: the click is answered by the acknowledgement, not by `respond`.
    expect(button.respond).toBeUndefined()
  })

  it('decodes a string select click with its chosen values', async () => {
    const mounted = track(await mountPlugin())
    const session = await decodeDispatch(
      mounted.bot,
      componentInteraction({
        custom_id: 'sel-size',
        component_type: 3,
        values: ['s'],
      }) as never,
    )
    expect(session?.type).toBe('interaction/select')
    expect(session!.select).toMatchObject({
      id: 'sel-size',
      values: ['s'],
      chat: { id: '200', type: 'group' },
      message: { id: '900', chat: { id: '200', type: 'group' } },
    })
  })

  it('decodes every select component type Discord reports', async () => {
    const mounted = track(await mountPlugin())
    for (const componentType of [3, 5, 6, 7, 8]) {
      const session = await decodeDispatch(
        mounted.bot,
        componentInteraction({
          custom_id: `sel-${componentType}`,
          component_type: componentType,
          values: ['a', 'b'],
        }) as never,
      )
      expect(session?.type, `component type ${componentType}`).toBe(
        'interaction/select',
      )
      expect(session!.select?.values).toEqual(['a', 'b'])
    }
  })

  it('delivers the click even when the acknowledgement fails', async () => {
    const warns: string[] = []
    const mounted = track(
      await mountPlugin({
        answer: async (call) => {
          if (call.path === '/interactions/700/interaction-token/callback') {
            return failure(
              400,
              40060,
              'Interaction has already been acknowledged',
            )
          }
          return undefined
        },
      }),
    )
    const warn = vi
      .spyOn(mounted.ctx.logger, 'warn')
      .mockImplementation((...args: unknown[]) => {
        warns.push(args.map(String).join(' '))
      })
    const session = await decodeDispatch(
      mounted.bot,
      componentInteraction({}) as never,
    )
    expect(session?.type).toBe('interaction/button')
    expect(warn).toHaveBeenCalled()
    expect(
      warns.some((line) => line.includes('acknowledging interaction')),
    ).toBe(true)
  })

  it('drops an application command and a modal submit', async () => {
    const mounted = track(await mountPlugin())
    const command = await decodeDispatch(mounted.bot, {
      op: 0,
      t: 'INTERACTION_CREATE',
      s: 2,
      d: {
        ...componentInteraction({}).d,
        type: 2,
        data: { id: '1', name: 'stop', type: 1 },
      },
    } as never)
    expect(command).toBeUndefined()
    const modal = await decodeDispatch(mounted.bot, {
      op: 0,
      t: 'INTERACTION_CREATE',
      s: 3,
      d: {
        ...componentInteraction({}).d,
        type: 5,
        data: { custom_id: 'x', components: [] },
      },
    } as never)
    expect(modal).toBeUndefined()
    expect(mounted.calls.some((call) => call.path.includes('/callback'))).toBe(
      false,
    )
  })

  it('reports a click in a direct message without a guild id', async () => {
    const mounted = track(await mountPlugin())
    const base = componentInteraction({})
    const session = await decodeDispatch(mounted.bot, {
      op: 0,
      t: 'INTERACTION_CREATE',
      s: 2,
      d: {
        ...base.d,
        guild_id: undefined,
        member: undefined,
        user: { id: '10002', username: 'alice', discriminator: '0' },
      },
    } as never)
    expect(session!.button!.chat).toEqual({ id: '200', type: 'direct' })
    expect(session!.button!.referrer).toEqual({
      channelId: '200',
      messageId: '900',
    })
    expect(session!.button!.user.id).toBe('10002')
  })

  it('delivers the click through the gateway to the host', async () => {
    const mounted = track(await mountPlugin())
    const clicks: string[] = []
    mounted.ctx.on('interaction/button', (session) => {
      clicks.push(session.button?.id ?? '')
    })
    const session = await decodeDispatch(
      mounted.bot,
      componentInteraction({ custom_id: 'btn-stop' }) as never,
    )
    await mounted.bot.receive(session!)
    await waitFor(() => clicks.length === 1, 'the click')
    expect(clicks).toEqual(['btn-stop'])
  })
})
