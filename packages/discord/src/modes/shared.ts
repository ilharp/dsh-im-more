/**
 * The shared half of the one `markdown` mode: node/draft/payload types, text escaping, the 2000-character split,
 * `assemble` (text runs, one message per media element, component rows) and `serialize`.
 *
 * Discord renders one message body as markdown with attachments and message components beside it, so this mode has no
 * second dialect: everything the platform cannot carry is degraded by the core fallback table before it gets here.
 */

import {
  type LimitViolation,
  PlatformError,
  type Prepared,
  type RenderContext,
  type ResourceRef,
  type SerializeContext,
  type Theme,
} from '@deepseek-ai/cordis-plugin-im-core'
import {
  type ActionRow,
  type Button,
  ButtonStyles,
  type Component,
  ComponentType,
  type SelectMenu,
  type SelectOption,
} from '../types/index.ts'

/** Characters `content` accepts in one message (`resources/message`, Create Message). */
export const CONTENT_LIMIT = 2_000

/** Buttons one action row carries (`components/reference`, action row). */
export const BUTTONS_PER_ROW = 5

/** Action rows one legacy message carries (`components/reference`, legacy message component behavior). */
export const MAX_ROWS = 5

/** `custom_id` bounds of a button or a select (`components/reference`). */
export const CUSTOM_ID_LIMIT = 100

/** Label bounds of a button (`components/reference`). */
const BUTTON_LABEL_LIMIT = 80

/** URL bounds of a link button (`components/reference`). */
const LINK_URL_LIMIT = 512

/** Options one string select carries (`components/reference`). */
const SELECT_OPTIONS_LIMIT = 25

/** Media kinds Discord attaches to a message. */
export type DiscordMediaKind = 'image' | 'video' | 'audio' | 'file'

/** One text run of the message body. */
export interface DiscordTextNode {
  type: 'text'
  text: string
  /** A block separator: dropped when the text before it already ends with a newline. */
  soft?: boolean
}

/** One media element, which becomes its own platform message (§4.3). */
export interface DiscordMediaNode {
  type: 'media'
  kind: DiscordMediaKind
  ref: ResourceRef
  /** Voice-message length of an `audio` element. */
  duration?: number
}

/** One action button or link button collected for an action row. */
export interface DiscordButtonNode {
  type: 'button'
  style: ButtonStyles
  label: string
  /** `custom_id` of an action button. */
  customId?: string
  /** Target of a link button. */
  url?: string
  /** Structural path of the element, for the degradation report. */
  path: string
}

/** One string select collected for its own action row. */
export interface DiscordSelectNode {
  type: 'select'
  customId: string
  /** Placeholder Discord shows before a choice. */
  placeholder?: string
  options: SelectOption[]
  /** Text used when the control has to be degraded. */
  label: string
  path: string
}

/** A `<button-group>` boundary: the next control starts a new action row. */
export interface DiscordRowBreakNode {
  type: 'row-break'
}

/** One node a mode handler produces. */
export type DiscordNode =
  | DiscordTextNode
  | DiscordMediaNode
  | DiscordButtonNode
  | DiscordSelectNode
  | DiscordRowBreakNode

/** One platform message before resource resolution. */
export interface DiscordDraft {
  /** Body of the message, already in Discord markdown. */
  content: string
  /** The single attachment of this message, when it has one. */
  media?: { kind: DiscordMediaKind; ref: ResourceRef; duration?: number }
  components: ActionRow[]
  /** A voice message: no body, one audio attachment, `IS_VOICE_MESSAGE`. */
  voice?: boolean
}

/** One attachment of a serialized payload. */
export interface DiscordFile {
  /** File name the upload resolved. */
  name: string
  mime?: string
  /** Bytes of the attachment; absent in a dry run (`bot.render`), where no upload happens. */
  data?: Uint8Array
}

