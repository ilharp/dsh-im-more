/**
 * The single `kmarkdown` mode: KOOK message text with its KMarkdown markup, and a card when the content needs one.
 *
 * Native tags are the ones the upstream encoder renders (`text`, `p`, `br`, `b`, `i`, `u`, `s`, `spoiler`, `code`,
 * `a`, `at`, `channel`, `emoji`) plus the block structure KMarkdown shows as text (headings, lists, quotes, fences, a
 * divider) and the media and buttons that only a card module can carry. A `<button type="input">` is not declared: a
 * click that sends a text as the reader has no card component, so the core fallback renders its label and command.
 * Everything else takes the core fallback, which keeps its text — the platform has no second way to render it.
 */

import { defineMode, ElementRegistry } from '@deepseek-ai/cordis-plugin-im-core'
import type { Mode, RenderContext } from '@deepseek-ai/cordis-plugin-im-core'
import { isPhrasingContainer } from '@deepseek-ai/satori-element'
import type { Element } from '@deepseek-ai/satori-element'
import { escapeKMarkdown } from '../kmarkdown.ts'
import {
  assembleDraft,
  BREAK,
  chunk,
  KOOK_LIMITS,
  mediaNode,
  quoteLines,
  serializeDraft,
  textNode,
  textOf,
  themeOf,
  withMark,
} from './shared.ts'
import type { KookButtonNode, KookModeTypes, KookNode } from './shared.ts'

/** Drop the paragraph breaks a container put in front of its content, so a list marker is not followed by a newline. */
function withoutLeadingBreaks(nodes: readonly KookNode[]): KookNode[] {
  let start = 0
  while (start < nodes.length && nodes[start]!.type === 'break') start += 1
  return nodes.slice(start)
}

/** The nodes of a render without its text runs, for a construct that carries the text in its own markup. */
function nonText(nodes: readonly KookNode[]): KookNode[] {
  return nodes.filter((node) => node.type !== 'text')
}

/** A heading: KMarkdown has no heading syntax, so a bold line stands in. */
function heading(nodes: readonly KookNode[]): KookNode[] {
  return [BREAK, ...withMark(nodes, '**'), BREAK]
}

/** The action button of one `<button>` element. */
function actionButton(
  el: Element<'button'>,
  ctx: RenderContext<KookModeTypes>,
): KookButtonNode {
  const label = textOf(ctx.render(el.children)).trim()
  if (el.attrs.type === 'link') {
    return {
      click: 'link',
      value: el.attrs.href,
      text: label === '' ? escapeKMarkdown(el.attrs.href) : label,
      theme: themeOf(el.attrs.theme),
    }
  }
  // `action` and `submit` both report their id back; the input variant never reaches a handler (not declared).
  const id = el.attrs.type === 'input' ? '' : el.attrs.id
  return {
    click: 'return-val',
    value: id,
    text: label === '' ? escapeKMarkdown(id) : label,
    theme: themeOf(el.attrs.theme),
  }
}

/**
 * Build the `kmarkdown` mode.
 * @returns the only mode of this adapter.
 */
