/**
 * `markdown` mode: the single outbound representation of an application message.
 *
 * The body is sent verbatim — the platform documents a markdown subset but no escape syntax, so nothing is escaped and
 * a pair of `*` in the text may render as bold. Headings, bold, links, inline code, block quotes, font colours,
 * mentions, lists and media have a native form; italic, underline, strike-through, spoilers, code blocks, rules,
 * tables, panels and form controls take the core fallback, which keeps their text and records the degradation.
 * Buttons become one `template_card` message after the body.
 */

import { ElementRegistry } from '@deepseek-ai/cordis-plugin-im-core'
import type { Mode, RenderContext } from '@deepseek-ai/cordis-plugin-im-core'
import type { Element } from '@deepseek-ai/satori-element'
import type { Config } from '../config.ts'
import {
  assembleDraft,
  checkDraft,
  reportMovedMedia,
  serializeDraft,
  WECOM_LIMITS,
} from './shared.ts'
import type { WecomMediaKind, WecomModeTypes, WecomNode } from './shared.ts'

/** How a `span[color]` value maps onto the three colours the platform paints. */
const FONT_COLOR: Record<string, string | undefined> = {
  default: undefined,
  muted: 'comment',
  info: 'info',
  success: 'info',
  warning: 'warning',
  danger: 'warning',
}

/** The text run of rendered children and the nodes that cannot ride inside it. */
function textRun(nodes: readonly WecomNode[]): {
  text: string
  rest: WecomNode[]
} {
  let text = ''
  const rest: WecomNode[] = []
  for (const node of nodes) {
    if (node.type === 'text') text += node.text
    else rest.push(node)
  }
  return { text, rest }
}

/** One inline mark around the rendered children, keeping any media of the subtree outside it. */
function marked(
  children: readonly Element[],
  ctx: RenderContext<WecomModeTypes>,
  open: string,
  close = open,
): WecomNode[] {
  const run = textRun(ctx.render(children))
  if (run.text === '') return run.rest
  return [{ type: 'text', text: `${open}${run.text}${close}` }, ...run.rest]
}

/** One rendered line: the platform has no multiline construct, so embedded newlines become spaces. */
function oneLine(text: string): string {
  return text.replace(/\s*\n+\s*/g, ' ').trim()
}

/** One media message; a media element standing in phrasing content is reported as moved, not as degraded. */
function mediaNode(
  media: WecomMediaKind,
  kind: 'image' | 'audio' | 'video' | 'file',
  el: Element,
  ctx: RenderContext<WecomModeTypes>,
  src: string,
  meta: { name?: string; duration?: number; size?: number },
): WecomNode {
  reportMovedMedia(el, ctx)
  const name =
    meta.name !== undefined && meta.name !== '' ? meta.name : undefined
  return {
    type: 'media',
    media,
    ref: ctx.resource(kind, src, meta),
    ...(name === undefined ? {} : { name }),
  }
}

/** The handler of one heading level: `#` repeated, then the text on a single line. */
function heading(level: 1 | 2 | 3 | 4 | 5 | 6) {
  return (
    el: Element<'h1' | 'h2' | 'h3' | 'h4' | 'h5' | 'h6'>,
    ctx: RenderContext<WecomModeTypes>,
  ): WecomNode[] => {
    const run = textRun(ctx.render(el.children))
    const text = oneLine(run.text)
    if (text === '') return run.rest
    // A heading has to start a line, and it ends without one so the next line follows directly below it.
    return [
      { type: 'text', text: `\n${'#'.repeat(level)} ${text}` },
      ...run.rest,
    ]
  }
}

/** The handler of one list: its items are collected into a list node the assembler expands into lines. */
function list(
  ordered: boolean,
  el: Element<'ul' | 'ol'>,
  ctx: RenderContext<WecomModeTypes>,
): WecomNode {
  return {
    type: 'list',
    ordered,
    start: el.type === 'ol' ? (el.attrs.start ?? 1) : 1,
    items: ctx.render(el.children),
  }
}

/**
 * Build the `markdown` mode.
 *
 * @param config - the adapter configuration; it carries the numeric `AgentID` every request body repeats.
 * @returns the single mode this adapter registers.
 */