/** Exact request data for one platform message. */
export interface DiscordPayload {
  content?: string
  components?: ActionRow[]
  files: DiscordFile[]
  /** Platform message id this message answers (`message_reference`). */
  replyTo?: string
  voice?: { duration?: number }
}

/** Mode types of the `markdown` mode. */
export interface DiscordModeTypes {
  node: DiscordNode
  draft: DiscordDraft
  payload: DiscordPayload
}

/**
 * Escape the markdown metacharacters of character data (`reference#message-formatting`).
 *
 * Discord has no escape for a backtick inside code, so {@link sanitizeCode} handles that case separately.
 *
 * @param value - raw text of a `text` element.
 * @returns the text as Discord renders it literally.
 */
export function sanitize(value: string): string {
  return value
    .replace(/[\\*_`~|()[\]]/g, '\\$&')
    .replace(/@everyone/g, () => '\\@everyone')
    .replace(/@here/g, () => '\\@here')
}

/**
 * Escape backticks of code content: a zero-width space between two backticks stops them from closing the span.
 * @param value - raw text of a `code` or `pre` element.
 * @returns the code text.
 */
export function sanitizeCode(value: string): string {
  return value.replace(/(?<=`)(?=`)/g, '\u200b')
}

/** Discord's button style of one satori theme. `warning` has no style of its own and takes the attention colour. */
export function buttonStyleOf(theme: Theme | undefined): ButtonStyles {
  switch (theme) {
    case 'info':
      return ButtonStyles.SECONDARY
    case 'success':
      return ButtonStyles.SUCCESS
    case 'warning':
    case 'danger':
      return ButtonStyles.DANGER
    default:
      return ButtonStyles.PRIMARY
  }
}

/**
 * Split one message body into pieces Discord accepts.
 *
 * Cuts fall on code-point boundaries and never between a backslash and the character it escapes. A cut inside a
 * fenced code block closes the fence at the end of the piece and reopens it, with the same language, at the start of
 * the next one.
 *
 * @param text - the rendered body.
 * @param limit - characters one message accepts.
 * @returns one or more pieces, in order; each is at most `limit` characters.
 */
export function splitContent(text: string, limit = CONTENT_LIMIT): string[] {
  if (limit <= 0) return [text]
  const chunks: string[] = []
  let carry = ''
  let remaining = Array.from(text)
  for (;;) {
    const budget = limit - Array.from(carry).length
    if (remaining.length <= budget) {
      chunks.push(carry + remaining.join(''))
      return chunks
    }
    let cut = Math.max(1, budget)
    // A trailing backslash escapes the first character of the next piece instead of the one it was written for.
    while (cut > 1 && remaining[cut - 1] === '\\') cut -= 1
    let head = carry + remaining.slice(0, cut).join('')
    let reopen = openFence(head)
    // Closing the fence must itself stay inside the limit.
    while (
      reopen !== undefined &&
      Array.from(head).length + '\n```'.length > limit &&
      cut > 1
    ) {
      cut -= 1
      while (cut > 1 && remaining[cut - 1] === '\\') cut -= 1
      head = carry + remaining.slice(0, cut).join('')
      reopen = openFence(head)
    }
    remaining = remaining.slice(cut)
    if (reopen === undefined) {
      chunks.push(head)
      carry = ''
    } else {
      chunks.push(`${head}\n\`\`\``)
      carry = `${reopen}\n`
    }
  }
}

/**
 * The opening fence a text ends inside, if any.
 * @param text - rendered markdown.
 * @returns ```` ```lang ```` when the text leaves a fenced code block open, else `undefined`.
 */
function openFence(text: string): string | undefined {
  let open: string | undefined
  let at = 0
  for (;;) {
    const found = text.indexOf('```', at)
    if (found < 0) return open
    if (open === undefined) {
      const line = text.indexOf('\n', found + 3)
      const language =
        line < 0 ? text.slice(found + 3) : text.slice(found + 3, line)
      open = `\`\`\`${language}`
    } else {
      open = undefined
    }
    at = found + 3
  }
}

