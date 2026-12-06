import type { Context } from '@deepseek-ai/cordis'
import { h, PlatformError } from '@deepseek-ai/cordis-plugin-im-core'
import type {
  MessageHandle,
  SentPart,
  Target,
} from '@deepseek-ai/cordis-plugin-im-core'
import { afterEach, describe, expect, it } from 'vitest'
import { mountMilky } from './mount.ts'

const contexts: Context[] = []

afterEach(async () => {
  for (const ctx of contexts.splice(0)) await ctx.fiber.dispose()
})

async function mounted() {
  const mounted = await mountMilky()
  contexts.push(mounted.ctx)
  return mounted
}

const group: Target = { chat: { id: 'group:123456', type: 'group' } }
const direct: Target = { chat: { id: 'private:20002', type: 'direct' } }
const temp: Target = { chat: { id: 'temporary:30003', type: 'direct' } }

/** A handle as a failed `bot.send` would leave it after one published part. */
function handleOf(part: SentPart, target: Target): MessageHandle {
  return {
    bot: 'milky:10001',
    target,
    mode: 'text',
    parts: [part],
    createdAt: 0,
    edits: 0,
    content: h('message'),
  }
}

describe('file uploads', () => {
  it('uploads a group file to the file area and reports a real file part id', async () => {
    const { bot } = await mounted()
    const calls: unknown[] = []
    bot.internal.uploadGroupFile = async (
      groupId,
      parentFolderId,
      fileUri,
      fileName,
    ) => {
      calls.push({ groupId, parentFolderId, fileUri, fileName })
      return { file_id: 'file-1' }
    }
    const result = await bot.send(
      group,
      h('file', { src: 'https://example.com/f.pdf', name: 'f.pdf' }),
    )
    expect(calls).toEqual([
      {
        groupId: 123456,
        parentFolderId: undefined,
        fileUri: 'https://example.com/f.pdf',
        fileName: 'f.pdf',
      },
    ])
    expect(result.handle.parts).toEqual([
      { id: 'g:123456:file:file-1', kind: 'file', time: expect.any(Number) },
    ])
  })

  it('uploads a private file through upload_private_file', async () => {
    const { bot } = await mounted()
    const calls: unknown[] = []
    bot.internal.uploadPrivateFile = async (userId, fileUri, fileName) => {
      calls.push({ userId, fileUri, fileName })
      return { file_id: 'file-2' }
    }
    const result = await bot.send(
      direct,
      h('file', { src: 'file:///tmp/f.pdf', name: 'f.pdf' }),
    )
    expect(calls).toEqual([
      { userId: 20002, fileUri: 'file:///tmp/f.pdf', fileName: 'f.pdf' },
    ])
    expect(result.handle.parts[0]?.id).toBe('f:20002:file:file-2')
  })

  it('uploads a temporary-conversation file through upload_private_file', async () => {
    const { bot } = await mounted()
    const calls: number[] = []
    bot.internal.uploadPrivateFile = async (userId) => {
      calls.push(userId)
      return { file_id: 'file-3' }
    }
    const result = await bot.send(
      temp,
      h('file', { src: 'https://example.com/f.pdf' }),
    )
    expect(calls).toEqual([30003])
    expect(result.handle.parts[0]?.id).toBe('t:30003:file:file-3')
  })

  it('falls back to the name "file" when the element carries none', async () => {
    const { bot } = await mounted()
    const names: string[] = []
    bot.internal.uploadGroupFile = async (
      _groupId,
      _parent,
      _uri,
      fileName,
    ) => {
      names.push(fileName)
      return { file_id: 'file-4' }
    }
    await bot.send(group, h('file', { src: 'https://example.com/f.bin' }))
    expect(names).toEqual(['file'])
  })

  it('treats an upload answer without file_id as a published-unknown failure', async () => {
    const { bot } = await mounted()
    bot.internal.uploadGroupFile = async () => ({}) as never
    await expect(
      bot.send(group, h('file', { src: 'https://example.com/f.pdf' })),
    ).rejects.toMatchObject({
      kind: 'invalid',
      published: 'unknown',
    })
  })

  it('reports a partial send when a later file upload fails', async () => {
    const { bot } = await mounted()
    let calls = 0
    bot.internal.uploadGroupFile = async () => {
      calls += 1
      if (calls > 1)
        throw new PlatformError('permission', 'denied', { published: 'no' })
      return { file_id: 'file-1' }
    }
    await expect(
      bot.send(group, [
        h('file', { src: 'https://example.com/a.pdf', name: 'a.pdf' }),
        h('file', { src: 'https://example.com/b.pdf', name: 'b.pdf' }),
      ]),
    ).rejects.toMatchObject({ name: 'PartialSendError' })
  })
})

describe('file deletion', () => {
  it('deletes a group file from the file area', async () => {
    const { bot } = await mounted()
    const calls: unknown[] = []
    bot.internal.deleteGroupFile = async (groupId, fileId) => {
      calls.push({ groupId, fileId })
      return {}
    }
    const part: SentPart = { id: 'g:123456:file:file-1', kind: 'file', time: 0 }
    await bot.deletePart?.(part, handleOf(part, group))
    expect(calls).toEqual([{ groupId: 123456, fileId: 'file-1' }])
  })

  it('refuses to delete a private file', async () => {
    const { bot } = await mounted()
    let called = false
    bot.internal.deleteGroupFile = async () => {
      called = true
      return {}
    }
    const part: SentPart = { id: 'f:20002:file:file-2', kind: 'file', time: 0 }
    await expect(
      bot.deletePart?.(part, handleOf(part, direct)),
    ).rejects.toMatchObject({
      kind: 'invalid',
      published: 'no',
    })
    expect(called).toBe(false)
  })

  it('refuses a file part of another chat', async () => {
    const { bot } = await mounted()
    const part: SentPart = { id: 'g:999:file:file-1', kind: 'file', time: 0 }
    await expect(
      bot.deletePart?.(part, handleOf(part, group)),
    ).rejects.toMatchObject({
      kind: 'invalid',
      published: 'no',
    })
  })
})

describe('message deletion', () => {
  it('recalls a group message and a private message by their own endpoints', async () => {
    const { bot } = await mounted()
    const calls: unknown[] = []
    bot.internal.recallGroupMessage = async (groupId, messageSeq) => {
      calls.push({ kind: 'group', groupId, messageSeq })
      return {}
    }
    bot.internal.recallPrivateMessage = async (userId, messageSeq) => {
      calls.push({ kind: 'private', userId, messageSeq })
      return {}
    }
    const groupPart: SentPart = {
      id: 'g:123456:7788',
      kind: 'message',
      time: 0,
    }
    await bot.deletePart?.(groupPart, handleOf(groupPart, group))
    const directPart: SentPart = { id: 'f:20002:12', kind: 'message', time: 0 }
    await bot.deletePart?.(directPart, handleOf(directPart, direct))
    expect(calls).toEqual([
      { kind: 'group', groupId: 123456, messageSeq: 7788 },
      { kind: 'private', userId: 20002, messageSeq: 12 },
    ])
  })

  it('refuses a message part of another chat', async () => {
    const { bot } = await mounted()
    const part: SentPart = { id: 'g:999:7788', kind: 'message', time: 0 }
    await expect(
      bot.deletePart?.(part, handleOf(part, group)),
    ).rejects.toMatchObject({
      kind: 'invalid',
      published: 'no',
    })
  })
})
