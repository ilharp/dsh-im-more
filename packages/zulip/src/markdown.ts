/**
 * Inbound markdown: Zulip's dialect tokens become DSH elements, and a Zulip quote header is split off the body.
 *
 * Zulip returns the author's markdown (the event queue is registered with `apply_markdown: false`), so decoding is a
 * token-table mapping. Two shapes need help beyond the standard tokens: upload links, whose source must become the
 * bot's own `satori:` route because fetching it needs credentials, and bare `@**Name**` mentions, whose user id is not
 * in the token.
 */

import { h } from '@deepseek-ai/cordis-plugin-im-core'
import type { Element } from '@deepseek-ai/cordis-plugin-im-core'
import type { Token, Tokens } from 'marked'
import { unescape } from './modes/shared.ts'

/** What the token mapping needs from the adapter. */
export interface MarkdownDecodeOptions {
  /** Rewrite a `/user_uploads/…` source to the bot's internal route, or undefined when it is not an upload. */
  mediaSrc(src: string): string | undefined
  /** Resolve a bare mention name to a user id; undefined when no user carries that name. */
  userIdOf(name: string): Promise<string | undefined>
}

/** The `text` field of a token, when the token carries one. */
function textOf(token: Token): string | undefined {
  const text = (token as Tokens.Generic).text
  return typeof text === 'string' ? text : undefined
}

/** The child tokens of a token, if it has any. */
function childrenOf(token: Token): Token[] | undefined {
  const tokens = (token as Tokens.Generic).tokens
  return Array.isArray(tokens) ? tokens : undefined
}

/** A named field of a token. */
function fieldOf(token: Token, key: string): unknown {
  return (token as Tokens.Generic)[key]
}

/** The language of a fenced code token, when it declared one. */
function langOf(token: Token): string | undefined {
  const lang = fieldOf(token, 'lang')
  return typeof lang === 'string' && lang !== '' ? lang : undefined
}

/** The alignment of one table column, when the table declared one. */
function alignOf(
  token: Token,
  index: number,
): 'left' | 'center' | 'right' | undefined {
  const align = fieldOf(token, 'align')
  if (!Array.isArray(align)) return undefined
  const value = align[index]
  return value === 'left' || value === 'center' || value === 'right'
    ? value
    : undefined
}

/** Whether a path names an image by its extension (the promotion rule of upload links). */
export function isImageName(path: string): boolean {
  const lower = path.toLowerCase()
  return ['.png', '.jpg', '.jpeg', '.gif', '.webp', '.heic'].some((extension) =>
    lower.endsWith(extension),
  )
}

/**
 * Map one run of marked tokens to elements.
 *
 * @param tokens - a block or inline token list.
 * @param options - the adapter helpers (upload sources, mention names).
 * @returns the elements, in document order.
 */
export async function decodeTokens(
  tokens: readonly Token[],
  options: MarkdownDecodeOptions,
): Promise<Element[]> {
  const elements: Element[] = []
  for (const token of tokens) {
    elements.push(...(await decodeToken(token, options)))
  }
  return elements
}

