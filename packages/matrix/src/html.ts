/**
 * `formatted_body` decoding: Matrix's HTML subset becomes Satori elements.
 *
 * The traversal follows the upstream adapter (`html5parser` + a tag table) and keeps two one-line bug fixes from the
 * migration: an unknown named character reference stays as written instead of duplicating the whole text node, and an
 * image's `alt` is read from `alt` rather than from `src`. A Matrix rich reply carries a duplicated fallback block
 * (`<mx-reply>`); the whole block is dropped, as the specification tells clients to strip it.
 */

import { h } from '@deepseek-ai/satori-element'
import type { Element } from '@deepseek-ai/satori-element'
import { parse, SyntaxKind } from 'html5parser'
import type { INode, ITag } from 'html5parser'

/** What the traversal needs from the bot: a way to turn `mxc://` into a fetchable `satori:` source. */
export interface HtmlDecodeOptions {
  /** Turn an `mxc://` URI into the bot's authenticated internal source. */
  mediaSource: (mxc: string) => string
}

/** The named character references the traversal decodes (the upstream adapter's table). */
const ENTITIES: Record<string, string> = {
  nbsp: ' ',
  cent: '¢',
  pound: '£',
  yen: '¥',
  euro: '€',
  copy: '©',
  reg: '®',
  lt: '<',
  gt: '>',
  quot: '"',
  amp: '&',
  apos: "'",
}

/**
 * Decode named, decimal and hexadecimal character references of one text run.
 *
 * A named reference outside {@link ENTITIES} is not an error: it stays as written. (Upstream returned the whole text
 * node in that case, which duplicated everything around the unknown reference.)
 *
 * @param text - raw character data of one HTML text node.
 * @returns the text with the known references decoded.
 */
