/**
 * The one `markdown` mode: Discord's message body is markdown, so the registry registers the subset Discord renders
 * natively and lets the core fallback table lower everything else (headings, tables, grids, form controls).
 *
 * Media is never inline: every `img`/`video`/`audio`/`file` element becomes a node of its own, which `assemble` turns
 * into a platform message with that attachment. Buttons and selects become action rows.
 */

import {
  defineMode,
  ElementRegistry,
  type Mode,
  type RenderContext,
} from '@deepseek-ai/cordis-plugin-im-core'
import { toText, type Element } from '@deepseek-ai/satori-element'
import { ButtonStyles, type SelectOption } from '../types/index.ts'
import {
  assembleDrafts,
  BUTTONS_PER_ROW,
  buttonStyleOf,
  checkDraft,
  CONTENT_LIMIT,
  MAX_ROWS,
  sanitize,
  sanitizeCode,
  serializeDraft,
  type DiscordDraft,
  type DiscordModeTypes,
  type DiscordNode,
  type DiscordSelectNode,
} from './shared.ts'

/** Options of the mode: the two settings the renderer reads. */
export interface MarkdownModeOptions {
  /** Emit `[label](url)`; `false` emits `[label](<url>)` to suppress the link preview. */
  linkPreview: boolean
  /** Minimum interval between two edits of a streamed message (ms). */
  streamIntervalMs: number
}

/** A block separator that is dropped when the text before it already ends with a newline. */
function separator(): DiscordNode {
  return { type: 'text', text: '\n', soft: true }
}

/** Concatenate the text of already-rendered nodes. */
function textOf(nodes: readonly DiscordNode[]): string {
  let text = ''
  for (const node of nodes) {
    if (node.type === 'text') text += node.text
  }
  return text
}

/** Render children and prefix every one of their lines (`blockquote`). */
function prefixLines(
  nodes: readonly DiscordNode[],
  prefix: string,
): DiscordNode[] {
  const out: DiscordNode[] = []
  for (const node of nodes) {
    if (node.type !== 'text') {
      out.push(node)
      continue
    }
    let text = ''
    let lineStart = true
    for (const char of node.text) {
      if (lineStart && char !== '\n') {
        text += prefix
        lineStart = false
      }
      text += char
      if (char === '\n') lineStart = true
    }
    out.push({ ...node, text })
  }
  return out
}

/**
 * Put a list marker in front of the first line of already-rendered children.
 *
 * The children of an `<li>` are blocks, so the first node is a block separator that must not be prefixed (that would
 * leave the marker on a line of its own); the marker goes in front of the first visible character instead.
 *
 * @param nodes - rendered children of the item.
 * @param marker - `- ` or `0. `.
 * @returns the nodes with the marker placed.
 */
function prefixFirst(
  nodes: readonly DiscordNode[],
  marker: string,
): DiscordNode[] {
  const out: DiscordNode[] = []
  let placed = false
  for (const node of nodes) {
    if (placed) {
      out.push(node)
      continue
    }
    if (node.type !== 'text') {
      out.push({ type: 'text', text: marker }, node)
      placed = true
      continue
    }
    const text = node.text.replace(/^\n+/, '')
    if (text === '') continue
    out.push({ type: 'text', text: marker + text })
    placed = true
  }
  if (!placed) out.push({ type: 'text', text: marker.trimEnd() })
  return out
}

