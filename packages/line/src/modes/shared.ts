/**
 * Shared types and the draft machinery of the single `text` mode.
 *
 * A LINE message object is the only outbound representation the platform programs against, and one request carries at
 * most five of them. A draft is therefore one request: up to five message objects plus the quick reply items of the
 * last one, because the platform shows only the last message object's quick reply.
 */

import { PlatformError } from '@deepseek-ai/cordis-plugin-im-core'
import type {
  LimitViolation,
  ModeTypes,
  Prepared,
  RenderContext,
  ResourceRef,
  SerializeContext,
} from '@deepseek-ai/cordis-plugin-im-core'
import { isPhrasingContainer } from '@deepseek-ai/satori-element'
import type { Element } from '@deepseek-ai/satori-element'
import { chatTargetOf } from '../decode.ts'
import type { LineReferrer } from '../decode.ts'
import type { Action, Message, QuickReplyItem } from '../types/index.ts'

/** One node a handler produces. */
export type LineNode =
  | { type: 'text'; text: string }
  | { type: 'media'; block: LineBlock }
  | { type: 'button'; action: LineAction }

/** One LINE message object of a draft, before resource resolution. */
export type LineBlock =
  | { type: 'text'; text: string }
  | { type: 'image'; ref: ResourceRef<'image'> }
  | { type: 'video'; ref: ResourceRef<'video'>; poster: ResourceRef<'image'> }
  | { type: 'audio'; ref: ResourceRef<'audio'>; duration: number }

/** One quick reply action collected from `<button>`. */
export type LineAction =
  | { type: 'postback'; label: string; data: string }
  | { type: 'uri'; label: string; uri: string }
  | { type: 'message'; label: string; text: string }

/** One request: up to five message objects and the quick reply items of the last one. */
export interface LineDraft {
  blocks: LineBlock[]
  actions: LineAction[]
}

/** Exact request body of one push. */
export interface LinePayload {
  /** `userId` / `groupId` / `roomId`, translated from the `chat.id` prefix. */
  to: string
  messages: Message[]
}

/** Mode types of the `text` mode. */
export interface LineModeTypes extends ModeTypes {
  node: LineNode
  draft: LineDraft
  payload: LinePayload
}

/** The platform's documented bounds. */
export const LINE_LIMITS = {
  /** One text message object: 5,000 UTF-16 code units. */
  text: 5_000,
  /** Message objects one push accepts. */
  messages: 5,
  /** Quick reply items one message accepts. */
  quickReplies: 13,
  /** Request body size (`413 Payload Too Large`). */
  payloadBytes: 2 * 1024 * 1024,
} as const

/**
 * The length allowance of one media key that is not the source itself.
 *
 * A non-HTTPS source is staged and the request carries `<publicUrl><media.path>/<token>` instead of it, so measuring the
 * source would refuse a `data:` URL of megabytes that actually spends a few dozen bytes of the request body.
 */
const STAGED_URL_ALLOWANCE = 'https://line-media.invalid/0000000000000000000000'

/**
 * The text of a carrier message that exists only to show a quick reply.
 *
 * LINE has no message object without content, and a message of a zero-width word joiner renders as an empty bubble.
 */
export const QUICK_REPLY_CARRIER = '\u2060'

/** Report inline media that moves out of its text run into a message object of its own. */
export function reportMovedMedia(
  el: Element,
  ctx: RenderContext<LineModeTypes>,
): void {
  const parent = ctx.ancestors[ctx.ancestors.length - 1]
  if (parent !== undefined && isPhrasingContainer(parent.type)) {
    ctx.report.moved.push({
      tag: el.type,
      reason: 'line-media-split',
      path: ctx.stableId(el),
    })
  }
}

/**
 * The latest paragraph, line or space boundary at or before `limit`.
 *
 * The whitespace that ends the boundary stays in the chunk, so concatenating the chunks reproduces the input.
 *
 * @param text - the text to cut.
 * @param limit - the maximum chunk length in UTF-16 code units.
 * @returns the cut index including the boundary whitespace, or -1 for none.
 */
function boundaryCut(text: string, limit: number): number {
  const window = text.slice(0, limit)
  const paragraph = window.lastIndexOf('\n\n')
  if (paragraph >= 0) return paragraph + 2
  const line = window.lastIndexOf('\n')
  if (line >= 0) return line + 1
  const space = window.lastIndexOf(' ')
  if (space >= 0) return space + 1
  return -1
}

/** Move a cut left by one unit when it would fall inside a surrogate pair. */
function avoidSplitPair(text: string, cut: number): number {
  if (cut <= 0 || cut >= text.length) return cut
  const before = text.charCodeAt(cut - 1)
  const after = text.charCodeAt(cut)
  const high = before >= 0xd800 && before <= 0xdbff
  const low = after >= 0xdc00 && after <= 0xdfff
  return high && low ? cut - 1 : cut
}

