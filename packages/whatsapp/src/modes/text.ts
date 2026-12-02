/**
 * `text` mode: the only outbound representation the Cloud API programs against.
 *
 * The body is sent verbatim — WhatsApp has no escaping convention — but the platform documents four inline marks plus a
 * quoted-line prefix, so bold, italic, strike-through, monospace and block quotes reach the reader formatted instead of
 * disappearing. A link keeps its URL in the body because the platform has no link mark. Everything else takes the core
 * fallback and is reported as degraded; media becomes a message of its own.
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
  WHATSAPP_LIMITS,
} from './shared.ts'
import type {
  WhatsappMediaTag,
  WhatsappModeTypes,
  WhatsappNode,
} from './shared.ts'

/** The text run of rendered children and the nodes that cannot ride inside it. */
function textRun(nodes: readonly WhatsappNode[]): {
  text: string
  rest: WhatsappNode[]
} {
  let text = ''
  const rest: WhatsappNode[] = []
  for (const node of nodes) {
    if (node.type === 'text') text += node.text
    else rest.push(node)
  }
  return { text, rest }
}

/** One inline mark around the rendered children, keeping any media of the subtree outside it. */
function marked(
  children: readonly Element[],
  ctx: RenderContext<WhatsappModeTypes>,
  open: string,
  close = open,
): WhatsappNode[] {
  const run = textRun(ctx.render(children))
  if (run.text === '') return run.rest
  return [{ type: 'text', text: `${open}${run.text}${close}` }, ...run.rest]
}

/** One media message; a media element standing in phrasing content is reported as moved, not as degraded. */
function mediaNode(
  kind: Exclude<WhatsappMediaTag, 'sticker'>,
  el: Element,
  ctx: RenderContext<WhatsappModeTypes>,
  src: string,
  meta: { name?: string; duration?: number; size?: number },
): WhatsappNode {
  reportMovedMedia(el, ctx)
  return {
    type: 'media',
    kind,
    ref: ctx.resource(kind, src, meta),
    ...(meta.name === undefined ? {} : { name: meta.name }),
  }
}

/** The reply button of one `button[type=action]`. */
function buttonNode(
  el: Element<'button'>,
  ctx: RenderContext<WhatsappModeTypes>,
): WhatsappNode {
  const attrs = el.attrs
  if (attrs.type !== 'action') {
    // The registry declares the `action` variant alone, so the core fallback renders every other one.
    throw new Error(
      `whatsapp: <button type="${attrs.type}"> has no native handler`,
    )
  }
  return {
    type: 'button',
    id: attrs.id,
    title: ctx.text(el.children).trim(),
  }
}

/**
 * Build the `text` mode.
 *
 * @param config - the adapter configuration; it carries the link preview switch of every text body.
 * @returns the single mode this adapter registers.
 */
export function createTextMode(config: Config): Mode<WhatsappModeTypes> {
  const elements = new ElementRegistry<WhatsappModeTypes>()
    .register('text', (el) => ({ type: 'text', text: el.attrs.content }))
    .register('br', () => ({ type: 'text', text: '\n' }))
    // Paragraphs hand their children through, so inline media reaches `assemble` instead of being flattened away.
    .register('p', (el, ctx) => [
      ...ctx.render(el.children),
      { type: 'text', text: '\n\n' },
    ])
    .register('b', (el, ctx) => marked(el.children, ctx, '*'))
    .register('i', (el, ctx) => marked(el.children, ctx, '_'))
    .register('s', (el, ctx) => marked(el.children, ctx, '~'))
    // The platform's monospace mark has one form only: triple backticks, inline and block alike.
    .register('code', (el, ctx) => marked(el.children, ctx, '```'))
    .register('pre', (el, ctx) => marked(el.children, ctx, '```\n', '\n```'), {
      variants: ['lang'],
    })
    .register('blockquote', (el, ctx) => {
      const run = textRun(ctx.render(el.children))
      // The last paragraph of the subtree ends on a blank line; a quote does not spell it as an empty quoted line.
      const quoted = run.text
        .replace(/\n+$/, '')
        .split('\n')
        .map((line) => `> ${line}`)
        .join('\n')
      return [{ type: 'text', text: quoted }, ...run.rest]
    })
    .register('a', (el, ctx) => {
      const run = textRun(ctx.render(el.children))
      // WhatsApp auto-links a bare URL and has no link mark; appending the target keeps it visible in the body.
      const text =
        run.text.trim() === ''
          ? el.attrs.href
          : `${run.text} (${el.attrs.href})`
      return [{ type: 'text', text }, ...run.rest]
    })
    .register(
      'img',
      (el, ctx) => mediaNode('image', el, ctx, el.attrs.src, {}),
      { variants: ['inline'] },
    )
    .register('audio', (el, ctx) =>
      mediaNode('audio', el, ctx, el.attrs.src, {
        ...(el.attrs.name === undefined ? {} : { name: el.attrs.name }),
        ...(el.attrs.duration === undefined
          ? {}
          : { duration: el.attrs.duration }),
      }),
    )
    .register('video', (el, ctx) =>
      mediaNode('video', el, ctx, el.attrs.src, {
        ...(el.attrs.name === undefined ? {} : { name: el.attrs.name }),
        ...(el.attrs.duration === undefined
          ? {}
          : { duration: el.attrs.duration }),
      }),
    )
    .register('file', (el, ctx) =>
      mediaNode('file', el, ctx, el.attrs.src, {
        ...(el.attrs.name === undefined ? {} : { name: el.attrs.name }),
        ...(el.attrs.size === undefined ? {} : { size: el.attrs.size }),
      }),
    )
    .register('button', (el, ctx) => buttonNode(el, ctx), {
      variants: ['action'],
    })
    .register('button-group', (el, ctx) => ctx.render(el.children))

  return {
    id: 'text',
    elements,
    limits: {
      'limit.text.chars': WHATSAPP_LIMITS.text,
    },
    assemble: (nodes, _envelope, ctx) => assembleDraft(nodes, ctx),
    serialize: (prepared, ctx) =>
      serializeDraft(prepared, ctx, config.linkPreview),
    check: (draft) => checkDraft(draft),
  }
}
