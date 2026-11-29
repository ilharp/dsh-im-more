/**
 * `html` mode: Telegram's `parse_mode: HTML`.
 *
 * Native tags are the documented subset (`b`/`i`/`u`/`s`/`a`/`code`/`pre`/
 * `blockquote`/`tg-spoiler`); everything else either becomes text inside a
 * draft or takes the core fallback. Media is sent as separate media messages
 * (albums for consecutive items) — including media that stood inside an inline
 * wrapper, which is lifted out of the text run and reported as moved — and
 * action, link and submit buttons become an inline keyboard. An `input` button
 * has no native form control here, so it takes the core fallback.
 */

import {
  ElementRegistry,
  type Mode,
  type RenderContext,
} from '@deepseek-ai/cordis-plugin-im-core'
import type { Element } from '@deepseek-ai/satori-element'
import {
  assembleDraft,
  checkDraft,
  escapeAttribute,
  escapeHtml,
  mediaNode,
  serializeDraft,
  TELEGRAM_LIMITS,
  textRun,
  type TelegramModeTypes,
  type TelegramNode,
} from './shared.ts'

/** Wrap the text of `children` in one inline tag; media of the subtree follows as its own message. */
function wrap(
  tag: string,
  ctx: RenderContext<TelegramModeTypes>,
  children: readonly Element[],
): TelegramNode[] {
  const { html, nodes } = textRun(ctx.render(children))
  return [
    ...(html === ''
      ? []
      : [{ type: 'text' as const, html: `<${tag}>${html}</${tag}>` }]),
    ...nodes,
  ]
}

/** Render a heading as a bold line, then the media of the heading, then the paragraph break. */
function heading(
  ctx: RenderContext<TelegramModeTypes>,
  children: readonly Element[],
): TelegramNode[] {
  const { html, nodes } = textRun(ctx.render(children))
  const line =
    html === '' ? [] : [{ type: 'text' as const, html: `<b>${html}</b>` }]
  return [...line, ...nodes, { type: 'text', html: '\n\n' }]
}

/** Build the `html` mode. */
export function createHtmlMode(): Mode<TelegramModeTypes> {
  const elements = new ElementRegistry<TelegramModeTypes>()
    .register('text', (el) => ({
      type: 'text',
      html: escapeHtml(el.attrs.content),
    }))
    .register('br', () => ({ type: 'text', html: '\n' }))
    // Paragraphs hand their children through so that media reaches `assemble` instead of being flattened away.
    .register('p', (el, ctx) => [
      ...ctx.render(el.children),
      { type: 'text', html: '\n\n' },
    ])
    .register('b', (el, ctx) => wrap('b', ctx, el.children))
    .register('i', (el, ctx) => wrap('i', ctx, el.children))
    .register('u', (el, ctx) => wrap('u', ctx, el.children))
    .register('s', (el, ctx) => wrap('s', ctx, el.children))
    .register('spoiler', (el, ctx) => wrap('tg-spoiler', ctx, el.children))
    .register('blockquote', (el, ctx) => wrap('blockquote', ctx, el.children))
    .register('code', (el, ctx) => ({
      type: 'text',
      html: `<code>${escapeHtml(ctx.text(el.children))}</code>`,
    }))
    .register('pre', (el, ctx) => {
      const text = escapeHtml(ctx.text(el.children))
      const language = el.attrs.lang
      return {
        type: 'text',
        html:
          language === undefined
            ? `<pre>${text}</pre>`
            : `<pre><code class="language-${escapeAttribute(language)}">${text}</code></pre>`,
      }
    })
    .register('a', (el, ctx) => {
      const { html, nodes } = textRun(ctx.render(el.children))
      // A link around nothing but an image keeps the URL as its label; the image follows as its own message.
      const label = html === '' ? escapeHtml(el.attrs.href) : html
      return [
        {
          type: 'text' as const,
          html: `<a href="${escapeAttribute(el.attrs.href)}">${label}</a>`,
        },
        ...nodes,
      ]
    })
    .register(
      'at',
      (el) => {
        if (el.attrs.id !== undefined && el.attrs.type === 'user') {
          const label = escapeHtml(el.attrs.name ?? el.attrs.id)
          return {
            type: 'text',
            html: `<a href="tg://user?id=${escapeAttribute(el.attrs.id)}">${label}</a>`,
          }
        }
        const label = el.attrs.name ?? el.attrs.type
        return { type: 'text', html: escapeHtml(`@${label}`) }
      },
      { variants: ['user', 'all', 'here', 'role'] },
    )
    .register('h1', (el, ctx) => heading(ctx, el.children))
    .register('h2', (el, ctx) => heading(ctx, el.children))
    .register('h3', (el, ctx) => heading(ctx, el.children))
    .register('h4', (el, ctx) => heading(ctx, el.children))
    .register('h5', (el, ctx) => heading(ctx, el.children))
    .register('h6', (el, ctx) => heading(ctx, el.children))
    .register('ul', (el, ctx) => ctx.render(el.children))
    .register('ol', (el, ctx) => ctx.render(el.children))
    .register('li', (el, ctx) => {
      const { html, nodes } = textRun(ctx.render(el.children))
      const line =
        html === '' ? [] : [{ type: 'text' as const, html: `• ${html}` }]
      return [...line, ...nodes, { type: 'text', html: '\n' }]
    })
    .register('hr', () => ({ type: 'text', html: '\n—\n' }))
    .register('img', (el, ctx) => mediaNode(el, ctx), { variants: ['inline'] })
    .register('video', (el, ctx) => mediaNode(el, ctx))
    .register('audio', (el, ctx) => mediaNode(el, ctx))
    .register('file', (el, ctx) => mediaNode(el, ctx))
    .register('emoji', (el) => ({
      type: 'text',
      html: escapeHtml(el.attrs.name ?? ''),
    }))
    .register('channel', (el) => ({
      type: 'text',
      html: escapeHtml(el.attrs.name ?? ''),
    }))
    .register('small', (el, ctx) => ctx.render(el.children))
    .register(
      'button',
      (el, ctx) => {
        if (el.attrs.type === 'link') {
          return {
            type: 'button',
            button: {
              kind: 'link',
              text: ctx.text(el.children).trim() || el.attrs.href,
              url: el.attrs.href,
            },
          }
        }
        // `input` is not a declared variant (the core fallback renders it as text), but the attribute union still holds it.
        if (el.attrs.type === 'input') {
          return {
            type: 'text',
            html: escapeHtml(ctx.text(el.children).trim() || el.attrs.text),
          }
        }
        return {
          type: 'button',
          button: {
            kind: 'callback',
            text: ctx.text(el.children).trim() || el.attrs.id,
            data: el.attrs.id,
          },
        }
      },
      { variants: ['action', 'link', 'submit'] },
    )

  return {
    id: 'html',
    elements,
    limits: {
      'limit.text.chars': TELEGRAM_LIMITS.text,
      'limit.buttons.row': TELEGRAM_LIMITS.buttonsPerRow,
      'limit.stream.interval': TELEGRAM_LIMITS.streamIntervalMs,
      'limit.message.parts': TELEGRAM_LIMITS.parts,
      'limit.delete.window': TELEGRAM_LIMITS.deleteWindowMs,
    },
    assemble: (nodes) => assembleDraft(nodes),
    serialize: (prepared, ctx) => serializeDraft(prepared, ctx, 'HTML'),
    check: (draft) => checkDraft(draft),
  }
}