/** Map one token to elements. */
async function decodeToken(
  token: Token,
  options: MarkdownDecodeOptions,
): Promise<Element[]> {
  const custom = (token as Tokens.Generic).type
  switch (custom) {
    case 'space':
    case 'def':
      return []
    case 'paragraph': {
      const children = childrenOf(token)
      return [
        h(
          'p',
          {},
          ...(children === undefined
            ? []
            : await decodeTokens(children, options)),
        ),
      ]
    }
    case 'text':
    case 'escape': {
      const children = childrenOf(token)
      if (children !== undefined) return decodeTokens(children, options)
      const text = textOf(token) ?? token.raw
      return [h.text(unescape(text))]
    }
    case 'strong': {
      const children = childrenOf(token)
      return [
        h(
          'b',
          {},
          ...(children === undefined
            ? []
            : await decodeTokens(children, options)),
        ),
      ]
    }
    case 'em': {
      const children = childrenOf(token)
      return [
        h(
          'i',
          {},
          ...(children === undefined
            ? []
            : await decodeTokens(children, options)),
        ),
      ]
    }
    case 'del': {
      const children = childrenOf(token)
      return [
        h(
          's',
          {},
          ...(children === undefined
            ? []
            : await decodeTokens(children, options)),
        ),
      ]
    }
    case 'codespan': {
      return [h('code', {}, h.text(textOf(token) ?? ''))]
    }
    case 'code': {
      const text = textOf(token) ?? ''
      const lang = langOf(token)
      // Zulip's multi-line quote syntax is a fenced block whose language is `quote`.
      if (lang === 'quote')
        return [h('blockquote', {}, h('p', {}, h.text(text)))]
      return [h('pre', lang === undefined ? {} : { lang }, h.text(text))]
    }
    case 'blockquote': {
      const children = childrenOf(token)
      return [
        h(
          'blockquote',
          {},
          ...(children === undefined
            ? []
            : await decodeTokens(children, options)),
        ),
      ]
    }
    case 'list': {
      const ordered = fieldOf(token, 'ordered') === true
      const start = fieldOf(token, 'start')
      const rawItems = fieldOf(token, 'items')
      const items: Element[] = []
      for (const item of Array.isArray(rawItems) ? (rawItems as Token[]) : []) {
        if ((item as Tokens.Generic).type !== 'list_item') continue
        const checked =
          fieldOf(item, 'task') === true
            ? fieldOf(item, 'checked') === true
            : undefined
        const parts = await decodeTokens(childrenOf(item) ?? [], options)
        items.push(
          checked === undefined
            ? h('li', {}, ...parts)
            : h('li', { checked }, ...parts),
        )
      }
      return ordered
        ? [
            h(
              'ol',
              typeof start === 'number' && start > 1 ? { start } : {},
              ...items,
            ),
          ]
        : [h('ul', {}, ...items)]
    }
    case 'table': {
      const rows: Element[] = []
      const header = fieldOf(token, 'header')
      if (Array.isArray(header)) {
        const cells: Element[] = []
        for (const [index, cell] of header.entries()) {
          const align = alignOf(token, index)
          const parts = await decodeTokens(cellTokens(cell), options)
          cells.push(h('th', align === undefined ? {} : { align }, ...parts))
        }
        rows.push(h('tr', {}, ...cells))
      }
      const body = fieldOf(token, 'rows')
      if (Array.isArray(body)) {
        for (const row of body) {
          const cells: Element[] = []
          for (const [index, cell] of (Array.isArray(row)
            ? row
            : []
          ).entries()) {
            const align = alignOf(token, index)
            const parts = await decodeTokens(cellTokens(cell), options)
            cells.push(h('td', align === undefined ? {} : { align }, ...parts))
          }
          rows.push(h('tr', {}, ...cells))
        }
      }
      return [h('table', {}, ...rows)]
    }
    case 'hr':
      return [h('hr')]
    case 'heading': {
      // Zulip has no heading syntax, so the author's line is shown literally.
      return [h.text(token.raw.replace(/\s+$/, ''))]
    }
    case 'link': {
      const href = (fieldOf(token, 'href') as string | undefined) ?? ''
      const children = childrenOf(token)
      const label = unescape(textOf(token) ?? '')
      const parts =
        children === undefined
          ? [h.text(label)]
          : await decodeTokens(children, options)
      const media = href === '' ? undefined : options.mediaSrc(href)
      if (media !== undefined && isImageName(href)) {
        return [
          h('img', { src: media, ...(label === '' ? {} : { alt: label }) }),
        ]
      }
      return [h('a', { href }, ...parts)]
    }
    case 'image': {
      const href = (fieldOf(token, 'href') as string | undefined) ?? ''
      const alt = unescape(textOf(token) ?? '')
      const media = href === '' ? undefined : options.mediaSrc(href)
      const src = media ?? href
      return [h('img', { src, ...(alt === '' ? {} : { alt }) })]
    }
    case 'br':
      return [h('br')]
    case 'html':
      // Zulip escapes user-entered HTML, so the author saw these tags literally.
      return [h.text(token.raw)]
    case 'zulip.at': {
      const name =
        typeof fieldOf(token, 'name') === 'string'
          ? (fieldOf(token, 'name') as string)
          : ''
      const id =
        typeof fieldOf(token, 'id') === 'string'
          ? (fieldOf(token, 'id') as string)
          : undefined
      if (name === 'all' || name === 'everyone' || name === 'stream')
        return [h('at', { type: 'all' })]
      if (id !== undefined)
        return [h('at', { type: 'user', id, ...(name === '' ? {} : { name }) })]
      const resolved = await options.userIdOf(name)
      if (resolved === undefined) return [h.text(`@**${name}**`)]
      return [h('at', { type: 'user', id: resolved, name })]
    }
    case 'zulip.at.role': {
      const name =
        typeof fieldOf(token, 'name') === 'string'
          ? (fieldOf(token, 'name') as string)
          : ''
      // The vocabulary requires an id for a role mention; Zulip's group mention has only the group name.
      if (name === '') return [h.text(token.raw)]
      return [h('at', { type: 'role', id: name, name })]
    }
    case 'zulip.sharp': {
      const stream =
        typeof fieldOf(token, 'stream') === 'string'
          ? (fieldOf(token, 'stream') as string)
          : ''
      const topic =
        typeof fieldOf(token, 'topic') === 'string'
          ? (fieldOf(token, 'topic') as string)
          : undefined
      if (stream === '') return [h.text(token.raw)]
      return [h('channel', { id: topic ?? stream, name: stream })]
    }
    case 'zulip.spoiler': {
      const children = childrenOf(token)
      return [
        h(
          'spoiler',
          {},
          ...(children === undefined
            ? []
            : await decodeTokens(children, options)),
        ),
      ]
    }
    default: {
      // A token this adapter does not map: keeping its text loses no content.
      const children = childrenOf(token)
      if (children !== undefined) return decodeTokens(children, options)
      return [h.text(unescape(textOf(token) ?? token.raw))]
    }
  }
}

