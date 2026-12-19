/**
 * The one `text` mode: a Milky message is a JSON array of segments, so there is no markup dialect to choose between.
 *
 * The mode collects the segments of one logical message. Text, mentions and media ride one `send_*_message` request;
 * a `<file>` cannot be a segment (Milky's `OutgoingSegment` has no file type) and becomes its own draft, uploaded to
 * the QQ file area by `sendPayload`.
 */

import {
  defineMode,
  ElementRegistry,
  type LimitViolation,
  type Mode,
  type ModeTypes,
  PlatformError,
  type Prepared,
  type RenderContext,
  type ResourceRef,
  type SerializeContext,
} from '@deepseek-ai/cordis-plugin-im-core'
import {
  decodeChatId,
  decodeFilePartId,
  decodeMessageId,
  idNamesChat,
} from '../ids.ts'
import { refuseThreadChat } from '../send.ts'
import type { OutgoingSegment } from '../types/schema.ts'

/** Media kinds a Milky message segment can carry. */
export type MilkyMediaKind = 'image' | 'record' | 'video'

/** One node a mode handler produces. */
export type MilkyNode =
  | { type: 'text'; text: string }
  | { type: 'mention'; userId: string }
  | { type: 'mention_all' }
  | { type: 'media'; kind: MilkyMediaKind; ref: ResourceRef }
  | { type: 'file'; ref: ResourceRef }

/** One segment message before resource resolution. */
export interface MilkyMessageDraft {
  kind: 'message'
  segments: MilkyNode[]
  /** Platform message id of the message this one answers (`<quote id>`). */
  replyTo?: string
}

/** One file upload to the QQ file area, before resource resolution. */
export interface MilkyFileDraft {
  kind: 'file'
  ref: ResourceRef
  name: string
}

/** One platform message before resource resolution. */
export type MilkyDraft = MilkyMessageDraft | MilkyFileDraft

/** Exact request data of one platform message. */
export type MilkyPayload =
  | { kind: 'message'; chatId: string; segments: OutgoingSegment[] }
  | { kind: 'file'; chatId: string; uri: string; name: string }

/** Mode types of the `text` mode. */
export interface MilkyModeTypes extends ModeTypes {
  node: MilkyNode
  draft: MilkyDraft
  payload: MilkyPayload
}

/** Register `text`, `p` and `br` (the mandatory base tags) plus every element Milky can render natively. */
function buildRegistry(): ElementRegistry<MilkyModeTypes, any> {
  return (
    new ElementRegistry<MilkyModeTypes>()
      .register('text', (el) => ({ type: 'text', text: el.attrs.content }))
      .register('p', (el, ctx) => [
        ...ctx.render(el.children),
        { type: 'text', text: '\n' },
      ])
      .register('br', () => ({ type: 'text', text: '\n' }))
      // `at[type=user]` must stay native: the `im` system prompt asks the model to notify people with `<at user_id>`,
      // and a fallback would silently turn every mention into plain text. A non-numeric id names another platform's
      // user and can only be shown, not notified.
      .register(
        'at',
        (el) => {
          // The vocabulary makes `type` required, but content in the wild (and the shared corpus) omits it for a user.
          const type = el.attrs.type ?? 'user'
          const { id, name } = el.attrs
          if (type === 'all') return { type: 'mention_all' as const }
          if (type === 'user' && id !== undefined && /^\d+$/.test(id))
            return { type: 'mention' as const, userId: id }
          return { type: 'text' as const, text: `@${name ?? id ?? type}` }
        },
        // `here` and `role` are not declared: Milky has no segment for them and core's fallback renders text.
        { variants: ['user', 'all'] },
      )
      .register(
        'img',
        (el, ctx) => ({
          type: 'media' as const,
          kind: 'image' as const,
          ref: ctx.resource('image', el.attrs.src, {
            ...(el.attrs.width === undefined ? {} : { width: el.attrs.width }),
            ...(el.attrs.height === undefined
              ? {}
              : { height: el.attrs.height }),
          }),
        }),
        { variants: ['inline'] },
      )
      .register('audio', (el, ctx) => ({
        type: 'media' as const,
        kind: 'record' as const,
        ref: ctx.resource('audio', el.attrs.src, {
          ...(el.attrs.duration === undefined
            ? {}
            : { duration: el.attrs.duration }),
          ...(el.attrs.name === undefined ? {} : { name: el.attrs.name }),
        }),
      }))
      .register('video', (el, ctx) => ({
        type: 'media' as const,
        kind: 'video' as const,
        ref: ctx.resource('video', el.attrs.src, {
          ...(el.attrs.duration === undefined
            ? {}
            : { duration: el.attrs.duration }),
          ...(el.attrs.name === undefined ? {} : { name: el.attrs.name }),
        }),
      }))
      // A file cannot be a segment; the handler still produces its own draft, so `assemble` sees the node.
      .register('file', (el, ctx) => ({
        type: 'file' as const,
        ref: ctx.resource('file', el.attrs.src, {
          ...(el.attrs.name === undefined ? {} : { name: el.attrs.name }),
        }),
      }))
      // A Milky text segment has no hyperlink: keep the label and append the target the way the upstream adapter did.
      .fallback('a', (el) => [...el.children, `（${el.attrs.href}）`])
  )
}

