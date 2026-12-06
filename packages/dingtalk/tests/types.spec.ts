import { describe, expect, it } from 'vitest'
import { Internal } from '../src/adapter.ts'
import type { DingtalkDraft, DingtalkPayload } from '../src/adapter.ts'
import type { Message, SendMessageData } from '../src/types/index.ts'
import {
  answering,
  bodyOf,
  hookApi,
  jsonAnswer,
  mountDingtalk,
} from './mount.ts'

/**
 * The migrated `Message` union covers exactly the six msgtypes the robot receives.
 *
 * The annotation is the test: a seventh member, or a missing one, fails to compile.
 */
const MSG_TYPES: Record<Message['msgtype'], true> = {
  text: true,
  richText: true,
  picture: true,
  file: true,
  audio: true,
  video: true,
}

/**
 * The migrated send templates are exactly the ones the platform documents.
 *
 * The annotation is the test: a renamed or removed template fails to compile.
 */
const TEMPLATES: Record<keyof SendMessageData, true> = {
  sampleText: true,
  sampleMarkdown: true,
  sampleImageMsg: true,
  sampleLink: true,
  sampleAudio: true,
  sampleFile: true,
  sampleVideo: true,
}

/** The wire methods the adapter itself calls, on the inherited typed surface. */
const USED_METHODS = [
  'getAccessToken',
  'orgGroupSend',
  'batchSendOTO',
  'orgGroupRecall',
  'batchRecallOTO',
  'robotMessageFileDownload',
] as const

describe('the migrated message types', () => {
  it('covers the six received msgtypes', () => {
    expect(Object.keys(MSG_TYPES)).toEqual([
      'text',
      'richText',
      'picture',
      'file',
      'audio',
      'video',
    ])
  })

  it('keeps the documented send templates', () => {
    expect(Object.keys(TEMPLATES)).toHaveLength(7)
    expect(TEMPLATES.sampleMarkdown).toBe(true)
    expect(TEMPLATES.sampleFile).toBe(true)
  })

  it('types a payload of each kind with its template key', () => {
    const text: DingtalkPayload = {
      kind: 'text',
      msgKey: 'sampleMarkdown',
      msgParam: { title: 't', text: 'x' },
    }
    const file: DingtalkDraft = {
      kind: 'media',
      media: {
        kind: 'file',
        ref: {
          kind: 'file',
          src: 'https://example.com/a.bin',
          meta: {},
        } as never,
      },
    }
    expect(Object.keys(TEMPLATES)).toContain(text.msgKey)
    expect(file.kind).toBe('media')
  })
})

describe('the migrated REST surface', () => {
  it('registers the routes on the prototype at import time', async () => {
    const { ctx, bot } = await mountDingtalk()
    for (const name of USED_METHODS) {
      expect(
        typeof (bot.internal as unknown as Record<string, unknown>)[name],
      ).toBe('function')
    }
    expect(bot.internal).toBeInstanceOf(Internal)
    await ctx.fiber.dispose()
  })

  it('calls a generated endpoint through invoke with its documented path and body', async () => {
    const { ctx, bot } = await mountDingtalk()
    const calls = hookApi(
      ctx,
      answering({
        '/v1.0/card/instances': () =>
          jsonAnswer({ success: true, result: 'card-1' }),
      }),
    )
    const answer = await bot.internal.createCard({
      cardTemplateId: 'tpl-1',
      outTrackId: 'track-1',
      cardData: { cardParamMap: {} },
    })
    expect(answer.result).toBe('card-1')
    expect(calls[1]!.path).toBe('/v1.0/card/instances')
    expect(calls[1]!.method).toBe('POST')
    expect(bodyOf(calls[1]!)).toEqual({
      cardTemplateId: 'tpl-1',
      outTrackId: 'track-1',
      cardData: { cardParamMap: {} },
    })
    await ctx.fiber.dispose()
  })

  it('puts a GET argument into the query string instead of the body', async () => {
    const { ctx, bot } = await mountDingtalk()
    const calls = hookApi(
      ctx,
      answering({
        '/v1.0/robot/oToMessages/readStatus': () =>
          jsonAnswer({ sendStatus: 'read', messageReadInfoList: [] }),
      }),
    )
    await bot.internal.batchOTOQuery({
      robotCode: 'dingtest',
      processQueryKey: 'pq-1',
    })
    expect(calls[1]!.method).toBe('GET')
    expect(calls[1]!.query.get('robotCode')).toBe('dingtest')
    expect(calls[1]!.query.get('processQueryKey')).toBe('pq-1')
    expect(calls[1]!.body).toBeUndefined()
    await ctx.fiber.dispose()
  })

  it('adds the legacy method and access token to an old-API call', async () => {
    const { ctx, bot } = await mountDingtalk()
    const calls = hookApi(
      ctx,
      answering({
        '/gettoken': () =>
          jsonAnswer({
            errcode: 0,
            access_token: 'app-token',
            expires_in: 7_200,
          }),
      }),
    )
    const answer = await bot.internal.oapiGettoken({
      appkey: 'dingtest',
      appsecret: 'secret',
    })
    expect(answer.errcode).toBe(0)
    expect(calls[1]!.method).toBe('GET')
    expect(calls[1]!.path).toBe('/gettoken')
    expect(calls[1]!.query.get('method')).toBe('GET')
    expect(calls[1]!.query.get('access_token')).toBe('token-1')
    expect(calls[1]!.query.get('appkey')).toBe('dingtest')
    await ctx.fiber.dispose()
  })
})
