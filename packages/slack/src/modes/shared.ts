/**
 * Draft model of the single `mrkdwn` mode: the node stream, the paragraph and media splitting, the 4,000-character
 * split that never loses a character, and the exact request payload of one platform message.
 *
 * A run keeps its markup as data (`marks`) instead of embedding it in the text. That is what makes splitting exact: a
 * cut closes the open markers and reopens them in the next chunk, because the markers are not part of the text being
 * counted.
 */

import type {
  ModeTypes,
  Prepared,
  RenderContext,
  ResourceRef,
  SerializeContext,
} from '@deepseek-ai/cordis-plugin-im-core'
import { isPhrasingContainer } from '@deepseek-ai/satori-element'
import type { Element } from '@deepseek-ai/satori-element'

/** Slack's documented `text` bound: longer text is split into messages of about that size. */
export const SLACK_LIMITS = { text: 4_000 } as const

/** One markup wrapper of a run. */
export type SlackMark =
  | { kind: 'bold' }
  | { kind: 'italic' }
  | { kind: 'strike' }
  | { kind: 'code' }
  | { kind: 'link'; href: string }
  | { kind: 'fence'; lang: string | undefined }

/** A piece of body text under a fixed stack of marks, outermost first. */
export interface SlackRun {
  /** Already escaped text. */
  text: string
  marks: readonly SlackMark[]
}

/** One node a mode handler produces. */
export type SlackNode =
  | { type: 'text'; run: SlackRun }
  /** A paragraph boundary: at most one newline, and none at the start of a message. */
  | { type: 'break' }
  /** An attachment, published as a message of its own. */
  | { type: 'media'; ref: ResourceRef; name: string }

/** One platform message before resource resolution. */
export type SlackDraft =
  | { type: 'text'; text: string }
  | { type: 'file'; ref: ResourceRef; name: string }

/** Exact request data of one platform message. */
export type SlackPayload =
  | {
      kind: 'message'
      channel: string
      text: string
      threadTs?: string
      replyBroadcast?: boolean
    }
  | {
      kind: 'file'
      channel: string
      fileId: string
      name: string
      threadTs?: string
    }

/** Mode types of the single `mrkdwn` mode. */
export interface SlackModeTypes extends ModeTypes {
  node: SlackNode
  draft: SlackDraft
  payload: SlackPayload
}

/** A paragraph break node. */
export const BREAK: SlackNode = { type: 'break' }

/**
 * Drop the paragraph break a container put in front of its content, so a list marker is not followed by a newline.
 * @param nodes - rendered children.
 * @returns the children without leading break nodes.
 */
export function withoutLeadingBreaks(nodes: readonly SlackNode[]): SlackNode[] {
  let start = 0
  while (start < nodes.length && nodes[start]!.type === 'break') start += 1
  return nodes.slice(start)
}

/**
 * One text node under the given marks.
 * @param text - the already escaped text.
 * @param marks - the marks wrapping it, outermost first.
 * @returns the node.
 */
export function textNode(
  text: string,
  marks: readonly SlackMark[] = [],
): SlackNode {
  return { type: 'text', run: { text, marks } }
}

/** Identity of one mark, for comparing two stacks. */
function markKey(mark: SlackMark): string {
  switch (mark.kind) {
    case 'link':
      return `link:${mark.href}`
    case 'fence':
      return `fence:${mark.lang ?? ''}`
    default:
      return mark.kind
  }
}

/**
 * Wrap every text run of a subtree with one mark.
 *
 * A run already carrying the same mark right above it is left alone, so `<b><b>x</b></b>` does not emit `**x**`.
 *
 * @param nodes - rendered children.
 * @param mark - the mark to add.
 * @returns the children with the mark added to their text runs.
 */
