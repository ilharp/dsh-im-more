/**
 * `text` mode: LINE message objects, which is the only outbound representation the Messaging API programs against.
 *
 * Text is sent verbatim — a LINE text message has no markup, so nothing is escaped. Images, videos and audio become
 * message objects of their own; a video without a poster and an audio without a duration cannot be expressed (both
 * fields are required by the platform), so they become a link the LINE client can open. Buttons become quick reply
 * items. Everything else takes the core fallback and is reported as degraded.
 */

import { ElementRegistry } from '@deepseek-ai/cordis-plugin-im-core'
import type { Mode, RenderContext } from '@deepseek-ai/cordis-plugin-im-core'
import type { Element } from '@deepseek-ai/satori-element'
import {
  assembleDraft,
  checkDraft,
  LINE_LIMITS,
  reportMovedMedia,
  serializeDraft,
} from './shared.ts'
import type { LineAction, LineModeTypes, LineNode } from './shared.ts'

/** The link text a media element the platform cannot send as its kind degrades to. */
function linkText(name: string | undefined, src: string): string {
  return name === undefined || name === '' ? src : `${name}: ${src}`
}

/** The text run of rendered children and the media that cannot stay inside it. */
function textRun(nodes: readonly LineNode[]): {
  text: string
  nodes: LineNode[]
} {
  let text = ''
  const rest: LineNode[] = []
  for (const node of nodes) {
    if (node.type === 'text') text += node.text
    else rest.push(node)
  }
  return { text, nodes: rest }
}

/** One image message object, reported as moved when it stood inside a phrasing container. */
function imageNode(
  el: Element<'img'>,
  ctx: RenderContext<LineModeTypes>,
): LineNode {
  reportMovedMedia(el, ctx)
  return {
    type: 'media',
    block: { type: 'image', ref: ctx.resource('image', el.attrs.src, {}) },
  }
}

/** One video message object; without a poster the platform refuses the object, so the video becomes a link. */
function videoNode(
  el: Element<'video'>,
  ctx: RenderContext<LineModeTypes>,
): LineNode {
  const { src, poster, name } = el.attrs
  if (poster === undefined) {
    // The message object requires a preview image, so the video playback is what the platform cannot carry while its
    // link still is. A degraded entry would claim the element itself reached the platform.
    ctx.report.dropped.push({
      what: `video:${name ?? src}`,
      reason: 'line-video-poster',
    })
    return { type: 'text', text: linkText(name, src) }
  }
  reportMovedMedia(el, ctx)
  return {
    type: 'media',
    block: {
      type: 'video',
      ref: ctx.resource('video', src, name === undefined ? {} : { name }),
      poster: ctx.resource('image', poster, {}),
    },
  }
}

/** One audio message object; the platform requires the duration, so an audio without one becomes a link. */
function audioNode(
  el: Element<'audio'>,
  ctx: RenderContext<LineModeTypes>,
): LineNode {
  const { src, name, duration } = el.attrs
  if (duration === undefined) {
    ctx.report.dropped.push({
      what: `audio:${name ?? src}`,
      reason: 'line-audio-duration',
    })
    return { type: 'text', text: linkText(name, src) }
  }
  reportMovedMedia(el, ctx)
  return {
    type: 'media',
    block: {
      type: 'audio',
      ref: ctx.resource('audio', src, {
        ...(name === undefined ? {} : { name }),
        duration,
      }),
      duration,
    },
  }
}

/** The quick reply action of one button, by its type. */
function buttonAction(
  el: Element<'button'>,
  ctx: RenderContext<LineModeTypes>,
): LineAction {
  const label = ctx.text(el.children).trim()
  switch (el.attrs.type) {
    case 'link':
      return {
        type: 'uri',
        label: label === '' ? el.attrs.href : label,
        uri: el.attrs.href,
      }
    case 'input':
      return {
        type: 'message',
        label: label === '' ? el.attrs.text : label,
        text: el.attrs.text,
      }
    case 'action':
    case 'submit':
      return {
        type: 'postback',
        label: label === '' ? el.attrs.id : label,
        data: el.attrs.id,
      }
  }
}

/** Build the `text` mode. */
export function createTextMode(): Mode<LineModeTypes> {
  const elements = new ElementRegistry<LineModeTypes>()
    .register('text', (el) => ({ type: 'text', text: el.attrs.content }))
    .register('br', () => ({ type: 'text', text: '\n' }))
    // Paragraphs hand their children through, so inline media reaches `assemble` instead of being flattened away.
    .register('p', (el, ctx) => [
      ...ctx.render(el.children),
      { type: 'text', text: '\n\n' },
    ])
    .register('a', (el, ctx) => {
      const run = textRun(ctx.render(el.children))
      // LINE turns a bare URL into a tap target; a link's label keeps the URL visible when it would otherwise be lost.
      const text = run.text.includes(el.attrs.href)
        ? run.text
        : run.text.trim() === ''
          ? el.attrs.href
          : `${run.text} (${el.attrs.href})`
      return [{ type: 'text', text }, ...run.nodes]
    })
    .register('img', (el, ctx) => imageNode(el, ctx), { variants: ['inline'] })
    .register('video', (el, ctx) => videoNode(el, ctx))
    .register('audio', (el, ctx) => audioNode(el, ctx))
    .register(
      'button',
      (el, ctx) => ({ type: 'button', action: buttonAction(el, ctx) }),
      { variants: ['action', 'link', 'input', 'submit', 'theme', 'inline'] },
    )
    .register('button-group', (el, ctx) => ctx.render(el.children))

  return {
    id: 'text',
    elements,
    limits: {
      'limit.text.chars': LINE_LIMITS.text,
      'limit.buttons.rows': LINE_LIMITS.quickReplies,
      'limit.payload.bytes': LINE_LIMITS.payloadBytes,
    },
    assemble: (nodes) => assembleDraft(nodes),
    serialize: (prepared, ctx) => serializeDraft(prepared, ctx),
    check: (draft) => checkDraft(draft),
  }
}
