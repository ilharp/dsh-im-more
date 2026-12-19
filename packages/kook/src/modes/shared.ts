/**
 * Draft model of the single `kmarkdown` mode: the node stream, the text/card buffers, the documented card budgets, and
 * the exact request body of one platform message.
 *
 * One logical message is either kmarkdown (`type: 9`) or card JSON (`type: 10`), exactly as the upstream encoder
 * flushes: text alone stays a `type: 9` message, and the first element that needs a card module (media, a button, a
 * divider) turns the whole message into a card.
 */

import { PlatformError } from '@deepseek-ai/cordis-plugin-im-core'
import type {
  ModeTypes,
  Prepared,
  RenderContext,
  ResourceRef,
  SerializeContext,
  Target,
  Theme,
} from '@deepseek-ai/cordis-plugin-im-core'
import { isPhrasingContainer } from '@deepseek-ai/satori-element'
import type { Element } from '@deepseek-ai/satori-element'
import type { Card } from '../types.ts'
import { inlineKMarkdown, splitKMarkdown } from '../kmarkdown.ts'

/** KOOK's documented bounds; nothing else is a limit. */
export const KOOK_LIMITS = {
  /** Characters of one message's `content`; the platform caps it at 8000. */
  textChars: 8_000,
  /** kmarkdown text of one section/context module. */
  sectionChars: 5_000,
  /** Modules of one card. */
  cardModules: 50,
  /** Buttons of one `action-group`. */
  buttonsPerRow: 4,
  /** Images of one `image-group`. */
  imagesPerGroup: 9,
  /** `page_size` of `/guild/user-list`. */
  membersPageSize: 50,
} as const

/** Button colours the platform defines; `default` becomes `primary` as the upstream encoder chooses. */
export type KookTheme = 'primary' | 'info' | 'success' | 'warning' | 'danger'

/** One button collected from `<button>` (or a `<button-group>` child). */
export interface KookButtonNode {
  /** `link` opens a URL, `return-val` reports the click with `value`. */
  click: 'link' | 'return-val'
  /** `value` of the wire button: the href for a link, the button id for a callback. */
  value: string
  /** KMarkdown label. */
  text: string
  theme: KookTheme
}

/** One node a mode handler produces. */
export type KookNode =
  | { type: 'text'; text: string }
  /** A paragraph boundary: at most one newline, and none at the start of a message. */
  | { type: 'break' }
  | { type: 'divider' }
  | { type: 'image'; ref: ResourceRef }
  | {
      type: 'media'
      kind: 'file' | 'audio' | 'video'
      ref: ResourceRef
      title: string
    }
  | { type: 'buttons'; buttons: KookButtonNode[] }

/** One image of a card module, before `prepare` resolves its source. */
export interface KookImageDraft {
  ref: ResourceRef
}

/** One module of a card draft. */
export type KookModuleDraft =
  | { type: 'section'; content: string }
  | { type: 'container'; image: KookImageDraft }
  | { type: 'image-group'; images: KookImageDraft[] }
  | { type: 'buttons'; buttons: KookButtonNode[] }
  | { type: 'divider' }
  | {
      type: 'media'
      kind: 'file' | 'audio' | 'video'
      ref: ResourceRef
      title: string
    }

/** One platform message before resource resolution. */
export type KookDraft =
  | { kind: 'text'; content: string }
  | { kind: 'card'; modules: KookModuleDraft[] }

/** Exact request data of one platform message. */
export type KookPayload =
  | { kind: 'text'; type: 9; content: string; quote?: string }
  | { kind: 'card'; type: 10; content: string; quote?: string }

/** Mode types of the `kmarkdown` mode. */
export interface KookModeTypes extends ModeTypes {
  node: KookNode
  draft: KookDraft
  payload: KookPayload
}

/** A paragraph break node. */
export const BREAK: KookNode = { type: 'break' }

/**
 * One text node holding already encoded kmarkdown.
 * @param text - kmarkdown text.
 * @returns the node.
 */
export function textNode(text: string): KookNode {
  return { type: 'text', text }
}

/**
 * Group items into runs of at most `size`.
 * @param items - the items, in order.
 * @param size - maximum run length.
 * @returns the runs, in order.
 */
export function chunk<T>(items: readonly T[], size: number): T[][] {
  const runs: T[][] = []
  for (let start = 0; start < items.length; start += size) {
    runs.push(items.slice(start, start + size))
  }
  return runs
}

/**
 * The card `image-group` runs of an image list (1–9 images each; DSH has no album element yet, so only a future
 * caller uses this).
 * @param images - the images, in order.
 * @returns the groups, in order.
 */
export function groupImages(
  images: readonly KookImageDraft[],
): KookImageDraft[][] {
  return chunk(images, KOOK_LIMITS.imagesPerGroup)
}

/**
 * The platform colour of a button theme.
 * @param theme - the element's theme, when it declared one.
 * @returns the KOOK button colour.
 */
export function themeOf(theme: Theme | undefined): KookTheme {
  switch (theme) {
    case 'info':
    case 'success':
    case 'warning':
    case 'danger':
      return theme
    default:
      return 'primary'
  }
}

