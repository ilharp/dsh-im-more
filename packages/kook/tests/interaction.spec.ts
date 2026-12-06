import type { Context } from '@deepseek-ai/cordis'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { decodeEvent } from '../src/adapter.ts'
import { noticeEvent, mountKook } from './mount.ts'

const contexts: Context[] = []

afterEach(async () => {
  for (const ctx of contexts.splice(0)) await ctx.fiber.dispose()
})

/** A mounted bot plus its debug spy. */
async function mountForNotice() {
  const { ctx, bot } = await mountKook()
  contexts.push(ctx)
  return { ctx, bot, debug: vi.spyOn(ctx.logger, 'debug') }
}

describe('button clicks', () => {
  it('resolves a guild click from the notice body and reports the button id', async () => {
    const { bot } = await mountForNotice()
    const session = decodeEvent(
      bot,
      noticeEvent('message_btn_click', {
        value: 'b1',
        msg_id: 'm1',
        user_id: 'u1',
        target_id: 'channel-1',
        channel_id: 'channel-1',
        channel_type: 'GROUP',
        user_info: { id: 'u1', username: 'Ann' },
      }),
    )
    expect(session?.type).toBe('interaction/button')
    expect(session?.event.id).toBe('button:m1:u1:b1')
    expect(session?.button).toMatchObject({
      id: 'b1',
      user: { id: 'u1', name: 'Ann' },
      chat: { id: 'channel-1', type: 'group' },
      message: { id: 'm1', chat: { id: 'channel-1', type: 'group' } },
    })
  })

  it('treats a missing channel type with a target id as a guild click', async () => {
    const { bot } = await mountForNotice()
    const session = decodeEvent(
      bot,
      noticeEvent('message_btn_click', {
        value: 'b1',
        msg_id: 'm1',
        user_id: 'u1',
        target_id: 'channel-2',
        channel_id: '',
      }),
    )
    expect(session?.button?.chat).toEqual({ id: 'channel-2', type: 'group' })
  })

  it('resolves a direct click from its chat code', async () => {
    const { bot } = await mountForNotice()
    const session = decodeEvent(
      bot,
      noticeEvent('message_btn_click', {
        value: 'b1',
        msg_id: 'm1',
        user_id: 'u1',
        target_id: '',
        chat_code: 'c'.repeat(32),
      }),
    )
    expect(session?.button?.chat).toEqual({
      id: 'c'.repeat(32),
      type: 'direct',
    })
  })

  it('falls back to the user id when the click carries no user_info', async () => {
    const { bot } = await mountForNotice()
    const session = decodeEvent(
      bot,
      noticeEvent('message_btn_click', {
        value: 'b1',
        msg_id: 'm1',
        user_id: 'u9',
        channel_type: 'GROUP',
        channel_id: 'channel-1',
      }),
    )
    expect(session?.button?.user).toEqual({ id: 'u9' })
  })
})

describe('deletions', () => {
  it('reports a deleted guild message', async () => {
    const { bot } = await mountForNotice()
    const session = decodeEvent(
      bot,
      noticeEvent('deleted_message', {
        msg_id: 'm2',
        channel_id: 'channel-1',
      }),
    )
    expect(session?.type).toBe('message-deleted')
    expect(session?.event.id).toBe('delete:m2')
    expect(session?.event.deleted).toEqual({
      id: 'm2',
      chat: { id: 'channel-1', type: 'group' },
    })
  })

  it('reports a deleted direct message', async () => {
    const { bot } = await mountForNotice()
    const session = decodeEvent(
      bot,
      noticeEvent('deleted_private_message', {
        msg_id: 'm3',
        chat_code: 'd'.repeat(32),
      }),
    )
    expect(session?.event.deleted).toEqual({
      id: 'm3',
      chat: { id: 'd'.repeat(32), type: 'direct' },
    })
  })
})

describe('reactions', () => {
  it('reports an added reaction with its chat and emoji', async () => {
    const { bot } = await mountForNotice()
    const session = decodeEvent(
      bot,
      noticeEvent('added_reaction', {
        msg_id: 'm4',
        user_id: 'u2',
        channel_id: 'channel-1',
        emoji: { id: 'e1' },
      }),
    )
    expect(session?.type).toBe('reaction-added')
    expect(session?.event.id).toBe('reaction:add:m4:u2:e1')
    expect(session?.event.reaction).toEqual({
      message: { id: 'm4', chat: { id: 'channel-1', type: 'group' } },
      emoji: 'e1',
      user: { id: 'u2' },
    })
  })

  it('reports a removed direct reaction', async () => {
    const { bot } = await mountForNotice()
    const session = decodeEvent(
      bot,
      noticeEvent('private_deleted_reaction', {
        msg_id: 'm5',
        user_id: 'u3',
        chat_code: 'e'.repeat(32),
        emoji: { id: 'e2' },
      }),
    )
    expect(session?.type).toBe('reaction-removed')
    expect(session?.event.id).toBe('reaction:remove:m5:u3:e2')
    expect(session?.event.reaction?.message.chat).toEqual({
      id: 'e'.repeat(32),
      type: 'direct',
    })
  })
})

describe('dropped system events', () => {
  it('drops an edited-message event with a debug line', async () => {
    const { bot, debug } = await mountForNotice()
    expect(
      decodeEvent(
        bot,
        noticeEvent('updated_message', {
          msg_id: 'm6',
          channel_id: 'channel-1',
        }),
      ),
    ).toBeUndefined()
    expect(debug).toHaveBeenCalled()
  })

  it('drops an unknown system event with a debug line', async () => {
    const { bot, debug } = await mountForNotice()
    expect(
      decodeEvent(bot, noticeEvent('joined_channel', { id: 'channel-1' })),
    ).toBeUndefined()
    expect(debug).toHaveBeenCalled()
  })
})
