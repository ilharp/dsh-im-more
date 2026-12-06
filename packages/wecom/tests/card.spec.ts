import { INTERACTION_DROPPED } from '@deepseek-ai/cordis-plugin-im-core'
import { h } from '@deepseek-ai/satori-element'
import { describe, expect, it } from 'vitest'
import { CARD_TITLE_FALLBACK, checkDraft } from '../src/adapter.ts'
import type { WecomDraft, WecomPayload } from '../src/adapter.ts'
import { bodiesOf, payloadsOf, renderMarkdown } from './mount.ts'

/** The card payload of one render. */
function cardOf(payloads: WecomPayload[]) {
  return payloads.find((payload) => payload.msgtype === 'template_card')!
}

/** One action button of a fixture. */
function button(id: string, label = id) {
  return h('button', { type: 'action', id }, label)
}

describe('the card title', () => {
  it('prefers the message title', async () => {
    const rendered = await renderMarkdown([
      h('title', {}, 'Release notes'),
      h('p', 'body text'),
      button('btn-a'),
    ])
    expect(cardOf(payloadsOf(rendered)).template_card.main_title).toEqual({
      title: 'Release notes',
    })
  })

  it('falls back to the first non-empty line of the body', async () => {
    const rendered = await renderMarkdown([
      h('p', 'first line'),
      h('p', 'second line'),
      button('btn-a'),
    ])
    expect(cardOf(payloadsOf(rendered)).template_card.main_title).toEqual({
      title: 'first line',
    })
  })

  it('falls back to a word joiner when the message carries no text at all', async () => {
    const rendered = await renderMarkdown(
      h('button', { type: 'action', id: 'btn-a' }),
    )
    expect(cardOf(payloadsOf(rendered)).template_card.main_title).toEqual({
      title: CARD_TITLE_FALLBACK,
    })
    expect(CARD_TITLE_FALLBACK).toBe('\u2060')
  })
})

describe('the button list', () => {
  it('keeps the callback key of an action button and the URL of a link button', async () => {
    const rendered = await renderMarkdown([
      button('btn-stop', 'Stop'),
      h('button', { type: 'link', href: 'https://example.com/open' }, 'Open'),
    ])
    expect(cardOf(payloadsOf(rendered)).template_card.button_list).toEqual([
      { text: 'Stop', key: 'btn-stop' },
      { text: 'Open', type: 1, url: 'https://example.com/open' },
    ])
  })

  it('carries six buttons in one card', async () => {
    const rendered = await renderMarkdown(
      Array.from({ length: 6 }, (_, index) =>
        button(`btn-${index + 1}`, `B${index + 1}`),
      ),
    )
    expect(cardOf(payloadsOf(rendered)).template_card.button_list).toHaveLength(
      6,
    )
    expect(rendered.report.split).toBe(0)
  })

  it('degrades a seventh button to a text line and records the drop', async () => {
    const rendered = await renderMarkdown(
      Array.from({ length: 7 }, (_, index) =>
        button(`btn-${index + 1}`, `B${index + 1}`),
      ),
    )
    const payloads = payloadsOf(rendered)
    expect(payloads.map((payload) => payload.msgtype)).toEqual([
      'markdown',
      'template_card',
    ])
    expect(bodiesOf(rendered)[0]).toBe('[B7]')
    expect(cardOf(payloads).template_card.button_list).toHaveLength(6)
    expect(rendered.report.dropped).toEqual([
      { what: 'button:btn-7', reason: INTERACTION_DROPPED },
    ])
  })
})

describe('the task id', () => {
  it('is unique per card and carries a process-random segment', async () => {
    const first = await renderMarkdown([h('p', 'x'), button('btn-a')])
    const second = await renderMarkdown([h('p', 'x'), button('btn-a')])
    const firstId = cardOf(payloadsOf(first)).template_card.task_id
    const secondId = cardOf(payloadsOf(second)).template_card.task_id
    expect(firstId).toMatch(/^dsh-[0-9a-z]+-\d+$/)
    expect(firstId).not.toBe(secondId)
  })
})

describe('the draft check', () => {
  it('refuses a card without a task id', () => {
    const draft: WecomDraft = {
      kind: 'card',
      title: 'x',
      taskId: '',
      buttons: [],
    }
    expect(checkDraft(draft)).toEqual([
      { kind: 'shape', message: 'WeCom cards need a task_id' },
    ])
  })

  it('refuses a body over the byte bound', () => {
    const draft: WecomDraft = { kind: 'markdown', content: '汉'.repeat(683) }
    expect(checkDraft(draft)).toMatchObject([
      {
        kind: 'size',
        key: 'limit.payload.bytes',
        limit: 2_048,
      },
    ])
  })
})
