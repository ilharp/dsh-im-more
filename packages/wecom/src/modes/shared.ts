/**
 * Shared types and the draft machinery of the single `markdown` mode.
 *
 * A WeCom application message is one `message/send` call, and its `msgtype` decides what it can carry: `markdown` holds
 * the formatted body, `image`/`voice`/`video`/`file` hold one `media_id` each, and `template_card` holds the buttons.
 * A draft is therefore exactly one platform message: the body is split at the documented 2,048 bytes, every media
 * element becomes a message of its own, and a message with buttons gets a card message after its body.
 */

import { randomBytes } from 'node:crypto'
import {
  INTERACTION_DROPPED,
  PlatformError,
} from '@deepseek-ai/cordis-plugin-im-core'
import type {
  Envelope,
  LimitViolation,
  ModeTypes,
  Prepared,
  RenderContext,
  ResourceRef,
  SerializeContext,
} from '@deepseek-ai/cordis-plugin-im-core'
import { isPhrasingContainer } from '@deepseek-ai/satori-element'
import type { Element } from '@deepseek-ai/satori-element'

/** One node a handler produces. */
export type WecomNode =
  | { type: 'text'; text: string }
  | { type: 'media'; media: WecomMediaKind; ref: ResourceRef; name?: string }
  | { type: 'button'; key: string; text: string }
  | { type: 'link-button'; text: string; href: string }
  | { type: 'item'; nodes: WecomNode[] }
  | { type: 'list'; ordered: boolean; start: number; items: WecomNode[] }

/** The four media `msgtype`s the platform accepts from an application. */
export type WecomMediaKind = 'image' | 'voice' | 'video' | 'file'

/** One button of the template card. */
export type WecomCardButton =
  { text: string; key: string } | { text: string; href: string }

/** One platform message, before resource resolution. */
export type WecomDraft =
  | { kind: 'markdown'; content: string }
  | { kind: 'media'; media: WecomMediaKind; ref: ResourceRef; name?: string }
  | { kind: 'card'; title: string; taskId: string; buttons: WecomCardButton[] }

/** One entry of a `button_interaction` card's `button_list`. */
export interface TemplateCardButton {
  text: string
  /** `1` for a jump button; a callback button omits it (`0`). */
  type?: 1
  key?: string
  url?: string
}

/** The `template_card` body of one card message. */
export interface TemplateCard {
  card_type: 'button_interaction'
  main_title: { title: string }
  button_list: TemplateCardButton[]
  task_id: string
}

/** Exact request body of one `message/send` call. */
export type WecomPayload =
  | {
      touser: string
      agentid: number
      msgtype: 'markdown'
      markdown: { content: string }
    }
  | {
      touser: string
      agentid: number
      msgtype: 'image'
      image: { media_id: string }
    }
  | {
      touser: string
      agentid: number
      msgtype: 'voice'
      voice: { media_id: string }
    }
  | {
      touser: string
      agentid: number
      msgtype: 'video'
      video: { media_id: string; title?: string }
    }
  | {
      touser: string
      agentid: number
      msgtype: 'file'
      file: { media_id: string }
    }
  | {
      touser: string
      agentid: number
      msgtype: 'template_card'
      template_card: TemplateCard
    }

/** Mode types of the `markdown` mode. */
export interface WecomModeTypes extends ModeTypes {
  node: WecomNode
  draft: WecomDraft
  payload: WecomPayload
}

/** The platform's documented bounds, and nothing else. */
export const WECOM_LIMITS = {
  /** `text.content` and `markdown.content`: at most 2,048 bytes, counted as UTF-8. */
  payloadBytes: 2_048,
  /** `message/recall` accepts a message up to 24 hours after it was sent. */
  deleteWindow: 24 * 60 * 60 * 1_000,
  /** `button_list` of a `button_interaction` card holds at most six buttons. */
  buttonsRow: 6,
  /** The card has one button row. */
  buttonRows: 1,
} as const