/** The media node of one `img`/`video`/`audio`/`file` element. */
function mediaNode(
  el: Element<'img' | 'video' | 'audio' | 'file'>,
  ctx: RenderContext<DiscordModeTypes>,
): DiscordNode {
  switch (el.type) {
    case 'img':
      return {
        type: 'media',
        kind: 'image',
        ref: ctx.resource('image', el.attrs.src, {
          ...(el.attrs.width === undefined ? {} : { width: el.attrs.width }),
          ...(el.attrs.height === undefined ? {} : { height: el.attrs.height }),
        }),
      }
    case 'video':
      return {
        type: 'media',
        kind: 'video',
        ref: ctx.resource('video', el.attrs.src, {
          ...(el.attrs.name === undefined ? {} : { name: el.attrs.name }),
        }),
        ...(el.attrs.duration === undefined
          ? {}
          : { duration: el.attrs.duration }),
      }
    case 'audio':
      return {
        type: 'media',
        kind: 'audio',
        ref: ctx.resource('audio', el.attrs.src, {
          ...(el.attrs.name === undefined ? {} : { name: el.attrs.name }),
        }),
        ...(el.attrs.duration === undefined
          ? {}
          : { duration: el.attrs.duration }),
      }
    case 'file':
      return {
        type: 'media',
        kind: 'file',
        ref: ctx.resource('file', el.attrs.src, {
          ...(el.attrs.name === undefined ? {} : { name: el.attrs.name }),
        }),
      }
  }
}

/** The node of one action or link button; the two other button types never reach this handler (their variants fall back). */
function buttonNode(
  el: Element<'button'>,
  ctx: RenderContext<DiscordModeTypes>,
): DiscordNode {
  if (el.attrs.type === 'link') {
    return {
      type: 'button',
      style: ButtonStyles.LINK,
      label: toText(el.children).trim() || el.attrs.href,
      url: el.attrs.href,
      path: ctx.stableId(el),
    }
  }
  if (el.attrs.type === 'input') {
    // Not a declared variant: the core fallback renders the command as code, this is the unreachable stand-in.
    return { type: 'text', text: el.attrs.text }
  }
  return {
    type: 'button',
    style: buttonStyleOf(el.attrs.theme),
    label: toText(el.children).trim() || el.attrs.id,
    customId: el.attrs.id,
    path: ctx.stableId(el),
  }
}

/** The select node of one `<select>`: a string select whose options are the `<option>` children. */
function selectNode(
  el: Element<'select'>,
  ctx: RenderContext<DiscordModeTypes>,
): DiscordSelectNode {
  const options: SelectOption[] = []
  for (const child of el.children) {
    if (child.type !== 'option') continue
    options.push({
      label: toText(child.children).trim() || child.attrs.value,
      value: child.attrs.value,
      ...(child.attrs.selected === true ? { default: true } : {}),
    })
  }
  const label = el.attrs.placeholder ?? el.attrs.id ?? el.attrs.name ?? 'select'
  return {
    type: 'select',
    customId: el.attrs.id ?? el.attrs.name ?? '',
    ...(el.attrs.placeholder === undefined
      ? {}
      : { placeholder: el.attrs.placeholder }),
    options,
    label,
    path: ctx.stableId(el),
  }
}

