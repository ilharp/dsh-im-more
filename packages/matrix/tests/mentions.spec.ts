import { h } from '@deepseek-ai/cordis-plugin-im-core'
import { describe, expect, it } from 'vitest'
import { decodeMentions } from '../src/mentions.ts'
import { SELF_ID } from './mount.ts'

describe('inbound mentions', () => {
  it('reads m.mentions.user_ids as authoritative for self', () => {
    const mentions = decodeMentions(
      { 'm.mentions': { user_ids: [SELF_ID] } },
      'hello',
      [],
      SELF_ID,
    )
    expect(mentions.self).toBe(true)
    expect(mentions.all).toBe(false)
  })

  it('falls back to a matrix.to mention element for older clients', () => {
    const content = h(
      'message',
      {},
      h('p', h('at', { type: 'user', id: SELF_ID, name: 'Bot' })),
    )
    const mentions = decodeMentions({}, 'hello', content.children, SELF_ID)
    expect(mentions.self).toBe(true)
  })

  it('reads m.mentions.room as a room mention', () => {
    expect(
      decodeMentions({ 'm.mentions': { room: true } }, 'hello', [], SELF_ID)
        .all,
    ).toBe(true)
  })

  it('reads a standalone @room in the body as the legacy room mention', () => {
    expect(decodeMentions({}, 'hey @room please look', [], SELF_ID).all).toBe(
      true,
    )
    expect(decodeMentions({}, 'hey @roommate', [], SELF_ID).all).toBe(false)
  })

  it('collects the mentioned users without duplicates', () => {
    const content = h(
      'message',
      {},
      h(
        'p',
        h('at', { type: 'user', id: '@alice:matrix.test', name: 'Alice' }),
        h('at', { type: 'user', id: '@alice:matrix.test', name: 'Alice' }),
      ),
    )
    const mentions = decodeMentions(
      {
        'm.mentions': { user_ids: ['@alice:matrix.test', '@bob:matrix.test'] },
      },
      'hello',
      content.children,
      SELF_ID,
    )
    expect(mentions.users).toEqual([
      { id: '@alice:matrix.test', name: 'Alice' },
      { id: '@bob:matrix.test' },
    ])
  })

  it('does not guess a mention from a display name in the body', () => {
    expect(
      decodeMentions({}, 'Alice could you look?', [], '@alice:matrix.test')
        .self,
    ).toBe(false)
  })
})