/** The word joiner a card title falls back to: the platform requires `main_title`, and content is never empty. */
export const CARD_TITLE_FALLBACK = '\u2060'

/** The process-wide random segment of every `task_id`, in base 36. */
let bootSalt = randomBytes(6).readUIntBE(0, 6).toString(36)

/** The sequence within this process; `task_id` must not repeat inside one application. */
let taskSequence = 0

/**
 * Pin the process-random segment of every `task_id`.
 *
 * The platform requires the id to be unique inside one application, so it is seeded from process entropy. A test that
 * compares serialized request bodies pins the segment instead, so two runs produce the same payloads; the counter keeps
 * advancing, because two cards of one run still must not share an id.
 *
 * @param salt - the segment to use: `0-9a-zA-Z_-`, at most 128 bytes together with the rest of the id.
 */
export function pinTaskIdSalt(salt: string): void {
  bootSalt = salt
}

/**
 * The `task_id` of one card.
 *
 * The platform requires the id to be unique within the application, so a counter alone would collide with the ids of the
 * previous process after a restart; the random boot segment makes the pair unique across restarts.
 *
 * @returns an id the platform accepts: `0-9a-zA-Z_-` only, at most 128 bytes.
 */
export function nextTaskId(): string {
  taskSequence += 1
  return `dsh-${bootSalt}-${taskSequence}`
}

/**
 * Report inline media that moves out of its text run into a message of its own.
 *
 * @param el - the media element.
 * @param ctx - the render context.
 */
export function reportMovedMedia(
  el: Element,
  ctx: RenderContext<WecomModeTypes>,
): void {
  const parent = ctx.ancestors[ctx.ancestors.length - 1]
  if (parent !== undefined && isPhrasingContainer(parent.type)) {
    ctx.report.moved.push({
      tag: el.type,
      reason: 'wecom-media-split',
      path: ctx.stableId(el),
    })
  }
}

/**
 * Cut one line into pieces of at most `limit` bytes, never inside a surrogate pair.
 *
 * @param text - the line to cut.
 * @param limit - the byte bound.
 * @returns the pieces, in order; concatenating them reproduces the line.
 */
export function hardCutBytes(text: string, limit: number): string[] {
  const pieces: string[] = []
  let piece = ''
  let bytes = 0
  // `for…of` walks code points, so a surrogate pair is never split between two pieces.
  for (const character of text) {
    const size = Buffer.byteLength(character, 'utf8')
    if (bytes + size > limit && piece !== '') {
      pieces.push(piece)
      piece = ''
      bytes = 0
    }
    piece += character
    bytes += size
  }
  if (piece !== '') pieces.push(piece)
  return pieces
}

/**
 * Cut a body into chunks the platform accepts.
 *
 * Lines are accumulated while they fit; a line that would overflow closes the current chunk, and a line longer than the
 * bound is cut by bytes. A cut can land inside a formatting mark (`**`, `` ` ``), which the client then shows as literal
 * characters: the platform documents no escape syntax that would avoid it.
 *
 * @param text - the body of one logical message.
 * @param limit - the byte bound of one `markdown` message.
 * @returns one or more chunks, in order; never empty.
 */
export function splitMarkdownBytes(
  text: string,
  limit: number = WECOM_LIMITS.payloadBytes,
): string[] {
  if (Buffer.byteLength(text, 'utf8') <= limit) return [text]
  const chunks: string[] = []
  let current = ''
  let currentBytes = 0
  const close = (): void => {
    if (current !== '') chunks.push(current)
    current = ''
    currentBytes = 0
  }
  for (const line of text.split(/(?<=\n)/)) {
    const lineBytes = Buffer.byteLength(line, 'utf8')
    if (currentBytes + lineBytes <= limit) {
      current += line
      currentBytes += lineBytes
      continue
    }
    close()
    if (lineBytes <= limit) {
      current = line
      currentBytes = lineBytes
      continue
    }
    const pieces = hardCutBytes(line, limit)
    // Everything but the last piece is one chunk of its own; the tail stays open for the next line.
    for (const piece of pieces.slice(0, -1)) chunks.push(piece)
    current = pieces[pieces.length - 1] ?? ''
    currentBytes = Buffer.byteLength(current, 'utf8')
  }
  close()
  return chunks.length === 0 ? [''] : chunks
}