/** Build the element registry of the mode. */
function buildRegistry(
  linkPreview: boolean,
): ElementRegistry<DiscordModeTypes, any> {
  return (
    new ElementRegistry<DiscordModeTypes>()
      .register('text', (el) => ({
        type: 'text',
        text: sanitize(el.attrs.content),
      }))
      .register('br', () => ({ type: 'text', text: '\n' }))
      .register('p', (el, ctx) => [
        separator(),
        ...ctx.render(el.children),
        { type: 'text', text: '\n' },
      ])
      .register('b', (el, ctx) => ({
        type: 'text',
        text: `**${textOf(ctx.render(el.children))}**`,
      }))
      .register('i', (el, ctx) => ({
        type: 'text',
        text: `*${textOf(ctx.render(el.children))}*`,
      }))
      .register('u', (el, ctx) => ({
        type: 'text',
        text: `__${textOf(ctx.render(el.children))}__`,
      }))
      .register('s', (el, ctx) => ({
        type: 'text',
        text: `~~${textOf(ctx.render(el.children))}~~`,
      }))
      .register('spoiler', (el, ctx) => ({
        type: 'text',
        text: `||${textOf(ctx.render(el.children))}||`,
      }))
      .register('code', (el, ctx) => ({
        type: 'text',
        text: `\`\`${sanitizeCode(ctx.text(el.children))}\`\``,
      }))
      // A fenced block is a block of its own: the separator keeps it off the line before it.
      .register(
        'pre',
        (el, ctx) => [
          separator(),
          {
            type: 'text',
            text: `\`\`\`${el.attrs.lang ?? ''}\n${sanitizeCode(ctx.text(el.children))}\n\`\`\`\n`,
          },
        ],
        { variants: ['lang'] },
      )
      .register('a', (el) => {
        const label = toText(el.children).trim() || el.attrs.href
        return {
          type: 'text',
          text: `[${label}](${linkPreview ? el.attrs.href : `<${el.attrs.href}>`})`,
        }
      })
      // Every line of the quoted block carries the prefix; the paragraph that follows starts its own line.
      .register('blockquote', (el, ctx) => [
        separator(),
        ...prefixLines(ctx.render(el.children), '> '),
      ])
      .register('ul', (el, ctx) => ctx.render(el.children))
      .register('ol', (el, ctx) => ctx.render(el.children))
      .register('li', (el, ctx) => {
        const ordered = ctx.ancestors.some((ancestor) => ancestor.type === 'ol')
        return [
          separator(),
          ...prefixFirst(ctx.render(el.children), ordered ? '0. ' : '- '),
        ]
      })
      .register(
        'at',
        (el) => {
          if (el.attrs.type === 'all')
            return { type: 'text', text: '@everyone' }
          if (el.attrs.type === 'here') return { type: 'text', text: '@here' }
          // A mention without an id names nobody; the upstream renderer emits nothing for it too.
          if (el.attrs.type === 'user' && el.attrs.id !== undefined) {
            return { type: 'text', text: `<@${el.attrs.id}>` }
          }
          return { type: 'text', text: '' }
        },
        // `role` is not declared: this adapter sends no `<@&role>` form, so the core fallback renders the name.
        { variants: ['user', 'all', 'here'] },
      )
      .register('channel', (el) => ({
        type: 'text',
        text: `<#${el.attrs.id}>`,
      }))
      .register('emoji', (el) => ({
        type: 'text',
        text: `<:${el.attrs.name ?? el.attrs.id}:${el.attrs.id}>`,
      }))
      .register('img', (el, ctx) => mediaNode(el, ctx), {
        variants: ['inline'],
      })
      .register('video', (el, ctx) => mediaNode(el, ctx))
      .register('audio', (el, ctx) => mediaNode(el, ctx))
      .register('file', (el, ctx) => mediaNode(el, ctx))
      .register('button', (el, ctx) => buttonNode(el, ctx), {
        variants: ['action', 'link', 'theme'],
      })
      // An action row per group: the boundary marker starts the next control on a new row.
      .register('button-group', (el, ctx) => [
        ...ctx.render(el.children),
        { type: 'row-break' },
      ])
      .register('select', (el, ctx) => selectNode(el, ctx))
      // The choice list of a select; a standalone one shows its label.
      .register('option', (el) => ({
        type: 'text',
        text: toText(el.children).trim() || el.attrs.value,
      }))
  )
}

/**
 * Build the `markdown` mode.
 * @param options - the settings the renderer and the limits read.
 * @returns the mode (registered under `markdown`).
 */
export function createMarkdownMode(
  options: MarkdownModeOptions,
): Mode<DiscordModeTypes> {
  return defineMode<DiscordModeTypes>()({
    id: 'markdown',
    elements: buildRegistry(options.linkPreview),
    limits: {
      'limit.text.chars': CONTENT_LIMIT,
      'limit.buttons.row': BUTTONS_PER_ROW,
      'limit.buttons.rows': MAX_ROWS,
      // A client politeness value, not a published quota: the platform documents no edit budget.
      'limit.stream.interval': options.streamIntervalMs,
    },
    assemble: (nodes, envelope, ctx) =>
      assembleDrafts(nodes, envelope, ctx, options.linkPreview),
    serialize: (prepared, ctx) => serializeDraft(prepared, ctx),
    check: (draft: DiscordDraft) => checkDraft(draft),
  })
}
