import type { Context } from '@deepseek-ai/cordis'
import {
  PartialSendError,
  PlatformError,
} from '@deepseek-ai/cordis-plugin-im-core'
import { h } from '@deepseek-ai/satori-element'
import { afterEach, describe, expect, it } from 'vitest'
import {
  answering,
  bodyOf,
  callsTo,
  hookApi,
  jsonAnswer,
  mountWecom,
  TARGET,
  USER_ID,
} from './mount.ts'
import type { ApiCall } from './mount.ts'

const contexts: Context[] = []

afterEach(async () => {
  for (const ctx of contexts.splice(0)) await ctx.fiber.dispose()
})

const GET_TOKEN = '/cgi-bin/gettoken'
const UPLOAD = '/cgi-bin/media/upload'
const SEND = '/cgi-bin/message/send'

/** The platform stand-in: a token, an upload and a send the caller controls. */
function platform(
  send: (call: ApiCall) => Response | Promise<Response> = () =>
    jsonAnswer({ errcode: 0, msgid: 'msg-1' }),
) {
  return answering({
    [GET_TOKEN]: () =>
      jsonAnswer({ errcode: 0, access_token: 'token-1', expires_in: 7_200 }),
    [UPLOAD]: () =>
      jsonAnswer({
        errcode: 0,
        media_id: 'media-1',
        created_at: 1_700_000_000,
      }),
    [SEND]: send,
  })
}

/** One mounted adapter with the platform hook in place. */
async function mount(send?: (call: ApiCall) => Response | Promise<Response>) {
  const mounted = await mountWecom({}, { realUpload: true })
  contexts.push(mounted.ctx)
  const calls = hookApi(mounted.ctx, platform(send))
  return { ...mounted, calls, sends: () => callsTo(calls, SEND) }
}

/** The image of a data source, which needs no network of its own. */
const IMAGE = h('img', { src: 'data:image/png;base64,iVBORw0KGgo=' })

describe('the markdown body', () => {
  it('sends the recipient, the numeric application id and the body', async () => {
    const { bot, sends } = await mount()
    await bot.send(TARGET, h('p', 'hello'))
    expect(sends()).toHaveLength(1)
    expect(bodyOf(sends()[0]!)).toEqual({
      touser: USER_ID,
      agentid: 218,
      msgtype: 'markdown',
      markdown: { content: 'hello' },
    })
    expect(typeof bodyOf(sends()[0]!).agentid).toBe('number')
  })
})

describe('the media body', () => {
  it('sends the uploaded media id under its own msgtype', async () => {
    const { bot, sends } = await mount()
    await bot.send(TARGET, IMAGE)
    expect(bodyOf(sends()[0]!)).toEqual({
      touser: USER_ID,
      agentid: 218,
      msgtype: 'image',
      image: { media_id: 'media-1' },
    })
  })
})

describe('the card body', () => {
  it('sends one button_interaction card with callback and jump buttons', async () => {
    const { bot, sends } = await mount()
    await bot.send(TARGET, [
      h('p', 'pick'),
      h('button', { type: 'action', id: 'btn-go' }, 'Go'),
      h('button', { type: 'link', href: 'https://example.com/open' }, 'Open'),
    ])
    const card = bodyOf(sends()[1]!)
    expect(card.msgtype).toBe('template_card')
    const template = card.template_card as {
      card_type: string
      main_title: { title: string }
      button_list: Record<string, unknown>[]
      task_id: string
    }
    expect(template.card_type).toBe('button_interaction')
    expect(template.main_title).toEqual({ title: 'pick' })
    expect(template.button_list).toEqual([
      { text: 'Go', key: 'btn-go' },
      { text: 'Open', type: 1, url: 'https://example.com/open' },
    ])
    expect(template.task_id).toMatch(/^dsh-[0-9a-z]+-\d+$/)
  })
})

describe('the published part', () => {
  it('reports the msgid, the chat and the msgtype of the request', async () => {
    const { bot } = await mount()
    const result = await bot.send(TARGET, h('p', 'hello'))
    expect(result.handle.parts).toHaveLength(1)
    const part = result.handle.parts[0]!
    expect(part.id).toBe('msg-1')
    expect(part.kind).toBe('message')
    expect(part.referrer).toEqual({ userId: USER_ID, msgId: 'msg-1' })
    expect(part.raw).toEqual({ msgtype: 'markdown' })
  })

  it('records the response code of a card that may be updated later', async () => {
    const { bot } = await mount(() =>
      jsonAnswer({
        errcode: 0,
        msgid: 'msg-2',
        response_code: 'resp-1',
      }),
    )
    const result = await bot.send(
      TARGET,
      h('button', { type: 'action', id: 'btn-a' }, 'A'),
    )
    expect(result.handle.parts[0]!.raw).toEqual({
      msgtype: 'template_card',
      taskId: expect.any(String),
      responseCode: 'resp-1',
    })
  })
})