/** Strip the newlines a paragraph puts around the content of one list item. */
function trimEdges(nodes: WecomNode[]): WecomNode[] {
  const out = [...nodes]
  while (out.length > 0) {
    const first = out[0]!
    if (first.type !== 'text') break
    const stripped = first.text.replace(/^\n+/, '')
    if (stripped === '') {
      out.shift()
      continue
    }
    out[0] = { type: 'text', text: stripped }
    break
  }
  while (out.length > 0) {
    const last = out[out.length - 1]!
    if (last.type !== 'text') break
    const stripped = last.text.replace(/\n+$/, '')
    if (stripped === '') {
      out.pop()
      continue
    }
    out[out.length - 1] = { type: 'text', text: stripped }
    break
  }
  return out
}

/** Put a list marker at the start of the item's first line, or before its first media node. */
function applyMarker(nodes: WecomNode[], marker: string): void {
  for (let index = 0; index < nodes.length; index++) {
    const node = nodes[index]!
    if (node.type !== 'text') {
      nodes.splice(index, 0, { type: 'text', text: marker.trimEnd() })
      return
    }
    const leading = /^\n*/.exec(node.text)?.[0].length ?? 0
    if (leading < node.text.length) {
      nodes[index] = {
        type: 'text',
        text: `${node.text.slice(0, leading)}${marker}${node.text.slice(leading)}`,
      }
      return
    }
  }
}

/** One list node, expanded into one line per item. */
function flattenList(
  node: Extract<WecomNode, { type: 'list' }>,
  depth: number,
): WecomNode[] {
  const out: WecomNode[] = []
  const indent = '  '.repeat(depth)
  let number = node.start
  node.items.forEach((item, index) => {
    const marker = node.ordered ? `${indent}${number++}. ` : `${indent}- `
    const inner = trimEdges(
      flattenAt(item.type === 'item' ? item.nodes : [item], depth + 1),
    )
    if (index > 0) out.push({ type: 'text', text: '\n' })
    if (inner.length === 0) {
      out.push({ type: 'text', text: marker.trimEnd() })
      return
    }
    applyMarker(inner, marker)
    out.push(...inner)
  })
  if (out.length > 0) out.push({ type: 'text', text: '\n' })
  return out
}

/** Expand every list and item of one node stream. */
function flattenAt(nodes: readonly WecomNode[], depth: number): WecomNode[] {
  const out: WecomNode[] = []
  for (const node of nodes) {
    switch (node.type) {
      case 'text':
      case 'media':
      case 'button':
      case 'link-button':
        out.push(node)
        break
      case 'item':
        out.push(...flattenAt(node.nodes, depth))
        break
      case 'list': {
        const last = out[out.length - 1]
        if (
          last !== undefined &&
          !(last.type === 'text' && last.text.endsWith('\n'))
        ) {
          out.push({ type: 'text', text: '\n' })
        }
        out.push(...flattenList(node, depth))
        break
      }
    }
  }
  return out
}

/**
 * Expand list and item nodes into the flat node stream {@link assembleDraft} splits into messages.
 *
 * @param nodes - rendered nodes, in document order.
 * @returns the same content with every list marker applied and media nodes kept in place.
 */
export function flattenNodes(nodes: readonly WecomNode[]): WecomNode[] {
  return flattenAt(nodes, 0)
}

/** The media draft of one media node. */
function mediaDraftOf(node: Extract<WecomNode, { type: 'media' }>): WecomDraft {
  return {
    kind: 'media',
    media: node.media,
    ref: node.ref,
    ...(node.name === undefined ? {} : { name: node.name }),
  }
}