export function createKmarkdownMode(): Mode<KookModeTypes> {
  const elements = new ElementRegistry<KookModeTypes>()
    .register('text', (el) => textNode(escapeKMarkdown(el.attrs.content)))
    .register('p', (el, ctx) => [BREAK, ...ctx.render(el.children), BREAK])
    .register('br', () => textNode('\n'))
    .register('b', (el, ctx) => withMark(ctx.render(el.children), '**'))
    .register('i', (el, ctx) => withMark(ctx.render(el.children), '*'))
    .register('u', (el, ctx) => withMark(ctx.render(el.children), '(ins)'))
    .register('s', (el, ctx) => withMark(ctx.render(el.children), '~~'))
    .register('spoiler', (el, ctx) =>
      withMark(ctx.render(el.children), '(spl)'),
    )
    .register('code', (el, ctx) => textNode(`\`${ctx.text(el.children)}\``))
    .register(
      'pre',
      (el, ctx) => {
        const language = el.attrs.lang ?? ''
        return textNode(`\`\`\`${language}\n${ctx.text(el.children)}\n\`\`\``)
      },
      { variants: ['lang'] },
    )
    .register('a', (el, ctx) => {
      const children = ctx.render(el.children)
      const label = textOf(children).trim()
      return [
        textNode(
          `[${label === '' ? escapeKMarkdown(el.attrs.href) : label}](${el.attrs.href})`,
        ),
        ...nonText(children),
      ]
    })
    .register(
      'at',
      (el) => {
        switch (el.attrs.type) {
          case 'user':
            return el.attrs.id === undefined
              ? textNode(escapeKMarkdown(`@${el.attrs.name ?? ''}`))
              : textNode(`(met)${el.attrs.id}(met)`)
          case 'all':
            return textNode('(met)all(met)')
          case 'here':
            return textNode('(met)here(met)')
          case 'role':
            return el.attrs.id === undefined
              ? textNode(escapeKMarkdown(`@${el.attrs.name ?? ''}`))
              : textNode(`(rol)${el.attrs.id}(rol)`)
        }
      },
      { variants: ['user', 'all', 'here', 'role'] },
    )
    .register('channel', (el) => textNode(`(chn)${el.attrs.id}(chn)`))
    .register('emoji', (el) => {
      const name = el.attrs.name ?? ''
      // `(emj)name(emj)[id]` names the guild emoji and falls back to its short code when the id is unknown.
      return el.attrs.id === '' || name === ''
        ? textNode(`:${name}:`)
        : textNode(`(emj)${name}(emj)[${el.attrs.id}]`)
    })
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
      if (parent?.type !== 'ol') {
        return [
          textNode('• '),
          ...withoutLeadingBreaks(ctx.render(el.children)),
          BREAK,
        ]
      }
      const index = Math.max(parent.children.indexOf(el), 0)
      const start = parent.attrs.start ?? 1
      return [
        textNode(`${start + index}. `),
        ...withoutLeadingBreaks(ctx.render(el.children)),
        BREAK,
      ]
    })
    .register('blockquote', (el, ctx) => quoteLines(ctx.render(el.children)))
    .register('hr', () => ({ type: 'divider' }))
    .register('img', (el, ctx) => mediaNode(el, ctx), { variants: ['inline'] })
    .register('audio', (el, ctx) => mediaNode(el, ctx))
    .register('video', (el, ctx) => mediaNode(el, ctx))
    .register('file', (el, ctx) => mediaNode(el, ctx))
    // `input` is deliberately not declared: the core fallback keeps the label and command text and reports the
    // dropped interaction.
    .register(
      'button',
      (el, ctx) => {
        const parent = ctx.ancestors[ctx.ancestors.length - 1]
        if (parent !== undefined && isPhrasingContainer(parent.type)) {
          ctx.report.moved.push({
            tag: 'button',
            reason: 'kook-button-lifted',
            path: ctx.stableId(el),
          })
        }
        return { type: 'buttons', buttons: [actionButton(el, ctx)] }
      },
      { variants: ['action', 'link', 'submit', 'theme', 'inline'] },
    )
    .register('button-group', (el, ctx) => {
      const buttons: KookButtonNode[] = []
      for (const node of ctx.render(el.children)) {
        if (node.type === 'buttons') buttons.push(...node.buttons)
      }
      return chunk(buttons, KOOK_LIMITS.buttonsPerRow).map((group) => ({
        type: 'buttons' as const,
        buttons: group,
      }))
    })

  return defineMode<KookModeTypes>()({
    id: 'kmarkdown',
    elements,
    limits: {
      'limit.text.chars': KOOK_LIMITS.textChars,
      'limit.buttons.row': KOOK_LIMITS.buttonsPerRow,
    },
    assemble: (nodes, _envelope, ctx) => assembleDraft(nodes, ctx),
    serialize: (prepared, ctx) => serializeDraft(prepared, ctx),
  })
}
