/**
 * The single `mrkdwn` mode: Slack message text with its mrkdwn markup.
 *
 * Native tags are the ones the upstream encoder writes (`text`, `p`, `br`, `b`, `i`, `s`, `code`, `a`, `at`, `channel`,
 * `emoji`) plus the block structure Slack renders as text (headings, lists, quotes, code fences, a divider) and the
 * attachments that travel as their own message. Everything else takes the core fallback, which keeps its text — the
 * platform has no way to render it, so there is no second mode to offer.
 */

import { defineMode, ElementRegistry } from '@deepseek-ai/cordis-plugin-im-core'
import type { Mode } from '@deepseek-ai/cordis-plugin-im-core'
import { escape } from '../mrkdwn.ts'
import {
  assembleDraft,
  BREAK,
  mediaNode,
  serializeDraft,
  SLACK_LIMITS,
  textNode,
  withoutLeadingBreaks,
  withMark,
} from './shared.ts'
import type { SlackMark, SlackModeTypes, SlackNode } from './shared.ts'

const BOLD: SlackMark = { kind: 'bold' }
const ITALIC: SlackMark = { kind: 'italic' }
const STRIKE: SlackMark = { kind: 'strike' }
const CODE: SlackMark = { kind: 'code' }

/** A heading: Slack has no heading syntax, so a bold line stands in. */
function heading(nodes: readonly SlackNode[]): SlackNode[] {
  return [BREAK, ...withMark(nodes, BOLD), BREAK]
}

/** A code block: a fenced block with the language on the opening fence line. */
function fenced(
  nodes: readonly SlackNode[],
  lang: string | undefined,
): SlackNode[] {
  return withMark(
    [BREAK, ...nodes, BREAK],
    lang === undefined
      ? { kind: 'fence', lang: undefined }
      : { kind: 'fence', lang },
  )
}

/** Prefix every line of a subtree with the quote marker. */
function quoteLines(nodes: readonly SlackNode[]): SlackNode[] {
  const quoted: SlackNode[] = []
  let atLineStart = true
  for (const node of nodes) {
    if (node.type !== 'text') {
      quoted.push(node)
      continue
    }
    let text = ''
    for (const char of node.run.text) {
      if (atLineStart && char !== '\n') text += '> '
      text += char
      atLineStart = char === '\n'
    }
    quoted.push({ type: 'text', run: { text, marks: node.run.marks } })
  }
  return quoted
}

/**
 * Build the `mrkdwn` mode.
 * @param replyBroadcast - `replyBroadcast` of the profile row.
 * @returns the only mode of this adapter.
 */
export function createMrkdwnMode(
  replyBroadcast: boolean,
): Mode<SlackModeTypes> {
  const elements = new ElementRegistry<SlackModeTypes>()
    .register('text', (el) => textNode(escape(el.attrs.content)))
    .register('p', (el, ctx) => [BREAK, ...ctx.render(el.children), BREAK])
    .register('br', () => textNode('\n'))
    .register('b', (el, ctx) => withMark(ctx.render(el.children), BOLD))
    .register('i', (el, ctx) => withMark(ctx.render(el.children), ITALIC))
    .register('s', (el, ctx) => withMark(ctx.render(el.children), STRIKE))
    .register('code', (el, ctx) => withMark(ctx.render(el.children), CODE))
    .register('a', (el, ctx) => {
      const children = ctx.render(el.children)
      const attachments = children.filter((node) => node.type === 'media')
      if (el.attrs.href === '') return children
      // A Slack link carries plain text only, so the label is the subtree's text and the attachments follow the link.
      const label = escape(ctx.text(el.children))
      return [
        textNode(
          label === '' ? `<${el.attrs.href}>` : `<${el.attrs.href}|${label}>`,
        ),
        ...attachments,
      ]
    })
    .register(
      'at',
      (el) => {
        switch (el.attrs.type) {
          case 'all':
            return textNode('<!everyone>')
          case 'here':
            return textNode('<!here>')
          default:
            return el.attrs.id === undefined
              ? textNode(`@${el.attrs.name ?? ''}`)
              : textNode(`<@${el.attrs.id}>`)
        }
      },
      { variants: ['user', 'all', 'here'] },
    )
    .register('channel', (el) => textNode(`<#${el.attrs.id}>`))
    .register('emoji', (el) =>
      el.attrs.id === ''
        ? textNode(el.attrs.name ?? '')
        : textNode(`:${el.attrs.id}:`),
    )
    .register('h1', (el, ctx) => heading(ctx.render(el.children)))
    .register('h2', (el, ctx) => heading(ctx.render(el.children)))
    .register('h3', (el, ctx) => heading(ctx.render(el.children)))
    .register('h4', (el, ctx) => heading(ctx.render(el.children)))
    .register('h5', (el, ctx) => heading(ctx.render(el.children)))
    .register('h6', (el, ctx) => heading(ctx.render(el.children)))
    .register('ul', (el, ctx) => [BREAK, ...ctx.render(el.children), BREAK])
    .register('ol', (el, ctx) => [BREAK, ...ctx.render(el.children), BREAK])
    .register('li', (el, ctx) => {
      const parent = ctx.ancestors[ctx.ancestors.length - 1]
      const ordered = parent?.type === 'ol'
      const siblings = parent === undefined ? [] : parent.children
      const index = Math.max(siblings.indexOf(el), 0)
      const start =
        ordered && parent.attrs.start !== undefined ? parent.attrs.start : 1
      return [
        textNode(ordered ? `${start + index}. ` : '• '),
        ...withoutLeadingBreaks(ctx.render(el.children)),
        BREAK,
      ]
    })
    .register('blockquote', (el, ctx) => quoteLines(ctx.render(el.children)))
    .register(
      'pre',
      (el, ctx) => fenced(ctx.render(el.children), el.attrs.lang),
      { variants: ['lang'] },
    )
    .register('hr', () => [BREAK, textNode('———'), BREAK])
    .register('img', (el, ctx) => mediaNode(el, ctx), { variants: ['inline'] })
    .register('audio', (el, ctx) => mediaNode(el, ctx))
    .register('video', (el, ctx) => mediaNode(el, ctx))
    .register('file', (el, ctx) => mediaNode(el, ctx))

  return defineMode<SlackModeTypes>()({
    id: 'mrkdwn',
    elements,
    limits: { 'limit.text.chars': SLACK_LIMITS.text },
    assemble: (nodes) => assembleDraft(nodes),
    serialize: (prepared, ctx) => serializeDraft(prepared, ctx, replyBroadcast),
  })
}
