/**
 * The single `html` mode's node, draft and payload types, HTML escaping, media promotion, reply/thread relations and
 * payload assembly.
 *
 * A Matrix message is either one `m.text` event with `body` + `formatted_body`, or one media event per media element.
 * Every handler therefore returns an HTML fragment and its plain-text projection from the same traversal, so the two
 * sides cannot drift; `assemble` flushes a text draft around each media element.
 */

import { PlatformError } from '@deepseek-ai/cordis-plugin-im-core'
import type {
  ModeTypes,
  Prepared,
  RenderContext,
  ResourceRef,
  SerializeContext,
} from '@deepseek-ai/cordis-plugin-im-core'
import { isPhrasingContainer } from '@deepseek-ai/satori-element'
import type { Element } from '@deepseek-ai/satori-element'
import type { MatrixReferrer } from '../decode.ts'
import { addMention, createMentionSet, mentionWire } from '../mentions.ts'
import type { MentionNode, MatrixMentionWire } from '../mentions.ts'

/** Media elements Matrix publishes as their own event. */
export type MatrixMediaTag = 'img' | 'audio' | 'video' | 'file'

/** One inline run: its HTML and plain-text projections, and the mentions it contributes. */
export interface MatrixHtmlNode {
  type: 'html'
  html: string
  text: string
  mentions?: MentionNode[]
}

/** One media element, to be published after the text run it stood in. */
export interface MatrixMediaNode {
  type: 'media'
  tag: MatrixMediaTag
  ref: ResourceRef
  name?: string
  width?: number
  height?: number
  duration?: number
}

/** One node a mode handler produces. */
export type MatrixNode = MatrixHtmlNode | MatrixMediaNode

/** One text event before resource resolution. */
export interface MatrixTextDraft {
  kind: 'text'
  html: string
  text: string
  mentions: MatrixMentionWire
}

/** One media event before resource resolution. */
export interface MatrixMediaDraft {
  kind: 'media'
  tag: MatrixMediaTag
  ref: ResourceRef
  name?: string
  width?: number
  height?: number
  duration?: number
  mentions: MatrixMentionWire
}

/** One platform event before resource resolution. */
export type MatrixDraft = MatrixTextDraft | MatrixMediaDraft

/** `info` of one media event. */
export interface MatrixMediaInfo {
  w?: number
  h?: number
  mimetype?: string
  size?: number
  duration?: number
}

/** The thread relation one payload carries. */
export interface MatrixThread {
  root: string
}

/** The `m.relates_to` object of one payload. */
export interface MatrixRelation {
  rel_type?: 'm.thread'
  event_id?: string
  'm.in_reply_to'?: { event_id: string }
  is_falling_back?: boolean
}

/** One `m.text` request body. */
export interface MatrixTextPayload {
  kind: 'text'
  roomId: string
  body: string
  html?: string
  mentions: MatrixMentionWire
  relates?: MatrixRelation
  thread?: MatrixThread
}

/** One media request body (`m.image` / `m.file` / `m.audio` / `m.video`). */
export interface MatrixMediaPayload {
  kind: 'media'
  roomId: string
  msgtype: 'm.image' | 'm.file' | 'm.audio' | 'm.video'
  url: string
  body: string
  info?: MatrixMediaInfo
  mentions: MatrixMentionWire
  relates?: MatrixRelation
  thread?: MatrixThread
}

/** Exact request data of one platform event. */
export type MatrixPayload = MatrixTextPayload | MatrixMediaPayload

/** Mode types of the `html` mode. */
export interface MatrixModeTypes extends ModeTypes {
  node: MatrixNode
  draft: MatrixDraft
  payload: MatrixPayload
}

/** Escape character data of `formatted_body`. */
export function escapeHtml(text: string): string {
  return text
    .replaceAll('&', '&amp;')
    .replaceAll('<', '&lt;')
    .replaceAll('>', '&gt;')
}

/** Escape one HTML attribute value (double-quoted). */
export function escapeAttribute(text: string): string {
  return escapeHtml(text).replaceAll('"', '&quot;')
}

/** One inline node. */
export function htmlNode(
  html: string,
  text: string,
  mentions?: MentionNode[],
): MatrixHtmlNode {
  return {
    type: 'html',
    html,
    text,
    ...(mentions === undefined || mentions.length === 0 ? {} : { mentions }),
  }
}

/** The mutable mention collection one inline run accumulates. */
export type MatrixMentionSet = ReturnType<typeof createMentionSet>

/** One mention node per collected user and one for the room mention. */
export function mentionNodes(set: MatrixMentionSet): MentionNode[] {
  return [
    ...set.users.map((user) => ({ user })),
    ...(set.room ? [{ room: true }] : []),
  ]
}

/** The inline HTML and text of rendered children, plus the media that cannot ride inside the run. */
export interface InlineRun {
  html: string
  text: string
  mentions: MatrixMentionSet
  rest: MatrixNode[]
}

/**
 * Split rendered children into one inline run and the media nodes that follow it.
 * @param nodes - rendered children.
 * @returns the concatenated HTML/text, the collected mentions and the media nodes, in source order.
 */
