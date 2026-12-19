/**
 * The single `html` mode's node, draft and payload types, HTML escaping, media promotion and MIME payload assembly.
 *
 * A mail message is one MIME document, so `assemble` always returns exactly one draft: inline nodes accumulate into
 * the HTML and plain-text parts, while media become `multipart/related` (`cid:`) or `multipart/mixed` attachments. A
 * media element standing in phrasing content is lifted out of the text run and reported as `moved` (nothing is lost,
 * only repositioned), which is the `mail-media-split` entry of the render report.
 */

import { PlatformError } from '@deepseek-ai/cordis-plugin-im-core'
import type {
  ModeTypes,
  Prepared,
  RenderContext,
  ResourceKind,
  ResourceRef,
  ResourceMeta,
  SerializeContext,
} from '@deepseek-ai/cordis-plugin-im-core'
import { isPhrasingContainer } from '@deepseek-ai/satori-element'
import type { Element } from '@deepseek-ai/satori-element'
import type { Config } from '../config.ts'
import type { MailReferrer } from '../decode.ts'
import type { StagedMediaExtra } from '../media.ts'

/** Media elements a mail message turns into attachments. */
export type MailMediaTag = 'img' | 'audio' | 'video' | 'file'

/** One node a mode handler produces. */
export type MailNode =
  /** A run of inline HTML plus its plain-text projection. */
  | { type: 'inline'; html: string; text: string }
  /** One attachment; the HTML position is a `cid:` reference for inline media and nothing for a file. */
  | { type: 'media'; tag: MailMediaTag; ref: ResourceRef }

/** One mail message before resource resolution. */
export interface MailDraft {
  /** Inline runs and media, in source order. */
  nodes: MailNode[]
  /** From `<quote id>`: the `Message-ID` this message answers. */
  quote?: string
}

/** One attachment of a serialized payload. */
export interface MailPayloadAttachment {
  /** Staged resource key (`sendPayload` reads the bytes back by it). */
  key: string
  /** Content-ID of an inline media attachment; absent on a plain file attachment. */
  cid?: string
  filename: string
  contentType: string
}

/** Exactly what one `sendMail` call carries. */
export interface MailPayload {
  /** Recipient address (the `private:` prefix already stripped). */
  to: string
  subject: string
  /** The inline markup, wrapped in `<pre>`. */
  html: string
  /** Plain-text alternative, generated from the same node stream. */
  text: string
  /** `In-Reply-To`, with angle brackets. */
  inReplyTo?: string
  /** `References`, oldest first, with angle brackets. */
  references?: string[]
  attachments: MailPayloadAttachment[]
}

/** Mode types of the `html` mode. */
export interface MailModeTypes extends ModeTypes {
  node: MailNode
  draft: MailDraft
  payload: MailPayload
}

/** Escape character data of the HTML part. */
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
export function inlineNode(html: string, text: string): MailNode {
  return { type: 'inline', html, text }
}

/** The inline HTML and plain text of rendered children, and the nodes that cannot ride inside a text run. */
export interface InlineRun {
  html: string
  text: string
  rest: MailNode[]
}

/**
 * Split rendered children into one inline run and the media nodes that follow it.
 * @param nodes - rendered children.
 * @returns the concatenated HTML/text of the run and the media nodes, in source order.
 */
export function inlineRun(nodes: readonly MailNode[]): InlineRun {
  let html = ''
  let text = ''
  const rest: MailNode[] = []
  for (const node of nodes) {
    if (node.type === 'media') {
      rest.push(node)
      continue
    }
    html += node.html
    text += node.text
  }
  return { html, text, rest }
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
  nodes: readonly MailNode[],
  textSuffix = '',
): MailNode[] {
  const { html, text, rest } = inlineRun(nodes)
  if (html === '') return rest
  return [inlineNode(`<${tag}>${html}</${tag}>`, text + textSuffix), ...rest]
}

/** Resource kind of one media tag. */
export function resourceKindOf(tag: MailMediaTag): ResourceKind {
  switch (tag) {
    case 'img':
      return 'image'
    case 'audio':
      return 'audio'
    case 'video':
      return 'video'
    case 'file':
      return 'file'
  }
}

/**
 * Turn one media element into its node.
 *
 * An `http(s)` image, audio or video stays a reference to the remote URL: the recipient's client fetches it, so the
 * sent message carries no copy. Everything else (and every file, which has no markup to carry a URL) is fetched and
 * becomes an attachment. Media lifted out of phrasing content is reported as `moved`.
 *
 * @param el - one of `img`/`audio`/`video`/`file`.
 * @param ctx - render context of the mode.
 * @returns the inline node of a remote media reference, or the media node of an attachment.
 */
