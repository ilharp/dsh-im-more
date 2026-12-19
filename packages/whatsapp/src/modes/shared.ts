/**
 * Shared types and the draft machinery of the single `text` mode.
 *
 * One draft is exactly one platform message: WhatsApp has no request that carries several messages, so every draft is
 * a `POST /{phoneNumberId}/messages` of its own. Text accumulates into a body that the platform's inline marks can
 * format, each media element becomes a message of its own, and reply buttons become one interactive message.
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
import type {
  Button,
  MediaType,
  SendMediaMessage,
  SendMessage,
  SendMessageBase,
} from '../types.ts'

/** One node a handler produces. */
export type WhatsappNode =
  | { type: 'text'; text: string }
  | { type: 'media'; kind: WhatsappMediaTag; ref: ResourceRef; name?: string }
  | { type: 'button'; id: string; title: string }

/** The media kinds the vocabulary carries; `file` becomes a `document` message and `sticker` never leaves the platform. */
export type WhatsappMediaTag = 'image' | 'audio' | 'video' | 'file' | 'sticker'

/** One platform message, before resource resolution. */
export type WhatsappDraft =
  | { kind: 'text'; body: string }
  | { kind: 'media'; type: MediaType; ref: ResourceRef; name?: string }
  | { kind: 'buttons'; body: string; buttons: { id: string; title: string }[] }

/** Exact request body of one `POST /{phoneNumberId}/messages`. */
export type WhatsappPayload = SendMessage

/** Mode types of the `text` mode. */
export interface WhatsappModeTypes extends ModeTypes {
  node: WhatsappNode
  draft: WhatsappDraft
  payload: WhatsappPayload
}

/** The platform's documented bounds. */
export const WHATSAPP_LIMITS = {
  /** One text message body: 4,096 characters. */
  text: 4_096,
  /** Reply buttons one interactive message accepts. */
  buttons: 3,
  /** One reply button title: 20 characters. */
  buttonTitle: 20,
} as const

/**
 * The media types the Cloud API accepts, verbatim from the platform's documented list.
 *
 * The upload endpoint answers `100`/`131009` for anything else, so the adapter refuses an unsupported source before it
 * sends a request. `audio/opus` is the one entry the upstream adapter added to the platform list.
 */
export const SUPPORTED_MEDIA: readonly string[] = [
  'audio/aac',
  'audio/mp4',
  'audio/mpeg',
  'audio/amr',
  'audio/ogg',
  'audio/opus',
  'application/vnd.ms-powerpoint',
  'application/msword',
  'application/vnd.openxmlformats-officedocument.wordprocessingml.document',
  'application/vnd.openxmlformats-officedocument.presentationml.presentation',
  'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet',
  'application/pdf',
  'text/plain',
  'application/vnd.ms-excel',
  'image/jpeg',
  'image/png',
  'image/webp',
  'video/mp4',
  'video/3gpp',
]

