import { h, ResourceRef } from '@deepseek-ai/cordis-plugin-im-core'
import type { Fragment, Target } from '@deepseek-ai/cordis-plugin-im-core'
import type { Context } from '@deepseek-ai/cordis'
import { afterEach, describe, expect, it } from 'vitest'
import { groupImages } from '../src/adapter.ts'
import type { KookBot, KookImageDraft } from '../src/adapter.ts'
import { mountKook } from './mount.ts'

const contexts: Context[] = []

afterEach(async () => {
  for (const ctx of contexts.splice(0)) await ctx.fiber.dispose()
})

const target: Target = { chat: { id: 'channel-1', type: 'group' } }

/** Render content and return the payloads. */
async function render(bot: KookBot, content: Fragment) {
  return (await bot.render(target, content)).payloads
}

/** The card modules of one card payload. */
function modulesOf(payload: unknown): Record<string, any>[] {
  const card = payload as { kind: string; type: number; content: string }
  expect(card.kind).toBe('card')
  expect(card.type).toBe(10)
  const [parsed] = JSON.parse(card.content) as {
    modules: Record<string, any>[]
  }[]
  return parsed!.modules
}

/** The kmarkdown body of one text payload. */
function textBody(payload: unknown): string {
  const body = payload as { kind: string; type: number; content: string }
  expect(body.kind).toBe('text')
  expect(body.type).toBe(9)
  return body.content
}

describe('kmarkdown mode: text', () => {
  it('sends plain text as a type-9 message', async () => {
    const { ctx, bot } = await mountKook()
    contexts.push(ctx)
    const payloads = await render(bot, h('p', 'hello 你好'))
    expect(payloads).toHaveLength(1)
    expect(textBody(payloads[0])).toBe('hello 你好')
  })

  it('encodes every inline mark KMarkdown supports', async () => {
    const { ctx, bot } = await mountKook()
    contexts.push(ctx)
    const payloads = await render(
      bot,
      h(
        'p',
        h('b', 'bold'),
        ' ',
        h('i', 'italic'),
        ' ',
        h('u', 'under'),
        ' ',
        h('s', 'strike'),
        ' ',
        h('spoiler', 'secret'),
        ' ',
        h('code', 'x = 1'),
      ),
    )
    expect(textBody(payloads[0])).toBe(
      '**bold** *italic* (ins)under(ins) ~~strike~~ (spl)secret(spl) `x = 1`',
    )
  })

  it('renders a link with its label', async () => {
    const { ctx, bot } = await mountKook()
    contexts.push(ctx)
    const payloads = await render(
      bot,
      h('p', 'see ', h('a', { href: 'https://example.com/docs' }, 'the docs')),
    )
    expect(textBody(payloads[0])).toBe(
      'see [the docs](https://example.com/docs)',
    )
  })

  it('renders the four mention variants', async () => {
    const { ctx, bot } = await mountKook()
    contexts.push(ctx)
    const payloads = await render(
      bot,
      h(
        'p',
        h('at', { type: 'user', id: '42' }),
        h('at', { type: 'all' }),
        h('at', { type: 'here' }),
        h('at', { type: 'role', id: '17' }),
        h('channel', { id: '99' }),
      ),
    )
    expect(textBody(payloads[0])).toBe(
      '(met)42(met)(met)all(met)(met)here(met)(rol)17(rol)(chn)99(chn)',
    )
  })

  it('renders a custom emoji with its guild id', async () => {
    const { ctx, bot } = await mountKook()
    contexts.push(ctx)
    const payloads = await render(
      bot,
      h('p', h('emoji', { id: 'e1', name: 'party' })),
    )
    expect(textBody(payloads[0])).toBe('(emj)party(emj)[e1]')
  })

  it('renders headings as bold lines', async () => {
    const { ctx, bot } = await mountKook()
    contexts.push(ctx)
    const payloads = await render(bot, [h('h1', 'One'), h('h2', 'Two')])
    expect(textBody(payloads[0])).toBe('**One**\n**Two**')
  })

  it('turns an hr into a card divider', async () => {
    const { ctx, bot } = await mountKook()
    contexts.push(ctx)
    const payloads = await render(bot, [
      h('p', 'above'),
      h('hr'),
      h('p', 'below'),
    ])
    expect(modulesOf(payloads[0])).toMatchObject([
      { type: 'section', text: { type: 'kmarkdown', content: 'above' } },
      { type: 'divider' },
      { type: 'section', text: { type: 'kmarkdown', content: 'below' } },
    ])
  })

  it('degrades a table to text and reports it', async () => {
    const { ctx, bot } = await mountKook()
    contexts.push(ctx)
    const rendered = await bot.render(
      target,
      h(
        'table',
        h('tr', h('th', 'Name'), h('th', 'Qty')),
        h('tr', h('td', 'apple'), h('td', '3')),
      ),
    )
    expect(textBody(rendered.payloads[0])).toContain('apple')
    expect(rendered.report.degraded.map((entry) => entry.tag)).toContain(
      'table',
    )
  })

  it('renders an empty content as a zero-width text message', async () => {
    const { ctx, bot } = await mountKook()
    contexts.push(ctx)
    const payloads = await render(bot, [])
    expect(payloads).toHaveLength(1)
    expect(textBody(payloads[0])).toBe('\u2060')
  })
})

