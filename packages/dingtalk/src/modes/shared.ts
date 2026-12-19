/**
 * Nodes, drafts, payloads and text rules of the single `markdown` mode.
 *
 * DingTalk renders one body per outgoing message from `msgKey` + `msgParam`, and a message carries at most one media
 * item, so media leaves the text run and becomes a message of its own (as the upstream encoder did by splitting an image
 * out of the markdown).
 */

import { PlatformError } from '@deepseek-ai/cordis-plugin-im-core'
import type {
  LimitViolation,
  ModeTypes,
  Prepared,
  RenderContext,
  ResourceKind,
  ResourceRef,
  SerializeContext,
} from '@deepseek-ai/cordis-plugin-im-core'
import { isPhrasingContainer } from '@deepseek-ai/satori-element'
import type { Element } from '@deepseek-ai/satori-element'

/** Zero-width non-joiner: a body the platform accepts where the content is empty. */
export const ZERO_WIDTH = '\u2060'

/** Media kinds DingTalk's `sample*` templates distinguish; one per core resource kind. */
export type DingtalkMediaKind = ResourceKind

/** One media attachment lifted out of the text run. */
export interface DingtalkMedia {
  kind: DingtalkMediaKind
  ref: ResourceRef
  /** `name` attribute of the element, for the file-name field. */
  name?: string
  /** `duration` attribute of the element, in milliseconds, passed through as the platform's string. */
  duration?: number
}

/** One node a mode handler produces. */
export type DingtalkNode =
  | { type: 'text'; content: string }
  /** A line break that closes the current line; no effect when the run already ends one. */
  | { type: 'break' }
  | { type: 'media'; media: DingtalkMedia }

/** One platform message before resource resolution. */
export type DingtalkDraft =
  { kind: 'text'; text: string } | { kind: 'media'; media: DingtalkMedia }

/**
 * Exact request data of one platform message.
 *
 * `msgParam` is the platform's template body; the generated send layer stringifies it and puts it into `msgParam` of the
 * request. It is not flattened here: the transport needs the object to measure the byte limit.
 */
export type DingtalkPayload =
  | {
      kind: 'text'
      msgKey: 'sampleMarkdown'
      msgParam: { title: string; text: string }
    }
  | { kind: 'image'; msgKey: 'sampleImageMsg'; msgParam: { photoURL: string } }
  | {
      kind: 'audio'
      msgKey: 'sampleAudio'
      msgParam: { mediaId: string; duration: string }
    }
  | {
      kind: 'video'
      msgKey: 'sampleVideo'
      msgParam: {
        duration: string
        videoMediaId: string
        videoType: string
        picMediaId?: string
      }
    }
  | {
      kind: 'file'
      msgKey: 'sampleFile'
      msgParam: { mediaId: string; fileName: string; fileType: string }
    }

/** Mode types of the `markdown` mode. */
export interface DingtalkModeTypes extends ModeTypes {
  node: DingtalkNode
  draft: DingtalkDraft
  payload: DingtalkPayload
}

/** The two bounds the platform documents, and nothing else. */
export const DINGTALK_LIMITS = {
  /**
   * `msgParam` is capped at 15000 bytes. The adapter measures the UTF-8 bytes of the JSON body it sends; a platform
   * that counted characters instead would only make an accepted body shorter.
   */
  payloadBytes: 15_000,
  /** A single-chat message can be recalled within 24 hours; the group endpoint documents no other window. */
  deleteWindowMs: 24 * 60 * 60 * 1_000,
} as const

/** Title length; the notification and the conversation list show it. */
const TITLE_LENGTH = 40

/**
 * Escape text so DingTalk markdown renders it literally.
 *
 * Four rules, identical to the upstream encoder's: a markup character gets a zero-width space, markdown punctuation
 * gets a backslash, a list marker after a space is broken up, and four leading spaces (a code block) are replaced.
 *
 * @param text - the text of a `text` element.
 * @returns the text to append to the markdown body.
 */