describe('an accepted request without a message id', () => {
  it('is reported as an unknown outcome rather than a success', async () => {
    const { bot } = await mount(() => jsonAnswer({ errcode: 0 }))
    await expect(bot.send(TARGET, h('p', 'hello'))).rejects.toMatchObject({
      name: 'PlatformError',
      kind: 'invalid',
      published: 'unknown',
    })
  })
})

describe('several platform messages', () => {
  it('sends the body, then the media, then the card, in that order', async () => {
    const { bot, sends } = await mount()
    await bot.send(TARGET, [
      h('p', 'before'),
      IMAGE,
      h('button', { type: 'action', id: 'btn-a' }, 'A'),
    ])
    expect(sends().map((call) => bodyOf(call).msgtype)).toEqual([
      'markdown',
      'image',
      'template_card',
    ])
  })

  it('throws the classified error of the first part when part zero fails', async () => {
    let requests = 0
    const { bot } = await mount(() => {
      requests += 1
      return jsonAnswer({ errcode: 45002, errmsg: 'message too long' })
    })
    const error = await bot
      .send(TARGET, [h('p', 'a'), IMAGE])
      .catch((cause: unknown) => cause)
    expect(error).toBeInstanceOf(PlatformError)
    expect(error).toMatchObject({ kind: 'limit', published: 'no' })
    expect(requests).toBe(1)
  })

  it('reports a later part failure as a partial send with the parts already published', async () => {
    let requests = 0
    const { bot } = await mount(() => {
      requests += 1
      return requests === 1
        ? jsonAnswer({ errcode: 0, msgid: 'msg-1' })
        : jsonAnswer({ errcode: 45002, errmsg: 'message too long' })
    })
    const error = await bot
      .send(TARGET, [h('p', 'a'), IMAGE])
      .catch((cause: unknown) => cause)
    expect(error).toBeInstanceOf(PartialSendError)
    expect((error as PartialSendError).handle.parts).toHaveLength(1)
    expect((error as PartialSendError).cause).toMatchObject({
      kind: 'limit',
      published: 'no',
    })
  })
})

describe('a quote', () => {
  it('is never rendered into the request body, only recorded in the referrer', async () => {
    const { bot, sends } = await mount()
    const result = await bot.send(TARGET, [
      h('quote', { id: 'quoted-1' }),
      h('p', 'answer'),
    ])
    const body = bodyOf(sends()[0]!)
    expect(Object.keys(body).sort()).toEqual([
      'agentid',
      'markdown',
      'msgtype',
      'touser',
    ])
    expect(result.handle.parts[0]!.referrer).toMatchObject({
      quotedMessageId: 'quoted-1',
    })
  })
})

describe('a recipient the platform skipped', () => {
  it('is reported as not-found with nothing published', async () => {
    const { bot } = await mount(() =>
      jsonAnswer({
        errcode: 0,
        msgid: 'msg-1',
        invaliduser: USER_ID,
      }),
    )
    await expect(bot.send(TARGET, h('p', 'hello'))).rejects.toMatchObject({
      kind: 'not-found',
      published: 'no',
      code: 'invaliduser',
    })
  })

  it('is reported as a permission failure when it has no licence', async () => {
    const { bot } = await mount(() =>
      jsonAnswer({
        errcode: 0,
        msgid: 'msg-1',
        unlicenseduser: USER_ID,
      }),
    )
    await expect(bot.send(TARGET, h('p', 'hello'))).rejects.toMatchObject({
      kind: 'permission',
      published: 'no',
      code: 'unlicenseduser',
    })
  })

  it('refuses a thread-chat target before any request', async () => {
    const { bot, sends } = await mount()
    await expect(
      bot.send({ chat: { id: USER_ID, type: 'thread' } }, h('p', 'hello')),
    ).rejects.toMatchObject({ kind: 'invalid', published: 'no' })
    expect(sends()).toHaveLength(0)
    expect(bot.threadChat).toBeUndefined()
  })
})
