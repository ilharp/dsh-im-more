/**
 * `html` mode: Matrix's `org.matrix.custom.html` rich text, with the plain `body` produced from the same traversal.
 *
 * Native tags are the specification's allowed subset (`b`/`i`/`u`/`s`/`del`/`code`/`pre`/`a`/`p`/`blockquote`/lists/
 * headings/table/details/spoiler); everything else takes the core fallback and is reported as degraded. A user mention
 * renders as a `matrix.to` link and collects into `m.mentions`; `@room` is the room mention. Media never stays inline:
 * each media element becomes its own event and is reported as moved when it stood in phrasing content.
 */

import { ElementRegistry } from '@deepseek-ai/cordis-plugin-im-core'
import type { Mode, RenderContext } from '@deepseek-ai/cordis-plugin-im-core'
import type { Element } from '@deepseek-ai/satori-element'
import { addMention, createMentionSet } from '../mentions.ts'
import {
  assembleDrafts,
  escapeAttribute,
  escapeHtml,
  htmlNode,
  inlineRun,
  inlineWrapper,
  mediaNode,
  mentionNodes,
  serializeDraft,
} from './shared.ts'
import type { MatrixModeTypes, MatrixNode } from './shared.ts'

/** The `matrix.to` prefix of a room or user link. */
const MATRIX_LINK = 'https://matrix.to/#/'

/** Wrap the inline text of `children` in one tag, letting media of the subtree follow it. */
function wrap(
  tag: string,
  ctx: RenderContext<MatrixModeTypes>,
  children: readonly Element[],
  textSuffix = '',
): MatrixNode[] {
  return inlineWrapper(tag, ctx.render(children), textSuffix)
}

/** Prefix every line of a blockquote text projection with `> `. */
function quoteText(text: string): string {
  const body = text.replace(/\n+$/, '')
  if (body === '') return '\n\n'
  return `${body
    .split('\n')
    .map((line) => `> ${line}`)
    .join('\n')}\n\n`
}

/** The text of one table cell, with block children separated by a space. */
function cellText(ctx: RenderContext<MatrixModeTypes>, cell: Element): string {
  return cell.children
    .map((child) => ctx.text([child]))
    .filter((part) => part.trim() !== '')
    .join(' ')
    .replace(/\s+/g, ' ')
    .trim()
}

/** The `- ` / `1. ` marker of one list item, plus its task-list box. */
function listMarker(
  el: Element<'li'>,
  ctx: RenderContext<MatrixModeTypes>,
): string {
  const parent = ctx.ancestors[ctx.ancestors.length - 1]
  let marker = '- '
  if (parent?.type === 'ol') {
    const start =
      typeof parent.attrs.start === 'number' ? parent.attrs.start : 1
    const index = parent.children.indexOf(el)
    marker = `${start + Math.max(0, index)}. `
  }
  if (el.attrs.checked === true) marker += '[x] '
  else if (el.attrs.checked === false) marker += '[ ] '
  return marker
}