export function withMark(
  nodes: readonly SlackNode[],
  mark: SlackMark,
): SlackNode[] {
  const key = markKey(mark)
  return nodes.map((node) => {
    if (node.type !== 'text') return node
    const { marks } = node.run
    const last = marks[marks.length - 1]
    if (last !== undefined && markKey(last) === key) return node
    return {
      type: 'text',
      run: { text: node.run.text, marks: [...marks, mark] },
    }
  })
}

/** The opening marker of one mark. */
function markOpen(mark: SlackMark): string {
  switch (mark.kind) {
    case 'bold':
      return '*'
    case 'italic':
      return '_'
    case 'strike':
      return '~'
    case 'code':
      return '`'
    case 'link':
      return `<${mark.href}|`
    case 'fence':
      return `\`\`\`${mark.lang ?? ''}\n`
  }
}

/** The closing marker of one mark. */
function markClose(mark: SlackMark): string {
  switch (mark.kind) {
    case 'link':
      return '>'
    case 'fence':
      return '\n```'
    default:
      return markOpen(mark)
  }
}

/** How many marks two stacks share from the outside in. */
function sharedMarks(
  left: readonly SlackMark[],
  right: readonly SlackMark[],
): number {
  const limit = Math.min(left.length, right.length)
  for (let index = 0; index < limit; index++) {
    if (markKey(left[index]!) !== markKey(right[index]!)) return index
  }
  return limit
}

/**
 * Render a run list as one message body, closing and reopening marks only where the stack changes.
 * @param runs - the runs of one message.
 * @returns the message body.
 */
export function renderRuns(runs: readonly SlackRun[]): string {
  let body = ''
  let open: readonly SlackMark[] = []
  for (const run of runs) {
    const shared = sharedMarks(open, run.marks)
    for (let index = open.length - 1; index >= shared; index--) {
      body += markClose(open[index]!)
    }
    for (let index = shared; index < run.marks.length; index++) {
      body += markOpen(run.marks[index]!)
    }
    body += run.text
    open = run.marks
  }
  for (let index = open.length - 1; index >= 0; index--) {
    body += markClose(open[index]!)
  }
  return body
}

/** Visible characters of a run list: one per Unicode code point. */
export function visibleLength(runs: readonly SlackRun[]): number {
  let length = 0
  for (const run of runs) for (const _ of run.text) length += 1
  return length
}

/** One code point of a message body, with the marks it sits under. */
interface Atom {
  char: string
  marks: readonly SlackMark[]
}

/** Canonical identity of a whole mark stack, for joining runs that render identically. */
function stackKey(marks: readonly SlackMark[]): string {
  return marks.map(markKey).join('\u0000')
}

/** Fold an atom list back into runs, joining neighbours that share their whole stack. */
function runsOf(atoms: readonly Atom[]): SlackRun[] {
  const runs: SlackRun[] = []
  let key = ''
  for (const atom of atoms) {
    const atomKey = stackKey(atom.marks)
    const last = runs[runs.length - 1]
    if (last !== undefined && atomKey === key) {
      last.text += atom.char
      continue
    }
    runs.push({ text: atom.char, marks: atom.marks })
    key = atomKey
  }
  return runs
}

/**
 * Split a run list into chunks of at most `limit` visible characters.
 *
 * The cut prefers the last line break of the window, then the last space, then a hard cut; every chunk closes the
 * marks it opened, so each message parses on its own. No visible character is ever dropped.
 *
 * @param runs - the whole message body.
 * @param limit - visible characters per chunk.
 * @returns the chunks, in order.
 */
export function splitRuns(
  runs: readonly SlackRun[],
  limit: number,
): SlackRun[][] {
  if (visibleLength(runs) <= limit) return [[...runs]]
  const atoms: Atom[] = []
  for (const run of runs) {
    for (const char of run.text) atoms.push({ char, marks: run.marks })
  }
  const chunks: SlackRun[][] = []
  let start = 0
  while (start < atoms.length) {
    if (atoms.length - start <= limit) {
      chunks.push(runsOf(atoms.slice(start)))
      break
    }
    const window = start + limit
    let cut = window
    for (let index = window - 1; index >= start; index--) {
      if (atoms[index]!.char === '\n') {
        cut = index + 1
        break
      }
    }
    if (cut === window) {
      for (let index = window - 1; index >= start; index--) {
        if (atoms[index]!.char === ' ') {
          cut = index + 1
          break
        }
      }
    }
    chunks.push(runsOf(atoms.slice(start, cut)))
    start = cut
  }
  return chunks
}