/** The name of an outbound attachment: the declared name, else the last path segment of the source. */
export function fileName(name: string | undefined, src: string): string {
  if (name !== undefined && name !== '') return name
  try {
    const segment = new URL(src).pathname.split('/').pop()
    if (segment !== undefined && segment !== '')
      return decodeURIComponent(segment)
  } catch (error) {
    // Not a URL: the source itself is the best name available.
    error
    if (src !== '' && !src.includes('/')) return src
  }
  return 'file'
}

/** The kmarkdown text of a node list (a button label, a link label). */
export function textOf(nodes: readonly KookNode[]): string {
  return inlineKMarkdown(
    nodes.filter(
      (node): node is { type: 'text'; text: string } => node.type === 'text',
    ),
  )
}

/**
 * Wrap every text run of a node list with one kmarkdown construct.
 *
 * Each contiguous text run is wrapped on its own, so a media node between two runs never leaves a marker open across
 * the card module boundary. Nested marks compose (`<b><i>x</i></b>` → `***x***`), as the upstream encoder emits.
 *
 * @param nodes - rendered children.
 * @param open - opening marker.
 * @param close - closing marker, `open` when symmetric.
 * @returns the children with their text runs wrapped.
 */
export function withMark(
  nodes: readonly KookNode[],
  open: string,
  close = open,
): KookNode[] {
  const out: KookNode[] = []
  let run: string[] = []
  const flush = (): void => {
    if (run.length === 0) return
    out.push(textNode(open + run.join('') + close))
    run = []
  }
  for (const node of nodes) {
    if (node.type === 'text') {
      run.push(node.text)
      continue
    }
    flush()
    out.push(node)
  }
  flush()
  return out
}

/**
 * Prefix every line of a node list with the quote marker.
 * @param nodes - rendered children.
 * @returns the children with `> ` at the start of every line.
 */
export function quoteLines(nodes: readonly KookNode[]): KookNode[] {
  const out: KookNode[] = []
  let atLineStart = true
  for (const node of nodes) {
    if (node.type === 'break') {
      // A paragraph boundary starts a line; the next text node of a nested quote gets its own marker.
      atLineStart = true
      out.push(node)
      continue
    }
    if (node.type !== 'text') {
      out.push(node)
      continue
    }
    let text = ''
    for (const char of node.text) {
      if (atLineStart && char !== '\n') text += '> '
      text += char
      atLineStart = char === '\n'
    }
    out.push(textNode(text))
  }
  return out
}

/**
 * The media node of one attachment element, reporting a phrasing-position attachment as `moved`.
 * @param el - one of `img`/`audio`/`video`/`file`.
 * @param ctx - render context of the mode.
 * @returns the node.
 */
export function mediaNode(
  el: Element<'img' | 'audio' | 'video' | 'file'>,
  ctx: RenderContext<KookModeTypes>,
): KookNode {
  const parent = ctx.ancestors[ctx.ancestors.length - 1]
  if (parent !== undefined && isPhrasingContainer(parent.type)) {
    ctx.report.moved.push({
      tag: el.type,
      reason: 'kook-media-split',
      path: ctx.stableId(el),
    })
  }
  switch (el.type) {
    case 'img':
      return { type: 'image', ref: ctx.resource('image', el.attrs.src, {}) }
    case 'audio':
      return {
        type: 'media',
        kind: 'audio',
        ref: ctx.resource(
          'audio',
          el.attrs.src,
          el.attrs.name === undefined ? {} : { name: el.attrs.name },
        ),
        title: fileName(el.attrs.name, el.attrs.src),
      }
    case 'video':
      return {
        type: 'media',
        kind: 'video',
        ref: ctx.resource(
          'video',
          el.attrs.src,
          el.attrs.name === undefined ? {} : { name: el.attrs.name },
        ),
        title: fileName(el.attrs.name, el.attrs.src),
      }
    case 'file':
      return {
        type: 'media',
        kind: 'file',
        ref: ctx.resource(
          'file',
          el.attrs.src,
          el.attrs.name === undefined ? {} : { name: el.attrs.name },
        ),
        title: fileName(el.attrs.name, el.attrs.src),
      }
  }
}

/**
 * Fold the rendered node stream into platform messages.
 *
 * Text accumulates in one buffer; the first media, button or divider element turns the message into a card and every
 * text run becomes a `section`. A card holds at most 50 modules, a section at most 5,000 visible characters, and a
 * kmarkdown message at most 8,000: the buffer is cut at those bounds and each extra platform message is reported as a
 * split. The result is never empty.
 *
 * @param nodes - rendered nodes in document order.
 * @param ctx - render context, for the split and moved report.
 * @returns one draft per platform message.
 */
