import { PlatformError } from '@deepseek-ai/cordis-plugin-im-core'
import type {
  ChatRef,
  ModeTypes,
  Prepared,
  ResourceRef,
  SerializeContext,
} from '@deepseek-ai/cordis-plugin-im-core'
import type { Dict } from '@deepseek-ai/cosmokit'

/** Group chat id prefix; the private prefix is the upstream one. */
export const GROUP_PREFIX = 'group:'
/** Private chat id prefix, unchanged from the upstream adapter. */
export const PRIVATE_PREFIX = 'private:'

/** One outbound message segment. */
export interface OneBotSegment {
  type: string
  data: Dict<string | number>
}

/** One item of a message draft: a ready segment or a media placeholder resolved by `prepare`. */
export type OneBotItem =
  | { kind: 'segment'; segment: OneBotSegment }
  | { kind: 'media'; type: 'image' | 'record' | 'video'; ref: ResourceRef }

/** One draft the mode produces from the node stream. */
export type OneBotDraft =
  | { kind: 'message'; items: OneBotItem[] }
  | { kind: 'file'; ref: ResourceRef; name: string }

/** Exact request data of one platform message. */
export interface OneBotMessagePayload {
  kind: 'message'
  chat: ChatRef
  segments: OneBotSegment[]
  /** The answered message, on the first part only. */
  replyTo?: string
}

/** Exact request data of one file upload. */
export interface OneBotFilePayload {
  kind: 'file'
  chat: ChatRef
  /** The path the implementation reads, from {@link ResolvedResource.key}. */
  key: string
  name: string
}

export type OneBotPayload = OneBotMessagePayload | OneBotFilePayload

/** Platform node of the `segment` mode: one piece of the outbound segment stream. */
export type OneBotNode =
  | { kind: 'segment'; segment: OneBotSegment }
  | { kind: 'media'; type: 'image' | 'record' | 'video'; ref: ResourceRef }
  | { kind: 'file'; ref: ResourceRef; name: string }
  | { kind: 'newline' }

/** Mode types of the single `segment` mode. */
export interface OneBotModeTypes extends ModeTypes {
  node: OneBotNode
  draft: OneBotDraft
  payload: OneBotPayload
}

/** A text segment node. */
export function textNode(text: string): OneBotNode {
  return { kind: 'segment', segment: { type: 'text', data: { text } } }
}

/** The accumulated text of a draft's last item, when it is a text segment. */
function trailingText(items: readonly OneBotItem[]): OneBotSegment | undefined {
  const last = items[items.length - 1]
  if (last === undefined || last.kind !== 'segment') return undefined
  return last.segment.type === 'text' ? last.segment : undefined
}

/** Drop the whitespace-only ends of a draft and the blank text segments around them. */
function trimItems(input: readonly OneBotItem[]): OneBotItem[] | undefined {
  const items = [...input]
  const textAt = (index: number): OneBotSegment | undefined => {
    const item = items[index]
    if (item === undefined || item.kind !== 'segment') return undefined
    return item.segment.type === 'text' ? item.segment : undefined
  }
  while (items.length > 0) {
    const first = textAt(0)
    if (first === undefined) break
    const text = String(first.data.text).trimStart()
    if (text !== '') {
      first.data.text = text
      break
    }
    items.shift()
  }
  while (items.length > 0) {
    const last = textAt(items.length - 1)
    if (last === undefined) break
    const text = String(last.data.text).trimEnd()
    if (text !== '') {
      last.data.text = text
      break
    }
    items.pop()
  }
  return items.length > 0 ? items : undefined
}

/**
 * Fold the rendered node stream into platform messages.
 *
 * Consecutive inline nodes share one message segment array; `audio` / `video` / `file` start a new message first, as
 * the upstream encoder flushes before them. Paragraph breaks collapse into one newline so `<p>a</p><p>b</p>` becomes
 * `a\nb`. With `splitMixedContent` a space is kept between text and an image, in both directions. The ends of every
 * message are trimmed and an all-whitespace message is dropped.
 *
 * @param nodes - rendered nodes in document order.
 * @param splitMixedContent - the `advanced.splitMixedContent` setting.
 * @returns one draft per platform message; empty when the content renders nothing.
 */