describe('kmarkdown mode: cards', () => {
  it('encodes action, link and submit buttons with their click semantics', async () => {
    const { ctx, bot } = await mountKook()
    contexts.push(ctx)
    const payloads = await render(
      bot,
      h(
        'button-group',
        h(
          'button',
          { type: 'action', id: 'b1', theme: 'danger', onClick: () => {} },
          'Delete',
        ),
        h('button', { type: 'link', href: 'https://example.com/open' }, 'Open'),
        h('button', { type: 'submit', id: 's1', onClick: () => {} }, 'Send'),
      ),
    )
    expect(modulesOf(payloads[0])).toMatchObject([
      {
        type: 'action-group',
        elements: [
          { type: 'button', theme: 'danger', value: 'b1', click: 'return-val' },
          {
            type: 'button',
            theme: 'primary',
            value: 'https://example.com/open',
            click: 'link',
          },
          {
            type: 'button',
            theme: 'primary',
            value: 's1',
            click: 'return-val',
          },
        ],
      },
    ])
  })

  it('splits a button group into rows of four', async () => {
    const { ctx, bot } = await mountKook()
    contexts.push(ctx)
    const buttons = Array.from({ length: 5 }, (_, index) =>
      h(
        'button',
        {
          type: 'action' as const,
          id: `b${index}`,
          onClick: () => {},
        },
        `B${index}`,
      ),
    )
    const payloads = await render(bot, h('button-group', ...buttons))
    const modules = modulesOf(payloads[0])
    expect(modules.map((module) => module.elements.length)).toEqual([4, 1])
    expect(modules[0]!.elements[4]).toBeUndefined()
  })

  it('lifts a button out of a paragraph and reports the move', async () => {
    const { ctx, bot } = await mountKook()
    contexts.push(ctx)
    const rendered = await bot.render(
      target,
      h(
        'p',
        'run ',
        h('button', { type: 'action', id: 'b1', onClick: () => {} }, 'Go'),
      ),
    )
    expect(rendered.report.moved.map((entry) => entry.tag)).toContain('button')
    expect(
      modulesOf(rendered.payloads[0]).map((module) => module.type),
    ).toEqual(['section', 'action-group'])
  })

  it('encodes every media kind as its card module', async () => {
    const { ctx, bot } = await mountKook()
    contexts.push(ctx)
    const payloads = await render(bot, [
      h('img', { src: 'https://example.com/pic.png' }),
      h('audio', { src: 'https://example.com/voice.opus', name: 'voice.opus' }),
      h('video', { src: 'https://example.com/clip.mp4', name: 'clip.mp4' }),
      h('file', { src: 'https://example.com/report.pdf', name: 'report.pdf' }),
    ])
    expect(modulesOf(payloads[0])).toMatchObject([
      {
        type: 'container',
        elements: [
          { type: 'image', src: 'dryrun:image:https://example.com/pic.png' },
        ],
      },
      {
        type: 'audio',
        src: 'dryrun:audio:https://example.com/voice.opus',
        title: 'voice.opus',
      },
      {
        type: 'video',
        src: 'dryrun:video:https://example.com/clip.mp4',
        title: 'clip.mp4',
      },
      {
        type: 'file',
        src: 'dryrun:file:https://example.com/report.pdf',
        title: 'report.pdf',
      },
    ])
  })

  it('starts a second card after fifty modules and reports the split', async () => {
    const { ctx, bot } = await mountKook()
    contexts.push(ctx)
    const dividers = Array.from({ length: 51 }, () => h('hr'))
    const rendered = await bot.render(target, dividers)
    expect(rendered.payloads).toHaveLength(2)
    expect(modulesOf(rendered.payloads[0])).toHaveLength(50)
    expect(modulesOf(rendered.payloads[1])).toHaveLength(1)
    expect(rendered.report.split).toBe(1)
  })

  it('groups images in runs of nine', () => {
    const images: KookImageDraft[] = Array.from({ length: 10 }, (_, index) => ({
      ref: new ResourceRef('image', `https://example.com/${index}.png`),
    }))
    expect(groupImages(images).map((group) => group.length)).toEqual([9, 1])
  })
})