/**
 * Cut text into chunks a text message object accepts.
 *
 * Point cuts prefer a paragraph break, then a line break, then a space, then a code-unit boundary that does not split a
 * surrogate pair. The chunks concatenate back to the input.
 *
 * @param text - the text of one block.
 * @param limit - the maximum chunk length in UTF-16 code units.
 * @returns one or more chunks.
 */
export function splitText(text: string, limit: number): string[] {
  if (text.length <= limit) return [text]
  const chunks: string[] = []
  let rest = text
  while (rest.length > limit) {
    let cut = boundaryCut(rest, limit)
    if (cut <= 0) cut = Math.max(1, limit)
    cut = Math.max(1, avoidSplitPair(rest, cut))
    chunks.push(rest.slice(0, cut))
    rest = rest.slice(cut)
  }
  if (rest !== '') chunks.push(rest)
  return chunks
}

/** One message object of a draft, with resource keys resolved by the caller. */
function messageOf(
  block: LineBlock,
  keyOf: (ref: ResourceRef) => string,
): Message {
  switch (block.type) {
    case 'text':
      return { type: 'text', text: block.text }
    case 'image': {
      const url = keyOf(block.ref)
      // LINE documents the preview as a smaller image; the original is the one URL every client can show, and some
      // clients use it for the preview anyway.
      return { type: 'image', originalContentUrl: url, previewImageUrl: url }
    }
    case 'video':
      return {
        type: 'video',
        originalContentUrl: keyOf(block.ref),
        previewImageUrl: keyOf(block.poster),
      }
    case 'audio':
      return {
        type: 'audio',
        originalContentUrl: keyOf(block.ref),
        duration: block.duration,
      }
  }
}

/** One LINE action object of a quick reply item. */
function actionOf(action: LineAction): Action {
  switch (action.type) {
    case 'postback':
      return { type: 'postback', label: action.label, data: action.data }
    case 'uri':
      return { type: 'uri', label: action.label, uri: action.uri }
    case 'message':
      return { type: 'message', label: action.label, text: action.text }
  }
}

/**
 * A message object that can carry a quote token.
 *
 * The snapshot's image and video objects predate the field, while the platform accepts it on all four quotable types.
 */
type QuotableMessage = Message & { quoteToken?: string }

/** Copy one message object with its quote token. */
function quoteMessage(message: Message, quoteToken: string): QuotableMessage {
  return { ...message, quoteToken }
}

/** One quick reply item around a collected button. */
function quickReplyItemOf(action: LineAction): QuickReplyItem {
  return { type: 'action', action: actionOf(action) }
}

/**
 * The message objects of one draft.
 *
 * A draft without blocks exists only to carry a quick reply (content that is nothing but buttons), so it gets a text
 * message the quick reply can ride on.
 */
function messagesOf(
  draft: LineDraft,
  keyOf: (ref: ResourceRef) => string,
): Message[] {
  const blocks: LineBlock[] =
    draft.blocks.length > 0
      ? draft.blocks
      : [{ type: 'text', text: QUICK_REPLY_CARRIER }]
  const messages = blocks.map((block) => messageOf(block, keyOf))
  if (draft.actions.length > 0) {
    const last = messages[messages.length - 1]!
    messages[messages.length - 1] = {
      ...last,
      quickReply: { items: draft.actions.map(quickReplyItemOf) },
    }
  }
  return messages
}

/**
 * Fold a node stream into requests.
 *
 * @param nodes - rendered nodes, in document order.
 * @returns one draft per request, in send order; never empty.
 */
export function assembleDraft(nodes: LineNode[]): LineDraft[] {
  const blocks: LineBlock[] = []
  const actions: LineAction[] = []
  let buffer = ''

  const flushText = (): void => {
    const text = buffer.trim()
    buffer = ''
    if (text === '') return
    for (const chunk of splitText(text, LINE_LIMITS.text)) {
      blocks.push({ type: 'text', text: chunk })
    }
  }

  for (const node of nodes) {
    switch (node.type) {
      case 'text':
        buffer += node.text
        break
      case 'media':
        flushText()
        blocks.push(node.block)
        break
      case 'button':
        actions.push(node.action)
        break
    }
  }
  flushText()

  const drafts: LineDraft[] = []
  for (let index = 0; index < blocks.length; index += LINE_LIMITS.messages) {
    drafts.push({
      blocks: blocks.slice(index, index + LINE_LIMITS.messages),
      actions: [],
    })
  }
  if (drafts.length === 0) drafts.push({ blocks: [], actions: [] })
  // The platform shows only the last message object's quick reply, so every button rides the last request.
  if (actions.length > 0) {
    drafts[drafts.length - 1]!.actions = actions
  }
  return drafts
}