export function createMarkdownMode(config: Config): Mode<WecomModeTypes> {
  const elements = new ElementRegistry<WecomModeTypes>()
    .register('text', (el) => ({ type: 'text', text: el.attrs.content }))
    .register('br', () => ({ type: 'text', text: '\n' }))
    // Paragraphs get a blank line between them; a paragraph that already ends on a newline is not padded twice.
    .register('p', (el, ctx) => {
      const nodes = ctx.render(el.children)
      const run = textRun(nodes)
      const out: WecomNode[] = [{ type: 'text', text: '\n' }, ...nodes]
      if (!run.text.endsWith('\n')) out.push({ type: 'text', text: '\n' })
      return out
    })
    .register('h1', heading(1))
    .register('h2', heading(2))
    .register('h3', heading(3))
    .register('h4', heading(4))
    .register('h5', heading(5))
    .register('h6', heading(6))
    .register('b', (el, ctx) => marked(el.children, ctx, '**'))
    .register('code', (el, ctx): WecomNode[] => {
      // The platform documents no multiline inline code, so the newlines of the subtree become spaces.
      const text = oneLine(ctx.text(el.children))
      return text === '' ? [] : [{ type: 'text', text: `\`${text}\`` }]
    })
    .register('a', (el, ctx) => {
      const run = textRun(ctx.render(el.children))
      const label = run.text.trim() === '' ? el.attrs.href : run.text
      return [
        { type: 'text', text: `[${label}](${el.attrs.href})` },
        ...run.rest,
      ]
    })
    .register(
      'span',
      (el, ctx) => {
        const color = FONT_COLOR[el.attrs.color ?? 'default']
        const run = textRun(ctx.render(el.children))
        if (run.text === '') return run.rest
        if (color === undefined)
          return [{ type: 'text', text: run.text }, ...run.rest]
        return [
          { type: 'text', text: `<font color="${color}">${run.text}</font>` },
          ...run.rest,
        ]
      },
      { variants: ['color'] },
    )
    // Application messages have no mention mechanism: the text is shown and nobody is notified.
    .register(
      'at',
      (el) => ({
        type: 'text',
        text: `@${el.attrs.name ?? el.attrs.id ?? ''}`,
      }),
      { variants: ['user'] },
    )
    .register('blockquote', (el, ctx) => {
      const run = textRun(ctx.render(el.children))
      // The paragraphs of the subtree end and start on newlines; a quote does not spell those as empty quoted lines.
      const source = run.text.replace(/^\n+/, '').replace(/\n+$/, '')
      if (source === '') return run.rest
      const quoted = source
        .split('\n')
        .map((line) => `> ${line}`)
        .join('\n')
      return [{ type: 'text', text: quoted }, ...run.rest]
    })
    .register('ul', (el, ctx) => list(false, el, ctx))
    .register('ol', (el, ctx) => list(true, el, ctx))
    .register('li', (el, ctx) => ({
      type: 'item',
      nodes: ctx.render(el.children),
    }))
    .register(
      'img',
      (el, ctx) => mediaNode('image', 'image', el, ctx, el.attrs.src, {}),
      { variants: ['inline'] },
    )
    .register('audio', (el, ctx) =>
      mediaNode('voice', 'audio', el, ctx, el.attrs.src, {
        ...(el.attrs.name === undefined ? {} : { name: el.attrs.name }),
        ...(el.attrs.duration === undefined
          ? {}
          : { duration: el.attrs.duration }),
      }),
    )
    .register('video', (el, ctx) =>
      mediaNode('video', 'video', el, ctx, el.attrs.src, {
        ...(el.attrs.name === undefined ? {} : { name: el.attrs.name }),
        ...(el.attrs.duration === undefined
          ? {}
          : { duration: el.attrs.duration }),
      }),
    )
    .register('file', (el, ctx) =>
      mediaNode('file', 'file', el, ctx, el.attrs.src, {
        ...(el.attrs.name === undefined ? {} : { name: el.attrs.name }),
        ...(el.attrs.size === undefined ? {} : { size: el.attrs.size }),
      }),
    )
    .register(
      'button',
      (el, ctx) => {
        const text = ctx.text(el.children).trim()
        const attrs = el.attrs
        if (attrs.type === 'link') {
          return {
            type: 'link-button',
            text: text === '' ? attrs.href : text,
            href: attrs.href,
          }
        }
        if (attrs.type === 'action' || attrs.type === 'submit') {
          return {
            type: 'button',
            key: attrs.id,
            text: text === '' ? attrs.id : text,
          }
        }
        // Only `action` and `link` are declared, so the engine lowers an input button before this handler runs; the
        // inline-code form keeps the command readable.
        return { type: 'text', text: `\`${attrs.text}\`` }
      },
      { variants: ['action', 'link'] },
    )
    .envelope('title')

  return {
    id: 'markdown',
    elements,
    limits: {
      'limit.payload.bytes': WECOM_LIMITS.payloadBytes,
      'limit.delete.window': WECOM_LIMITS.deleteWindow,
      'limit.buttons.row': WECOM_LIMITS.buttonsRow,
      'limit.buttons.rows': WECOM_LIMITS.buttonRows,
    },
    assemble: (nodes, envelope, ctx) => assembleDraft(nodes, envelope, ctx),
    serialize: (prepared, ctx) =>
      serializeDraft(prepared, ctx, Number(config.agentId)),
    check: (draft) => checkDraft(draft),
  }
}
