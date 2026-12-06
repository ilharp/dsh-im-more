import type { Context } from '@deepseek-ai/cordis'
import type { Session } from '@deepseek-ai/cordis-plugin-im-core'
import { toText } from '@deepseek-ai/satori-element'
import type { Element } from '@deepseek-ai/satori-element'
import { afterEach, describe, expect, it } from 'vitest'
import { decodeMessage } from '../src/adapter.ts'
import {
  AGENT_ID,
  CORP_ID,
  messageFields,
  mountWecom,
  MSG_ID,
  TIMESTAMP,
  USER_ID,
} from './mount.ts'

const contexts: Context[] = []

afterEach(async () => {
  for (const ctx of contexts.splice(0)) await ctx.fiber.dispose()
})

/** Decode one message of a fixture. */
async function decode(
  overrides: Record<string, string>,
): Promise<Session | undefined> {
  const { ctx, bot } = await mountWecom()
  contexts.push(ctx)
  return decodeMessage(bot, messageFields(overrides))
}

/** The decoded message of a fixture that must decode. */
async function decodeMessageOf(overrides: Record<string, string>) {
  const session = await decode(overrides)
  if (session?.message === undefined)
    throw new Error('the fixture did not decode to a message')
  return session
}

/** The first element of a tag anywhere in one tree. */
function findTag(element: Element, tag: string): Element | undefined {
  if (element.type === tag) return element
  for (const child of element.children) {
    const found = findTag(child, tag)
    if (found !== undefined) return found
  }
  return undefined
}

/** The only child element of one decoded content tree. */
function onlyChild(content: Element<'message'>): Element {
  expect(content.children).toHaveLength(1)
  return content.children[0]!
}

describe('the envelope', () => {
  it('keeps the message id, the platform time and the raw fields', async () => {
    const session = await decodeMessageOf({})
    expect(session.type).toBe('message')
    expect(session.event.id).toBe(MSG_ID)
    expect(session.timestamp).toBe(TIMESTAMP * 1_000)
    expect(session.message!.id).toBe(MSG_ID)
    expect(session.message!.time).toBe(TIMESTAMP * 1_000)
    expect(session.event.raw).toMatchObject({ MsgId: MSG_ID, MsgType: 'text' })
  })

  it("addresses the member's direct conversation with the application", async () => {
    const session = await decodeMessageOf({})
    expect(session.message!.chat).toEqual({ id: USER_ID, type: 'direct' })
    expect(session.message!.sender).toEqual({ id: USER_ID, isBot: false })
  })

  it('never claims a mention, because an application message has no @ mechanism', async () => {
    const session = await decodeMessageOf({ Content: '@someone hello' })
    expect(session.message!.mentions).toEqual({
      self: false,
      all: false,
      users: [],
    })
  })

  it('records the enterprise, the application and the sender in the referrer', async () => {
    const session = await decodeMessageOf({})
    expect(session.message!.referrer).toEqual({
      corpId: CORP_ID,
      agentId: AGENT_ID,
      userId: USER_ID,
      msgId: MSG_ID,
    })
  })
})

describe('the six message types', () => {
  it('decodes text as its content', async () => {
    const session = await decodeMessageOf({ Content: 'hello there' })
    expect(toText(session.message!.content)).toBe('hello there')
  })

  it("decodes an image as an img of the bot's own route", async () => {
    const session = await decodeMessageOf({
      MsgType: 'image',
      MediaId: 'media-1',
    })
    const element = onlyChild(session.message!.content)
    expect(element.type).toBe('img')
    expect(element.attrs).toEqual({ src: 'satori:wecom/218/assets/media-1' })
  })

  it('decodes a voice message as audio', async () => {
    const session = await decodeMessageOf({
      MsgType: 'voice',
      MediaId: 'media-2',
      Format: 'amr',
    })
    const element = onlyChild(session.message!.content)
    expect(element.type).toBe('audio')
    expect(element.attrs).toEqual({ src: 'satori:wecom/218/assets/media-2' })
  })

  it('decodes a video message as video, without the thumbnail', async () => {
    const session = await decodeMessageOf({
      MsgType: 'video',
      MediaId: 'media-3',
      ThumbMediaId: 'thumb-3',
    })
    const element = onlyChild(session.message!.content)
    expect(element.type).toBe('video')
    expect(element.attrs).toEqual({ src: 'satori:wecom/218/assets/media-3' })
  })

  it('decodes a location as a readable line', async () => {
    const session = await decodeMessageOf({
      MsgType: 'location',
      Location_X: '31.23',
      Location_Y: '121.47',
      Scale: '15',
      Label: 'Office',
    })
    expect(toText(session.message!.content)).toBe(
      '[位置] Office (31.23,121.47)',
    )
  })

  it('decodes a link as a link element plus its description', async () => {
    const session = await decodeMessageOf({
      MsgType: 'link',
      Title: 'Release notes',
      Description: 'What changed',
      Url: 'https://example.com/notes',
      PicUrl: 'https://example.com/pic.png',
    })
    const content = session.message!.content
    const link = findTag(content, 'a')
    expect(link?.attrs).toEqual({ href: 'https://example.com/notes' })
    expect(link!.children.map((child) => toText(child)).join('')).toBe(
      'Release notes',
    )
    expect(toText(content)).toContain('Release notes')
    expect(toText(content)).toContain('What changed')
  })

  it('drops a message type it does not decode', async () => {
    expect(await decode({ MsgType: 'mpnews' })).toBeUndefined()
  })

  it('falls back to a raw element when a known type carried no content', async () => {
    const session = await decodeMessageOf({ MsgType: 'image' })
    const element = onlyChild(session.message!.content)
    expect(element.type).toBe('raw')
    expect(element.attrs).toMatchObject({ platform: 'wecom', type: 'image' })
  })
})
