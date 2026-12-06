import { describe, expect, it } from 'vitest'
import { Internal, TimeoutError } from '../src/adapter.ts'
import { mountOneBot, recordActions } from './mount.ts'

describe('migrated action surface', () => {
  it('keeps the upstream action names and parameter order', async () => {
    const { ctx, bot } = await mountOneBot()
    const calls = recordActions(bot, (action) =>
      action === 'send_group_msg' ? { message_id: 7 } : {},
    )
    const messageId = await bot.internal.sendGroupMsg('200', 'hello', true)
    expect(messageId).toBe(7)
    expect(calls[0]).toEqual({
      action: 'send_group_msg',
      params: { group_id: 200, message: 'hello', auto_escape: true },
    })
    await ctx.fiber.dispose()
  })

  it('keeps get_msg, delete_msg and download_file on their actions', async () => {
    const { ctx, bot } = await mountOneBot()
    const calls = recordActions(bot, (action) =>
      action === 'download_file' ? { file: '/impl/a.pdf' } : {},
    )
    await bot.internal.getMsg('7')
    await bot.internal.deleteMsg('7')
    const path = await bot.internal.downloadFile('https://example.com/a.pdf')
    expect(path).toBe('/impl/a.pdf')
    expect(calls.map((call) => call.action)).toEqual([
      'get_msg',
      'delete_msg',
      'download_file',
    ])
    expect(calls[1]?.params).toEqual({ message_id: 7 })
    await ctx.fiber.dispose()
  })

  it('keeps the reaction action parameters', async () => {
    const { ctx, bot } = await mountOneBot()
    const calls = recordActions(bot)
    await bot.internal.setMsgEmojiLike('7', '128516', false)
    expect(calls[0]).toEqual({
      action: 'set_msg_emoji_like',
      params: { message_id: 7, emoji_id: 128516, set: false },
    })
    await ctx.fiber.dispose()
  })

  it('raises the upstream refusal with a numeric code', async () => {
    const { ctx, bot } = await mountOneBot()
    bot.internal._request = async () => ({
      status: 'failed',
      retcode: 1404,
      data: null,
    })
    const error = await bot.internal.deleteMsg('7').catch((reason) => reason)
    expect(error).toBeInstanceOf(Error)
    expect((error as { code?: unknown }).code).toBe(1404)
    expect((error as Error).message).toContain('retcode: 1404')
    await ctx.fiber.dispose()
  })

  it('keeps the upstream timeout error shape', () => {
    const error = new TimeoutError({ message_id: 7 }, 'delete_msg')
    expect(error).toBeInstanceOf(Error)
    expect(error.message).toContain('delete_msg')
    expect((error as { args?: unknown }).args).toEqual({ message_id: 7 })
    expect((error as { url?: unknown }).url).toBe('delete_msg')
  })

  it('registers the whole upstream action set on the prototype', () => {
    for (const name of [
      'sendGroupMsg',
      'sendPrivateMsg',
      'sendGroupForwardMsg',
      'deleteMsg',
      'getMsg',
      'getForwardMsg',
      'downloadFile',
      'uploadGroupFile',
      'uploadPrivateFile',
      'getGroupMemberList',
      'getLoginInfo',
      'setMsgEmojiLike',
      'setGroupKick',
      'setGroupBan',
    ]) {
      expect(typeof (Internal.prototype as Record<string, unknown>)[name]).toBe(
        'function',
      )
    }
  })
})
