import { describe, expect, it } from 'vitest'
import {
  chatIdOf,
  decodeChatId,
  decodeFilePartId,
  decodeMessageId,
  filePartIdOf,
  messageIdOf,
} from '../src/ids.ts'

describe('chat ids', () => {
  it('round-trips the three scenes with distinct prefixes', () => {
    expect(chatIdOf('group', 123456)).toBe('group:123456')
    expect(chatIdOf('friend', 20002)).toBe('private:20002')
    expect(chatIdOf('temp', 30003)).toBe('temporary:30003')
    expect(decodeChatId('group:123456')).toEqual({
      scene: 'group',
      peerId: 123456,
    })
    expect(decodeChatId('private:20002')).toEqual({
      scene: 'friend',
      peerId: 20002,
    })
    expect(decodeChatId('temporary:30003')).toEqual({
      scene: 'temp',
      peerId: 30003,
    })
    expect(decodeChatId('milky:test')).toBeUndefined()
    expect(decodeChatId('group:abc')).toBeUndefined()
  })
})

describe('message ids', () => {
  it('keeps a direct and a temporary message of the same peer and sequence apart', () => {
    expect(messageIdOf('friend', 20002, 12)).toBe('f:20002:12')
    expect(messageIdOf('temp', 20002, 12)).toBe('t:20002:12')
    expect(decodeMessageId('f:20002:12')).toEqual({
      scene: 'friend',
      peerId: 20002,
      messageSeq: 12,
    })
    expect(decodeMessageId('t:20002:12')).toEqual({
      scene: 'temp',
      peerId: 20002,
      messageSeq: 12,
    })
  })

  it('rejects ids of another shape', () => {
    expect(decodeMessageId('g:123456')).toBeUndefined()
    expect(decodeMessageId('x:1:2')).toBeUndefined()
    expect(decodeMessageId('g:-1:2')).toBeUndefined()
    expect(decodeMessageId('g:123456:file:abc')).toBeUndefined()
  })
})

describe('file part ids', () => {
  it('round-trips and stays distinguishable from a message id', () => {
    const part = filePartIdOf('group', 123456, 'file-1')
    expect(part).toBe('g:123456:file:file-1')
    expect(decodeFilePartId(part)).toEqual({
      scene: 'group',
      peerId: 123456,
      fileId: 'file-1',
    })
    expect(decodeMessageId(part)).toBeUndefined()
    expect(decodeFilePartId('g:123456:7788')).toBeUndefined()
  })

  it('accepts a file id that carries separators', () => {
    const part = filePartIdOf('friend', 20002, 'a/b:c')
    expect(decodeFilePartId(part)).toEqual({
      scene: 'friend',
      peerId: 20002,
      fileId: 'a/b:c',
    })
  })
})
