import {
  type LimitViolation,
  type ModeTypes,
  type Prepared,
  type RenderContext,
  type ResourceKind,
  type ResourceRef,
  type SerializeContext,
} from '@deepseek-ai/cordis-plugin-im-core'
import { type Element, isPhrasingContainer } from '@deepseek-ai/satori-element'
import type { TelegramBot } from '../bot.ts'
import { chatIdOf, threadIdOf } from '../thread.ts'
import type { InlineKeyboardButton } from '../types/index.ts'

/** Media kinds Telegram's send methods distinguish. */
export type MediaKind = 'photo' | 'video' | 'audio' | 'animation' | 'document'

/** One inline-keyboard button collected from `<button>`. */
export interface ButtonNode {
  kind: 'link' | 'callback'
  text: string
  url?: string
  data?: string
}

/** One node a mode handler produces. */
export type TelegramNode =
  | { type: 'text'; html: string }
  | { type: 'media'; ref: ResourceRef; kind: MediaKind }
  | { type: 'button'; button: ButtonNode }

/** One platform message before resource resolution. */
export interface TelegramDraft {
  /** Body of a text message, or the caption of a media message. */
  text: string
  media: { ref: ResourceRef; kind: MediaKind }[]
  buttons: ButtonNode[][]
}

/** Exact request data for one platform message. */
export interface TelegramPayload {
  kind: 'text' | 'media' | 'album'
  chatId: string
  threadId?: number
  replyTo?: number
  parseMode?: 'HTML'
  text?: string
  caption?: string
  media?: { kind: MediaKind; key: string; name: string }[]
  buttons?: InlineKeyboardButton[][]
}

/** Mode types of the Telegram html/plain modes. */
export interface TelegramModeTypes extends ModeTypes {
  node: TelegramNode
  draft: TelegramDraft
  payload: TelegramPayload
}

/** Telegram's documented bounds, shared by both modes. */
export const TELEGRAM_LIMITS = {
  text: 4_096,
  caption: 1_024,
  parts: 10,
  buttonsPerRow: 5,
  streamIntervalMs: 1_000,
  deleteWindowMs: 48 * 60 * 60 * 1_000,
} as const

/** Map a core resource kind onto the Telegram method family. */
export function mediaKindOf(kind: ResourceKind): MediaKind {
  switch (kind) {
    case 'image':
      return 'photo'
    case 'audio':
      return 'audio'
    case 'video':
      return 'video'
    case 'file':
      return 'document'
  }
}

/** Elements both modes publish as a platform message of their own. */
export type MediaTag = 'img' | 'audio' | 'video' | 'file'

/**
 * Media element → the node of its own platform message.
 *
 * Telegram has no inline media, and a `parse_mode` message carries no attachment, so media never stays inside a
 * text run. Media that stood in phrasing content (`<p>`, a heading, a link, an inline wrapper) is reported as
 * `moved`: the caller sees the message as text plus an extra media message instead of one block.
 *
 * @param el - one of `img`/`audio`/`video`/`file`.
 * @param ctx - render context of the mode.
 * @returns the media node, to be published after the text run it was found in.
 */
export function mediaNode(
  el: Element<MediaTag>,
  ctx: RenderContext<TelegramModeTypes>,
): TelegramNode {
  const parent = ctx.ancestors[ctx.ancestors.length - 1]
  if (parent !== undefined && isPhrasingContainer(parent.type)) {
    ctx.report.moved.push({
      tag: el.type,
      reason: 'telegram-media-split',
      path: ctx.stableId(el),
    })
  }
  switch (el.type) {
    case 'img':
      return {
        type: 'media',
        ref: ctx.resource('image', el.attrs.src, {}),
        kind: 'photo',
      }
    case 'video':
      return {
        type: 'media',
        ref: ctx.resource('video', el.attrs.src, {}),
        kind: 'video',
      }
    case 'audio':
      return {
        type: 'media',
        ref: ctx.resource('audio', el.attrs.src, {}),
        kind: 'audio',
      }
    case 'file':
      return {
        type: 'media',
        ref: ctx.resource(
          'file',
          el.attrs.src,
          el.attrs.name === undefined ? {} : { name: el.attrs.name },
        ),
        kind: 'document',
      }
  }
}

