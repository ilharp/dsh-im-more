/**
 * The single `markdown` mode: Zulip message content with the platform's markdown dialect.
 *
 * Native tags are the ones the upstream encoder wrote (`text`, `p`, `b`, `i`, `a`, `at`, `channel`, `emoji`, media)
 * plus the block structure Zulip renders as markdown (headings as bold lines, lists, quotes, code fences, a divider,
 * spoilers). Everything else takes the core fallback, which keeps its text: the platform has no second rendering, so
 * there is no other mode to offer.
 */

import { defineMode, ElementRegistry } from '@deepseek-ai/cordis-plugin-im-core'
import type {
  LimitKey,
  Mode,
  Prepared,
  SerializeContext,
} from '@deepseek-ai/cordis-plugin-im-core'
import {
  assembleDraft,
  BREAK,
  escape,
  fenceFor,
  mediaNode,
  quoteLines,
  serializeDraft,
  textNode,
  withMark,
  withoutLeadingBreaks,
  withoutTrailingBreaks,
} from './shared.ts'
import type {
  ZulipMark,
  ZulipModeOptions,
  ZulipModeTypes,
  ZulipNode,
  ZulipPayload,
} from './shared.ts'

const BOLD: ZulipMark = { kind: 'bold' }
const ITALIC: ZulipMark = { kind: 'italic' }
const STRIKE: ZulipMark = { kind: 'strike' }
const SPOILER: ZulipMark = { kind: 'spoiler' }

/** A heading: Zulip has no heading syntax, so a bold line stands in. */
function heading(nodes: readonly ZulipNode[]): ZulipNode[] {
  return [BREAK, ...withMark(nodes, BOLD), BREAK]
}

/**
 * Build the `markdown` mode.
 *
 * @param options - the platform limit and the stream-name cache.
 * @returns the only mode of this adapter.
 */
export function createMarkdownMode(
  options: ZulipModeOptions,
): Mode<ZulipModeTypes> {
  const elements = new ElementRegistry<ZulipModeTypes>()
    .register('text', (el) => textNode(escape(el.attrs.content)))
    .register('p', (el, ctx) => [BREAK, ...ctx.render(el.children), BREAK])
    .register('br', () => textNode('\n'))
    .register('b', (el, ctx) => withMark(ctx.render(el.children), BOLD))
    .register('i', (el, ctx) => withMark(ctx.render(el.children), ITALIC))
    .register('s', (el, ctx) => withMark(ctx.render(el.children), STRIKE))
    .register('spoiler', (el, ctx) =>
      withMark(ctx.render(el.children), SPOILER),
    )
    .register('code', (el, ctx) => {
      // Code content is deliberately not escaped: a copy of the message yields the code the author wrote.
      const text = ctx.text(el.children)
      return textNode(text, [{ kind: 'code', fence: fenceFor(text, 1) }])
    })
    .register('a', (el, ctx) => {
      const children = ctx.render(el.children)
      if (el.attrs.href === '') return children
      return withMark(children, { kind: 'link', href: el.attrs.href })
    })
    .register(
      'at',
      (el) => {
        switch (el.attrs.type) {
          case 'all':
          case 'here':
            return textNode('@**all**')
          default: {
            const id = el.attrs.id ?? ''
            const name =
              el.attrs.name !== undefined && el.attrs.name !== ''
                ? el.attrs.name
                : id
            return textNode(`@**${name}|${id}**`)
          }
        }
      },
      { variants: ['user', 'all', 'here'] },
    )
    .register('channel', (el) => {
      const name =
        el.attrs.name !== undefined && el.attrs.name !== ''
          ? el.attrs.name
          : (options.streams.nameOf(el.attrs.id) ?? el.attrs.id)
      return textNode(
        el.attrs.id === '' ? `#**${name}**` : `#**${name}>${el.attrs.id}**`,
      )
    })
    .register('emoji', (el) => textNode(`:${el.attrs.name ?? el.attrs.id}:`))
    .register('h1', (el, ctx) => heading(ctx.render(el.children)))
    .register('h2', (el, ctx) => heading(ctx.render(el.children)))
    .register('h3', (el, ctx) => heading(ctx.render(el.children)))
    .register('h4', (el, ctx) => heading(ctx.render(el.children)))
    .register('h5', (el, ctx) => heading(ctx.render(el.children)))
    .register('h6', (el, ctx) => heading(ctx.render(el.children)))
    .register('ul', (el, ctx) => [BREAK, ...ctx.render(el.children), BREAK])
    .register('ol', (el, ctx) => [BREAK, ...ctx.render(el.children), BREAK])
    .register(
      'li',
      (el, ctx) => {
        const parent = ctx.ancestors[ctx.ancestors.length - 1]
        // One level of a list is not indented; every nested list adds two spaces.
        const depth = ctx.ancestors.filter(
          (ancestor) => ancestor.type === 'ul' || ancestor.type === 'ol',
        ).length
        const indent = '  '.repeat(Math.max(depth - 1, 0))
        let marker = '- '
        if (el.attrs.checked === true) marker = '- [x] '
        else if (el.attrs.checked === false) marker = '- [ ] '
        else if (parent?.type === 'ol') {
          const items = parent.children.filter((child) => child.type === 'li')
          const index = Math.max(items.indexOf(el), 0)
          const start =
            parent.attrs.start !== undefined ? parent.attrs.start : 1
          marker = `${start + index}. `
        }
        return [
          textNode(`${indent}${marker}`),
          ...withoutTrailingBreaks(
            withoutLeadingBreaks(ctx.render(el.children)),
          ),
          BREAK,
        ]
      },
      { variants: ['checked', 'nested'] },
    )
    .register('blockquote', (el, ctx) => [
      BREAK,
      ...quoteLines(ctx.render(el.children)),
      BREAK,
    ])
    .register(
      'pre',
      (el, ctx) => {
        const text = ctx.text(el.children)
        const lang = el.attrs.lang === '' ? undefined : el.attrs.lang
        return [
          BREAK,
          textNode(text, [{ kind: 'fence', fence: fenceFor(text, 3), lang }]),
          BREAK,
        ]
      },
      { variants: ['lang'] },
    )
    .register('hr', () => [BREAK, textNode('---'), BREAK])
    .register('img', (el, ctx) => mediaNode(el, ctx), { variants: ['inline'] })
    .register('audio', (el, ctx) => mediaNode(el, ctx))
    .register('video', (el, ctx) => mediaNode(el, ctx))
    .register('file', (el, ctx) => mediaNode(el, ctx))

  // A getter, so `limit.text.chars` answers the current `POST /register` value; before the first register it is
  // undefined, which is exactly "no declared bound".
  const limits: Partial<Record<LimitKey, number>> = {}
  Object.defineProperty(limits, 'limit.text.chars', {
    get: () => options.limit(),
    enumerable: true,
  })

  return defineMode<ZulipModeTypes>()({
    id: 'markdown',
    elements,
    limits,
    assemble: (nodes) => assembleDraft(nodes, options.limit()),
    serialize: (
      prepared: Prepared<ZulipModeTypes['draft']>,
      ctx: SerializeContext,
    ): ZulipPayload => serializeDraft(prepared, ctx, options.limit()),
  })
}