/**
 * Fold a node stream into platform messages.
 *
 * The text buffer is split by bytes and closed before every media element; the collected buttons become one card
 * message after the body, and a seventh button onwards degrades to a `[label]` line in the body. The title of the
 * envelope stays in the body as a bold line and becomes the card's `main_title` when there is a card, so a title is
 * never lost on a message without buttons.
 *
 * @param nodes - rendered nodes, in document order.
 * @param envelope - the root `<title>`, if the content carried one.
 * @param ctx - the render context, for the split and drop reports.
 * @returns one draft per platform message, in send order; never empty.
 */
export function assembleDraft(
  nodes: WecomNode[],
  envelope: Envelope,
  ctx: RenderContext<WecomModeTypes>,
): WecomDraft[] {
  const drafts: WecomDraft[] = []
  const buttons: WecomCardButton[] = []
  let buffer = ''
  let firstLine = ''
  let split = 0

  const noteFirstLine = (text: string): void => {
    if (firstLine !== '') return
    for (const line of text.split('\n')) {
      const trimmed = line.trim()
      if (trimmed !== '') {
        firstLine = trimmed
        return
      }
    }
  }

  const flushText = (): void => {
    // The blank lines a paragraph puts around its text are separators inside the body, not at its edges.
    const text = buffer.replace(/^\n+/, '').replace(/\n+$/, '')
    buffer = ''
    if (text === '') return
    noteFirstLine(text)
    const chunks = splitMarkdownBytes(text)
    split += chunks.length - 1
    for (const chunk of chunks)
      drafts.push({ kind: 'markdown', content: chunk })
  }

  const title = envelope.title
  const titleText = title === undefined ? '' : ctx.text(title.children).trim()
  if (titleText !== '') {
    buffer += `**${titleText}**`
    const subtitle = title?.attrs.subtitle
    if (subtitle !== undefined && subtitle !== '') buffer += `\n${subtitle}`
    buffer += '\n'
  }

  for (const node of flattenNodes(nodes)) {
    switch (node.type) {
      case 'text':
        buffer += node.text
        break
      case 'media':
        flushText()
        drafts.push(mediaDraftOf(node))
        break
      case 'button':
        buttons.push({ text: node.text, key: node.key })
        break
      case 'link-button':
        buttons.push({ text: node.text, href: node.href })
        break
      default:
        break
    }
  }

  if (buttons.length > WECOM_LIMITS.buttonsRow) {
    // The platform refuses a seventh button, so the overflow becomes text instead of disappearing.
    for (const button of buttons.splice(WECOM_LIMITS.buttonsRow)) {
      const label = 'key' in button ? button.key : button.text
      ctx.report.dropped.push({
        what: `button:${label}`,
        reason: INTERACTION_DROPPED,
      })
      buffer += `[${button.text}]\n`
    }
  }

  if (buttons.length > 0) {
    flushText()
    drafts.push({
      kind: 'card',
      title:
        titleText !== ''
          ? titleText
          : firstLine !== ''
            ? firstLine
            : CARD_TITLE_FALLBACK,
      taskId: nextTaskId(),
      buttons: [...buttons],
    })
    // The card is an extra platform message after a body that already exists.
    if (drafts.length > 1) split += 1
  } else {
    flushText()
  }

  ctx.report.split += split
  if (drafts.length === 0)
    drafts.push({ kind: 'markdown', content: CARD_TITLE_FALLBACK })
  return drafts
}

/** One resolved resource key of a prepared draft. */
function resolvedKey(prepared: Prepared<WecomDraft>, ref: ResourceRef): string {
  const resolved = prepared.resolved.get(ref)
  if (resolved === undefined) {
    throw new Error('wecom: media was not prepared before serialize')
  }
  return resolved.key
}