/** Strip leading and trailing newlines of the message text (a `p` always ends with one) and drop empty text nodes. */
function trimMessage(draft: MilkyMessageDraft): void {
  const first = draft.segments[0]
  if (first?.type === 'text') first.text = first.text.replace(/^\n+/, '')
  const last = draft.segments[draft.segments.length - 1]
  if (last?.type === 'text') last.text = last.text.replace(/\n+$/, '')
  for (let index = draft.segments.length - 1; index >= 0; index--) {
    const node = draft.segments[index]!
    if (node.type === 'text' && node.text === '')
      draft.segments.splice(index, 1)
  }
}

/**
 * Build the `text` mode.
 * @returns the mode (registered under `text`).
 */
export function createMilkyTextMode(): Mode<MilkyModeTypes> {
  return defineMode<MilkyModeTypes>()({
    id: 'text',
    elements: buildRegistry(),
    limits: {
      // One logical message uses at most one segment message; each `<file>` goes to the file area instead.
      'limit.message.parts': 1,
    },
    assemble: (nodes, envelope, ctx) => {
      const drafts: MilkyDraft[] = []
      // A holder keeps the lazy draft visible across the closure without control-flow narrowing the variable.
      const state: { message?: MilkyMessageDraft } = {}
      const messageDraft = (): MilkyMessageDraft => {
        if (state.message === undefined) {
          const draft: MilkyMessageDraft = { kind: 'message', segments: [] }
          state.message = draft
          drafts.push(draft)
        }
        return state.message
      }
      for (const node of nodes) {
        if (node.type === 'file') {
          drafts.push({
            kind: 'file',
            ref: node.ref,
            name: node.ref.meta.name ?? 'file',
          })
          continue
        }
        const draft = messageDraft()
        if (node.type === 'text') {
          const last = draft.segments[draft.segments.length - 1]
          if (last?.type === 'text') last.text += node.text
          else draft.segments.push({ ...node })
        } else {
          draft.segments.push(node)
        }
      }
      const message = state.message
      if (message !== undefined) {
        trimMessage(message)
      }
      attachQuote(state.message, envelope.quote, ctx)
      // No segments at all: return the empty draft so `check` rejects it before any request.
      if (drafts.length === 0) drafts.push({ kind: 'message', segments: [] })
      return drafts
    },
    serialize: (prepared, ctx) => serializeDraft(prepared, ctx),
    check: (draft): LimitViolation[] => {
      if (draft.kind === 'file') return []
      if (draft.segments.length > 0) return []
      return [
        {
          kind: 'size',
          key: 'limit.elements',
          limit: 1,
          actual: 0,
          message: 'milky: empty message',
        },
      ]
    },
  })
}

/**
 * Decide what happens to an envelope `<quote id>`.
 *
 * A quote that parses as a Milky message id or a file part id is kept for {@link serializeDraft}, which owns the
 * chat-membership check and its precise refusal (a quote of another conversation, or a file part that has no
 * sequence, must not be sent here). A quote that is neither cannot have been published by this adapter, so the reply
 * is dropped and reported — the content still sends, and a `strict` send rejects the report.
 *
 * @param message - the segment draft that would carry the reply, if the content produced one.
 * @param quote - the quoted platform message id.
 * @param ctx - render context (target chat and report).
 */
