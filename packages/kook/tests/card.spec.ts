import { describe, expect, it } from 'vitest'
import { decodeCard, decodeInboundMessage } from '../src/adapter.ts'
import { messageEvent, mountKook } from './mount.ts'

/** One card body holding the given modules. */
function card(modules: unknown[]): string {
  return JSON.stringify([{ type: 'card', modules }])
}

describe('card decoding', () => {
  it('decodes a plain-text section', () => {
    expect(
      decodeCard(
        card([
          {
            type: 'section',
            text: { type: 'plain-text', content: 'plain words' },
          },
        ]),
      ),
    ).toMatchObject([{ type: 'text', attrs: { content: 'plain words' } }])
  })

  it('decodes a paragraph section field by field', () => {
    const nodes = decodeCard(
      card([
        {
          type: 'section',
          text: {
            type: 'paragraph',
            cols: 2,
            fields: [
              { type: 'kmarkdown', content: 'Name' },
              { type: 'plain-text', content: 'Alice' },
            ],
          },
        },
      ]),
    )
    expect(nodes).toMatchObject([
      { type: 'text', attrs: { content: 'Name' } },
      { type: 'text', attrs: { content: '\n' } },
      { type: 'text', attrs: { content: 'Alice' } },
    ])
  })

  it('decodes a header as a bold line', () => {
    const nodes = decodeCard(
      card([
        { type: 'header', text: { type: 'plain-text', content: 'Title' } },
      ]),
    )
    expect(nodes[0]).toMatchObject({ type: 'p' })
    expect(nodes[0]!.children[0]).toMatchObject({ type: 'b' })
  })

  it('decodes container and image-group images', () => {
    const nodes = decodeCard(
      card([
        {
          type: 'container',
          elements: [{ type: 'image', src: 'https://example.com/a.png' }],
        },
        {
          type: 'image-group',
          elements: [{ type: 'image', src: 'https://example.com/b.png' }],
        },
      ]),
    )
    expect(nodes).toMatchObject([
      { type: 'img', attrs: { src: 'https://example.com/a.png' } },
      { type: 'img', attrs: { src: 'https://example.com/b.png' } },
    ])
  })

  it('decodes file, audio and video modules', () => {
    const nodes = decodeCard(
      card([
        {
          type: 'file',
          src: 'https://example.com/report.pdf',
          title: 'report.pdf',
        },
        {
          type: 'audio',
          src: 'https://example.com/voice.opus',
          title: 'voice.opus',
        },
        {
          type: 'video',
          src: 'https://example.com/clip.mp4',
          title: 'clip.mp4',
        },
      ]),
    )
    expect(nodes).toMatchObject([
      {
        type: 'file',
        attrs: { src: 'https://example.com/report.pdf', name: 'report.pdf' },
      },
      {
        type: 'audio',
        attrs: { src: 'https://example.com/voice.opus', name: 'voice.opus' },
      },
      {
        type: 'video',
        attrs: { src: 'https://example.com/clip.mp4', name: 'clip.mp4' },
      },
    ])
  })

  it('decodes a divider and the context elements', () => {
    const nodes = decodeCard(
      card([
        { type: 'divider' },
        {
          type: 'context',
          elements: [
            { type: 'plain-text', content: 'note' },
            { type: 'image', src: 'https://example.com/i.png' },
          ],
        },
      ]),
    )
    expect(nodes).toMatchObject([
      { type: 'hr' },
      { type: 'text', attrs: { content: 'note' } },
      { type: 'img', attrs: { src: 'https://example.com/i.png' } },
    ])
  })

  it('decodes action-group buttons by their click semantics', () => {
    const nodes = decodeCard(
      card([
        {
          type: 'action-group',
          elements: [
            {
              type: 'button',
              click: 'return-val',
              value: 'b1',
              text: { type: 'kmarkdown', content: 'Go' },
            },
            {
              type: 'button',
              click: 'link',
              value: 'https://example.com',
              text: { type: 'plain-text', content: 'Open' },
            },
          ],
        },
      ]),
    )
    expect(nodes).toMatchObject([
      { type: 'button', attrs: { type: 'action', id: 'b1' } },
      { type: 'button', attrs: { type: 'link', href: 'https://example.com' } },
    ])
  })

  it('keeps a text placeholder for countdown, invite and unknown modules', () => {
    const nodes = decodeCard(
      card([
        { type: 'countdown', startTime: 1, endTime: 2, mode: 'hour' },
        { type: 'invite', code: 'abc' },
        { type: 'future-module' },
      ]),
    )
    expect(nodes).toMatchObject([
      { type: 'text', attrs: { content: '[倒计时]' } },
      { type: 'text', attrs: { content: '[邀请]' } },
      { type: 'text', attrs: { content: '[future-module]' } },
    ])
  })

  it('treats a card body that is not JSON as text', () => {
    expect(decodeCard('not json')).toMatchObject([
      { type: 'text', attrs: { content: 'not json' } },
    ])
  })

  it('decodes a file message that arrives as a card', async () => {
    const { ctx, bot } = await mountKook()
    const message = decodeInboundMessage(
      bot,
      messageEvent({
        type: 10,
        content: card([
          {
            type: 'file',
            src: 'https://example.com/report.pdf',
            title: 'report.pdf',
          },
        ]),
      }),
    )
    expect(message.content.children).toMatchObject([
      {
        type: 'file',
        attrs: { src: 'https://example.com/report.pdf', name: 'report.pdf' },
      },
    ])
    await ctx.fiber.dispose()
  })
})