/** Escape character data for `parse_mode: HTML`. */
export function escapeHtml(text: string): string {
  return text
    .replaceAll('&', '&amp;')
    .replaceAll('<', '&lt;')
    .replaceAll('>', '&gt;')
}

/** Escape one HTML attribute value. */
export function escapeAttribute(text: string): string {
  return escapeHtml(text).replaceAll('"', '&quot;')
}

/**
 * Concatenate the text nodes of a subtree, dropping non-text nodes.
 *
 * Only for a context that holds a label and nothing else (a button caption); content handlers go through
 * {@link textRun} so that a media element reaches `assemble` instead of disappearing.
 */
export function inlineText(nodes: readonly TelegramNode[]): string {
  let html = ''
  for (const node of nodes) {
    if (node.type === 'text') html += node.html
    else if (node.type === 'button') html += escapeHtml(node.button.text)
  }
  return html
}

/** One text run of a platform message and the nodes that cannot ride inside it. */
export interface TextRun {
  /** Concatenated text HTML, in source order. */
  html: string
  /** Media and buttons, in source order. */
  nodes: TelegramNode[]
}

/**
 * Split rendered children into the text run of one platform message and the nodes Telegram posts on their own.
 *
 * Inline wrappers (`p`, `b`, `a`, `li`, …) use this instead of concatenating text: a media element of the subtree
 * has to reach `assemble`, which turns it into a media message, rather than being dropped from the run.
 *
 * @param nodes - rendered children.
 * @returns the text HTML of the run and the non-text nodes, both in source order.
 */
export function textRun(nodes: readonly TelegramNode[]): TextRun {
  let html = ''
  const rest: TelegramNode[] = []
  for (const node of nodes) {
    if (node.type === 'text') html += node.html
    else rest.push(node)
  }
  return { html, nodes: rest }
}

interface Token {
  raw: string
  visible: number
  newline: boolean
}

/** Split markup into tags, entities and code points so cuts never break a tag. */
function tokenize(html: string): Token[] {
  const tokens: Token[] = []
  let i = 0
  while (i < html.length) {
    const char = html[i]!
    if (char === '<') {
      const end = html.indexOf('>', i)
      if (end === -1) {
        tokens.push({ raw: html.slice(i), visible: 0, newline: false })
        break
      }
      tokens.push({ raw: html.slice(i, end + 1), visible: 0, newline: false })
      i = end + 1
      continue
    }
    if (char === '&') {
      const end = html.indexOf(';', i)
      if (end !== -1 && end - i <= 10) {
        tokens.push({ raw: html.slice(i, end + 1), visible: 1, newline: false })
        i = end + 1
        continue
      }
    }
    const codePoint = html.codePointAt(i)!
    const raw = String.fromCodePoint(codePoint)
    tokens.push({ raw, visible: 1, newline: raw === '\n' })
    i += raw.length
  }
  return tokens
}

/** Visible (after entity parsing) length of rendered HTML. */
export function visibleLength(html: string): number {
  let length = 0
  for (const token of tokenize(html)) length += token.visible
  return length
}

/** Tag name of an opening tag, or undefined for a closing/self-closing tag. */
function openTagName(raw: string): string | undefined {
  if (!raw.startsWith('<') || raw.startsWith('</') || raw.startsWith('<!'))
    return undefined
  const name = /^<([a-zA-Z][\w-]*)/.exec(raw)?.[1]
  return name?.toLowerCase()
}

/**
 * Split rendered HTML into chunks no longer than `limit` visible characters,
 * closing and reopening inline tags at every cut so each message parses alone.
 */