/**
 * Build the exact request body of one prepared draft.
 *
 * @param prepared - the draft with its resource keys resolved.
 * @param ctx - the send context: the target chat names the `touser` recipient.
 * @param agentId - the numeric `AgentID` every send carries.
 * @returns the `message/send` body.
 */
/**
 * Refuse a thread-chat target; WeCom has no thread chats.
 * @param target - the outbound target.
 * @throws PlatformError `invalid` with `published: 'no'`.
 */
export function refuseThreadChat(target: {
  readonly chat: { readonly type: string; readonly id: string }
}): void {
  if (target.chat.type === 'thread') {
    throw new PlatformError(
      'invalid',
      `wecom: thread chats are not enabled (chat "${target.chat.id}")`,
      { published: 'no' },
    )
  }
}

export function serializeDraft(
  prepared: Prepared<WecomDraft>,
  ctx: SerializeContext,
  agentId: number,
): WecomPayload {
  refuseThreadChat(ctx.target)
  const touser = ctx.target.chat.id
  const draft = prepared.draft
  switch (draft.kind) {
    case 'markdown':
      return {
        touser,
        agentid: agentId,
        msgtype: 'markdown',
        markdown: { content: draft.content },
      }
    case 'media': {
      const mediaId = resolvedKey(prepared, draft.ref)
      switch (draft.media) {
        case 'image':
          return {
            touser,
            agentid: agentId,
            msgtype: 'image',
            image: { media_id: mediaId },
          }
        case 'voice':
          return {
            touser,
            agentid: agentId,
            msgtype: 'voice',
            voice: { media_id: mediaId },
          }
        case 'file':
          return {
            touser,
            agentid: agentId,
            msgtype: 'file',
            file: { media_id: mediaId },
          }
        case 'video':
          return {
            touser,
            agentid: agentId,
            msgtype: 'video',
            video: {
              media_id: mediaId,
              ...(draft.name === undefined ? {} : { title: draft.name }),
            },
          }
      }
      throw new Error('wecom: unknown media kind')
    }
    case 'card':
      return {
        touser,
        agentid: agentId,
        msgtype: 'template_card',
        template_card: {
          card_type: 'button_interaction',
          main_title: { title: draft.title },
          button_list: draft.buttons.map((button): TemplateCardButton =>
            'key' in button
              ? { text: button.text, key: button.key }
              : { text: button.text, type: 1, url: button.href },
          ),
          task_id: draft.taskId,
        },
      }
  }
}

/**
 * Hard platform limits of one draft, checked before any request.
 *
 * Splitting already keeps the body inside the byte bound and the card inside the button bound; the checks stay as the
 * only place the adapter refuses a draft the platform would answer `45002` for.
 *
 * @param draft - the assembled draft.
 * @returns every violation the platform would refuse.
 */
export function checkDraft(draft: WecomDraft): LimitViolation[] {
  switch (draft.kind) {
    case 'markdown': {
      const bytes = Buffer.byteLength(draft.content, 'utf8')
      if (bytes <= WECOM_LIMITS.payloadBytes) return []
      return [
        {
          kind: 'size',
          key: 'limit.payload.bytes',
          limit: WECOM_LIMITS.payloadBytes,
          actual: bytes,
          message: `WeCom markdown accepts ${WECOM_LIMITS.payloadBytes} bytes, got ${bytes}`,
        },
      ]
    }
    case 'card': {
      const violations: LimitViolation[] = []
      if (draft.buttons.length > WECOM_LIMITS.buttonsRow) {
        violations.push({
          kind: 'size',
          key: 'limit.buttons.row',
          limit: WECOM_LIMITS.buttonsRow,
          actual: draft.buttons.length,
          message: `WeCom cards accept ${WECOM_LIMITS.buttonsRow} buttons, got ${draft.buttons.length}`,
        })
      }
      if (draft.taskId === '') {
        violations.push({
          kind: 'shape',
          message: 'WeCom cards need a task_id',
        })
      }
      return violations
    }
    case 'media':
      return []
  }
}
