import type { Context } from '@deepseek-ai/cordis'
import { toText } from '@deepseek-ai/cordis-plugin-im-core'
import type {
  Element,
  InboundMessage,
} from '@deepseek-ai/cordis-plugin-im-core'
import { afterEach, describe, expect, it } from 'vitest'
import { decodeMessage, decodeTokens, splitQuote } from '../src/adapter.ts'
import {
  answering,
  hookApi,
  jsonAnswer,
  mountZulip,
  streamMessage,
} from './mount.ts'
import type { ApiCall } from './mount.ts'

const contexts: Context[] = []

afterEach(async () => {
  for (const ctx of contexts.splice(0)) await ctx.fiber.dispose()
})

interface DecodeOptions {
  flags?: string[]
  selfId?: string
  users?: { user_id: number; full_name: string }[]
}

/** Decode one stream message body. */
async function decode(content: string, options: DecodeOptions = {}) {
  const { ctx, bot } = await mountZulip()
  contexts.push(ctx)
  bot.selfId = options.selfId ?? '31'
  let calls: ApiCall[] = []
  if (options.users !== undefined) {
    calls = hookApi(
      ctx,
      answering({
        '/api/v1/users': () =>
          jsonAnswer({ result: 'success', members: options.users }),
      }),
    )
  }
  const message = await decodeMessage(
    bot,
    streamMessage(1, { content }),
    options.flags,
  )
  return { message, calls, ctx, bot }
}

/** First block of a decoded message. */
function block(message: InboundMessage, index = 0): Element {
  return message.content.children[index]!
}

/** Inline children of the first block. */
function inline(message: InboundMessage): Element[] {
  return block(message).children
}

describe('message tokens', () => {
  it('maps a paragraph to <p> with its text', async () => {
    const { message } = await decode('hello world')
    expect(block(message).type).toBe('p')
    expect(toText(message.content)).toBe('hello world')
  })

  it('unescapes the zero-width escapes the outbound encoder inserted', async () => {
    const { message } = await decode('a\u200b!b')
    expect(toText(message.content)).toBe('a!b')
  })

  it('maps strong to <b>', async () => {
    const { message } = await decode('**bold**')
    expect(inline(message)[0]).toMatchObject({ type: 'b' })
    expect(toText(message.content)).toBe('bold')
  })

  it('maps emphasis to <i>', async () => {
    const { message } = await decode('*italic*')
    expect(inline(message)[0]).toMatchObject({ type: 'i' })
  })

  it('maps strikethrough to <s>', async () => {
    const { message } = await decode('~~gone~~')
    expect(inline(message)[0]).toMatchObject({ type: 's' })
  })

  it('maps an inline code span to <code>', async () => {
    const { message } = await decode('`const x = 1`')
    expect(inline(message)[0]).toMatchObject({ type: 'code' })
    expect(toText(message.content)).toBe('const x = 1')
  })

  it('maps a fenced block to <pre> with its language', async () => {
    const { message } = await decode('```ts\nconst x = 1\n```')
    expect(block(message)).toMatchObject({ type: 'pre', attrs: { lang: 'ts' } })
    expect(toText(message.content)).toBe('const x = 1')
  })

  it('maps the quote fence to a blockquote', async () => {
    const { message } = await decode('```quote\nquoted body\n```')
    expect(block(message).type).toBe('blockquote')
    expect(toText(block(message))).toBe('> quoted body')
  })

  it('maps a > block to a blockquote', async () => {
    const { message } = await decode('> quoted line')
    expect(block(message).type).toBe('blockquote')
    expect(toText(block(message))).toBe('> quoted line')
  })

  it('maps an unordered list to <ul> with items', async () => {
    const { message } = await decode('- first\n- second')
    const list = block(message)
    expect(list.type).toBe('ul')
    expect(list.children.map((item) => item.type)).toEqual(['li', 'li'])
    expect(toText(block(message))).toBe('• first\n• second')
  })

  it('maps an ordered list and keeps its start', async () => {
    const { message } = await decode('3. third\n4. fourth')
    const list = block(message)
    expect(list).toMatchObject({ type: 'ol', attrs: { start: 3 } })
  })

  it('keeps a task item checked', async () => {
    const { message } = await decode('- [x] done\n- [ ] open')
    const items = block(message).children
    expect(items[0]).toMatchObject({ attrs: { checked: true } })
    expect(items[1]).toMatchObject({ attrs: { checked: false } })
  })

  it('maps a GFM table with its column alignment', async () => {
    const { message } = await decode('| Name | Qty |\n|:--|--:|\n| apple | 3 |')
    const table = block(message)
    expect(table.type).toBe('table')
    const [header, row] = table.children
    expect(
      header!.children.map((cell) =>
        cell.type === 'th' ? [cell.type, cell.attrs.align] : [cell.type],
      ),
    ).toEqual([
      ['th', 'left'],
      ['th', 'right'],
    ])
    expect(row!.children.map((cell) => cell.type)).toEqual(['td', 'td'])
    expect(toText(block(message))).toBe('Name | Qty\napple | 3')
  })

  it('maps a horizontal rule to <hr>', async () => {
    const { message } = await decode('above\n\n---\n\nbelow')
    expect(message.content.children.map((child) => child.type)).toEqual([
      'p',
      'hr',
      'p',
    ])
  })

  it('keeps a heading line literal', async () => {
    const { message } = await decode('# Head')
    expect(toText(message.content)).toBe('# Head')
  })

  it('maps a link to <a>', async () => {
    const { message } = await decode('see [the docs](https://example.com/docs)')
    const link = inline(message).find((child) => child.type === 'a')
    expect(link).toMatchObject({ attrs: { href: 'https://example.com/docs' } })
    expect(toText(link)).toBe('the docs (https://example.com/docs)')
  })

  it('maps an image whose source is not an upload unchanged', async () => {
    const { message } = await decode('![alt](https://example.com/a.png)')
    const image = inline(message).find((child) => child.type === 'img')
    expect(image).toMatchObject({
      attrs: { src: 'https://example.com/a.png', alt: 'alt' },
    })
  })

  it('maps a hard break to <br>', async () => {
    const { message } = await decode('first  \nsecond')
    expect(inline(message).some((child) => child.type === 'br')).toBe(true)
  })

  it('keeps user-entered HTML literal', async () => {
    const { message } = await decode('<b>not bold</b>')
    expect(toText(message.content)).toBe('<b>not bold</b>')
  })
})