export function splitHtml(html: string, limit: number): string[] {
  if (visibleLength(html) <= limit) return [html]
  const chunks: string[] = []
  let current = ''
  let visible = 0
  const stack: { name: string; open: string }[] = []
  const closeAll = (): string =>
    stack
      .map((tag) => `</${tag.name}>`)
      .reverse()
      .join('')
  const reopenAll = (): string => stack.map((tag) => tag.open).join('')

  const flush = (): void => {
    if (current === '') return
    chunks.push(current + closeAll())
    current = reopenAll()
    visible = 0
  }

  for (const token of tokenize(html)) {
    if (token.visible > 0 && visible + token.visible > limit) flush()
    current += token.raw
    visible += token.visible
    const name = openTagName(token.raw)
    if (name !== undefined && !token.raw.endsWith('/>')) {
      stack.push({ name, open: token.raw })
    } else if (token.raw.startsWith('</')) {
      stack.pop()
    }
  }
  if (current !== '') chunks.push(current + closeAll())
  return chunks
}

/** Group consecutive media into albums Telegram accepts. */
function groupMedia(
  items: { ref: ResourceRef; kind: MediaKind }[],
): { ref: ResourceRef; kind: MediaKind }[][] {
  const groups: { ref: ResourceRef; kind: MediaKind }[][] = []
  for (const item of items) {
    const current = groups[groups.length - 1]
    const mixable = (a: MediaKind, b: MediaKind): boolean => {
      const visual = (kind: MediaKind): boolean =>
        kind === 'photo' || kind === 'video' || kind === 'animation'
      return (visual(a) && visual(b)) || a === b
    }
    if (
      current === undefined ||
      current.length >= TELEGRAM_LIMITS.parts ||
      !current.every((other) => mixable(other.kind, item.kind))
    ) {
      groups.push([item])
    } else {
      current.push(item)
    }
  }
  return groups
}

/** Lay buttons into rows of at most five. */
function layoutButtons(buttons: ButtonNode[]): ButtonNode[][] {
  const rows: ButtonNode[][] = []
  let row: ButtonNode[] = []
  for (const button of buttons) {
    if (row.length >= TELEGRAM_LIMITS.buttonsPerRow) {
      rows.push(row)
      row = []
    }
    row.push(button)
  }
  if (row.length > 0) rows.push(row)
  return rows
}

/**
 * Fold a node stream into platform messages.
 *
 * Text before a media element becomes its caption when it fits; otherwise it
 * stays a text message. Consecutive media are grouped into albums, and all
 * buttons are attached to the last message.
 */
export function assembleDraft(nodes: TelegramNode[]): TelegramDraft[] {
  const drafts: TelegramDraft[] = []
  let text = ''
  let media: { ref: ResourceRef; kind: MediaKind }[] = []
  let caption: string | undefined
  let buttons: ButtonNode[] = []

  const flushText = (): void => {
    const trimmed = text.trim()
    if (trimmed === '') {
      text = ''
      return
    }
    for (const chunk of splitHtml(trimmed, TELEGRAM_LIMITS.text)) {
      drafts.push({ text: chunk, media: [], buttons: [] })
    }
    text = ''
  }
  const flushMedia = (): void => {
    if (media.length === 0) return
    const groups = groupMedia(media)
    for (const [index, group] of groups.entries()) {
      drafts.push({
        text: index === 0 ? (caption ?? '') : '',
        media: group,
        buttons: [],
      })
    }
    media = []
    caption = undefined
  }

  for (const node of nodes) {
    switch (node.type) {
      case 'text':
        if (media.length > 0) {
          if (text.trim() !== '') flushText()
          flushMedia()
        }
        text += node.html
        break
      case 'media':
        if (media.length === 0) {
          if (text.trim() !== '') {
            const visible = visibleLength(text.trim())
            if (visible <= TELEGRAM_LIMITS.caption) {
              caption = text.trim()
              text = ''
            } else {
              flushText()
            }
          }
        }
        media.push({ ref: node.ref, kind: node.kind })
        break
      case 'button':
        buttons.push(node.button)
        break
    }
  }
  flushMedia()
  flushText()

  const rows = layoutButtons(buttons)
  if (rows.length > 0) {
    const last = drafts[drafts.length - 1]
    if (last !== undefined) last.buttons = rows
    else drafts.push({ text: '\u2060', media: [], buttons: rows })
  }
  return drafts
}