export function escape(text: string): string {
  return text
    .replace(/(?<!\u200B)[*_~`]/g, '\u200B$&')
    .replace(/([\\`*_{}[\]\-(#!>])/g, '\\$&')
    .replace(/([\-*]|\d\.) /g, '\u200B$&')
    .replace(/^(\s{4})/gm, '\u200B&nbsp;&nbsp;&nbsp;&nbsp;')
}

/**
 * Undo {@link escape}.
 *
 * DingTalk never echoes what the adapter sent, so this exists for the inbound side and to keep a round trip of the
 * upstream rules testable.
 *
 * @param text - escaped text.
 * @returns the text as it was written.
 */
export function unescape(text: string): string {
  return text.replace(/\u200B([*_~`])/g, '$1')
}

/** The visible text of one line of markdown, with the notation this adapter emits removed. */
function plainLine(line: string): string {
  return line
    .replace(/\u200B/g, '')
    .replace(/\\(.)/g, '$1')
    .replace(/\[([^\]]*)\]\([^)]*\)/g, '$1')
    .replace(/`/g, '')
    .replace(/\*\*|__/g, '')
    .replace(/[*_~]/g, '')
    .replace(/^#+\s*/, '')
    .replace(/^\d+\.\s+/, '')
    .replace(/^[-*]\s+/, '')
    .replace(/^>\s?/, '')
}

/**
 * The `title` the `sampleMarkdown` template requires.
 *
 * The error table names `miss.param.markdownTotitle`, so the field is sent even though the upstream adapter left it
 * out: the first non-empty line, its markdown notation removed, cut to 40 characters.
 *
 * @param text - the body of the draft, before the paragraph newlines are doubled.
 * @returns the title, or a zero-width body when the message has no visible text.
 */
export function titleOf(text: string): string {
  const line = text.split('\n').find((item) => item.trim() !== '')
  if (line === undefined) return ZERO_WIDTH
  const plain = plainLine(line).trim()
  if (plain === '') return ZERO_WIDTH
  // Code points, not UTF-16 units: a title must not end in half a surrogate pair.
  return [...plain].slice(0, TITLE_LENGTH).join('')
}

/** DingTalk markdown separates paragraphs with a blank line; this is the only place newlines are doubled. */
function paragraphBreaks(text: string): string {
  return text.replace(/\n/g, '\n\n')
}

/**
 * Media element → the node of its own platform message.
 *
 * A DingTalk message carries one media item, so media never stays inside a text run. Media that stood in phrasing
 * content (`<p>`, a heading, a link, an inline wrapper) is reported as `moved`: the caller sees the text plus an extra
 * media message instead of one block.
 *
 * @param el - one of `img`/`audio`/`video`/`file`.
 * @param ctx - render context of the mode.
 * @returns the media node, published after the text run it was found in.
 */
export function mediaNode(
  el: Element<'img'> | Element<'audio'> | Element<'video'> | Element<'file'>,
  ctx: RenderContext<DingtalkModeTypes>,
): DingtalkNode {
  const parent = ctx.ancestors[ctx.ancestors.length - 1]
  if (parent !== undefined && isPhrasingContainer(parent.type)) {
    ctx.report.moved.push({
      tag: el.type,
      reason: 'dingtalk-media-split',
      path: ctx.stableId(el),
    })
  }
  switch (el.type) {
    case 'img':
      return {
        type: 'media',
        media: { kind: 'image', ref: ctx.resource('image', el.attrs.src, {}) },
      }
    case 'audio':
      return {
        type: 'media',
        media: audioMedia(el, ctx),
      }
    case 'video':
      return {
        type: 'media',
        media: {
          kind: 'video',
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
        },
      }
    case 'file':
      return {
        type: 'media',
        media: {
          kind: 'file',
          ref: ctx.resource(
            'file',
            el.attrs.src,
            el.attrs.name === undefined ? {} : { name: el.attrs.name },
          ),
          ...(el.attrs.name === undefined ? {} : { name: el.attrs.name }),
        },
      }
  }
}

/** Audio has the same fields as video without a poster, split out so the switch above stays readable. */
function audioMedia(
  el: Element<'audio'>,
  ctx: RenderContext<DingtalkModeTypes>,
): DingtalkMedia {
  return {
    kind: 'audio',
    ref: ctx.resource('audio', el.attrs.src, {
      ...(el.attrs.name === undefined ? {} : { name: el.attrs.name }),
      ...(el.attrs.duration === undefined
        ? {}
        : { duration: el.attrs.duration }),
    }),
    ...(el.attrs.name === undefined ? {} : { name: el.attrs.name }),
    ...(el.attrs.duration === undefined ? {} : { duration: el.attrs.duration }),
  }
}

/** One text run being accumulated, in send order. */
class Run {
  private buffer = ''

  /** The text so far, and the media that has to go out before the next text draft. */
  readonly drafts: DingtalkDraft[] = []

  /** Append text. */
  push(content: string): void {
    this.buffer += content
  }

  /** Close the current line unless it is already closed. */
  breakLine(): void {
    if (this.buffer === '' || this.buffer.endsWith('\n')) return
    this.buffer += '\n'
  }

  /** Emit the accumulated text as a draft of its own, then the media. */
  flush(next?: DingtalkMedia): void {
    const text = this.buffer.trim()
    this.buffer = ''
    if (text !== '') this.drafts.push({ kind: 'text', text })
    if (next !== undefined) this.drafts.push({ kind: 'media', media: next })
  }
}

/**
 * Fold a node stream into platform messages: a text draft per run, and one draft per media item.
 *
 * DingTalk sends one media item per message, so a run of text followed by an image is two platform messages; the run is
 * split rather than merged into the image, because no template carries both.
 *
 * @param nodes - rendered nodes, in source order.
 * @returns at least one draft; empty content yields an empty text draft.
 */
export function assembleDraft(nodes: readonly DingtalkNode[]): DingtalkDraft[] {
  const run = new Run()
  for (const node of nodes) {
    switch (node.type) {
      case 'text':
        run.push(node.content)
        break
      case 'break':
        run.breakLine()
        break
      case 'media':
        run.flush(node.media)
        break
    }
  }
  run.flush()
  if (run.drafts.length === 0) run.drafts.push({ kind: 'text', text: '' })
  return run.drafts
}

/** One media item of a prepared draft, and the platform key `prepare` resolved for it. */
interface ResolvedMedia {
  key: string
  name: string | undefined
  mime: string | undefined
}

/** The upload's own report of a media item (`extra`), when the adapter recorded one. */
function extraOf(value: unknown): { name?: string; mime?: string } | undefined {
  if (typeof value !== 'object' || value === null) return undefined
  const name =
    'name' in value && typeof value.name === 'string' ? value.name : undefined
  const mime =
    'mime' in value && typeof value.mime === 'string' ? value.mime : undefined
  if (name === undefined && mime === undefined) return undefined
  return {
    ...(name === undefined ? {} : { name }),
    ...(mime === undefined ? {} : { mime }),
  }
}

/** Resolve one media item of a prepared draft. */
function resolvedMedia(
  prepared: Prepared<DingtalkDraft>,
  media: DingtalkMedia,
): ResolvedMedia {
  const resolved = prepared.resolved.get(media.ref)
  if (resolved === undefined) {
    throw new Error('dingtalk: media was not prepared before serialize')
  }
  const extra = extraOf(resolved.extra)
  return {
    key: resolved.key,
    name: media.name ?? extra?.name,
    mime: media.ref.meta.mime ?? extra?.mime,
  }
}

/** File extension of a name, without the dot. */
function extensionOf(name: string | undefined): string | undefined {
  if (name === undefined) return undefined
  const dot = name.lastIndexOf('.')
  if (dot <= 0 || dot === name.length - 1) return undefined
  return name.slice(dot + 1).toLowerCase()
}

/** Media type of a MIME type: the subtype, without any `+suffix`. */
function subtypeOf(mime: string | undefined): string | undefined {
  if (mime === undefined) return undefined
  const subtype = mime.split(';')[0]!.split('/')[1]
  if (subtype === undefined) return undefined
  return subtype.replace(/\+.*$/, '')
}

/**
 * The `fileType` field of `sampleFile`.
 * @param name - file name of the attachment.
 * @param mime - MIME type the upload detected.
 * @returns the extension of the name, else the MIME subtype, else `file`.
 */
export function fileTypeOf(
  name: string | undefined,
  mime: string | undefined,
): string {
  return extensionOf(name) ?? subtypeOf(mime) ?? 'file'
}

/**
 * Build the request payload of one draft.
 *
 * The paragraph newlines are doubled here and nowhere else: `assemble` keeps single newlines, so a text that already
 * contains them cannot be doubled twice.
 *
 * @param prepared - the draft with every resource resolved.
 * @param _ctx - serialize context (the adapter needs nothing from it; quotes are not rendered, see the design).
 * @returns the exact `msgKey` + `msgParam` pair of the message.
 */
/**
 * Refuse a thread-chat target; DingTalk has no thread chats.
 * @param target - the outbound target.
 * @throws PlatformError `invalid` with `published: 'no'`.
 */
export function refuseThreadChat(target: {
  readonly chat: { readonly type: string; readonly id: string }
}): void {
  if (target.chat.type === 'thread') {
    throw new PlatformError(
      'invalid',
      `dingtalk: thread chats are not enabled (chat "${target.chat.id}")`,
      { published: 'no' },
    )
  }
}

export function serializeDraft(
  prepared: Prepared<DingtalkDraft>,
  ctx: SerializeContext,
): DingtalkPayload {
  refuseThreadChat(ctx.target)
  const draft = prepared.draft
  if (draft.kind === 'text') {
    const text = paragraphBreaks(draft.text)
    return {
      kind: 'text',
      msgKey: 'sampleMarkdown',
      msgParam: {
        title: titleOf(draft.text),
        text: text === '' ? ZERO_WIDTH : text,
      },
    }
  }
  const media = resolvedMedia(prepared, draft.media)
  switch (draft.media.kind) {
    case 'image':
      return {
        kind: 'image',
        msgKey: 'sampleImageMsg',
        msgParam: { photoURL: media.key },
      }
    case 'audio':
      return {
        kind: 'audio',
        msgKey: 'sampleAudio',
        msgParam: {
          mediaId: media.key,
          duration: String(draft.media.duration ?? 0),
        },
      }
    case 'video':
      return {
        kind: 'video',
        msgKey: 'sampleVideo',
        msgParam: {
          duration: String(draft.media.duration ?? 0),
          videoMediaId: media.key,
          videoType: 'mp4',
        },
      }
    case 'file':
      return {
        kind: 'file',
        msgKey: 'sampleFile',
        msgParam: {
          mediaId: media.key,
          fileName: media.name ?? 'file',
          fileType: fileTypeOf(media.name, media.mime),
        },
      }
  }
}

/**
 * Hard platform limits of one draft, checked before any request.
 *
 * Only `msgParam` can fail: a text body over 15000 bytes is refused by the platform, and truncating it would silently
 * drop model output. A media item's `msgParam` is a handful of ids and never reaches the bound.
 *
 * @param draft - the assembled draft.
 * @returns every violation the platform would refuse.
 */
export function checkDraft(draft: DingtalkDraft): LimitViolation[] {
  if (draft.kind !== 'text') return []
  const bytes = Buffer.byteLength(
    JSON.stringify({
      title: titleOf(draft.text),
      text: paragraphBreaks(draft.text) || ZERO_WIDTH,
    }),
    'utf8',
  )
  if (bytes <= DINGTALK_LIMITS.payloadBytes) return []
  return [
    {
      kind: 'size',
      key: 'limit.payload.bytes',
      limit: DINGTALK_LIMITS.payloadBytes,
      actual: bytes,
      message: `DingTalk accepts ${DINGTALK_LIMITS.payloadBytes} bytes of msgParam, got ${bytes}`,
    },
  ]
}
