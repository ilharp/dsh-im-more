/**
 * Draft model of the single `markdown` mode: the node stream, the paragraph and media rules, the escape rules the
 * upstream encoder used, the split that never loses a character, and the exact request payload of one platform
 * message.
 *
 * A run keeps its markup as data (`marks`) instead of embedding it in the text. Splitting is therefore exact: a cut
 * closes the open markers and reopens them in the next chunk, so the markers are not part of the characters being
 * counted. A media element stays inside the text run as an atomic unit; its URI only exists after `prepare` uploaded
 * it, so measuring counts `[name]()` until `serialize` substitutes the real URI.
 */

import { PlatformError } from '@deepseek-ai/cordis-plugin-im-core'
import type {
  Element,
  ModeTypes,
  Prepared,
  RenderContext,
  ResourceKind,
  ResourceMeta,
  ResourceRef,
  SerializeContext,
  Target,
} from '@deepseek-ai/cordis-plugin-im-core'

/** Zulip's markdown markers, as data so a cut can close and reopen them. */
export type ZulipMark =
  | { kind: 'bold' }
  | { kind: 'italic' }
  | { kind: 'strike' }
  | { kind: 'spoiler' }
  | { kind: 'code'; fence: string }
  | { kind: 'fence'; fence: string; lang: string | undefined }
  | { kind: 'link'; href: string }

/** A piece of body text under a fixed stack of marks, outermost first. */
export interface ZulipRun {
  /** Already escaped text. */
  text: string
  marks: readonly ZulipMark[]
}

/** One node a mode handler produces. */
export type ZulipNode =
  | { type: 'text'; run: ZulipRun }
  /** A paragraph boundary: one newline; consecutive blocks produce the blank line between them. */
  | { type: 'break' }
  /** An uploaded attachment, rendered inline as a markdown link. */
  | {
      type: 'media'
      ref: ResourceRef
      name: string
      marks: readonly ZulipMark[]
    }

/** One code point (or one attachment) of a draft, with the marks it sits under. */
export type ZulipUnit =
  | { type: 'char'; char: string; marks: readonly ZulipMark[] }
  | {
      type: 'media'
      ref: ResourceRef
      name: string
      marks: readonly ZulipMark[]
    }

/** One platform message before resource resolution. */
export interface ZulipDraft {
  units: ZulipUnit[]
}

/** Exact request data of one platform message. */
export type ZulipPayload =
  | {
      kind: 'stream'
      streamId: number
      topic: string
      content: string
      quoteId?: string
    }
  | { kind: 'private'; userIds: number[]; content: string; quoteId?: string }

/** Mode types of the single `markdown` mode. */
export interface ZulipModeTypes extends ModeTypes {
  node: ZulipNode
  draft: ZulipDraft
  payload: ZulipPayload
}

/** State the mode needs from the adapter: the platform limit and the stream-name cache. */
export interface ZulipModeOptions {
  /** `POST /register`'s `max_message_length`, or undefined until (or unless) the server reported one. */
  limit(): number | undefined
  /** Names of streams the adapter has already seen, for `<channel>` elements without a name. */
  streams: { nameOf(id: string): string | undefined }
}

/** A paragraph break node. */
export const BREAK: ZulipNode = { type: 'break' }

/** One text node under the given marks. */
export function textNode(
  text: string,
  marks: readonly ZulipMark[] = [],
): ZulipNode {
  return { type: 'text', run: { text, marks } }
}

/**
 * Escape character data so Zulip renders it literally, exactly as the upstream encoder did.
 *
 * Markdown metacharacters get a zero-width space in front, and the leading whitespace of a line becomes `&nbsp;` so
 * the line is not read as a code block or list. {@link unescape} reverses both.
 *
 * @param value - the text of a `text` element.
 * @returns the text to append to the markdown body.
 */