describe('Zulip inline syntax', () => {
  it('maps @**Name|id** to a user mention', async () => {
    const { message } = await decode('hi @**Alice|31**')
    expect(inline(message).find((child) => child.type === 'at')).toMatchObject({
      attrs: { type: 'user', id: '31', name: 'Alice' },
    })
  })

  it('maps the underscored @_**Name|id** form too', async () => {
    const { message } = await decode('hi @_**Alice|31**')
    expect(inline(message).find((child) => child.type === 'at')).toMatchObject({
      attrs: { type: 'user', id: '31', name: 'Alice' },
    })
  })

  it('maps @**all** to a wildcard mention', async () => {
    const { message } = await decode('@**all** please')
    expect(inline(message).find((child) => child.type === 'at')).toMatchObject({
      attrs: { type: 'all' },
    })
  })

  it('maps @**everyone** to a wildcard mention', async () => {
    const { message } = await decode('@**everyone** please')
    expect(inline(message).find((child) => child.type === 'at')).toMatchObject({
      attrs: { type: 'all' },
    })
  })

  it('maps @**stream** to a wildcard mention', async () => {
    const { message } = await decode('@**stream** please')
    expect(inline(message).find((child) => child.type === 'at')).toMatchObject({
      attrs: { type: 'all' },
    })
  })

  it('maps @*group* to a role mention', async () => {
    const { message } = await decode('@*Admins* please review')
    expect(inline(message).find((child) => child.type === 'at')).toMatchObject({
      attrs: { type: 'role', id: 'Admins', name: 'Admins' },
    })
  })

  it('maps #**stream** to a channel reference', async () => {
    const { message } = await decode('moved to #**general**')
    expect(
      inline(message).find((child) => child.type === 'channel'),
    ).toMatchObject({
      attrs: { id: 'general', name: 'general' },
    })
  })

  it('maps #**stream>topic** to a channel reference carrying the topic', async () => {
    const { message } = await decode('moved to #**general>announce**')
    expect(
      inline(message).find((child) => child.type === 'channel'),
    ).toMatchObject({
      attrs: { id: 'announce', name: 'general' },
    })
  })

  it('maps ||spoiler|| to a spoiler', async () => {
    const { message } = await decode('before ||secret|| after')
    expect(
      inline(message).find((child) => child.type === 'spoiler'),
    ).toBeDefined()
    expect(toText(message.content)).toBe('before secret after')
  })
})

describe('resilient decoding', () => {
  it('keeps the text of an unknown token', async () => {
    const elements = await decodeTokens(
      [{ type: 'future-token', raw: 'kept text' }],
      { mediaSrc: () => undefined, userIdOf: async () => undefined },
    )
    expect(toText(elements[0])).toBe('kept text')
  })

  it('resolves a bare @**Name** through the users read', async () => {
    const { message, calls } = await decode('hi @**Alice**', {
      users: [{ user_id: 7, full_name: 'Alice' }],
    })
    expect(calls.map((call) => call.path)).toEqual(['/api/v1/users'])
    expect(Object.fromEntries(calls[0]!.query)).toEqual({
      client_gravatar: 'true',
    })
    expect(inline(message).find((child) => child.type === 'at')).toMatchObject({
      attrs: { type: 'user', id: '7', name: 'Alice' },
    })
  })

  it('keeps an unresolved bare mention as text', async () => {
    const { message } = await decode('hi @**Nobody**', { users: [] })
    expect(toText(message.content)).toBe('hi @**Nobody**')
  })

  it('splits a quote header and its fence off the body', () => {
    const split = splitQuote(
      '@_**Alice|31** [Said](https://org.zulip.test/#narrow/channel/9-general/topic/announce/near/214):\n' +
        '```quote\n原文 line\n```\n\n真正正文\n',
    )
    expect(split.quoteId).toBe('214')
    expect(split.body).toBe('真正正文')
  })

  it('keeps a body without a recognizable quote header intact', () => {
    expect(splitQuote('plain body').body).toBe('plain body')
    expect(splitQuote('# not a quote').quoteId).toBeUndefined()
  })
})
