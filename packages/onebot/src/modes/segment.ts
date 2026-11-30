/**
 * `segment` mode: the OneBot 11 array message format.
 *
 * Native tags are the ones the upstream encoder produces (`text`, `p`, `br`, `at`, `emoji`, `channel`, `a`, `img`,
 * `audio`, `video`, `file`); everything else takes the core fallback, which keeps its text. There is no second mode:
 * the platform has no other way to render a message.
 */

import { ElementRegistry, type Mode } from '@deepseek-ai/cordis-plugin-im-core'
import {
  assembleDraft,
  fileName,
  serializeDraft,
  textNode,
  type OneBotModeTypes,
  type OneBotNode,
} from './shared.ts'

/**
 * Build the `segment` mode.
 * @param splitMixedContent - pad a space around mixed text and images (`advanced.splitMixedContent`).
 * @returns the only mode of this adapter.
 */
export function createSegmentMode(
  splitMixedContent: boolean,
): Mode<OneBotModeTypes> {
  const elements = new ElementRegistry<OneBotModeTypes>()
    .register('text', (el) => textNode(el.attrs.content))
    // A paragraph opens and closes a line; `assemble` collapses consecutive newlines.
    .register('p', (el, ctx) => [
      { kind: 'newline' },
      ...ctx.render(el.children),
      { kind: 'newline' },
    ])
    .register('br', () => ({ kind: 'newline' }))
    .register(
      'at',
      (el) =>
        el.attrs.type === 'all'
          ? { kind: 'segment', segment: { type: 'at', data: { qq: 'all' } } }
          : {
              kind: 'segment',
              segment: {
                type: 'at',
                data: {
                  qq: el.attrs.id ?? '',
                  ...(el.attrs.name === undefined
                    ? {}
                    : { name: el.attrs.name }),
                },
              },
            },
      { variants: ['user', 'all'] },
    )
    // A QQ face is a numeric id; any other emoji has no segment and stays its name.
    .register('emoji', (el) =>
      /^\d+$/.test(el.attrs.id)
        ? {
            kind: 'segment',
            segment: { type: 'face', data: { id: el.attrs.id } },
          }
        : textNode(el.attrs.name ?? ''),
    )
    .register('channel', (el) => textNode(el.attrs.id))
    .register('a', (el, ctx) => [
      ...ctx.render(el.children),
      // OneBot clients do not render links, so the URL has to be visible (upstream issue #23).
      textNode(`（${el.attrs.href}）`),
    ])
    .register(
      'img',
      (el, ctx) => ({
        kind: 'media',
        type: 'image',
        ref: ctx.resource('image', el.attrs.src, {}),
      }),
      { variants: ['inline'] },
    )
    .register('audio', (el, ctx) => ({
      kind: 'media',
      type: 'record',
      ref: ctx.resource('audio', el.attrs.src, {}),
    }))
    .register('video', (el, ctx) => ({
      kind: 'media',
      type: 'video',
      ref: ctx.resource('video', el.attrs.src, {}),
    }))
    .register(
      'file',
      (el, ctx): OneBotNode => ({
        kind: 'file',
        name: fileName(el.attrs.name, el.attrs.src),
        ref: ctx.resource(
          'file',
          el.attrs.src,
          el.attrs.name === undefined ? {} : { name: el.attrs.name },
        ),
      }),
    )

  return {
    id: 'segment',
    elements,
    limits: {},
    assemble: (nodes) => assembleDraft(nodes, splitMixedContent),
    serialize: (prepared, ctx) => serializeDraft(prepared, ctx),
  }
}
