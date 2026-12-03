/**
 * KMarkdown text handling: the escaping the platform requires, the inbound `(met|chn|rol)` tokens, and the
 * visible-length splitter the message budgets use.
 *
 * Escaping follows the upstream adapter exactly: a backslash goes in front of `\`, `*`, `` ` ``, `~`, `(` and `)`, so
 * user text cannot open a control sequence or a formatting run. `[` and `]` stay unescaped because a lone one is
 * harmless.
 */

import { h } from '@deepseek-ai/cordis-plugin-im-core'
import type { Element } from '@deepseek-ai/cordis-plugin-im-core'

/** One mention name KOOK reports alongside a kmarkdown message. */
export interface KookMentionUser {
  id: string
  username: string
}

/** One role mention name KOOK reports alongside a kmarkdown message. */
export interface KookMentionRole {
  role_id: number
  name: string
}

/** Names that give kmarkdown mention tokens a readable label. */
export interface KookMentionNames {
  users?: readonly KookMentionUser[]
  roles?: readonly KookMentionRole[]
}

/**
 * Escape user text for KMarkdown.
 * @param text - plain text.
 * @returns the text with the six metacharacters escaped.
 */
export function escapeKMarkdown(text: string): string {
  return text.replace(/[\\*`~()]/g, '\\$&')
}

/**
 * Undo KMarkdown escaping.
 * @param text - escaped text.
 * @returns the text with `\x` collapsed to `x`.
 */
export function unescapeKMarkdown(text: string): string {
  return text.replace(/\\(.)/g, '$1')
}

/** Token of one kmarkdown control sequence, including the emoji form. */
const CONTROL = /^\((met|chn|rol)\)([\w-]+)\(\1\)/
const EMOJI = /^\(emj\)([^()]*)\(emj\)\[([^\]]*)\]/

/**
 * Parse the kmarkdown body of one message into content elements.
 *
 * Only the control sequences KOOK defines are interpreted; markdown syntax (`**bold**`, `> quote`, fences) stays in
 * the text as the platform sent it, because rewriting the source would show the model something the user did not
 * write.
 *
 * @param content - `d.content` of a kind-9 message.
 * @param names - mention and role names of `extra.kmarkdown`.
 * @returns the decoded content nodes, in source order.
 */
export function parseKMarkdown(
  content: string,
  names: KookMentionNames = {},
): Element[] {
  const users = names.users ?? []
  const roles = names.roles ?? []
  const elements: Element[] = []
  let buffer = ''
  let rest = content
  const flush = (): void => {
    if (buffer === '') return
    elements.push(h.text(buffer))
    buffer = ''
  }
  while (rest !== '') {
    if (rest.startsWith('\\') && rest.length > 1) {
      buffer += rest[1]
      rest = rest.slice(2)
      continue
    }
    const control = CONTROL.exec(rest)
    if (control !== null) {
      const whole = control.at(0) ?? ''
      const kind = control.at(1) ?? ''
      const id = control.at(2) ?? ''
      rest = rest.slice(whole.length)
      flush()
      if (kind === 'met') {
        if (id === 'all' || id === 'here') {
          elements.push(h('at', { type: id }))
        } else {
          const name = users.find((user) => user.id === id)?.username
          elements.push(
            h('at', {
              type: 'user',
              id,
              ...(name === undefined ? {} : { name }),
            }),
          )
        }
      } else if (kind === 'chn') {
        elements.push(h('channel', { id }))
      } else {
        const name = roles.find((role) => String(role.role_id) === id)?.name
        elements.push(
          h('at', {
            type: 'role',
            id,
            ...(name === undefined ? {} : { name }),
          }),
        )
      }
      continue
    }
    buffer += rest.charAt(0)
    rest = rest.slice(1)
  }
  flush()
  return elements
}

/** One indivisible piece of a kmarkdown body, with the width it occupies on screen. */
interface KMarkdownToken {
  raw: string
  /** Visible characters: one per code point, one per escape pair, one per control sequence. */
  visible: number
  /** The token is a line break, the first cut preference. */
  newline: boolean
  /** The token is a space, the second cut preference. */
  space: boolean
}

/** Split a kmarkdown body into the pieces a cut may not break. */
function tokenize(content: string): KMarkdownToken[] {
  const tokens: KMarkdownToken[] = []
  let rest = content
  while (rest !== '') {
    if (rest.startsWith('\\') && rest.length > 1) {
      tokens.push({
        raw: rest.slice(0, 2),
        visible: 1,
        newline: false,
        space: false,
      })
      rest = rest.slice(2)
      continue
    }
    const control = CONTROL.exec(rest) ?? EMOJI.exec(rest)
    if (control !== null) {
      const whole = control.at(0) ?? ''
      tokens.push({ raw: whole, visible: 1, newline: false, space: false })
      rest = rest.slice(whole.length)
      continue
    }
    const codePoint = rest.codePointAt(0)!
    const raw = String.fromCodePoint(codePoint)
    tokens.push({ raw, visible: 1, newline: raw === '\n', space: raw === ' ' })
    rest = rest.slice(raw.length)
  }
  return tokens
}

/**
 * Visible characters of a kmarkdown body: control sequences and escape pairs count once, like a rendered mention.
 * @param content - kmarkdown text.
 * @returns the number of visible characters.
 */
export function visibleLength(content: string): number {
  let length = 0
  for (const token of tokenize(content)) length += token.visible
  return length
}

/**
 * Split a kmarkdown body into chunks of at most `limit` visible characters.
 *
 * The cut prefers the last line break of the window, then the last space, then a hard cut, and it never lands inside
 * an escape pair or a control sequence. Concatenating the chunks returns the input exactly: splitting moves no
 * character and adds no marker.
 *
 * @param content - kmarkdown text.
 * @param limit - visible characters per chunk.
 * @returns the chunks, in order.
 */
export function splitKMarkdown(content: string, limit: number): string[] {
  const tokens = tokenize(content)
  if (tokens.reduce((sum, token) => sum + token.visible, 0) <= limit)
    return [content]
  const chunks: string[] = []
  let start = 0
  while (start < tokens.length) {
    let end = start
    let visible = 0
    while (end < tokens.length && visible + tokens[end]!.visible <= limit) {
      visible += tokens[end]!.visible
      end += 1
    }
    if (end === tokens.length) {
      chunks.push(
        tokens
          .slice(start)
          .map((token) => token.raw)
          .join(''),
      )
      break
    }
    let cut = end
    for (let index = end - 1; index >= start; index--) {
      if (tokens[index]!.newline) {
        cut = index + 1
        break
      }
    }
    if (cut === end) {
      for (let index = end - 1; index >= start; index--) {
        if (tokens[index]!.space) {
          cut = index + 1
          break
        }
      }
    }
    if (cut <= start) cut = start + 1
    chunks.push(
      tokens
        .slice(start, cut)
        .map((token) => token.raw)
        .join(''),
    )
    start = cut
  }
  return chunks
}

/**
 * Encode the inline kmarkdown of a subtree, for a control that only carries text (a card button).
 * @param nodes - rendered text fragments.
 * @returns the concatenated kmarkdown.
 */
export function inlineKMarkdown(
  nodes: readonly { type: 'text'; text: string }[],
): string {
  return nodes.map((node) => node.text).join('')
}