/** Build the `html` mode. */
export function createHtmlMode(): Mode<MatrixModeTypes> {
  const elements = new ElementRegistry<MatrixModeTypes>()
    .register('text', (el) =>
      htmlNode(escapeHtml(el.attrs.content), el.attrs.content),
    )
    .register('br', () => htmlNode('<br/>', '\n'))
    .register('p', (el, ctx) => wrap('p', ctx, el.children, '\n\n'))
    .register('b', (el, ctx) => wrap('strong', ctx, el.children))
    .register('i', (el, ctx) => wrap('em', ctx, el.children))
    .register('u', (el, ctx) => wrap('u', ctx, el.children))
    .register('s', (el, ctx) => wrap('del', ctx, el.children))
    .register('spoiler', (el, ctx) => {
      const run = inlineRun(ctx.render(el.children))
      // The hidden text reaches `formatted_body` only: `body` must not repeat what the spoiler hides.
      return [
        htmlNode(
          `<span data-mx-spoiler>${run.html}</span>`,
          '[剧透]',
          mentionNodes(run.mentions),
        ),
        ...run.rest,
      ]
    })
    .register('code', (el, ctx) => {
      const content = ctx.text(el.children)
      return htmlNode(`<code>${escapeHtml(content)}</code>`, content)
    })
    .register(
      'pre',
      (el, ctx) => {
        const content = ctx.text(el.children)
        const language = el.attrs.lang
        const html =
          language === undefined || language === ''
            ? `<pre>${escapeHtml(content)}</pre>`
            : `<pre><code class="language-${escapeAttribute(language)}">${escapeHtml(content)}</code></pre>`
        return htmlNode(html, `${content}\n\n`)
      },
      { variants: ['lang'] },
    )
    .register('a', (el, ctx) => {
      const run = inlineRun(ctx.render(el.children))
      const href = el.attrs.href
      const label = run.html === '' ? escapeHtml(href) : run.html
      const plain = run.text === '' ? href : run.text
      return [
        htmlNode(
          `<a href="${escapeAttribute(href)}">${label}</a>`,
          plain === href ? href : `${plain} (${href})`,
          mentionNodes(run.mentions),
        ),
        ...run.rest,
      ]
    })
    .register(
      'at',
      (el) => {
        if (el.attrs.type === 'all')
          return htmlNode('@room', '@room', [{ room: true }])
        if (el.attrs.type === 'user' && el.attrs.id !== undefined) {
          const id = el.attrs.id
          const label = escapeHtml(el.attrs.name ?? id)
          return htmlNode(
            `<a href="${MATRIX_LINK}${escapeAttribute(id)}">${label}</a>`,
            el.attrs.name ?? id,
            [{ user: id }],
          )
        }
        return htmlNode(
          escapeHtml(el.attrs.name ?? el.attrs.id ?? el.attrs.type),
          el.attrs.name ?? el.attrs.id ?? '',
        )
      },
      { variants: ['user', 'all'] },
    )
    .register('channel', (el) => {
      const id = el.attrs.id
      const label = escapeHtml(el.attrs.name ?? id)
      return htmlNode(
        `<a href="${MATRIX_LINK}${escapeAttribute(id)}">${label}</a>`,
        el.attrs.name ?? id,
      )
    })
    .register('emoji', (el) => {
      const label = `:${el.attrs.name ?? el.attrs.id}:`
      return htmlNode(escapeHtml(label), label)
    })
    .register('h1', (el, ctx) => wrap('h1', ctx, el.children, '\n\n'))
    .register('h2', (el, ctx) => wrap('h2', ctx, el.children, '\n\n'))
    .register('h3', (el, ctx) => wrap('h3', ctx, el.children, '\n\n'))
    .register('h4', (el, ctx) => wrap('h4', ctx, el.children, '\n\n'))
    .register('h5', (el, ctx) => wrap('h5', ctx, el.children, '\n\n'))
    .register('h6', (el, ctx) => wrap('h6', ctx, el.children, '\n\n'))
    .register('blockquote', (el, ctx) => {
      const run = inlineRun(ctx.render(el.children))
      return [
        htmlNode(
          `<blockquote>${run.html}</blockquote>`,
          quoteText(run.text),
          mentionNodes(run.mentions),
        ),
        ...run.rest,
      ]
    })
    .register('ul', (el, ctx) => wrap('ul', ctx, el.children))
    .register('ol', (el, ctx) => {
      const run = inlineRun(ctx.render(el.children))
      const start =
        typeof el.attrs.start === 'number' ? ` start="${el.attrs.start}"` : ''
      return [
        htmlNode(
          `<ol${start}>${run.html}</ol>`,
          run.text,
          mentionNodes(run.mentions),
        ),
        ...run.rest,
      ]
    })
    .register(
      'li',
      (el, ctx) => {
        const run = inlineRun(ctx.render(el.children))
        const box =
          el.attrs.checked === true
            ? '[x] '
            : el.attrs.checked === false
              ? '[ ] '
              : ''
        return [
          htmlNode(
            `<li>${box}${run.html}</li>`,
            `${listMarker(el, ctx)}${run.text}\n`,
            mentionNodes(run.mentions),
          ),
          ...run.rest,
        ]
      },
      { variants: ['checked', 'nested'] },
    )
    .register('hr', () => htmlNode('<hr/>', '\n---\n'))
    .register(
      'table',
      (el, ctx) => {
        const rows = el.children.filter(
          (child): child is Element<'tr'> => child.type === 'tr',
        )
        const first = rows[0]
        const header =
          first !== undefined &&
          first.children.length > 0 &&
          first.children.every((cell) => cell.type === 'th')
            ? first
            : undefined
        const bodyRows = header === undefined ? rows : rows.slice(1)
        const renderedRow = (row: Element<'tr'>) => inlineRun(ctx.render([row]))
        const headerRun = header === undefined ? undefined : renderedRow(header)
        const bodyRuns = bodyRows.map(renderedRow)
        const html = [
          '<table>',
          headerRun === undefined ? '' : `<thead>${headerRun.html}</thead>`,
          `<tbody>${bodyRuns.map((run) => run.html).join('')}</tbody>`,
          '</table>',
        ].join('')
        const headerCells =
          header === undefined
            ? []
            : header.children
                .filter((cell) => cell.type === 'th' || cell.type === 'td')
                .map((cell) => cellText(ctx, cell))
        const lines = bodyRows.map((row) =>
          row.children
            .filter((cell) => cell.type === 'th' || cell.type === 'td')
            .map((cell, index) => {
              const value = cellText(ctx, cell)
              const head = headerCells[index]
              return head === undefined || head === ''
                ? value
                : `${head}: ${value}`
            })
            .join(' | '),
        )
        const mentions = createMentionSet()
        for (const run of [headerRun, ...bodyRuns]) {
          if (run === undefined) continue
          for (const mention of mentionNodes(run.mentions))
            addMention(mentions, mention)
        }
        const text = lines.join('\n')
        return [
          htmlNode(
            html,
            text === '' ? '' : `${text}\n`,
            mentionNodes(mentions),
          ),
          ...(headerRun?.rest ?? []),
          ...bodyRuns.flatMap((run) => run.rest),
        ]
      },
      { variants: ['align'] },
    )
    .register('tr', (el, ctx) => {
      const run = inlineRun(ctx.render(el.children))
      return [
        htmlNode(`<tr>${run.html}</tr>`, run.text, mentionNodes(run.mentions)),
        ...run.rest,
      ]
    })
    .register('th', (el, ctx) => {
      const run = inlineRun(ctx.render(el.children))
      const align =
        el.attrs.align === undefined
          ? ''
          : ` align="${escapeAttribute(el.attrs.align)}"`
      return [
        htmlNode(
          `<th${align}>${run.html}</th>`,
          run.text,
          mentionNodes(run.mentions),
        ),
        ...run.rest,
      ]
    })
    .register(
      'td',
      (el, ctx) => {
        const run = inlineRun(ctx.render(el.children))
        const align =
          el.attrs.align === undefined
            ? ''
            : ` align="${escapeAttribute(el.attrs.align)}"`
        return [
          htmlNode(
            `<td${align}>${run.html}</td>`,
            run.text,
            mentionNodes(run.mentions),
          ),
          ...run.rest,
        ]
      },
      { variants: ['block'] },
    )
    .register('details', (el, ctx) => {
      const run = inlineRun(ctx.render(el.children))
      const open = el.attrs.open === true ? ' open' : ''
      return [
        htmlNode(
          `<details${open}>${run.html}</details>`,
          `▸ ${run.text}`,
          mentionNodes(run.mentions),
        ),
        ...run.rest,
      ]
    })
    .register('summary', (el, ctx) => wrap('summary', ctx, el.children, '\n'))
    .register('small', (el, ctx) => ctx.render(el.children))
    .register('img', (el, ctx) => mediaNode(el, ctx), { variants: ['inline'] })
    .register('audio', (el, ctx) => mediaNode(el, ctx))
    .register('video', (el, ctx) => mediaNode(el, ctx))
    .register('file', (el, ctx) => mediaNode(el, ctx))

  return {
    id: 'html',
    elements,
    limits: {},
    assemble: (nodes) => assembleDrafts(nodes),
    serialize: (prepared, ctx) => serializeDraft(prepared, ctx),
  }
}