/** The inline tokens of one table cell. */
function cellTokens(cell: unknown): Token[] {
  if (typeof cell !== 'object' || cell === null) return []
  const tokens = (cell as { tokens?: unknown }).tokens
  return Array.isArray(tokens) ? (tokens as Token[]) : []
}

/** The result of splitting a Zulip quote header off a message body. */
export interface QuoteSplit {
  /** Id of the quoted message, when the body started with the platform's quote header. */
  quoteId?: string
  /** The message body without the header and the quote fence (the whole content when no header matched). */
  body: string
}

/** `@_**Alice|31** [Said](https://…/near/214):` — the header Zulip's "quote and reply" writes. */
const QUOTE_HEADER =
  /^@_\*\*(?<name>.+)\|(?<id>\d+)\*\* \[[^\]]*\]\((?<url>\S*near\/(?<mid>\d+))\):?$/

/**
 * Split a quote header and its `quote` fence off a message body.
 *
 * The name part accepts any character (Chinese and spaced names included), and the link label is matched
 * case-insensitively by ignoring it entirely. A body whose fence never closes is treated as having no header, so no
 * content is lost.
 *
 * @param content - the message content as the author wrote it.
 * @returns the quoted message id (when found) and the body to decode.
 */
export function splitQuote(content: string): QuoteSplit {
  const lines = content.split('\n')
  if (lines.length < 3) return { body: content }
  const header = QUOTE_HEADER.exec(lines[0]!)
  const quoteId = header?.groups?.mid
  if (header === null || quoteId === undefined) return { body: content }
  if (!lines[1]!.trim().startsWith('```quote')) return { body: content }
  const close = lines.findIndex(
    (line, index) => index >= 2 && line.trim() === '```',
  )
  if (close < 0) return { body: content }
  return {
    quoteId,
    body: lines
      .slice(close + 1)
      .join('\n')
      .trim(),
  }
}