export function escape(value: string): string {
  return (
    value
      .replace(/(?<!\u200b)[*_~`\>[\](#!@]/g, '\u200b$&')
      // `-` is only markdown syntax where a line starts with it (a bullet or a divider), so it is escaped there alone.
      .replace(/^(\s*)-/gm, (_, space: string) => `${space}\u200b-`)
      .replace(/^\s+/gm, (match) => '&nbsp;'.repeat(match.length))
  )
}

/**
 * Undo {@link escape}: leading `&nbsp;` entities become spaces and the zero-width escapes disappear.
 *
 * @param value - escaped text.
 * @returns the text as the author wrote it.
 */
export function unescape(value: string): string {
  return value
    .replace(/^(&nbsp;)+/gm, (match) => ' '.repeat(match.length / 6))
    .replace(/\u200b([*_~`\->[\](#!@])/g, '$1')
}

/**
 * Longest run of consecutive backticks in a text.
 *
 * @param text - the text a fence has to contain.
 * @returns the length of its longest backtick run (`0` without any).
 */
export function longestBacktickRun(text: string): number {
  let longest = 0
  let current = 0
  for (const char of text) {
    if (char === '`') {
      current += 1
      if (current > longest) longest = current
      continue
    }
    current = 0
  }
  return longest
}

/**
 * The fence that contains `text` without closing early.
 *
 * @param text - the content between the fences.
 * @param minimum - shortest fence the syntax allows (`1` inline code, `3` a block).
 * @returns the fence marker.
 */
export function fenceFor(text: string, minimum: number): string {
  return '`'.repeat(Math.max(minimum, longestBacktickRun(text) + 1))
}

/** Identity of one mark, for comparing two stacks. */
function markKey(mark: ZulipMark): string {
  switch (mark.kind) {
    case 'code':
      return `code:${mark.fence}`
    case 'fence':
      return `fence:${mark.fence}:${mark.lang ?? ''}`
    case 'link':
      return `link:${mark.href}`
    default:
      return mark.kind
  }
}

/** The opening marker of one mark. */
function markOpen(mark: ZulipMark): string {
  switch (mark.kind) {
    case 'bold':
      return '**'
    case 'italic':
      return '*'
    case 'strike':
      return '~~'
    case 'spoiler':
      return '||'
    case 'code':
      return mark.fence
    case 'fence':
      return `${mark.fence}${mark.lang ?? ''}\n`
    case 'link':
      return '['
  }
}

/** The closing marker of one mark. */
function markClose(mark: ZulipMark): string {
  switch (mark.kind) {
    case 'link':
      return `](${encodeURI(mark.href)})`
    case 'fence':
      return `\n${mark.fence}`
    default:
      return markOpen(mark)
  }
}

/** Visible length of a string: one per Unicode code point. */
function codePointLength(text: string): number {
  let length = 0
  for (const _ of text) length += 1
  return length
}

/** How many marks two stacks share from the outside in. */
function sharedMarks(
  left: readonly ZulipMark[],
  right: readonly ZulipMark[],
): number {
  const limit = Math.min(left.length, right.length)
  for (let index = 0; index < limit; index++) {
    if (markKey(left[index]!) !== markKey(right[index]!)) return index
  }
  return limit
}

/** Rendered length of the closes of an open stack. */
function closeLength(open: readonly ZulipMark[]): number {
  let length = 0
  for (const mark of open) length += codePointLength(markClose(mark))
  return length
}

/**
 * Wrap every text and media node of a subtree with one mark.
 *
 * A node already carrying the same mark right above it is left alone, so `<b><b>x</b></b>` does not emit `****`.
 *
 * @param nodes - rendered children.
 * @param mark - the mark to add.
 * @returns the children with the mark added.
 */
export function withMark(
  nodes: readonly ZulipNode[],
  mark: ZulipMark,
): ZulipNode[] {
  const key = markKey(mark)
  return nodes.map((node) => {
    if (node.type === 'break') return node
    const marks = node.type === 'text' ? node.run.marks : node.marks
    const last = marks[marks.length - 1]
    if (last !== undefined && markKey(last) === key) return node
    const next = [...marks, mark]
    return node.type === 'text'
      ? { type: 'text', run: { text: node.run.text, marks: next } }
      : { ...node, marks: next }
  })
}

/**
 * Drop the break nodes a container put in front of its content, so a list marker is not followed by a newline.
 *
 * @param nodes - rendered children.
 * @returns the children without leading break nodes.
 */
export function withoutLeadingBreaks(nodes: readonly ZulipNode[]): ZulipNode[] {
  let start = 0
  while (start < nodes.length && nodes[start]!.type === 'break') start += 1
  return nodes.slice(start)
}

/**
 * Drop the break nodes a container left at the end of its content, so the container itself decides the separation.
 *
 * @param nodes - rendered children.
 * @returns the children without trailing break nodes.
 */
export function withoutTrailingBreaks(
  nodes: readonly ZulipNode[],
): ZulipNode[] {
  let end = nodes.length
  while (end > 0 && nodes[end - 1]!.type === 'break') end -= 1
  return nodes.slice(0, end)
}

/**
 * Prefix every line of a subtree with the blockquote marker.
 *
 * The marker is emitted outside every mark: `> ` inside a bold run would not start a quote block.
 *
 * @param nodes - rendered children.
 * @returns the children with `> ` in front of every line.
 */
export function quoteLines(nodes: readonly ZulipNode[]): ZulipNode[] {
  const quoted: ZulipNode[] = []
  let atLineStart = true
  const pushText = (text: string, marks: readonly ZulipMark[]): void => {
    if (text !== '') quoted.push(textNode(text, marks))
  }
  for (const node of nodes) {
    if (node.type === 'break') {
      quoted.push(node)
      atLineStart = true
      continue
    }
    if (node.type === 'media') {
      if (atLineStart) {
        pushText('> ', [])
        atLineStart = false
      }
      quoted.push(node)
      continue
    }
    const { text, marks } = node.run
    let segment = ''
    for (const char of text) {
      if (char === '\n') {
        segment += char
        pushText(segment, marks)
        segment = ''
        atLineStart = true
        continue
      }
      if (atLineStart) {
        pushText(segment, marks)
        segment = ''
        pushText('> ', [])
        atLineStart = false
      }
      segment += char
    }
    pushText(segment, marks)
  }
  return quoted
}

/** The last path segment of a source, for an attachment name. */
function sourceName(src: string): string | undefined {
  try {
    const path = new URL(src).pathname
    const segment = path.slice(path.lastIndexOf('/') + 1)
    return segment === '' ? undefined : decodeURIComponent(segment)
  } catch (error) {
    // A non-URL source (an internal route or a bare name): the last segment is the best name available.
    void error
    if (src === '') return undefined
    const segment = src.slice(src.lastIndexOf('/') + 1)
    return segment === '' ? undefined : segment
  }
}

/**
 * The markdown label of one attachment: its declared name, the alt text of an image, else the source's file name.
 *
 * @param el - one of `img`/`audio`/`video`/`file`.
 * @returns the label to render inside `[label](uri)`.
 */
export function mediaLabel(
  el: Element<'img' | 'audio' | 'video' | 'file'>,
): string {
  if (el.type === 'img') {
    const alt = el.attrs.alt
    return alt !== undefined && alt !== ''
      ? alt
      : (sourceName(el.attrs.src) ?? 'image')
  }
  const name = el.attrs.name
  return name !== undefined && name !== ''
    ? name
    : (sourceName(el.attrs.src) ?? el.type)
}

/**
 * The inline attachment node of one media element.
 *
 * @param el - one of `img`/`audio`/`video`/`file`.
 * @param ctx - render context of the mode.
 * @returns the node rendered where the element stood.
 */
export function mediaNode(
  el: Element<'img' | 'audio' | 'video' | 'file'>,
  ctx: RenderContext<ZulipModeTypes>,
): ZulipNode {
  const name = mediaLabel(el)
  const kind: ResourceKind = el.type === 'img' ? 'image' : el.type
  const meta: ResourceMeta =
    el.type !== 'img' && el.attrs.name !== undefined
      ? { name: el.attrs.name }
      : {}
  return {
    type: 'media',
    ref: ctx.resource(kind, el.attrs.src, meta),
    name,
    marks: [],
  }
}

/** Platform characters a media unit will occupy once its URI is substituted: `[name]()`. */
function mediaLength(name: string): number {
  return codePointLength(name) + 4
}

/**
 * Render a unit list as markdown, closing and reopening marks only where the stack changes.
 *
 * @param units - the units of one message.
 * @param media - the exact text of one media unit (its link, with or without a URI).
 * @returns the message body.
 */
export function renderUnits(
  units: readonly ZulipUnit[],
  media: (unit: ZulipUnit & { type: 'media' }) => string,
): string {
  let body = ''
  let open: readonly ZulipMark[] = []
  for (const unit of units) {
    const shared = sharedMarks(open, unit.marks)
    for (let index = open.length - 1; index >= shared; index--)
      body += markClose(open[index]!)
    for (let index = shared; index < unit.marks.length; index++)
      body += markOpen(unit.marks[index]!)
    body += unit.type === 'char' ? unit.char : media(unit)
    open = unit.marks
  }
  for (let index = open.length - 1; index >= 0; index--)
    body += markClose(open[index]!)
  return body
}

/**
 * Flatten a rendered node stream into units, one per code point.
 *
 * @param nodes - rendered nodes in document order.
 * @returns the units.
 */
export function unitsOf(nodes: readonly ZulipNode[]): ZulipUnit[] {
  const units: ZulipUnit[] = []
  for (const node of nodes) {
    if (node.type === 'break') {
      units.push({ type: 'char', char: '\n', marks: [] })
      continue
    }
    if (node.type === 'media') {
      units.push({
        type: 'media',
        ref: node.ref,
        name: node.name,
        marks: node.marks,
      })
      continue
    }
    for (const char of node.run.text)
      units.push({ type: 'char', char, marks: node.run.marks })
  }
  return units
}

/** Whether a unit is a newline. */
function isNewline(unit: ZulipUnit): boolean {
  return unit.type === 'char' && unit.char === '\n'
}

/**
 * Trim the block breaks around a body and collapse accidental blank runs.
 *
 * @param units - the whole body.
 * @returns the body without leading/trailing newlines and with at most one blank line in a row.
 */
export function trimUnits(units: readonly ZulipUnit[]): ZulipUnit[] {
  let start = 0
  let end = units.length
  while (start < end && isNewline(units[start]!)) start += 1
  while (end > start && isNewline(units[end - 1]!)) end -= 1
  const out: ZulipUnit[] = []
  let newlineRun = 0
  for (let index = start; index < end; index++) {
    const unit = units[index]!
    if (isNewline(unit)) {
      newlineRun += 1
      if (newlineRun > 2) continue
    } else {
      newlineRun = 0
    }
    out.push(unit)
  }
  return out
}

/** Mutable rendering state of the split's forward scan. */
interface ScanState {
  open: ZulipMark[]
  length: number
}

/** Append one unit to a scan state. */
function advance(state: ScanState, unit: ZulipUnit): void {
  const shared = sharedMarks(state.open, unit.marks)
  for (let index = state.open.length - 1; index >= shared; index--) {
    state.length += codePointLength(markClose(state.open[index]!))
  }
  for (let index = shared; index < unit.marks.length; index++) {
    state.length += codePointLength(markOpen(unit.marks[index]!))
  }
  state.length += unit.type === 'char' ? 1 : mediaLength(unit.name)
  state.open = [...unit.marks]
}

/**
 * Split a body into chunks no longer than `limit` rendered characters.
 *
 * A cut prefers the last paragraph boundary of the window, then the last space, then a hard cut. Every chunk closes
 * the marks it opened, so a chunk parses on its own; no character is dropped and no attachment is split.
 *
 * @param units - the whole body.
 * @param limit - rendered characters per chunk; undefined means no split.
 * @returns the chunks, in order.
 */
export function splitUnits(
  units: readonly ZulipUnit[],
  limit: number | undefined,
): ZulipUnit[][] {
  if (limit === undefined) return units.length === 0 ? [] : [[...units]]
  const chunks: ZulipUnit[][] = []
  let start = 0
  while (start < units.length) {
    const state: ScanState = { open: [], length: 0 }
    let bestEnd = start
    let newlineEnd = start
    let spaceEnd = start
    let complete = true
    for (let index = start; index < units.length; index++) {
      advance(state, units[index]!)
      const total = state.length + closeLength(state.open)
      if (total > limit) {
        complete = false
        break
      }
      bestEnd = index + 1
      const unit = units[index]!
      if (unit.type === 'char' && unit.char === '\n') newlineEnd = index + 1
      if (unit.type === 'char' && unit.char === ' ') spaceEnd = index + 1
    }
    if (complete) {
      // The rest of the body fits in one message.
      chunks.push(units.slice(start))
      break
    }
    if (bestEnd === start) {
      // A single unit already exceeds the limit: keep it and let `serialize` refuse the final content locally.
      chunks.push([units[start]!])
      start += 1
      continue
    }
    const end =
      newlineEnd > start ? newlineEnd : spaceEnd > start ? spaceEnd : bestEnd
    chunks.push(units.slice(start, end))
    start = end
  }
  return chunks
}

/**
 * Fold the rendered node stream into platform messages.
 *
 * The body is measured as the rendered markdown (escape sequences, markers and media labels included) against the
 * platform's `max_message_length`; a draft without a visible character or attachment is dropped, and content that
 * renders nothing still produces one empty draft so the pipeline has a message to publish.
 *
 * @param nodes - rendered nodes in document order.
 * @param limit - rendered characters one message accepts, or undefined for no bound.
 * @returns one draft per platform message.
 */
export function assembleDraft(
  nodes: readonly ZulipNode[],
  limit: number | undefined,
): ZulipDraft[] {
  const units = trimUnits(unitsOf(nodes))
  if (units.length === 0) return [{ units: [] }]
  const chunks = splitUnits(units, limit).filter((chunk) =>
    chunk.some(
      (unit) =>
        unit.type === 'media' ||
        (unit.type === 'char' && unit.char.trim() !== ''),
    ),
  )
  if (chunks.length === 0) return [{ units: [] }]
  return chunks.map((chunk) => ({ units: chunk }))
}

/**
 * A chat id of a stream message: the stream id and the topic, the topic taken verbatim (it may contain `/`).
 *
 * @param streamId - the stream's platform id.
 * @param topic - the topic (Zulip's `subject`); may be empty.
 * @returns the chat id.
 */
export function streamChatId(streamId: number, topic: string): string {
  return `stream:${streamId}/${topic}`
}

/**
 * A chat id of a direct message: the recipients' ids, sorted and joined.
 *
 * @param userIds - the other participants' ids.
 * @returns the chat id.
 */
export function dmChatId(userIds: readonly number[]): string {
  return `dm:${[...userIds].sort((left, right) => left - right).join(',')}`
}

/** The parsed address of a stream chat. */
export interface StreamChat {
  streamId: number
  topic: string
}

/**
 * Parse a stream chat id; the topic is everything after the first `/` so it may itself contain slashes.
 *
 * @param id - the chat id.
 * @returns the stream id and topic, or undefined for a non-stream chat.
 */
export function parseStreamChatId(id: string): StreamChat | undefined {
  if (!id.startsWith('stream:')) return undefined
  const rest = id.slice('stream:'.length)
  const slash = rest.indexOf('/')
  if (slash < 0) return undefined
  const streamId = Number(rest.slice(0, slash))
  if (!Number.isInteger(streamId)) return undefined
  return { streamId, topic: rest.slice(slash + 1) }
}

/**
 * Parse a direct-message chat id.
 *
 * @param id - the chat id.
 * @returns the recipient ids, or undefined for a non-direct chat.
 */
export function parseDmChatId(id: string): number[] | undefined {
  if (!id.startsWith('dm:')) return undefined
  const rest = id.slice('dm:'.length)
  if (rest === '') return []
  const ids = rest.split(',').map((part) => Number(part))
  if (ids.some((value) => !Number.isInteger(value))) return undefined
  return ids
}

/** Hash-component replacement table of Zulip's narrow links (`%` → `.`, `(` → `.28`, …). */
const HASH_REPLACEMENTS: Readonly<Record<string, string>> = {
  '%': '.',
  '(': '.28',
  ')': '.29',
  '.': '.2E',
}

/**
 * Encode one component of a Zulip narrow link.
 *
 * @param value - the raw component.
 * @returns the encoded component.
 */
export function encodeHashComponent(value: string): string {
  return encodeURIComponent(value).replace(
    /[%().]/g,
    (matched) => HASH_REPLACEMENTS[matched]!,
  )
}

/**
 * The `near` link of a stream message, as the official quote header uses it.
 *
 * @param streamId - the stream's platform id.
 * @param streamName - the stream's name, or `unknown` while it has not been seen.
 * @param topic - the message's topic.
 * @param messageId - the message's platform id.
 * @returns the `#narrow/…/near/…` path (relative to the server origin).
 */
export function byStreamTopicUrl(
  streamId: number,
  streamName: string,
  topic: string,
  messageId: string,
): string {
  return (
    `#narrow/channel/${encodeHashComponent(`${streamId}-${streamName}`)}` +
    `/topic/${encodeHashComponent(topic)}/near/${encodeHashComponent(messageId)}`
  )
}

/** The resource key `prepare` resolved for one attachment. */
function resolvedKey(prepared: Prepared<ZulipDraft>, ref: ResourceRef): string {
  const resolved = prepared.resolved.get(ref)
  if (resolved === undefined) {
    throw new Error('zulip: the attachment was not prepared before serialize')
  }
  return resolved.key
}

/**
 * Refuse a thread-chat target; Zulip has no thread chats (a stream topic is part of the chat id).
 * @param target - the outbound target.
 * @throws PlatformError `invalid` with `published: 'no'`.
 */
export function refuseThreadChat(target: Pick<Target, 'chat'>): void {
  if (target.chat.type === 'thread') {
    throw new PlatformError(
      'invalid',
      `zulip: thread chats are not enabled (chat "${target.chat.id}")`,
      { published: 'no' },
    )
  }
}

/**
 * Build the exact request data of one draft.
 *
 * The chat id names the publication: a `stream:<id>/<topic>` chat becomes a stream message and a `dm:<ids>` chat a
 * direct message. A final exact length check refuses content that exceeds the platform's bound instead of letting the
 * server truncate or reject it.
 *
 * @param prepared - the draft with its resources resolved.
 * @param ctx - serialize context (target, part index, quote).
 * @param limit - rendered characters one message accepts, or undefined for no bound.
 * @returns the request data of one platform message.
 * @throws PlatformError `invalid` for a target this adapter cannot address, `limit` for over-long content.
 */
export function serializeDraft(
  prepared: Prepared<ZulipDraft>,
  ctx: SerializeContext,
  limit: number | undefined,
): ZulipPayload {
  refuseThreadChat(ctx.target)
  const chatId = ctx.target.chat.id
  const stream = parseStreamChatId(chatId)
  const userIds = parseDmChatId(chatId)
  if (stream === undefined && userIds === undefined) {
    throw new PlatformError(
      'invalid',
      `zulip: "${chatId}" is neither a stream:<id>/<topic> nor a dm:<ids> chat`,
      {
        published: 'no',
      },
    )
  }
  const content = renderUnits(
    prepared.draft.units,
    (unit) => `[${unit.name}](${encodeURI(resolvedKey(prepared, unit.ref))})`,
  )
  if (limit !== undefined && codePointLength(content) > limit) {
    throw new PlatformError(
      'limit',
      `zulip: the message body is ${codePointLength(content)} characters (max_message_length is ${limit})`,
      { published: 'no' },
    )
  }
  const quoteId =
    ctx.index === 0 && ctx.quote !== undefined ? ctx.quote : undefined
  if (stream !== undefined) {
    return {
      kind: 'stream',
      streamId: stream.streamId,
      topic: stream.topic,
      content,
      ...(quoteId === undefined ? {} : { quoteId }),
    }
  }
  return {
    kind: 'private',
    userIds: userIds ?? [],
    content,
    ...(quoteId === undefined ? {} : { quoteId }),
  }
}
