/**
 * The `mrkdwn` escaping rules of the upstream adapter and the inbound parser of the same syntax.
 *
 * Slack's message text is a small markup language, not plain text: `*bold*`, `_italic_`, `~strike~`, `` `code` ``,
 * `<@U…>` mentions, `<#C…>` channel links, `<url|label>` links and `:emoji:` names. Outbound, every literal character
 * that would otherwise be read as markup is escaped with a zero-width space; inbound, the same markers are parsed back
 * into the element vocabulary.
 */

import { h } from '@deepseek-ai/cordis-plugin-im-core'
import type { Element } from '@deepseek-ai/cordis-plugin-im-core'

/** Zero-width space put in front of a markup character; it is invisible and keeps the character literal. */
const MARK_ESCAPE = '\u200B'
/** Hair space put in front of a leading `>`; a quoted block is started by `>` at the beginning of a line. */
const QUOTE_ESCAPE = '\u200A'

/**
 * Escape text so Slack renders it literally.
 *
 * Four rules, identical to the upstream adapter's: a markup character gets a zero-width space; `@everyone`/`@here`
 * are broken up so they cannot notify; a leading `>` cannot start a quoted block; and `<…>` cannot become a link or a
 * mention. The result keeps every visible character and adds only invisible ones.
 *
 * @param text - the text of a `text` element.
 * @returns the text to append to the message body.
 */
export function escape(text: string): string {
  return text
    .replace(/(?<!\u200B)[*_~`]/g, `${MARK_ESCAPE}$&`)
    .replace(/@everyone/g, () => `@${MARK_ESCAPE}everyone`)
    .replace(/@here/g, () => `@${MARK_ESCAPE}here`)
    .replace(/(?<!\u200B)^>/g, `${QUOTE_ESCAPE}&gt;`)
    .replace(/<(.*?)>/g, '&lt;$1&gt;')
}

/**
 * Undo {@link escape}: restore the markup characters, the notification words and a leading `>`.
 *
 * Slack hands back the text of a message as its author typed it, so a zero-width space only appears when the text was
 * written by an adapter of this family; parsing it back is what keeps a relayed message identical.
 *
 * @param text - text of one rich-text run.
 * @returns the text as it was written.
 */
export function unescape(text: string): string {
  return text
    .replace(/\u200B([*_~`])/g, '$1')
    .replace(new RegExp(`@${MARK_ESCAPE}everyone`, 'g'), () => '@everyone')
    .replace(new RegExp(`@${MARK_ESCAPE}here`, 'g'), () => '@here')
    .replace(new RegExp(`^${QUOTE_ESCAPE}&gt;`), '>')
}

/** A Slack control sequence between angle brackets, e.g. `<@U123>` or `<https://example.com|label>`. */
const CONTROL = /(<[^<>]*>)/

/** An emoji name between colons, e.g. `:tada:` or `:+1:`. */
const EMOJI = /(:[a-zA-Z0-9_+-]+:)/

/** The label of a mention or channel link, when Slack included one (`<@U123|alice>`). */
function labelOf(
  raw: string,
  prefixLength: number,
): { id: string; name?: string } {
  const body = raw.slice(prefixLength, -1)
  const separator = body.indexOf('|')
  if (separator < 0) return { id: body }
  return {
    id: body.slice(0, separator),
    ...(body.slice(separator + 1) === ''
      ? {}
      : { name: body.slice(separator + 1) }),
  }
}

/** Turn one `<…>` control sequence into elements; an unrecognized one stays as its literal text. */
function controlElement(raw: string): Element[] {
  const body = raw.slice(1, -1)
  if (body.startsWith('@')) {
    const { id, name } = labelOf(raw, 2)
    return [
      h('at', { type: 'user', id, ...(name === undefined ? {} : { name }) }),
    ]
  }
  if (body.startsWith('#')) {
    const { id, name } = labelOf(raw, 2)
    return [h('channel', { id, ...(name === undefined ? {} : { name }) })]
  }
  if (body.startsWith('!')) {
    const range = body.slice(1)
    if (range === 'here') return [h('at', { type: 'here' })]
    if (range === 'channel' || range === 'everyone') {
      return [h('at', { type: 'all' })]
    }
    return [h.text(raw)]
  }
  const separator = body.indexOf('|')
  if (separator > 0) {
    const href = body.slice(0, separator)
    const label = body.slice(separator + 1)
    return [h('a', { href }, label === '' ? href : label)]
  }
  if (/^[a-zA-Z][a-zA-Z0-9+.-]*:/.test(body)) {
    return [h('a', { href: body }, body)]
  }
  // A subteam mention, an unresolved id or something Slack added later: keeping it as text loses no content.
  return [h.text(raw)]
}

/** Split one plain run on emoji names, keeping the text between them. */
function emojiElements(text: string): Element[] {
  const parts = text.split(EMOJI)
  const elements: Element[] = []
  for (const part of parts) {
    if (part === '') continue
    if (part.length > 2 && part.startsWith(':') && part.endsWith(':')) {
      const name = part.slice(1, -1)
      elements.push(h('emoji', { id: name, name }))
      continue
    }
    elements.push(h.text(unescape(part)))
  }
  return elements
}

/**
 * Parse Slack message text into the element vocabulary.
 *
 * Used for the `text` field of a message (when it carries no usable `blocks`), for the `text` of a `section` block,
 * and for a `rich_text_quote`/`rich_text_preformatted` body.
 *
 * @param text - Slack message text.
 * @returns the content nodes; empty when the text is empty.
 */
export function parseMrkdwn(text: string): Element[] {
  const elements: Element[] = []
  for (const part of text.split(CONTROL)) {
    if (part === '') continue
    if (part.startsWith('<') && part.endsWith('>') && part.length > 2) {
      elements.push(...controlElement(part))
      continue
    }
    elements.push(...emojiElements(part))
  }
  return elements
}