function attachQuote(
  message: MilkyMessageDraft | undefined,
  quote: string | undefined,
  ctx: RenderContext<MilkyModeTypes>,
): void {
  if (quote === undefined) return
  if (message === undefined) {
    // A reply can only ride a segment message, and this content produced none.
    ctx.report.dropped.push({ what: 'quote', reason: 'milky-file-only' })
    return
  }
  if (
    decodeMessageId(quote) === undefined &&
    decodeFilePartId(quote) === undefined
  ) {
    ctx.report.dropped.push({
      what: 'quote',
      reason: 'milky-quote-unparseable',
    })
    return
  }
  message.replyTo = quote
}

/** Resolved URI of one resource; a draft reaching serialize unprepared is an adapter bug. */
function resolvedKey(prepared: Prepared<MilkyDraft>, ref: ResourceRef): string {
  const resolved = prepared.resolved.get(ref)
  if (resolved === undefined) {
    throw new PlatformError(
      'invalid',
      `milky: ${ref.kind} "${ref.src}" was not prepared before serialize`,
      {
        published: 'no',
      },
    )
  }
  return resolved.key
}

/** Sequence of the quoted message, which must belong to the chat the payload goes to. */
function replySeqOf(replyTo: string, chatId: string): number {
  if (decodeFilePartId(replyTo) !== undefined) {
    throw new PlatformError(
      'invalid',
      `milky: "${replyTo}" is a file part id, not a message, and cannot be quoted`,
      { published: 'no' },
    )
  }
  const decoded = decodeMessageId(replyTo)
  const chat = decodeChatId(chatId)
  if (
    decoded === undefined ||
    !idNamesChat(decoded.scene, decoded.peerId, chat)
  ) {
    throw new PlatformError(
      'invalid',
      `milky: quoted message "${replyTo}" is not a message of chat "${chatId}" and cannot be answered here`,
      { published: 'no' },
    )
  }
  return decoded.messageSeq
}

/** One node → its outgoing segment; media take their prepared URI. */
function segmentOf(
  prepared: Prepared<MilkyDraft>,
  node: MilkyNode,
): OutgoingSegment {
  switch (node.type) {
    case 'text':
      return { type: 'text', data: { text: node.text } }
    case 'mention':
      return { type: 'mention', data: { user_id: Number(node.userId) } }
    case 'mention_all':
      return { type: 'mention_all', data: {} }
    case 'media': {
      const uri = resolvedKey(prepared, node.ref)
      switch (node.kind) {
        case 'image':
          return { type: 'image', data: { uri, sub_type: 'normal' } }
        case 'record':
          return { type: 'record', data: { uri } }
        case 'video':
          return { type: 'video', data: { uri } }
      }
    }
    case 'file':
      // A file node never reaches `segmentOf`: `assemble` gives it a draft of its own.
      throw new PlatformError(
        'invalid',
        'milky: a file cannot ride a message segment',
        { published: 'no' },
      )
  }
}

/** Name an uploaded file: the element's `name`, else the fetched name recorded by `upload`, else `file`. */
function fileNameOf(prepared: Prepared<MilkyDraft>, ref: ResourceRef): string {
  const name = ref.meta.name
  if (name !== undefined && name !== '') return name
  const extra = prepared.resolved.get(ref)?.extra
  if (extra && typeof extra === 'object' && 'name' in extra) {
    const fetched = (extra as { name?: unknown }).name
    if (typeof fetched === 'string' && fetched !== '') return fetched
  }
  return 'file'
}

/** Serialize one prepared draft into the exact request body. */
function serializeDraft(
  prepared: Prepared<MilkyDraft>,
  ctx: SerializeContext,
): MilkyPayload {
  refuseThreadChat(ctx.target)
  const { draft } = prepared
  const chatId = ctx.target.chat.id
  if (draft.kind === 'file') {
    return {
      kind: 'file',
      chatId,
      uri: resolvedKey(prepared, draft.ref),
      name: fileNameOf(prepared, draft.ref),
    }
  }
  const segments: OutgoingSegment[] = []
  if (draft.replyTo !== undefined) {
    segments.push({
      type: 'reply',
      data: { message_seq: replySeqOf(draft.replyTo, chatId) },
    })
  }
  for (const node of draft.segments) segments.push(segmentOf(prepared, node))
  return { kind: 'message', chatId, segments }
}