export function mediaNode(
  el: Element<MailMediaTag>,
  ctx: RenderContext<MailModeTypes>,
): MailNode {
  const tag = el.type
  const src = el.attrs.src
  if (src === '') {
    throw new PlatformError(
      'invalid',
      `mail: <${tag}> has no src, so nothing could be sent`,
      { published: 'no' },
    )
  }
  if (tag !== 'file' && /^https?:\/\//i.test(src)) {
    const escaped = escapeAttribute(src)
    const html =
      tag === 'img'
        ? `<img src="${escaped}">`
        : `<${tag} src="${escaped}" controls>`
    return inlineNode(html, '')
  }
  const parent = ctx.ancestors[ctx.ancestors.length - 1]
  if (parent !== undefined && isPhrasingContainer(parent.type)) {
    ctx.report.moved.push({
      tag,
      reason: 'mail-media-split',
      path: ctx.stableId(el),
    })
  }
  const meta: ResourceMeta = {}
  if (el.type === 'audio' || el.type === 'video' || el.type === 'file') {
    if (el.attrs.name !== undefined) meta.name = el.attrs.name
  }
  return {
    type: 'media',
    tag,
    ref: ctx.resource(resourceKindOf(tag), src, meta),
  }
}

/** The recipient address of a chat id (`private:` is the direct-chat idiom of this platform). */
function addressOfChat(chatId: string): string {
  const prefix = 'private:'
  return chatId.startsWith(prefix) ? chatId.slice(prefix.length) : chatId
}

/** The adapter-private reply context of a publication, when the target carries one. */
function referrerOf(
  target: SerializeContext['target'],
): MailReferrer | undefined {
  const referrer = target.referrer
  if (typeof referrer !== 'object' || referrer === null) return undefined
  return referrer as MailReferrer
}

/** Fold a node stream into the one draft a mail message is. */
export function assembleDraft(nodes: MailNode[], quote?: string): MailDraft[] {
  return [{ nodes, ...(quote === undefined ? {} : { quote }) }]
}

/**
 * Build the `sendMail` options of one draft.
 *
 * The recipient is the chat's address, unless the message being answered named a `Reply-To`. A reply carries
 * `In-Reply-To` (the quoted `Message-ID`) and `References` (the answered message's chain plus that id), and its
 * subject is the answered subject with one `Re: ` prefix.
 */
/**
 * Refuse a thread-chat target; mail has no thread chats.
 * @param target - the outbound target.
 * @throws PlatformError `invalid` with `published: 'no'`.
 */
export function refuseThreadChat(target: {
  readonly chat: { readonly type: string; readonly id: string }
}): void {
  if (target.chat.type === 'thread') {
    throw new PlatformError(
      'invalid',
      `mail: thread chats are not enabled (chat "${target.chat.id}")`,
      { published: 'no' },
    )
  }
}

export function serializeDraft(
  prepared: Prepared<MailDraft>,
  ctx: SerializeContext,
): MailPayload {
  refuseThreadChat(ctx.target)
  const draft = prepared.draft
  const config = ctx.bot.config as Config
  const referrer = referrerOf(ctx.target)
  const quote = draft.quote ?? ctx.quote
  let html = ''
  let text = ''
  const attachments: MailPayloadAttachment[] = []

  for (const node of draft.nodes) {
    if (node.type === 'inline') {
      html += node.html
      text += node.text
      continue
    }
    const resolved = prepared.resolved.get(node.ref)
    if (resolved === undefined)
      throw new Error('mail: an attachment was not prepared before serialize')
    const extra = resolved.extra as StagedMediaExtra | undefined
    const cid = node.tag === 'file' ? undefined : resolved.key
    if (cid !== undefined) {
      const escaped = escapeAttribute(cid)
      html +=
        node.tag === 'img'
          ? `<img src="cid:${escaped}">`
          : `<${node.tag} src="cid:${escaped}" controls>`
    }
    const suggested = node.ref.meta.name ?? extra?.name
    attachments.push({
      key: resolved.key,
      ...(cid === undefined ? {} : { cid }),
      filename:
        suggested !== undefined && suggested !== ''
          ? suggested
          : `attachment-${attachments.length + 1}`,
      contentType:
        node.ref.meta.mime ?? extra?.mime ?? 'application/octet-stream',
    })
  }

  return {
    to: referrer?.replyTo ?? addressOfChat(ctx.target.chat.id),
    subject: referrer?.subject ? `Re: ${referrer.subject}` : config.subject,
    html: `<pre>${html}</pre>`,
    text: text.trim() === '' ? '' : text,
    ...(quote === undefined ? {} : { inReplyTo: quote }),
    ...(quote === undefined || referrer === undefined
      ? {}
      : { references: [...(referrer.references ?? []), quote] }),
    attachments,
  }
}
