import { readFileSync } from 'node:fs'
import { fileURLToPath } from 'node:url'
import { describe, expect, it } from 'vitest'

/** The file that is imported verbatim from the upstream adapter. */
const SOURCE = fileURLToPath(new URL('../src/types.ts', import.meta.url))

/** Every declaration the migrated file carries, in file order. */
const DECLARATIONS = [
  'BaseMessage',
  'Message',
  'TextMessage',
  'ImageMessage',
  'VoiceMessage',
  'VideoMessage',
  'EventMessage',
  'LocationMessage',
  'BaseSendMessage',
  'SendMessage',
  'TextSendMessage',
  'ImageSendMessage',
] as const

describe('the migrated declarations', () => {
  it('keeps all twelve declarations of the upstream file', () => {
    const source = readFileSync(SOURCE, 'utf8')
    for (const name of DECLARATIONS) {
      expect(source).toMatch(
        new RegExp(`^export (interface|type) ${name}\\b`, 'm'),
      )
    }
    // The file is pure declarations, so no code was added to make it compile.
    expect(source).not.toMatch(/^import\b/m)
    expect(source).not.toMatch(/^export (const|function|class)\b/m)
  })

  it('keeps the message union and the passive-reply envelopes it never uses', () => {
    const source = readFileSync(SOURCE, 'utf8')
    // A wrapped union starts its members with a bar, so flattening also drops that leading bar.
    const flattened = source.replace(/\s+/g, ' ').replace(/=\s*\| /g, '= ')
    expect(flattened).toContain(
      'export type Message = TextMessage | ImageMessage | VoiceMessage | VideoMessage | LocationMessage | EventMessage',
    )
    expect(flattened).toContain(
      'export type SendMessage = TextSendMessage | ImageSendMessage',
    )
    expect(source).toContain('MediaId')
  })
})
