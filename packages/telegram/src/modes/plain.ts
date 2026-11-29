/**
 * `plain` mode: no `parse_mode`, no formatting, no inline keyboard.
 *
 * Text is sent verbatim; links keep only their label, mentions become
 * `@name`, and buttons degrade to text lines. Media still goes out as media
 * messages — including media that stood inside an inline wrapper, which is
 * lifted out of the text run and reported as moved — so a platform that
 * refuses HTML can still receive the content.
 */

import { ElementRegistry, type Mode } from '@deepseek-ai/cordis-plugin-im-core'
import {
  assembleDraft,
  checkDraft,
  inlineText,
  mediaNode,
  serializeDraft,
  TELEGRAM_LIMITS,
  textRun,
  type TelegramModeTypes,
} from './shared.ts'

/** Build the `plain` mode. */
export function createPlainMode(): Mode<TelegramModeTypes> {
  const elements = new ElementRegistry<TelegramModeTypes>()
    .register('text', (el) => ({ type: 'text', html: el.attrs.content }))
    .register('br', () => ({ type: 'text', html: '\n' }))
    // Paragraphs hand their children through so that media reaches `assemble` instead of being flattened away.
    .register('p', (el, ctx) => [
      ...ctx.render(el.children),
      { type: 'text', html: '\n\n' },
    ])
    .register('a', (el, ctx) => {
      const { html, nodes } = textRun(ctx.render(el.children))
      // A link around nothing but an image keeps the URL as its label; the image follows as its own message.
      return [
        { type: 'text' as const, html: html === '' ? el.attrs.href : html },
        ...nodes,
      ]
    })
    .register(
      'at',
      (el) => ({
        type: 'text',
        html: `@${el.attrs.name ?? (el.attrs.type === 'user' ? el.attrs.id : undefined) ?? el.attrs.type}`,
      }),
      { variants: ['user', 'all', 'here', 'role'] },
    )
    .register('img', (el, ctx) => mediaNode(el, ctx), { variants: ['inline'] })
    .register('video', (el, ctx) => mediaNode(el, ctx))
    .register('audio', (el, ctx) => mediaNode(el, ctx))
    .register('file', (el, ctx) => mediaNode(el, ctx))
    .register(
      'button',
      (el, ctx) => ({
        type: 'text',
        html: `[${inlineText(ctx.render(el.children)).trim() || (el.attrs.type === 'link' ? el.attrs.href : el.attrs.type === 'input' ? el.attrs.text : el.attrs.id)}]\n`,
      }),
      { variants: ['action', 'link', 'submit'] },
    )

  return {
    id: 'plain',
    elements,
    limits: {
      'limit.text.chars': TELEGRAM_LIMITS.text,
      'limit.stream.interval': TELEGRAM_LIMITS.streamIntervalMs,
      'limit.message.parts': TELEGRAM_LIMITS.parts,
      'limit.delete.window': TELEGRAM_LIMITS.deleteWindowMs,
    },
    assemble: (nodes) => assembleDraft(nodes),
    serialize: (prepared, ctx) => serializeDraft(prepared, ctx, undefined),
    check: (draft) => checkDraft(draft),
  }
}