/**
 * Fold the rendered node stream into platform messages.
 *
 * Inline nodes share one body; a media element flushes the body and becomes a message of its own, as the upstream
 * encoder does. A paragraph break adds one newline and never starts a message with one, and the ends of every message
 * are trimmed.
 *
 * @param nodes - rendered nodes in document order.
 * @returns one draft per platform message; a single empty text draft when the content renders nothing.
 */
export function assembleDraft(nodes: readonly SlackNode[]): SlackDraft[] {
  const drafts: SlackDraft[] = []
  let runs: SlackRun[] = []

  /** The runs without the whitespace around the message, which no mark wraps. */
  const trimmed = (input: readonly SlackRun[]): SlackRun[] => {
    const copy = input.map((run) => ({ text: run.text, marks: run.marks }))
    while (copy.length > 0) {
      const first = copy[0]!
      const text = first.text.replace(/^\s+/, '')
      if (text !== '') {
        first.text = text
        break
      }
      copy.shift()
    }
    while (copy.length > 0) {
      const last = copy[copy.length - 1]!
      const text = last.text.replace(/\s+$/, '')
      if (text !== '') {
        last.text = text
        break
      }
      copy.pop()
    }
    return copy
  }

  const flushText = (): void => {
    if (runs.length === 0) return
    for (const chunk of splitRuns(runs, SLACK_LIMITS.text)) {
      const trimmedRuns = trimmed(chunk)
      if (trimmedRuns.length === 0) continue
      drafts.push({ type: 'text', text: renderRuns(trimmedRuns) })
    }
    runs = []
  }

  const append = (run: SlackRun): void => {
    const last = runs[runs.length - 1]
    if (last !== undefined && stackKey(last.marks) === stackKey(run.marks)) {
      last.text += run.text
      return
    }
    runs.push({ text: run.text, marks: run.marks })
  }

  const lineBreak = (): void => {
    const last = runs[runs.length - 1]
    if (last === undefined) return
    if (last.text.endsWith('\n')) return
    // The break sits outside every mark: a marked run never swallows the newline of the next paragraph, which matters
    // most for a code fence, whose closing marker would otherwise move past the break.
    append({ text: '\n', marks: [] })
  }

  for (const node of nodes) {
    switch (node.type) {
      case 'text':
        append(node.run)
        break
      case 'break':
        lineBreak()
        break
      case 'media':
        flushText()
        drafts.push({ type: 'file', ref: node.ref, name: node.name })
        break
    }
  }
  flushText()
  if (drafts.length === 0) drafts.push({ type: 'text', text: '' })
  return drafts
}

/** The file name of an outbound attachment: the declared name, else the last path segment of the source. */
export function fileName(name: string | undefined, src: string): string {
  if (name !== undefined && name !== '') return name
  try {
    const path = new URL(src).pathname
    const segment = path.slice(path.lastIndexOf('/') + 1)
    if (segment !== '') return decodeURIComponent(segment)
  } catch (error) {
    // Not a URL: the source itself is the best name available.
    error
    if (src !== '' && !src.includes('/')) return src
  }
  return 'file'
}

/**
 * The attachment node of one media element.
 * @param el - one of `img`, `audio`, `video`, `file`.
 * @param ctx - render context of the mode.
 * @returns the node to publish after the body it was found in.
 */