export function assembleDraft(
  nodes: readonly KookNode[],
  ctx: RenderContext<KookModeTypes>,
): KookDraft[] {
  const drafts: KookDraft[] = []
  let text = ''
  let modules: KookModuleDraft[] = []
  let card = false

  const flushCard = (): void => {
    if (modules.length === 0) return
    drafts.push({ kind: 'card', modules })
    modules = []
  }

  const pushModule = (module: KookModuleDraft): void => {
    card = true
    modules.push(module)
    // A card accepts at most 50 modules; the next one starts another message, so a card never exceeds its budget.
    if (modules.length >= KOOK_LIMITS.cardModules) flushCard()
  }

  const flushText = (): void => {
    const content = text.trim()
    text = ''
    if (content === '') return
    for (const section of splitKMarkdown(content, KOOK_LIMITS.sectionChars)) {
      pushModule({ type: 'section', content: section })
    }
  }

  const lineBreak = (): void => {
    if (text === '') return
    if (text.endsWith('\n')) return
    text += '\n'
  }

  for (const node of nodes) {
    switch (node.type) {
      case 'text':
        text += node.text
        break
      case 'break':
        lineBreak()
        break
      case 'divider':
        flushText()
        pushModule({ type: 'divider' })
        break
      case 'image':
        flushText()
        pushModule({ type: 'container', image: { ref: node.ref } })
        break
      case 'media':
        flushText()
        pushModule({
          type: 'media',
          kind: node.kind,
          ref: node.ref,
          title: node.title,
        })
        break
      case 'buttons':
        flushText()
        pushModule({ type: 'buttons', buttons: node.buttons })
        break
    }
  }

  if (card) {
    flushText()
    flushCard()
  } else {
    const content = text.trim()
    if (content !== '') {
      for (const part of splitKMarkdown(content, KOOK_LIMITS.textChars)) {
        drafts.push({ kind: 'text', content: part })
      }
    }
  }
  if (drafts.length === 0) drafts.push({ kind: 'text', content: '\u2060' })
  ctx.report.split += drafts.length - 1
  return drafts
}

/** The resource key `prepare` resolved for one media source. */
function resolvedKey(prepared: Prepared<KookDraft>, ref: ResourceRef): string {
  const resolved = prepared.resolved.get(ref)
  if (resolved === undefined) {
    throw new Error('kook: the media was not prepared before serialize')
  }
  return resolved.key
}

/** One image as a card element. */
function imageOf(
  prepared: Prepared<KookDraft>,
  image: KookImageDraft,
): Card.Image {
  return { type: 'image', src: resolvedKey(prepared, image.ref) }
}

/** One button as a card element. */
function buttonOf(button: KookButtonNode): Card.Button {
  return {
    type: 'button',
    theme: button.theme,
    value: button.value,
    click: button.click,
    text: { type: 'kmarkdown', content: button.text },
  }
}

/** One draft module as the wire module(s) it produces. */
function modulesOf(
  prepared: Prepared<KookDraft>,
  module: KookModuleDraft,
): Card.Module[] {
  switch (module.type) {
    case 'section':
      return [
        {
          type: 'section',
          text: { type: 'kmarkdown', content: module.content },
        },
      ]
    case 'container':
      return [
        { type: 'container', elements: [imageOf(prepared, module.image)] },
      ]
    case 'image-group':
      return groupImages(module.images).map((images) => ({
        type: 'image-group',
        elements: images.map((image) => imageOf(prepared, image)),
      }))
    case 'buttons':
      return chunk(module.buttons, KOOK_LIMITS.buttonsPerRow).map(
        (buttons) => ({
          type: 'action-group',
          elements: buttons.map(buttonOf),
        }),
      )
    case 'divider':
      return [{ type: 'divider' }]
    case 'media':
      return [
        {
          type: module.kind,
          src: resolvedKey(prepared, module.ref),
          title: module.title,
        },
      ]
  }
}

/**
 * Refuse a thread-chat target; KOOK has no thread chats.
 * @param target - the outbound target.
 * @throws PlatformError `invalid` with `published: 'no'`.
 */
export function refuseThreadChat(target: Pick<Target, 'chat'>): void {
  if (target.chat.type === 'thread') {
    throw new PlatformError(
      'invalid',
      `kook: thread chats are not enabled (chat "${target.chat.id}")`,
      { published: 'no' },
    )
  }
}

/**
 * Build the exact request body of one draft.
 *
 * Only the first platform message answers the quoted one; `SerializeContext.quote` reaches every part, so the adapter
 * picks the one that carries it.
 *
 * @param prepared - the draft with every resource resolved.
 * @param ctx - serialize context (part index and quote).
 * @returns the request body.
 */
export function serializeDraft(
  prepared: Prepared<KookDraft>,
  ctx: SerializeContext,
): KookPayload {
  refuseThreadChat(ctx.target)
  const quote = ctx.index === 0 ? ctx.quote : undefined
  const common = quote === undefined ? {} : { quote }
  if (prepared.draft.kind === 'text') {
    return { kind: 'text', type: 9, content: prepared.draft.content, ...common }
  }
  const card: Card = {
    type: 'card',
    modules: prepared.draft.modules.flatMap((module) =>
      modulesOf(prepared, module),
    ),
  }
  return { kind: 'card', type: 10, content: JSON.stringify([card]), ...common }
}
