import type { Context } from '@deepseek-ai/cordis'
import { afterEach, describe, expect, it, vi } from 'vitest'
import {
  ROOM_ID,
  SELF_ID,
  matrixEvent,
  memberEvent,
  messageEvent,
  mountMatrix,
  textEvent,
} from './mount.ts'

const contexts: Context[] = []

afterEach(async () => {
  for (const ctx of contexts.splice(0)) await ctx.fiber.dispose()
})

/** Mount one bot for a decode test. */
async function mounted() {
  const mounted = await mountMatrix()
  contexts.push(mounted.ctx)
  return mounted
}

describe('inbound event dispatch', () => {
  it('decodes text, emote and notice messages', async () => {
    const { bot } = await mounted()
    for (const msgtype of ['m.text', 'm.emote', 'm.notice']) {
      const session = await bot.decode(
        messageEvent({ msgtype, body: `${msgtype} body` }),
      )
      expect(session!.type).toBe('message')
      expect(session!.message!.content.children[0]).toMatchObject({
        type: 'text',
      })
      expect(session!.message!.content).toBeDefined()
    }
  })

  it('uses the plain body when the format is not html', async () => {
    const { bot } = await mounted()
    const session = await bot.decode(
      messageEvent({
        msgtype: 'm.text',
        body: 'plain & simple',
        formatted_body: '<p>ignored</p>',
      }),
    )
    expect(session!.message!.content.children[0]).toMatchObject({
      type: 'text',
      attrs: { content: 'plain & simple' },
    })
  })

  it('decodes image, file, audio and video media', async () => {
    const { bot } = await mounted()
    const image = await bot.decode(
      messageEvent({
        msgtype: 'm.image',
        body: 'photo.png',
        url: 'mxc://srv/i1',
        info: { w: 20, h: 10 },
      }),
    )
    expect(image!.message!.content.children[0]).toMatchObject({
      type: 'img',
      attrs: { alt: 'photo.png', width: 20, height: 10 },
    })
    const file = await bot.decode(
      messageEvent({
        msgtype: 'm.file',
        body: 'report.pdf',
        filename: 'report.pdf',
        url: 'mxc://srv/f1',
      }),
    )
    expect(file!.message!.content.children[0]).toMatchObject({
      type: 'file',
      attrs: { name: 'report.pdf' },
    })
    const audio = await bot.decode(
      messageEvent({
        msgtype: 'm.audio',
        body: 'voice.opus',
        url: 'mxc://srv/a1',
        info: { duration: 3_000 },
      }),
    )
    expect(audio!.message!.content.children[0]).toMatchObject({
      type: 'audio',
      attrs: { name: 'voice.opus', duration: 3_000 },
    })
    const video = await bot.decode(
      messageEvent({
        msgtype: 'm.video',
        body: 'clip.mp4',
        url: 'mxc://srv/v1',
        info: { duration: 12_000 },
      }),
    )
    expect(video!.message!.content.children[0]).toMatchObject({
      type: 'video',
      attrs: { name: 'clip.mp4', duration: 12_000 },
    })
  })

  it('drops a location and an unknown msgtype', async () => {
    const { bot } = await mounted()
    expect(
      await bot.decode(
        messageEvent({
          msgtype: 'm.location',
          body: 'here',
          geo_uri: 'geo:1,2',
        }),
      ),
    ).toBeUndefined()
    expect(
      await bot.decode(messageEvent({ msgtype: 'm.something_new', body: 'x' })),
    ).toBeUndefined()
  })

  it('drops an edited message', async () => {
    const { bot } = await mounted()
    const session = await bot.decode(
      textEvent('new', { 'm.new_content': { msgtype: 'm.text', body: 'new' } }),
    )
    expect(session).toBeUndefined()
  })

  it('decodes a redaction whose target is on the event', async () => {
    const { bot } = await mounted()
    const session = await bot.decode(
      matrixEvent({
        type: 'm.room.redaction',
        event_id: '$redaction',
        redacts: '$target',
        content: {},
      }),
    )
    expect(session!.type).toBe('message-deleted')
    expect(session!.event.deleted).toMatchObject({
      id: '$target',
      chat: { id: ROOM_ID },
    })
  })

  it('decodes a room-v11 redaction whose target is in content', async () => {
    const { bot } = await mounted()
    const session = await bot.decode(
      matrixEvent({
        type: 'm.room.redaction',
        event_id: '$redaction',
        content: { redacts: '$target' },
      }),
    )
    expect(session!.event.deleted?.id).toBe('$target')
  })

  it('decodes a reaction with its annotation key', async () => {
    const { bot } = await mounted()
    const session = await bot.decode(
      matrixEvent({
        type: 'm.reaction',
        event_id: '$reaction',
        content: {
          'm.relates_to': {
            rel_type: 'm.annotation',
            event_id: '$target',
            key: '👍',
          },
        },
      }),
    )
    expect(session!.type).toBe('reaction-added')
    expect(session!.event.reaction).toMatchObject({
      message: { id: '$target', chat: { id: ROOM_ID } },
      emoji: '👍',
      user: { id: '@alice:matrix.test' },
    })
  })

  it('drops a reaction without an m.annotation relation', async () => {
    const { bot } = await mounted()
    const session = await bot.decode(
      matrixEvent({
        type: 'm.reaction',
        content: {
          'm.relates_to': {
            rel_type: 'm.thread',
            event_id: '$target',
            key: 'x',
          },
        },
      }),
    )
    expect(session).toBeUndefined()
  })

  it('updates the room cache from state events without publishing sessions', async () => {
    const { ctx, bot } = await mounted()
    const warn = vi.spyOn(ctx.logger, 'warn')
    expect(
      await bot.decode(
        memberEvent('@alice:matrix.test', 'join', {
          content: { membership: 'join', displayname: 'Alice' },
        }),
      ),
    ).toBeUndefined()
    expect(bot.rooms.displayNameOf(ROOM_ID, '@alice:matrix.test')).toBe('Alice')
    await bot.decode(
      matrixEvent({
        type: 'm.room.name',
        state_key: '',
        content: { name: 'Renamed' },
      }),
    )
    expect(bot.rooms.nameOf(ROOM_ID)).toBe('Renamed')
    await bot.decode(
      matrixEvent({
        type: 'm.room.encryption',
        state_key: '',
        content: { algorithm: 'x' },
      }),
    )
    expect(bot.rooms.isEncrypted(ROOM_ID)).toBe(true)
    expect(warn).toHaveBeenCalled()
    expect(
      await bot.decode(
        matrixEvent({ type: 'm.room.encrypted', content: { algorithm: 'x' } }),
      ),
    ).toBeUndefined()
    const empty = await bot.decode(
      messageEvent({ msgtype: 'm.text', body: '' }),
    )
    expect(empty!.message!.content.children[0]).toMatchObject({
      type: 'raw',
      attrs: { platform: 'matrix' },
    })
    expect(SELF_ID).toBe(bot.selfId)
  })
})