export function mediaNode(
  el: Element<'img' | 'audio' | 'video' | 'file'>,
  ctx: RenderContext<SlackModeTypes>,
): SlackNode {
  const parent = ctx.ancestors[ctx.ancestors.length - 1]
  if (parent !== undefined && isPhrasingContainer(parent.type)) {
    ctx.report.moved.push({
      tag: el.type,
      reason: 'slack-media-split',
      path: ctx.stableId(el),
    })
  }
  switch (el.type) {
    case 'img':
      return {
        type: 'media',
        ref: ctx.resource('image', el.attrs.src, {}),
        name: fileName(undefined, el.attrs.src),
      }
    case 'audio':
      return {
        type: 'media',
        ref: ctx.resource(
          'audio',
          el.attrs.src,
          el.attrs.name === undefined ? {} : { name: el.attrs.name },
        ),
        name: fileName(el.attrs.name, el.attrs.src),
      }
    case 'video':
      return {
        type: 'media',
        ref: ctx.resource(
          'video',
          el.attrs.src,
          el.attrs.name === undefined ? {} : { name: el.attrs.name },
        ),
        name: fileName(el.attrs.name, el.attrs.src),
      }
    case 'file':
      return {
        type: 'media',
        ref: ctx.resource(
          'file',
          el.attrs.src,
          el.attrs.name === undefined ? {} : { name: el.attrs.name },
        ),
        name: fileName(el.attrs.name, el.attrs.src),
      }
  }
}

/** The resource key `prepare` resolved for one attachment. */
function resolvedKey(prepared: Prepared<SlackDraft>, ref: ResourceRef): string {
  const resolved = prepared.resolved.get(ref)
  if (resolved === undefined) {
    throw new Error('slack: the attachment was not prepared before serialize')
  }
  return resolved.key
}

/** `thread_ts` of an inbound referrer, when the target asks to follow it. */
function referrerThreadTs(referrer: unknown): string | undefined {
  if (typeof referrer !== 'object' || referrer === null) return undefined
  const threadTs = (referrer as { threadTs?: unknown }).threadTs
  return typeof threadTs === 'string' && threadTs !== '' ? threadTs : undefined
}

/**
 * The thread one part answers: an explicit thread, the referrer's thread, or — for the first part only — the quote.
 *
 * Slack's "reply to a message" is a thread reply, so a `<quote>` becomes `thread_ts`. Only the first part carries it,
 * because the later parts of a split message would otherwise start threads of their own.
 *
 * @param ctx - serialize context.
 * @returns the thread timestamp, when this part goes into a thread.
 */
export function threadTsOf(ctx: SerializeContext): string | undefined {
  if (typeof ctx.target.thread === 'string') return ctx.target.thread
  if (ctx.target.thread === true) return referrerThreadTs(ctx.target.referrer)
  return ctx.index === 0 ? ctx.quote : undefined
}

/**
 * Build the exact request data of one draft.
 *
 * @param prepared - the draft with its resources resolved.
 * @param ctx - serialize context (channel, thread, part index).
 * @param replyBroadcast - `replyBroadcast` of the profile row.
 * @returns the request data of one platform message or file message.
 */
export function serializeDraft(
  prepared: Prepared<SlackDraft>,
  ctx: SerializeContext,
  replyBroadcast: boolean,
): SlackPayload {
  const { draft } = prepared
  const channel = ctx.target.chat.id
  const threadTs = threadTsOf(ctx)
  if (draft.type === 'file') {
    return {
      kind: 'file',
      channel,
      fileId: resolvedKey(prepared, draft.ref),
      name: draft.name,
      ...(threadTs === undefined ? {} : { threadTs }),
    }
  }
  return {
    kind: 'message',
    channel,
    // Slack accepts a zero-width joiner and shows no empty bubble; `assemble` only produces this when nothing rendered.
    text: draft.text === '' ? '\u2060' : draft.text,
    ...(threadTs === undefined ? {} : { threadTs }),
    ...(threadTs !== undefined && replyBroadcast
      ? { replyBroadcast: true }
      : {}),
  }
}