export function inlineRun(nodes: readonly MatrixNode[]): InlineRun {
  let html = ''
  let text = ''
  const mentions = createMentionSet()
  const rest: MatrixNode[] = []
  for (const node of nodes) {
    if (node.type === 'media') {
      rest.push(node)
      continue
    }
    html += node.html
    text += node.text
    for (const mention of node.mentions ?? []) addMention(mentions, mention)
  }
  return { html, text, mentions, rest }
}

/**
 * Wrap the inline text of rendered children in one HTML tag; media of the subtree follows the wrapper.
 * @param tag - the HTML tag name.
 * @param nodes - rendered children.
 * @param textSuffix - plain-text separator this block adds after its inline text.
 * @returns the wrapper (when it has text) and the media nodes.
 */
export function inlineWrapper(
  tag: string,
  nodes: readonly MatrixNode[],
  textSuffix = '',
): MatrixNode[] {
  const { html, text, mentions, rest } = inlineRun(nodes)
  const out: MatrixNode[] = []
  if (html !== '') {
    out.push(
      htmlNode(
        `<${tag}>${html}</${tag}>`,
        text + textSuffix,
        mentionNodes(mentions),
      ),
    )
  }
  out.push(...rest)
  return out
}

/**
 * Turn one media element into its node.
 *
 * Matrix clients render inline `mxc:` images inconsistently and a media message is the standard presentation, so every
 * media element becomes its own event. Media standing in phrasing content is reported as `moved`: nothing is lost,
 * only repositioned.
 *
 * @param el - one of `img`/`audio`/`video`/`file`.
 * @param ctx - render context of the mode.
 * @returns the media node, to be published after the text run it was found in.
 */
export function mediaNode(
  el: Element<MatrixMediaTag>,
  ctx: RenderContext<MatrixModeTypes>,
): MatrixNode {
  const parent = ctx.ancestors[ctx.ancestors.length - 1]
  if (parent !== undefined && isPhrasingContainer(parent.type)) {
    ctx.report.moved.push({
      tag: el.type,
      reason: 'matrix-media-split',
      path: ctx.stableId(el),
    })
  }
  switch (el.type) {
    case 'img':
      return {
        type: 'media',
        tag: 'img',
        ref: ctx.resource('image', el.attrs.src, {
          ...(el.attrs.alt === undefined ? {} : { name: el.attrs.alt }),
          ...(el.attrs.width === undefined ? {} : { width: el.attrs.width }),
          ...(el.attrs.height === undefined ? {} : { height: el.attrs.height }),
        }),
        ...(el.attrs.alt === undefined ? {} : { name: el.attrs.alt }),
        ...(el.attrs.width === undefined ? {} : { width: el.attrs.width }),
        ...(el.attrs.height === undefined ? {} : { height: el.attrs.height }),
      }
    case 'audio':
      return {
        type: 'media',
        tag: 'audio',
        ref: ctx.resource('audio', el.attrs.src, {
          ...(el.attrs.name === undefined ? {} : { name: el.attrs.name }),
          ...(el.attrs.duration === undefined
            ? {}
            : { duration: el.attrs.duration }),
        }),
        ...(el.attrs.name === undefined ? {} : { name: el.attrs.name }),
        ...(el.attrs.duration === undefined
          ? {}
          : { duration: el.attrs.duration }),
      }
    case 'video':
      return {
        type: 'media',
        tag: 'video',
        ref: ctx.resource('video', el.attrs.src, {
          ...(el.attrs.name === undefined ? {} : { name: el.attrs.name }),
          ...(el.attrs.duration === undefined
            ? {}
            : { duration: el.attrs.duration }),
        }),
        ...(el.attrs.name === undefined ? {} : { name: el.attrs.name }),
        ...(el.attrs.duration === undefined
          ? {}
          : { duration: el.attrs.duration }),
      }
    case 'file':
      return {
        type: 'media',
        tag: 'file',
        ref: ctx.resource(
          'file',
          el.attrs.src,
          el.attrs.name === undefined ? {} : { name: el.attrs.name },
        ),
        ...(el.attrs.name === undefined ? {} : { name: el.attrs.name }),
      }
  }
}

/** The Matrix `msgtype` of one media tag. */
export function msgtypeOf(
  tag: MatrixMediaTag,
): 'm.image' | 'm.file' | 'm.audio' | 'm.video' {
  switch (tag) {
    case 'img':
      return 'm.image'
    case 'audio':
      return 'm.audio'
    case 'video':
      return 'm.video'
    case 'file':
      return 'm.file'
  }
}

/**
 * Fold a node stream into platform events: a text run around each media node.
 * @param nodes - rendered nodes, in source order.
 * @returns the drafts to publish, at least one for any content a handler produced.
 */
