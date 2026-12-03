/**
 * `html` mode: the only mode, a single MIME message per logical message.
 *
 * Native tags are the inline subset a mail body can express (`b`/`i`/`u`/`s`/`code`/`pre`/`a`/`p`/`blockquote`/
 * lists and media). Everything else takes the core fallback and is reported as degraded. `assemble` always returns
 * one draft — mail has no message splitting — and `serialize` writes the `<pre>`-wrapped HTML, the plain-text
 * alternative and the attachments.
 */

import { ElementRegistry } from '@deepseek-ai/cordis-plugin-im-core'
import type { Mode, RenderContext } from '@deepseek-ai/cordis-plugin-im-core'
import type { Element } from '@deepseek-ai/satori-element'
import {
  assembleDraft,
  escapeAttribute,
  escapeHtml,
  inlineNode,
  inlineRun,
  inlineWrapper,
  mediaNode,
  serializeDraft,
} from './shared.ts'
import type { MailModeTypes, MailNode } from './shared.ts'

/** An address a `mailto:` link can carry. */
const MAIL_ADDRESS = /^[^\s@<>]+@[^\s@<>]+$/

/** Wrap the inline text of `children` in one tag, letting media of the subtree follow it. */
function wrap(
  tag: string,
  ctx: RenderContext<MailModeTypes>,
  children: readonly Element[],
  textSuffix = '',
): MailNode[] {
  return inlineWrapper(tag, ctx.render(children), textSuffix)
}

/** Build the `html` mode. */
export function createHtmlMode(): Mode<MailModeTypes> {
  const elements = new ElementRegistry<MailModeTypes>()
    .register('text', (el) =>
      inlineNode(escapeHtml(el.attrs.content), el.attrs.content),
    )
    .register('br', () => inlineNode('<br>', '\n'))
    .register('p', (el, ctx) => wrap('p', ctx, el.children, '\n\n'))
    .register('b', (el, ctx) => wrap('b', ctx, el.children))
    .register('i', (el, ctx) => wrap('i', ctx, el.children))
    .register('u', (el, ctx) => wrap('u', ctx, el.children))
    .register('s', (el, ctx) => wrap('s', ctx, el.children))
    .register('code', (el, ctx) => {
      const content = ctx.text(el.children)
      return inlineNode(`<code>${escapeHtml(content)}</code>`, content)
    })
    .register('pre', (el, ctx) => {
      const content = ctx.text(el.children)
      return inlineNode(`<pre>${escapeHtml(content)}</pre>`, `${content}\n\n`)
    })
    .register('blockquote', (el, ctx) =>
      wrap('blockquote', ctx, el.children, '\n\n'),
    )
    .register('ul', (el, ctx) => wrap('ul', ctx, el.children))
    .register('ol', (el, ctx) => wrap('ol', ctx, el.children))
    .register('li', (el, ctx) => wrap('li', ctx, el.children, '\n'))
    .register('a', (el, ctx) => {
      const { html, text, rest } = inlineRun(ctx.render(el.children))
      const href = el.attrs.href
      const label = html === '' ? escapeHtml(href) : html
      const plain = text === '' ? href : text
      const plainText = plain === href ? href : `${plain} (${href})`
      return [
        inlineNode(
          `<a href="${escapeAttribute(href)}">${label}</a>`,
          plainText,
        ),
        ...rest,
      ]
    })
    .register(
      'at',
      (el) => {
        const id = el.attrs.id
        const label = el.attrs.name ?? id ?? el.attrs.type
        if (id !== undefined && MAIL_ADDRESS.test(id)) {
          return inlineNode(
            `<a href="mailto:${escapeAttribute(id)}">@${escapeHtml(id)}</a>`,
            `@${id}`,
          )
        }
        return inlineNode(escapeHtml(`@${label}`), `@${label}`)
      },
      { variants: ['user'] },
    )
    .register('img', (el, ctx) => mediaNode(el, ctx), { variants: ['inline'] })
    .register('audio', (el, ctx) => mediaNode(el, ctx))
    .register('video', (el, ctx) => mediaNode(el, ctx))
    .register('file', (el, ctx) => mediaNode(el, ctx))

  return {
    id: 'html',
    elements,
    limits: {},
    assemble: (nodes, envelope) => assembleDraft(nodes, envelope.quote),
    serialize: (prepared, ctx) => serializeDraft(prepared, ctx),
  }
}