/** Whether a node is a collected control or a row boundary. */
function isControl(
  node: DiscordNode,
): node is DiscordButtonNode | DiscordSelectNode | DiscordRowBreakNode {
  return (
    node.type === 'button' ||
    node.type === 'select' ||
    node.type === 'row-break'
  )
}

/** The text a degraded control leaves in the message body. */
function degradedText(
  node: DiscordButtonNode | DiscordSelectNode,
  linkPreview: boolean,
): string {
  if (node.type === 'select') {
    const options = node.options.map((option) => option.label).join(' / ')
    return `[${node.label}${options === '' ? '' : `: ${options}`}]`
  }
  if (node.style === ButtonStyles.LINK && node.url !== undefined) {
    return `[${node.label}](${linkPreview ? node.url : `<${node.url}>`})`
  }
  return `[${node.label}]`
}

/** The wire component of one control, or `undefined` when a platform limit forces degrading it to text. */
function componentOf(
  node: DiscordButtonNode | DiscordSelectNode,
): Button | SelectMenu | undefined {
  if (node.type === 'select') {
    if (node.options.length > SELECT_OPTIONS_LIMIT) return undefined
    return {
      type: ComponentType.SELECT_MENU,
      custom_id: node.customId,
      options: node.options,
      ...(node.placeholder === undefined
        ? {}
        : { placeholder: node.placeholder }),
    }
  }
  if (node.label.length > BUTTON_LABEL_LIMIT) return undefined
  if (node.style === ButtonStyles.LINK) {
    if (node.url === undefined || node.url.length > LINK_URL_LIMIT)
      return undefined
    return {
      type: ComponentType.BUTTON,
      style: ButtonStyles.LINK,
      label: node.label,
      url: node.url,
    }
  }
  return {
    type: ComponentType.BUTTON,
    style: node.style,
    label: node.label,
    ...(node.customId === undefined ? {} : { custom_id: node.customId }),
  }
}

/** One action row holding `components`. */
function row(components: Component[]): ActionRow {
  return { type: ComponentType.ACTION_ROW, components }
}

/**
 * Lay the collected controls into action rows.
 *
 * Every string select takes a row of its own; buttons share rows of five. A control that cannot be expressed inside
 * the legacy message limits (more than five rows, an oversized label, URL or option list) is degraded to a text line
 * and reported, never truncated.
 *
 * @param controls - controls in document order.
 * @param ctx - render context (degradation report, link-preview setting).
 * @param linkPreview - whether the mode emits previewable links.
 * @returns the rows to send, and the body lines a degraded control leaves.
 */
function layoutControls(
  controls: readonly (
    | DiscordButtonNode
    | DiscordSelectNode
    | DiscordRowBreakNode
  )[],
  ctx: RenderContext<DiscordModeTypes>,
  linkPreview: boolean,
): { rows: ActionRow[]; overflow: string[] } {
  const rows: ActionRow[] = []
  const overflow: string[] = []
  let current: Component[] = []
  const flushRow = (): void => {
    if (current.length === 0) return
    rows.push(row(current))
    current = []
  }
  const degrade = (node: DiscordButtonNode | DiscordSelectNode): void => {
    ctx.report.degraded.push({ tag: node.type, via: 'text', path: node.path })
    overflow.push(degradedText(node, linkPreview))
  }
  for (const node of controls) {
    if (node.type === 'row-break') {
      flushRow()
      continue
    }
    const component = componentOf(node)
    if (component === undefined) {
      degrade(node)
      continue
    }
    if (node.type === 'select') {
      // A string select occupies an action row on its own.
      flushRow()
      if (rows.length >= MAX_ROWS) {
        degrade(node)
        continue
      }
      rows.push(row([component]))
      continue
    }
    if (current.length === BUTTONS_PER_ROW) flushRow()
    if (current.length === 0 && rows.length >= MAX_ROWS) {
      degrade(node)
      continue
    }
    current.push(component)
  }
  flushRow()
  return { rows, overflow }
}