/** Report inline media that moves out of its text run into a message of its own. */
export function reportMovedMedia(
  el: Element,
  ctx: RenderContext<WhatsappModeTypes>,
): void {
  const parent = ctx.ancestors[ctx.ancestors.length - 1]
  if (parent !== undefined && isPhrasingContainer(parent.type)) {
    ctx.report.moved.push({
      tag: el.type,
      reason: 'whatsapp-media-split',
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
 * Cut text into chunks a text message accepts.
 *
 * Point cuts prefer a paragraph break, then a line break, then a space, then a code-unit boundary that does not split a
 * surrogate pair. The chunks concatenate back to the input.
 *
 * @param text - the text to cut.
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

/** The carrier text of a message that exists only to show replies, and of every later button group. */
const BUTTON_CARRIER = ' '

/** One media draft of a node. */
function mediaDraftOf(
  node: Extract<WhatsappNode, { type: 'media' }>,
): WhatsappDraft {
  const type: MediaType = node.kind === 'file' ? 'document' : node.kind
  return {
    kind: 'media',
    type,
    ref: node.ref,
    ...(node.name === undefined ? {} : { name: node.name }),
  }
}

/**
 * Fold a node stream into platform messages.
 *
 * Text accumulates into one body; a media element closes the text body that precedes it and becomes a message of its
 * own; buttons become one interactive message per three, sent before the text that follows the last media element, as
 * the platform shows the body on the first group and nothing on the rest.
 *
 * @param nodes - rendered nodes, in document order.
 * @param ctx - the render context, for the split count.
 * @returns one draft per platform message, in send order; never empty.
 */
export function assembleDraft(
  nodes: readonly WhatsappNode[],
  ctx: RenderContext<WhatsappModeTypes>,
): WhatsappDraft[] {
  const drafts: WhatsappDraft[] = []
  const buttons: { id: string; title: string }[] = []
  let buffer = ''
  let split = 0

  const flushText = (): void => {
    const text = buffer
    buffer = ''
    if (text === '') return
    const chunks = splitText(text, WHATSAPP_LIMITS.text)
    split += chunks.length - 1
    for (const chunk of chunks) drafts.push({ kind: 'text', body: chunk })
  }

  const flushButtons = (): void => {
    // The body rides the first group so the reader sees the text with the buttons it belongs to.
    const body = buffer === '' ? BUTTON_CARRIER : buffer
    buffer = ''
    for (
      let index = 0;
      index < buttons.length;
      index += WHATSAPP_LIMITS.buttons
    ) {
      drafts.push({
        kind: 'buttons',
        body: index === 0 ? body : BUTTON_CARRIER,
        buttons: buttons.slice(index, index + WHATSAPP_LIMITS.buttons),
      })
    }
    buttons.length = 0
  }

  for (const node of nodes) {
    switch (node.type) {
      case 'text':
        buffer += node.text
        break
      case 'media':
        flushText()
        drafts.push(mediaDraftOf(node))
        break
      case 'button':
        buttons.push({ id: node.id, title: node.title })
        break
    }
  }
  if (buttons.length > 0) flushButtons()
  flushText()
  ctx.report.split += split
  // Content the pipeline accepts always yields something; a mode may never answer with no platform message.
  if (drafts.length === 0) drafts.push({ kind: 'text', body: BUTTON_CARRIER })
  return drafts
}

/** One resolved resource key of a prepared draft. */
function resolvedKey(
  prepared: Prepared<WhatsappDraft>,
  ref: ResourceRef,
): string {
  const resolved = prepared.resolved.get(ref)
  if (resolved === undefined) {
    throw new Error('whatsapp: media was not prepared before serialize')
  }
  return resolved.key
}

/** The platform-neutral part of a request body. */
function baseOf(to: string, ctx: SerializeContext): SendMessageBase {
  // Only the first message of a logical message answers the quote; the platform rejects a reply to itself.
  return {
    messaging_product: 'whatsapp',
    recipient_type: 'individual',
    to,
    ...(ctx.index !== 0 || ctx.quote === undefined
      ? {}
      : { context: { message_id: ctx.quote } }),
  }
}

/** One media request body, per kind, because the media detail sits under the type name. */
function mediaPayload(
  type: MediaType,
  id: string,
  base: SendMessageBase,
): SendMediaMessage<MediaType> {
  switch (type) {
    case 'image':
      return { ...base, type: 'image', image: { id } }
    case 'audio':
      return { ...base, type: 'audio', audio: { id } }
    case 'video':
      return { ...base, type: 'video', video: { id } }
    case 'document':
      return { ...base, type: 'document', document: { id } }
    case 'sticker':
      return { ...base, type: 'sticker', sticker: { id } }
  }
}

/**
 * Build the exact request body of one prepared draft.
 *
 * @param prepared - the draft with its resource keys resolved.
 * @param ctx - the send context: target, part index and quoted message.
 * @param linkPreview - whether a text body asks the client for a link preview.
 * @returns the request body.
 */
/**
 * Refuse a thread-chat target; WhatsApp has no thread chats.
 * @param target - the outbound target.
 * @throws PlatformError `invalid` with `published: 'no'`.
 */
export function refuseThreadChat(target: {
  readonly chat: { readonly type: string; readonly id: string }
}): void {
  if (target.chat.type === 'thread') {
    throw new PlatformError(
      'invalid',
      `whatsapp: thread chats are not enabled (chat "${target.chat.id}")`,
      { published: 'no' },
    )
  }
}

export function serializeDraft(
  prepared: Prepared<WhatsappDraft>,
  ctx: SerializeContext,
  linkPreview: boolean,
): WhatsappPayload {
  refuseThreadChat(ctx.target)
  const draft = prepared.draft
  const base = baseOf(ctx.target.chat.id, ctx)
  switch (draft.kind) {
    case 'text':
      return {
        ...base,
        type: 'text',
        text: { body: draft.body, preview_url: linkPreview },
      }
    case 'media':
      return mediaPayload(draft.type, resolvedKey(prepared, draft.ref), base)
    case 'buttons': {
      const buttons: Button[] = draft.buttons.map((button) => ({
        type: 'reply',
        id: button.id,
        title: button.title,
      }))
      return {
        ...base,
        type: 'button',
        body: { text: draft.body },
        action: { buttons },
      }
    }
  }
}

/**
 * Hard platform limits of one draft, checked before any request.
 *
 * Text splitting and button grouping already keep the draft inside the character and count bounds; what `assemble`
 * cannot guarantee without changing the content is a button title over 20 characters, which the platform refuses.
 *
 * @param draft - the assembled draft.
 * @returns every violation the platform would refuse.
 */
export function checkDraft(draft: WhatsappDraft): LimitViolation[] {
  if (draft.kind !== 'buttons') return []
  const violations: LimitViolation[] = []
  for (const button of draft.buttons) {
    if (button.title.length <= WHATSAPP_LIMITS.buttonTitle) continue
    violations.push({
      kind: 'size',
      limit: WHATSAPP_LIMITS.buttonTitle,
      actual: button.title.length,
      message:
        `WhatsApp reply button titles accept ${WHATSAPP_LIMITS.buttonTitle} characters, ` +
        `"${button.title}" has ${button.title.length}`,
    })
  }
  return violations
}