export function assembleDraft(
  nodes: readonly OneBotNode[],
  splitMixedContent: boolean,
): OneBotDraft[] {
  const drafts: OneBotDraft[] = []
  let items: OneBotItem[] = []
  let pendingSpace = false

  const flush = (): void => {
    const trimmed = trimItems(items)
    if (trimmed !== undefined) drafts.push({ kind: 'message', items: trimmed })
    items = []
    pendingSpace = false
  }

  const pushText = (source: string): void => {
    let text = source
    if (text === '') return
    if (pendingSpace) {
      pendingSpace = false
      if (!/^\s/.test(text)) text = ` ${text}`
    }
    const last = trailingText(items)
    if (last === undefined) {
      items.push({ kind: 'segment', segment: { type: 'text', data: { text } } })
      return
    }
    last.data.text = `${String(last.data.text)}${text}`
  }

  const ensureNewline = (): void => {
    pendingSpace = false
    const last = trailingText(items)
    if (last === undefined) {
      items.push({
        kind: 'segment',
        segment: { type: 'text', data: { text: '\n' } },
      })
      return
    }
    const text = String(last.data.text)
    if (!text.endsWith('\n')) last.data.text = `${text}\n`
  }

  const pushMedia = (
    type: 'image' | 'record' | 'video',
    ref: ResourceRef,
  ): void => {
    if (splitMixedContent) {
      const last = trailingText(items)
      if (last !== undefined && !/\s$/.test(String(last.data.text))) {
        last.data.text = `${String(last.data.text)} `
      }
      pendingSpace = true
    }
    items.push({ kind: 'media', type, ref })
  }

  for (const node of nodes) {
    switch (node.kind) {
      case 'newline':
        ensureNewline()
        break
      case 'segment':
        if (node.segment.type === 'text')
          pushText(String(node.segment.data.text ?? ''))
        else items.push({ kind: 'segment', segment: node.segment })
        break
      case 'media':
        if (node.type !== 'image') flush()
        pushMedia(node.type, node.ref)
        break
      case 'file':
        flush()
        drafts.push({ kind: 'file', ref: node.ref, name: node.name })
        break
    }
  }
  flush()
  return drafts
}

/** The platform key `prepare` resolved for one placeholder. */
function resolvedKey(
  prepared: Prepared<OneBotDraft>,
  ref: ResourceRef,
): string {
  const resolved = prepared.resolved.get(ref)
  if (resolved === undefined) {
    throw new Error('onebot: the resource was not prepared before serialize')
  }
  return resolved.key
}

/**
 * Build the exact request data of one draft.
 *
 * Nothing is escaped: the array message format carries every field value literally. Only the first part answers the
 * quoted message, because a split message would otherwise repeat the quote on every part.
 *
 * @param prepared - the draft with its resources resolved.
 * @param ctx - serialize context (target chat, part index, quote).
 * @returns the request data of one platform message or file upload.
 */
/**
 * Refuse a thread-chat target; OneBot has no thread chats.
 * @param target - the outbound target.
 * @throws PlatformError `invalid` with `published: 'no'`.
 */
export function refuseThreadChat(target: {
  readonly chat: { readonly type: string; readonly id: string }
}): void {
  if (target.chat.type === 'thread') {
    throw new PlatformError(
      'invalid',
      `onebot: thread chats are not enabled (chat "${target.chat.id}")`,
      { published: 'no' },
    )
  }
}

export function serializeDraft(
  prepared: Prepared<OneBotDraft>,
  ctx: SerializeContext,
): OneBotPayload {
  refuseThreadChat(ctx.target)
  const { draft } = prepared
  const chat = ctx.target.chat
  if (draft.kind === 'file') {
    return {
      kind: 'file',
      chat,
      key: resolvedKey(prepared, draft.ref),
      name: draft.name,
    }
  }
  const replyTo =
    ctx.index === 0 && ctx.quote !== undefined ? ctx.quote : undefined
  const segments: OneBotSegment[] =
    replyTo === undefined ? [] : [{ type: 'reply', data: { id: replyTo } }]
  for (const item of draft.items) {
    if (item.kind === 'segment') {
      segments.push(item.segment)
    } else {
      segments.push({
        type: item.type,
        data: { file: resolvedKey(prepared, item.ref), cache: 0 },
      })
    }
  }
  return {
    kind: 'message',
    chat,
    segments,
    ...(replyTo === undefined ? {} : { replyTo }),
  }
}

/**
 * The file name of an outbound `<file>` element.
 * @param name - the element's `name` attribute, when set.
 * @param src - the element's source.
 * @returns the declared name, else the last path segment of the source, else `file`.
 */
export function fileName(name: string | undefined, src: string): string {
  if (name !== undefined && name !== '') return name
  try {
    const path = new URL(src).pathname
    const segment = path.slice(path.lastIndexOf('/') + 1)
    if (segment !== '') return decodeURIComponent(segment)
  } catch {
    // Not a URL: the source itself is the best name available.
    if (src !== '' && !src.includes('/')) return src
  }
  return 'file'
}