/** One text node appended to the draft run, honouring a block separator that is already there. */
function appendText(buffer: string, node: DiscordTextNode): string {
  if (node.text === '') return buffer
  if (node.soft === true && (buffer === '' || buffer.endsWith('\n')))
    return buffer
  return buffer + node.text
}

/**
 * Fold a node stream into platform messages.
 *
 * Text runs accumulate; each media element becomes its own message whose body is the text run before it (an `audio`
 * element is a voice message, which accepts no body, so the run goes out first). Controls are attached to the last
 * message, or to a message of their own when the content has no body.
 *
 * @param nodes - rendered nodes.
 * @param _envelope - quote/title envelope; both are handled by `serialize` and the core fallback.
 * @param ctx - render context (degradation report, link-preview setting).
 * @returns at least one draft.
 */
export function assembleDrafts(
  nodes: readonly DiscordNode[],
  _envelope: unknown,
  ctx: RenderContext<DiscordModeTypes>,
  linkPreview: boolean,
): DiscordDraft[] {
  const drafts: DiscordDraft[] = []
  const controls: (
    | DiscordButtonNode
    | DiscordSelectNode
    | DiscordRowBreakNode
  )[] = []
  let buffer = ''

  const flushText = (): void => {
    const content = buffer.trim()
    buffer = ''
    if (content === '') return
    for (const chunk of splitContent(content))
      drafts.push({ content: chunk, components: [] })
  }
  const flushMedia = (node: DiscordMediaNode): void => {
    if (node.kind === 'audio') {
      // A voice message accepts no body (`resources/message`, message types): the text run goes out before it.
      flushText()
      drafts.push({
        content: '',
        media: {
          kind: 'audio',
          ref: node.ref,
          ...(node.duration === undefined ? {} : { duration: node.duration }),
        },
        components: [],
        voice: true,
      })
      return
    }
    const content = buffer.trim()
    buffer = ''
    const pieces = content === '' ? [''] : splitContent(content)
    for (const piece of pieces.slice(0, -1))
      drafts.push({ content: piece, components: [] })
    drafts.push({
      content: pieces[pieces.length - 1]!,
      media: {
        kind: node.kind,
        ref: node.ref,
        ...(node.duration === undefined ? {} : { duration: node.duration }),
      },
      components: [],
    })
  }

  for (const node of nodes) {
    switch (node.type) {
      case 'text':
        buffer = appendText(buffer, node)
        break
      case 'media':
        flushMedia(node)
        break
      default:
        if (isControl(node)) controls.push(node)
        break
    }
  }
  flushText()

  const { rows, overflow } = layoutControls(controls, ctx, linkPreview)
  if (rows.length > 0) {
    const last = drafts[drafts.length - 1]
    // A voice message carries no components, so the controls get a message of their own.
    if (last !== undefined && last.voice !== true) last.components = rows
    else drafts.push({ content: '', components: rows })
  }
  // A control beyond the legacy limits becomes body text: appending it to a draft that is already at the character
  // limit would publish a message the platform refuses, so the degraded lines get messages of their own, after the
  // one that carries the remaining controls.
  if (overflow.length > 0) {
    for (const chunk of splitContent(overflow.join('\n')))
      drafts.push({ content: chunk, components: [] })
  }
  // Nothing rendered: `check` rejects the empty draft before any request.
  if (drafts.length === 0) drafts.push({ content: '', components: [] })
  return drafts
}