export function assembleDrafts(nodes: readonly MatrixNode[]): MatrixDraft[] {
  const drafts: MatrixDraft[] = []
  let html = ''
  let text = ''
  let mentions = createMentionSet()

  const flush = (): void => {
    if (html.trim() === '' && text.trim() === '') {
      html = ''
      text = ''
      mentions = createMentionSet()
      return
    }
    drafts.push({ kind: 'text', html, text, mentions: mentionWire(mentions) })
    html = ''
    text = ''
    mentions = createMentionSet()
  }

  for (const node of nodes) {
    if (node.type === 'media') {
      flush()
      drafts.push({
        kind: 'media',
        tag: node.tag,
        ref: node.ref,
        ...(node.name === undefined ? {} : { name: node.name }),
        ...(node.width === undefined ? {} : { width: node.width }),
        ...(node.height === undefined ? {} : { height: node.height }),
        ...(node.duration === undefined ? {} : { duration: node.duration }),
        mentions: {},
      })
      continue
    }
    html += node.html
    text += node.text
    for (const mention of node.mentions ?? []) addMention(mentions, mention)
  }
  flush()
  return drafts
}

/** The adapter-private reply context of a publication, when the target carries one. */
function referrerOf(
  target: SerializeContext['target'],
): MatrixReferrer | undefined {
  const referrer = target.referrer
  if (typeof referrer !== 'object' || referrer === null) return undefined
  return referrer as MatrixReferrer
}

/** The thread root a target names: an explicit id, else the referrer's root for `thread: true`. */
function threadRootOf(target: SerializeContext['target']): string | undefined {
  if (typeof target.thread === 'string') return target.thread
  if (target.thread !== true) return undefined
  return referrerOf(target)?.threadRoot
}

/**
 * Build the `m.relates_to` object of one event.
 *
 * A reply names only the quoted event id: the fallback body needs the quoted text, which this adapter does not fetch.
 * A thread carries its root, and — because the specification requires an unthreaded-client fallback — an
 * `m.in_reply_to` naming the latest known event (`is_falling_back: true`).
 */
function relationOf(ctx: SerializeContext): MatrixRelation | undefined {
  const referrer = referrerOf(ctx.target)
  const threadRoot = threadRootOf(ctx.target)
  const quote = ctx.index === 0 ? ctx.quote : undefined
  if (threadRoot === undefined) {
    return quote === undefined
      ? undefined
      : { 'm.in_reply_to': { event_id: quote } }
  }
  const reply = quote ?? referrer?.eventId
  return {
    rel_type: 'm.thread',
    event_id: threadRoot,
    ...(reply === undefined
      ? {}
      : { is_falling_back: true, 'm.in_reply_to': { event_id: reply } }),
  }
}

/** One media key resolved by `prepare`. */
function resolvedKey(
  prepared: Prepared<MatrixDraft>,
  ref: ResourceRef,
): string {
  const resolved = prepared.resolved.get(ref)
  if (resolved === undefined) {
    throw new PlatformError(
      'invalid',
      'matrix: media was not prepared before serialize',
      { published: 'no' },
    )
  }
  return resolved.key
}

/** The extra fields `upload` recorded for one prepared media key. */
function extraOf(
  prepared: Prepared<MatrixDraft>,
  ref: ResourceRef,
): { name?: string; mime?: string; size?: number } {
  const resolved = prepared.resolved.get(ref)
  if (resolved === undefined) return {}
  const extra = resolved.extra
  if (typeof extra !== 'object' || extra === null) return {}
  return extra
}

/**
 * Build the request payload of one draft.
 *
 * @param prepared - one assembled draft with its resolved media.
 * @param ctx - serialize context (target, part index, quote).
 * @returns the exact request data `sendPayload` posts.
 */
export function serializeDraft(
  prepared: Prepared<MatrixDraft>,
  ctx: SerializeContext,
): MatrixPayload {
  const draft = prepared.draft
  const relates = relationOf(ctx)
  const thread = threadRootOf(ctx.target)
  const common = {
    roomId: ctx.target.chat.id,
    mentions: draft.mentions,
    ...(relates === undefined ? {} : { relates }),
    ...(thread === undefined ? {} : { thread: { root: thread } }),
  }
  if (draft.kind === 'text') {
    const body = draft.text.trim()
    const html = draft.html.trim()
    return {
      kind: 'text',
      ...common,
      // Matrix requires a plain `body`; the media path is the only draft that may carry no text.
      body: body === '' ? ' ' : body,
      ...(html === '' ? {} : { html }),
    }
  }
  const extra = extraOf(prepared, draft.ref)
  const body = draft.name ?? extra.name ?? 'file'
  const info: MatrixMediaInfo = {
    ...(draft.width === undefined ? {} : { w: draft.width }),
    ...(draft.height === undefined ? {} : { h: draft.height }),
    ...(draft.duration === undefined ? {} : { duration: draft.duration }),
    ...(extra.mime === undefined ? {} : { mimetype: extra.mime }),
    ...(extra.size === undefined ? {} : { size: extra.size }),
  }
  return {
    kind: 'media',
    ...common,
    msgtype: msgtypeOf(draft.tag),
    url: resolvedKey(prepared, draft.ref),
    body,
    ...(Object.keys(info).length === 0 ? {} : { info }),
  }
}