export function decodeHE(text: string): string {
  const regex = /&(([a-z0-9]+)|(#[0-9]{1,6})|(#x[0-9a-fA-F]{1,6}));/gi
  return text.replace(
    regex,
    (
      raw: string,
      _whole: string,
      name?: string,
      dec?: string,
      hex?: string,
    ) => {
      if (name) return ENTITIES[name] ?? raw
      if (dec) return String.fromCharCode(Number(dec.substring(1)))
      if (hex) return String.fromCharCode(parseInt(hex.substring(2), 16))
      return raw
    },
  )
}

/** One attribute of a parsed tag, as written in the source. */
function attribute(node: ITag, name: string): string | undefined {
  return node.attributeMap?.[name]?.value?.value
}

/** Whether the attribute is present (an HTML boolean attribute such as `checked`). */
function hasAttribute(node: ITag, name: string): boolean {
  return node.attributeMap?.[name] !== undefined
}

/** A numeric attribute, or undefined when it is absent or not a number. */
function numericAttribute(node: ITag, name: string): number | undefined {
  const value = attribute(node, name)
  if (value === undefined || value.trim() === '') return undefined
  const parsed = Number(value)
  return Number.isFinite(parsed) ? parsed : undefined
}

/** Tags whose whole subtree is not part of the message body. */
const IGNORED = new Set([
  'head',
  'script',
  'style',
  'meta',
  'title',
  'template',
])

/** The language of a `<pre><code class="language-x">` pair, when the client wrote one. */
function languageOf(body: readonly INode[]): string | undefined {
  for (const child of body) {
    if (child.type !== SyntaxKind.Tag || child.name !== 'code') continue
    const className = attribute(child, 'class')
    if (className === undefined) continue
    const match = /(?:^|\s)language-(\S+)/.exec(className)
    if (match?.[1] !== undefined) return match[1]
  }
  return undefined
}

/** The label and destination of one `matrix.to` link, when it is one. */
const MATRIX_TO = 'https://matrix.to/#/'

/**
 * Convert one HTML string into elements.
 *
 * @param html - the `formatted_body` of an `m.room.message`.
 * @param options - how to fetch media.
 * @returns the elements of the body, in document order.
 */
export function htmlToElements(
  html: string,
  options: HtmlDecodeOptions,
): Element[] {
  const visit = (nodes: readonly INode[]): Element[] => {
    const out: Element[] = []
    for (const node of nodes) {
      if (node.type === SyntaxKind.Text) {
        const text = decodeHE(node.value)
        if (text !== '') out.push(h.text(text))
        continue
      }
      const body = node.body ?? []
      switch (node.name) {
        case 'mx-reply':
          // The fallback repeats the replied-to message; Matrix clients strip it before rendering.
          break
        case 'p':
          out.push(h('p', ...visit(body)))
          break
        case 'br':
          out.push(h('br'))
          break
        case 'hr':
          out.push(h('hr'))
          break
        case 'b':
        case 'strong':
          out.push(h('b', ...visit(body)))
          break
        case 'i':
        case 'em':
          out.push(h('i', ...visit(body)))
          break
        case 'u':
          out.push(h('u', ...visit(body)))
          break
        case 's':
        case 'del':
        case 'strike':
          out.push(h('s', ...visit(body)))
          break
        case 'code':
          out.push(h('code', ...visit(body)))
          break
        case 'pre': {
          const language = languageOf(body)
          out.push(
            h(
              'pre',
              language === undefined ? {} : { lang: language },
              ...visit(body),
            ),
          )
          break
        }
        case 'a': {
          const href = attribute(node, 'href') ?? '#'
          const children = visit(body)
          const plain = href.startsWith(MATRIX_TO)
            ? href.slice(MATRIX_TO.length)
            : undefined
          if (plain?.startsWith('@')) {
            out.push(h('at', { type: 'user', id: plain }, ...children))
          } else if (plain?.startsWith('#') || plain?.startsWith('!')) {
            out.push(h('channel', { id: plain }, ...children))
          } else {
            out.push(h('a', { href }, ...children))
          }
          break
        }
        case 'img': {
          const src = attribute(node, 'src')
          const alt = attribute(node, 'alt')
          const width = numericAttribute(node, 'width')
          const height = numericAttribute(node, 'height')
          if (src === undefined || src === '') {
            // Upstream read `alt` into `src` by mistake; an image without a source keeps its description as text.
            if (alt !== undefined && alt !== '') out.push(h.text(alt))
            break
          }
          const resolved = src.startsWith('mxc://')
            ? options.mediaSource(src)
            : src
          out.push(
            h('img', {
              src: resolved,
              ...(alt === undefined ? {} : { alt }),
              ...(width === undefined ? {} : { width }),
              ...(height === undefined ? {} : { height }),
            }),
          )
          break
        }
        case 'blockquote':
          out.push(h('blockquote', ...visit(body)))
          break
        case 'span': {
          if (hasAttribute(node, 'data-mx-spoiler')) {
            out.push(h('spoiler', ...visit(body)))
          } else {
            out.push(...visit(body))
          }
          break
        }
        case 'ul':
          out.push(h('ul', ...visit(body)))
          break
        case 'ol': {
          const start = numericAttribute(node, 'start')
          out.push(
            h('ol', start === undefined ? {} : { start }, ...visit(body)),
          )
          break
        }
        case 'li': {
          let checked: boolean | undefined
          const children: INode[] = []
          for (const child of body) {
            if (
              child.type === SyntaxKind.Tag &&
              child.name === 'input' &&
              attribute(child, 'type') === 'checkbox'
            ) {
              checked = hasAttribute(child, 'checked')
              continue
            }
            children.push(child)
          }
          out.push(
            h(
              'li',
              checked === undefined ? {} : { checked },
              ...visit(children),
            ),
          )
          break
        }
        case 'table':
          out.push(h('table', ...visit(body)))
          break
        case 'tr':
          out.push(h('tr', ...visit(body)))
          break
        case 'th':
        case 'td': {
          const align = attribute(node, 'align')
          const attrs: { align?: 'left' | 'center' | 'right' } =
            align === 'left' || align === 'center' || align === 'right'
              ? { align }
              : {}
          out.push(h(node.name, attrs, ...visit(body)))
          break
        }
        case 'details':
          out.push(
            h(
              'details',
              hasAttribute(node, 'open') ? { open: true } : {},
              ...visit(body),
            ),
          )
          break
        case 'summary':
          out.push(h('summary', ...visit(body)))
          break
        case 'h1':
        case 'h2':
        case 'h3':
        case 'h4':
        case 'h5':
        case 'h6':
          out.push(h(node.name, ...visit(body)))
          break
        case 'sup':
        case 'sub':
        case 'font':
        case 'div':
        case 'caption':
        case 'thead':
        case 'tbody':
          out.push(...visit(body))
          break
        default:
          if (IGNORED.has(node.name)) break
          out.push(...visit(body))
      }
    }
    return out
  }
  return visit(parse(html, { setAttributeMap: true }))
}

/**
 * Strip the rich-reply fallback of a plain `body`.
 *
 * A client that writes `format: org.matrix.custom.html` duplicates the quoted message inside `<mx-reply>`, and a plain
 * body carries the same duplicate as leading `> ` lines. Only the leading block is removed, followed by the one blank
 * line the fallback spec puts after it.
 *
 * @param body - the plain-text body of an `m.room.message`.
 * @returns the body without a leading quote fallback.
 */
export function stripPlainFallback(body: string): string {
  const lines = body.split('\n')
  let index = 0
  while (index < lines.length && lines[index]!.startsWith('> ')) index++
  if (index === 0) return body
  if (lines[index] === '') index++
  return lines.slice(index).join('\n')
}