/** The attachment one prepared draft carries, with the bytes the upload resolved. */
function fileOf(
  prepared: Prepared<DiscordDraft>,
  media: NonNullable<DiscordDraft['media']>,
): DiscordFile {
  const resolved = prepared.resolved.get(media.ref)
  if (resolved === undefined) {
    throw new PlatformError(
      'invalid',
      `discord: ${media.kind} "${media.ref.src}" was not prepared before serialize`,
      { published: 'no' },
    )
  }
  const extra = resolved.extra
  const bytes =
    extra && typeof extra === 'object' && 'data' in extra
      ? extra.data
      : undefined
  const mime =
    extra && typeof extra === 'object' && 'mime' in extra
      ? extra.mime
      : undefined
  return {
    name: resolved.key,
    ...(typeof mime === 'string' && mime !== '' ? { mime } : {}),
    ...(bytes instanceof Uint8Array ? { data: bytes } : {}),
  }
}

/**
 * Serialize one prepared draft into the exact request data.
 * @param prepared - the draft with its resources resolved.
 * @param ctx - serialize context (target, part index, quote).
 * @returns the payload `sendPayload`/`editPayload` send.
 */
/**
 * Refuse a thread-chat target; a Discord thread is a channel of its own, not a child chat.
 * @param target - the outbound target.
 * @throws PlatformError `invalid` with `published: 'no'`.
 */
export function refuseThreadChat(target: {
  readonly chat: { readonly type: string; readonly id: string }
}): void {
  if (target.chat.type === 'thread') {
    throw new PlatformError(
      'invalid',
      `discord: thread chats are not enabled (chat "${target.chat.id}")`,
      { published: 'no' },
    )
  }
}

export function serializeDraft(
  prepared: Prepared<DiscordDraft>,
  ctx: SerializeContext,
): DiscordPayload {
  refuseThreadChat(ctx.target)
  const { draft } = prepared
  const content = draft.content.trim() === '' ? undefined : draft.content
  const files = draft.media === undefined ? [] : [fileOf(prepared, draft.media)]
  const voice =
    draft.voice === true && draft.media !== undefined
      ? {
          ...(draft.media.duration === undefined
            ? {}
            : { duration: draft.media.duration }),
        }
      : undefined
  return {
    ...(content === undefined ? {} : { content }),
    ...(draft.components.length === 0 ? {} : { components: draft.components }),
    files,
    // Only the first platform message answers the quoted one; `ctx.quote` reaches every part.
    ...(ctx.index !== 0 || ctx.quote === undefined
      ? {}
      : { replyTo: ctx.quote }),
    ...(voice === undefined ? {} : { voice }),
  }
}

/**
 * Reject the drafts Discord provably refuses and that cannot be degraded.
 *
 * Everything else the platform bounds is enforced by {@link assembleDrafts}: the body is split at 2000 characters and
 * a control beyond the component limits becomes text, so a draft reaching the platform is already within them.
 *
 * @param draft - the assembled draft.
 * @returns the violations to refuse, empty when the draft can be sent.
 */
export function checkDraft(draft: DiscordDraft): LimitViolation[] {
  const violations: LimitViolation[] = []
  for (const row of draft.components) {
    for (const component of row.components) {
      const customId = customIdOf(component)
      if (customId === undefined) continue
      const length = Array.from(customId).length
      if (length >= 1 && length <= CUSTOM_ID_LIMIT) continue
      violations.push({
        kind: 'size',
        key: 'limit.payload.bytes',
        limit: CUSTOM_ID_LIMIT,
        actual: length,
        message: `discord: a message component id accepts 1–${CUSTOM_ID_LIMIT} characters, got ${length}`,
      })
    }
  }
  if (
    draft.content.trim() === '' &&
    draft.media === undefined &&
    draft.components.length === 0
  ) {
    violations.push({
      kind: 'size',
      key: 'limit.elements',
      limit: 1,
      actual: 0,
      message: 'discord: a message needs content, an attachment or components',
    })
  }
  return violations
}

/** The `custom_id` of a component that carries one; text inputs only exist in modals, which this adapter never sends. */
function customIdOf(component: Component): string | undefined {
  if (component.type === ComponentType.BUTTON) return component.custom_id
  if (component.type === ComponentType.SELECT_MENU) return component.custom_id
  return undefined
}