/** The referrer this adapter wrote, when the target still carries it. */
function isLineReferrer(value: unknown): value is LineReferrer {
  return (
    typeof value === 'object' &&
    value !== null &&
    'timestamp' in value &&
    'mode' in value
  )
}

/** One resolved resource key of a prepared draft. */
function resolvedKey(prepared: Prepared<LineDraft>, ref: ResourceRef): string {
  const resolved = prepared.resolved.get(ref)
  if (resolved === undefined) {
    throw new Error('line: media was not prepared before serialize')
  }
  return resolved.key
}

/** The quote token of this request, when the request answers the message the token belongs to. */
function quoteTokenOf(ctx: SerializeContext): string | undefined {
  if (ctx.index !== 0 || ctx.quote === undefined) return undefined
  const referrer = ctx.target.referrer
  if (!isLineReferrer(referrer)) return undefined
  if (referrer.messageId !== ctx.quote) return undefined
  return referrer.quoteToken
}

/**
 * Build the exact push body of one prepared draft.
 *
 * @param prepared - the draft with its resource keys resolved.
 * @param ctx - the send context: target, part index and quoted message.
 * @returns the request body.
 * @throws PlatformError `invalid` when the target chat id carries no known prefix.
 */
/**
 * Refuse a thread-chat target; LINE has no thread chats.
 * @param target - the outbound target.
 * @throws PlatformError `invalid` with `published: 'no'`.
 */
export function refuseThreadChat(target: {
  readonly chat: { readonly type: string; readonly id: string }
}): void {
  if (target.chat.type === 'thread') {
    throw new PlatformError(
      'invalid',
      `line: thread chats are not enabled (chat "${target.chat.id}")`,
      { published: 'no' },
    )
  }
}

export function serializeDraft(
  prepared: Prepared<LineDraft>,
  ctx: SerializeContext,
): LinePayload {
  refuseThreadChat(ctx.target)
  const messages = messagesOf(prepared.draft, (ref) =>
    resolvedKey(prepared, ref),
  )
  const quoteToken = quoteTokenOf(ctx)
  if (quoteToken !== undefined) {
    const first = messages[0]!
    if (
      first.type === 'text' ||
      first.type === 'image' ||
      first.type === 'video' ||
      first.type === 'sticker'
    ) {
      messages[0] = quoteMessage(first, quoteToken)
    } else {
      // Only the four types above accept a quote token; an audio object cannot be sent as a quote.
      ctx.bot.ctx.logger.debug(
        'line: the first message object is an %s, which cannot carry a quote token',
        first.type,
      )
    }
  }
  return { to: chatTargetOf(ctx.target.chat.id), messages }
}

/**
 * Hard platform limits of one draft, checked before any request.
 *
 * Text splitting and per-request grouping already keep the draft inside the text, object-count and quick-reply bounds;
 * the checks stay as a regression guard and as the only place a caller learns about a request body that outgrew the
 * 2 MB limit (long media URLs).
 *
 * @param draft - the assembled draft.
 * @returns every violation the platform would refuse.
 */
export function checkDraft(draft: LineDraft): LimitViolation[] {
  const violations: LimitViolation[] = []
  for (const block of draft.blocks) {
    if (block.type !== 'text') continue
    const length = block.text.length
    if (length <= LINE_LIMITS.text) continue
    violations.push({
      kind: 'size',
      key: 'limit.text.chars',
      limit: LINE_LIMITS.text,
      actual: length,
      message: `LINE text accepts ${LINE_LIMITS.text} UTF-16 code units, got ${length}`,
    })
  }
  if (draft.actions.length > LINE_LIMITS.quickReplies) {
    violations.push({
      kind: 'size',
      key: 'limit.buttons.rows',
      limit: LINE_LIMITS.quickReplies,
      actual: draft.actions.length,
      message: `LINE quick reply accepts ${LINE_LIMITS.quickReplies} items, got ${draft.actions.length}`,
    })
  }
  const bytes = Buffer.byteLength(
    JSON.stringify(
      messagesOf(draft, (ref) =>
        /^https:\/\//i.test(ref.src) ? ref.src : STAGED_URL_ALLOWANCE,
      ),
    ),
    'utf8',
  )
  if (bytes > LINE_LIMITS.payloadBytes) {
    violations.push({
      kind: 'size',
      key: 'limit.payload.bytes',
      limit: LINE_LIMITS.payloadBytes,
      actual: bytes,
      message: `LINE accepts a ${LINE_LIMITS.payloadBytes}-byte request body, got ${bytes}`,
    })
  }
  return violations
}