/** Resolve one media key from `prepared.resolved`. */
function resolvedKey(
  prepared: Prepared<TelegramDraft>,
  ref: ResourceRef,
): string {
  const resolved = prepared.resolved.get(ref)
  if (resolved === undefined) {
    throw new Error('telegram: media was not prepared before serialize')
  }
  return resolved.key
}

/** Build the request payload of one draft. */
export function serializeDraft(
  prepared: Prepared<TelegramDraft>,
  ctx: SerializeContext,
  parseMode: 'HTML' | undefined,
): TelegramPayload {
  const { draft } = prepared
  const threadId = threadIdOf(
    (ctx.bot as TelegramBot).config.threadScope,
    ctx.target,
  )
  const chatId = chatIdOf(ctx.target.chat)
  // Only the first platform message answers the quoted one: a split message would otherwise repeat the quote on
  // every part. `SerializeContext.quote` reaches every part, so the adapter picks the one that carries it.
  const replyTo =
    ctx.index === 0 && ctx.quote !== undefined && /^\d+$/.test(ctx.quote)
      ? Number(ctx.quote)
      : undefined
  const buttons =
    draft.buttons.length === 0
      ? undefined
      : draft.buttons.map((row) => row.map(toWireButton))

  if (draft.media.length === 0) {
    return {
      kind: 'text',
      chatId,
      ...(threadId === undefined ? {} : { threadId }),
      ...(replyTo === undefined ? {} : { replyTo }),
      ...(parseMode === undefined ? {} : { parseMode }),
      text: draft.text,
      ...(buttons === undefined ? {} : { buttons }),
    }
  }

  const media = draft.media.map((item) => ({
    kind: item.kind,
    key: resolvedKey(prepared, item.ref),
    name: item.ref.meta.name ?? '',
  }))
  return {
    kind: media.length > 1 ? 'album' : 'media',
    chatId,
    ...(threadId === undefined ? {} : { threadId }),
    ...(replyTo === undefined ? {} : { replyTo }),
    ...(parseMode === undefined ? {} : { parseMode }),
    ...(draft.text.trim() === '' ? {} : { caption: draft.text.trim() }),
    media,
    ...(buttons === undefined ? {} : { buttons }),
  }
}

/**
 * Hard platform limits of one draft, checked before any request.
 *
 * Only `callback_data` can fail here. The three other bounds the platform
 * documents are unreachable by construction: `splitHtml` cuts text at
 * `TELEGRAM_LIMITS.text`, `assembleDraft` keeps a caption only when it fits
 * `TELEGRAM_LIMITS.caption` (longer text stays a text message), and
 * `groupMedia` caps an album at `TELEGRAM_LIMITS.parts`.
 *
 * @param draft - the assembled draft.
 * @returns every violation the platform would refuse.
 */
export function checkDraft(draft: TelegramDraft): LimitViolation[] {
  const violations: LimitViolation[] = []
  for (const row of draft.buttons) {
    for (const button of row) {
      if (button.kind !== 'callback') continue
      const bytes = Buffer.byteLength(button.data ?? '', 'utf8')
      if (bytes <= 64) continue
      violations.push({
        kind: 'size',
        key: 'limit.payload.bytes',
        limit: 64,
        actual: bytes,
        message: `Telegram callback_data accepts 64 bytes, got ${bytes}`,
      })
    }
  }
  return violations
}

/** Convert one collected button into Telegram's wire shape. */
function toWireButton(button: ButtonNode): InlineKeyboardButton {
  return button.kind === 'link'
    ? { text: button.text, url: button.url ?? '' }
    : { text: button.text, callback_data: button.data ?? '' }
}
