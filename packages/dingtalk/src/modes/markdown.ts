/**
 * The single `markdown` mode: DingTalk message markdown.
 *
 * Native tags are the ones DingTalk's markdown subset renders (text, formatting, links, mentions as plain text, headings,
 * lists, quotes, code) plus the media that travels as its own message. Everything else takes the core fallback and is
 * reported as degraded: an ActionCard's buttons are all jump links, so no second mode could carry more.
 */

import { defineMode, ElementRegistry } from '@deepseek-ai/cordis-plugin-im-core'
import type { Mode } from '@deepseek-ai/cordis-plugin-im-core'
import type { Element } from '@deepseek-ai/satori-element'
import {
  assembleDraft,
  checkDraft,
  DINGTALK_LIMITS,
  escape,
  mediaNode,
  serializeDraft,
} from './shared.ts'
import type { DingtalkModeTypes, DingtalkNode } from './shared.ts'

/** A text node. */
function text(content: string): DingtalkNode {
  return { type: 'text', content }
}

/**
 * Prefix every line of a subtree with the quote marker.
 * @param nodes - rendered children of the quote block.
 * @returns the same content with `> ` at the start of every line.
 */
function quoteLines(nodes: readonly DingtalkNode[]): DingtalkNode[] {
  const quoted: DingtalkNode[] = []
  let atLineStart = true
  for (const node of nodes) {
    if (node.type === 'break') {
      // A paragraph inside the quote closes its line with a break node, so the next text node starts a line.
      atLineStart = true
      quoted.push(node)
      continue
    }
    if (node.type !== 'text') {
      quoted.push(node)
      continue
    }
    let content = ''
    for (const char of node.content) {
      if (atLineStart && char !== '\n') content += '> '
      content += char
      atLineStart = char === '\n'
    }
    quoted.push(text(content))
  }
  return quoted
}

/**
 * The rendered children without the leading break a container may add.
 * @param nodes - rendered children.
 * @returns the children, with a leading break removed.
 */
function withoutLeadingBreaks(nodes: readonly DingtalkNode[]): DingtalkNode[] {
  return nodes[0]?.type === 'break' ? nodes.slice(1) : [...nodes]
}

/** A block element: one line start, its content, and a closing line break. */
function block(nodes: readonly DingtalkNode[]): DingtalkNode[] {
  return [{ type: 'break' }, ...withoutLeadingBreaks(nodes), { type: 'break' }]
}

/** A heading line: `#` repeated for the level, then the content on one line. */
function heading(
  level: number,
  nodes: readonly DingtalkNode[],
): DingtalkNode[] {
  return [
    { type: 'break' },
    text(`${'#'.repeat(level)} `),
    ...withoutLeadingBreaks(nodes),
    { type: 'break' },
  ]
}

/** Build the `markdown` mode. */
export function createMarkdownMode(): Mode<DingtalkModeTypes> {
  const elements = new ElementRegistry<DingtalkModeTypes>()
    .register('text', (el) => text(escape(el.attrs.content)))
    .register('p', (el, ctx) => block(ctx.render(el.children)))
    .register('br', () => text('\n'))
    .register('b', (el, ctx) => [
      text('**'),
      ...ctx.render(el.children),
      text('**'),
    ])
    .register('i', (el, ctx) => [
      text('*'),
      ...ctx.render(el.children),
      text('*'),
    ])
    .register('a', (el, ctx) => {
      const children = ctx.render(el.children)
      const media = children.filter((node) => node.type === 'media')
      const body = children.filter((node) => node.type === 'text')
      // A link carries a label; a media element wrapped by one leaves the text run and keeps the URL as its label.
      const label = body.length === 0 ? [text(escape(el.attrs.href))] : body
      return [
        text('['),
        ...label,
        text(`](${encodeURI(el.attrs.href)})`),
        ...media,
      ]
    })
    .register('at', (el) => text(`@${el.attrs.id ?? ''}`), {
      variants: ['user'],
    })
    .register('h1', (el, ctx) => heading(1, ctx.render(el.children)))
    .register('h2', (el, ctx) => heading(2, ctx.render(el.children)))
    .register('h3', (el, ctx) => heading(3, ctx.render(el.children)))
    .register('h4', (el, ctx) => heading(4, ctx.render(el.children)))
    .register('h5', (el, ctx) => heading(5, ctx.render(el.children)))
    .register('h6', (el, ctx) => heading(6, ctx.render(el.children)))
    .register('ul', (el, ctx) => block(ctx.render(el.children)))
    .register('ol', (el, ctx) => block(ctx.render(el.children)))
    .register('li', (el, ctx) => {
      const parent = ctx.ancestors[ctx.ancestors.length - 1]
      // DingTalk's client numbers an ordered list itself, so every item is written as `1. ` (the upstream encoder's
      // choice); an unordered item gets a dash.
      const marker = parent?.type === 'ol' ? '1. ' : '- '
      return [
        { type: 'break' },
        text(marker),
        ...withoutLeadingBreaks(ctx.render(el.children)),
        { type: 'break' },
      ]
    })
    .register('blockquote', (el, ctx) =>
      block(quoteLines(ctx.render(el.children))),
    )
    .register('code', (el, ctx) => [
      // Markdown is not parsed inside code, so its text stays unescaped; a backtick would close the span early.
      text(`\`${ctx.text(el.children).replaceAll('`', '\u200B')}\``),
    ])
    .register(
      'pre',
      (el, ctx) => [
        { type: 'break' },
        text(`\`\`\`${el.attrs.lang ?? ''}\n`),
        // As with inline code, a fenced block carries the text as written; markup escaping would show in the code.
        text(ctx.text(el.children)),
        text('\n```'),
        { type: 'break' },
      ],
      { variants: ['lang'] },
    )
    .register('img', (el: Element<'img'>, ctx) => mediaNode(el, ctx), {
      variants: ['inline'],
    })
    .register('audio', (el: Element<'audio'>, ctx) => mediaNode(el, ctx))
    .register('video', (el: Element<'video'>, ctx) => mediaNode(el, ctx))
    .register('file', (el: Element<'file'>, ctx) => mediaNode(el, ctx))

  return defineMode<DingtalkModeTypes>()({
    id: 'markdown',
    elements,
    limits: {
      'limit.payload.bytes': DINGTALK_LIMITS.payloadBytes,
      'limit.delete.window': DINGTALK_LIMITS.deleteWindowMs,
    },
    assemble: (nodes) => assembleDraft(nodes),
    serialize: (prepared, ctx) => serializeDraft(prepared, ctx),
    check: (draft) => checkDraft(draft),
  })
}
