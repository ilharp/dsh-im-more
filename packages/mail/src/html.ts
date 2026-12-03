/**
 * HTML body decoding: an HTML string from `mailparser` becomes Satori elements, following the upstream traversal
 * (`html5parser` + `visit`) instead of a text extraction.
 *
 * Two deliberate deviations from upstream, both one-line bug fixes (design §5.2): an unknown named character
 * reference is kept literally instead of replacing the whole text node, and an image's `alt` is read from `alt`
 * rather than from `src`.
 */

import { h } from '@deepseek-ai/satori-element'
import type { Element } from '@deepseek-ai/satori-element'
import { parse, SyntaxKind } from 'html5parser'
import type { INode, ITag } from 'html5parser'

/** The named character references the traversal decodes (upstream's table). */
const entities: Record<string, string> = {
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
 * A named reference outside {@link entities} is not an error: it stays as written. (Upstream returned the whole text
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
      if (name) return entities[name] ?? raw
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

/** Tags whose whole subtree is not part of the message body. */
const IGNORED = new Set(['head', 'script', 'style', 'meta'])

/**
 * Convert an HTML body into elements.
 *
 * @param html - the `text/html` part `mailparser` decoded.
 * @param options - `onSubscript` reports a dropped `<sub>`/`<sup>` (the vocabulary has neither).
 * @returns the elements of the body, in document order.
 */
export function htmlToElements(
  html: string,
  options: { onSubscript?: () => void } = {},
): Element[] {
  const visit = (nodes: readonly INode[]): Element[] => {
    const out: Element[] = []
    for (const node of nodes) {
      if (node.type === SyntaxKind.Text) {
        out.push(h.text(decodeHE(node.value).trim() || ' '))
        continue
      }
      const body = node.body ?? []
      switch (node.name) {
        case 'a':
          out.push(
            h('a', { href: attribute(node, 'href') || '#' }, ...visit(body)),
          )
          break
        case 'strong':
        case 'b':
          out.push(h('b', ...visit(body)))
          break
        case 'br':
          out.push(h('br'))
          break
        case 'code':
          out.push(h('code', ...visit(body)))
          break
        case 's':
        case 'del':
          out.push(h('s', ...visit(body)))
          break
        case 'i':
        case 'em':
          out.push(h('i', ...visit(body)))
          break
        case 'p':
          out.push(h('p', ...visit(body)))
          break
        case 'sub':
        case 'sup':
          // The vocabulary has neither: the text stays, the position is lost.
          options.onSubscript?.()
          out.push(...visit(body))
          break
        case 'u':
          out.push(h('u', ...visit(body)))
          break
        case 'img': {
          const src = attribute(node, 'src')
          if (src === undefined || !/^(data|https?):/i.test(src)) break
          const alt = attribute(node, 'alt')
          out.push(h('img', { src, ...(alt === undefined ? {} : { alt }) }))
          break
        }
        default:
          if (IGNORED.has(node.name)) break
          out.push(...visit(body))
      }
    }
    return out
  }
  return visit(parse(html, { setAttributeMap: true }))
}
