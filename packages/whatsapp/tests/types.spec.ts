import { describe, expect, it } from 'vitest'
import { Internal, SUPPORTED_MEDIA } from '../src/adapter.ts'
import type { SendMessage } from '../src/adapter.ts'
import { bodyOf, hookApi, jsonAnswer, mountWhatsapp } from './mount.ts'

/** The methods the migrated platform map keeps. */
const METHODS = [
  'getMedia',
  'getPhoneNumbers',
  'messageReaction',
  'sendMessage',
  'uploadMedia',
] as const

describe('the migrated API map', () => {
  it('keeps all five platform methods', async () => {
    const { ctx, bot } = await mountWhatsapp()
    for (const name of METHODS) {
      expect(
        typeof (bot.internal as unknown as Record<string, unknown>)[name],
      ).toBe('function')
    }
    expect(bot.internal).toBeInstanceOf(Internal)
    const names = Object.getOwnPropertyNames(Internal.prototype)
      .filter((name) => name !== 'constructor')
      .sort()
    expect(names).toEqual([...METHODS].sort())
    await ctx.fiber.dispose()
  })

  it('posts a message to the number the bot speaks for', async () => {
    const { ctx, bot } = await mountWhatsapp()
    const calls = hookApi(ctx, (call) =>
      call.path === `/${bot.selfId}/messages`
        ? jsonAnswer({ messages: [{ id: 'wamid.sent' }] })
        : Promise.reject(new Error(`unexpected ${call.path}`)),
    )
    const payload: SendMessage = {
      messaging_product: 'whatsapp',
      recipient_type: 'individual',
      to: '15550001111',
      type: 'text',
      text: { body: 'hello' },
    }
    const answer = await bot.internal.sendMessage(bot.selfId, payload)
    expect(answer.messages[0]?.id).toBe('wamid.sent')
    expect(calls[0]!.method).toBe('POST')
    expect(calls[0]!.path).toBe(`/${bot.selfId}/messages`)
    expect(bodyOf(calls[0]!)).toEqual(payload)
    await ctx.fiber.dispose()
  })

  it('keeps the documented media whitelist verbatim', () => {
    expect(SUPPORTED_MEDIA).toEqual([
      'audio/aac',
      'audio/mp4',
      'audio/mpeg',
      'audio/amr',
      'audio/ogg',
      'audio/opus',
      'application/vnd.ms-powerpoint',
      'application/msword',
      'application/vnd.openxmlformats-officedocument.wordprocessingml.document',
      'application/vnd.openxmlformats-officedocument.presentationml.presentation',
      'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet',
      'application/pdf',
      'text/plain',
      'application/vnd.ms-excel',
      'image/jpeg',
      'image/png',
      'image/webp',
      'video/mp4',
      'video/3gpp',
    ])
    expect(SUPPORTED_MEDIA).toHaveLength(19)
  })
})
