import { h } from '@deepseek-ai/satori-element'
import { describe, expect, it } from 'vitest'
import { messagesOf, renderText } from './mount.ts'

describe('media and link rendering', () => {
  it('appends the URL to a link label that does not carry it', async () => {
    const rendered = await renderText(
      h('p', 'see ', h('a', { href: 'https://example.com/docs' }, 'the docs')),
    )
    expect(messagesOf(rendered)[0]?.text).toBe(
      'see the docs (https://example.com/docs)',
    )
  })

  it('does not repeat a URL the label already carries', async () => {
    const rendered = await renderText(
      h(
        'p',
        h(
          'a',
          { href: 'https://example.com/docs' },
          'https://example.com/docs',
        ),
      ),
    )
    expect(messagesOf(rendered)[0]?.text).toBe('https://example.com/docs')
  })

  it('keeps the URL as the label of a link around nothing but an image', async () => {
    const rendered = await renderText(
      h(
        'a',
        { href: 'https://example.com/a.png' },
        h('img', { src: 'https://example.com/a.png' }),
      ),
    )
    const messages = messagesOf(rendered)
    expect(messages[0]).toMatchObject({
      type: 'text',
      text: 'https://example.com/a.png',
    })
    expect(messages[1]?.type).toBe('image')
  })

  it('sends an image as an image message object', async () => {
    const rendered = await renderText(
      h('img', { src: 'https://example.com/a.png' }),
    )
    expect(messagesOf(rendered)[0]).toEqual({
      type: 'image',
      originalContentUrl: 'line-media:image:https://example.com/a.png',
      previewImageUrl: 'line-media:image:https://example.com/a.png',
    })
  })

  it('sends a video with its poster', async () => {
    const rendered = await renderText(
      h('video', {
        src: 'https://example.com/clip.mp4',
        name: 'clip.mp4',
        poster: 'https://example.com/poster.png',
      }),
    )
    expect(messagesOf(rendered)[0]).toEqual({
      type: 'video',
      originalContentUrl: 'line-media:video:https://example.com/clip.mp4',
      previewImageUrl: 'line-media:image:https://example.com/poster.png',
    })
  })

  it('degrades a video without a poster to its link', async () => {
    const rendered = await renderText(
      h('video', { src: 'https://example.com/clip.mp4', name: 'clip.mp4' }),
    )
    expect(messagesOf(rendered)[0]).toEqual({
      type: 'text',
      text: 'clip.mp4: https://example.com/clip.mp4',
    })
    expect(rendered.report.dropped).toEqual([
      expect.objectContaining({ reason: 'line-video-poster' }),
    ])
  })

  it('sends an audio with its duration', async () => {
    const rendered = await renderText(
      h('audio', {
        src: 'https://example.com/voice.opus',
        name: 'voice.opus',
        duration: 3_000,
      }),
    )
    expect(messagesOf(rendered)[0]).toEqual({
      type: 'audio',
      originalContentUrl: 'line-media:audio:https://example.com/voice.opus',
      duration: 3_000,
    })
  })

  it('degrades an audio without a duration to its link', async () => {
    const rendered = await renderText(
      h('audio', { src: 'https://example.com/voice.opus', name: 'voice.opus' }),
    )
    expect(messagesOf(rendered)[0]).toEqual({
      type: 'text',
      text: 'voice.opus: https://example.com/voice.opus',
    })
    expect(rendered.report.dropped).toEqual([
      expect.objectContaining({ reason: 'line-audio-duration' }),
    ])
  })

  it('degrades a file to its link, because LINE has no file message', async () => {
    const rendered = await renderText(
      h('file', { src: 'https://example.com/report.pdf', name: 'report.pdf' }),
    )
    const text = String(messagesOf(rendered)[0]?.text)
    expect(text).toContain('report.pdf')
    expect(text).toContain('https://example.com/report.pdf')
    expect(rendered.report.degraded).toEqual([
      expect.objectContaining({ tag: 'file' }),
    ])
  })

  it('lifts inline media out of the text run and reports it', async () => {
    const rendered = await renderText(
      h('p', 'look ', h('img', { src: 'https://example.com/inline.png' })),
    )
    expect(rendered.report.moved).toEqual([
      expect.objectContaining({ tag: 'img', reason: 'line-media-split' }),
    ])
    expect(messagesOf(rendered).map((message) => message.type)).toEqual([
      'text',
      'image',
    ])
  })

  it('reports every element it lowers to text', async () => {
    const rendered = await renderText([
      h('p', h('b', 'bold'), ' ', h('emoji', { id: 'e-party', name: 'party' })),
      h('p', h('at', { type: 'user', id: 'u-alice', name: 'Alice' })),
      h(
        'table',
        h('tr', h('th', 'Name'), h('th', 'Qty')),
        h('tr', h('td', 'apple'), h('td', '3')),
      ),
    ])
    const tags = rendered.report.degraded.map((entry) => entry.tag)
    expect(tags).toContain('b')
    expect(tags).toContain('emoji')
    expect(tags).toContain('at')
    expect(tags).toContain('table')
    const text = messagesOf(rendered)
      .map((message) => String(message.text))
      .join('\n')
    expect(text).toContain('bold')
    expect(text).toContain(':party:')
    expect(text).toContain('@Alice')
    expect(text).toContain('apple')
  })

  it('mounts every button on the last message object as a quick reply', async () => {
    const rendered = await renderText([
      h('p', 'choose'),
      h(
        'button-group',
        h('button', { type: 'action', id: 'btn-stop' }, 'Stop'),
        h('button', { type: 'link', href: 'https://example.com/open' }, 'Open'),
        h('button', { type: 'input', text: '/compact' }, 'Compact'),
      ),
    ])
    const messages = messagesOf(rendered)
    expect(messages).toHaveLength(1)
    expect(messages[0]).toMatchObject({
      type: 'text',
      text: 'choose',
      quickReply: {
        items: [
          {
            type: 'action',
            action: { type: 'postback', label: 'Stop', data: 'btn-stop' },
          },
          {
            type: 'action',
            action: {
              type: 'uri',
              label: 'Open',
              uri: 'https://example.com/open',
            },
          },
          {
            type: 'action',
            action: { type: 'message', label: 'Compact', text: '/compact' },
          },
        ],
      },
    })
  })
})
