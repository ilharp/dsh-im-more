import { h } from '@deepseek-ai/cordis-plugin-im-core'
import { resolve } from 'node:path'
import { fileURLToPath, pathToFileURL } from 'node:url'
import { describe, expect, it } from 'vitest'
import { OneBotBot } from '../src/adapter.ts'
import { mountOneBot, recordActions } from './mount.ts'

/** A group target. */
const group = { chat: { id: 'group:200', type: 'group' as const } }
/** A direct target. */
const direct = { chat: { id: 'private:300', type: 'direct' as const } }
/** A local file source that is valid on the running platform. */
const localSource = pathToFileURL(resolve('report.pdf')).href

/** Use the adapter's real upload, which the mount helper stubs for determinism. */
function realUpload(bot: OneBotBot): void {
  bot.upload = OneBotBot.prototype.upload.bind(bot)
}

describe('outbound files', () => {
  it('uploads a local file by path in a group', async () => {
    const { ctx, bot } = await mountOneBot()
    realUpload(bot)
    const calls = recordActions(bot)
    const result = await bot.send(
      group,
      h('file', { src: localSource, name: 'report.pdf' }),
    )
    expect(calls.map((call) => call.action)).toEqual(['upload_group_file'])
    expect(calls[0]?.params).toEqual({
      group_id: 200,
      file: fileURLToPath(localSource),
      name: 'report.pdf',
    })
    expect(result.handle.parts[0]).toMatchObject({ kind: 'file' })
    expect(result.handle.parts[0]?.id).toMatch(/^onebot-file:/)
    await ctx.fiber.dispose()
  })

  it('downloads a remote file on the implementation before uploading it', async () => {
    const { ctx, bot } = await mountOneBot()
    realUpload(bot)
    const calls = recordActions(bot, (action) =>
      action === 'download_file' ? { file: '/impl/report.pdf' } : {},
    )
    await bot.send(group, h('file', { src: 'https://example.com/report.pdf' }))
    expect(calls.map((call) => call.action)).toEqual([
      'download_file',
      'upload_group_file',
    ])
    expect(calls[0]?.params).toEqual({ url: 'https://example.com/report.pdf' })
    expect(calls[1]?.params).toEqual({
      group_id: 200,
      file: '/impl/report.pdf',
      name: 'report.pdf',
    })
    await ctx.fiber.dispose()
  })

  it('uploads a private file with upload_private_file', async () => {
    const { ctx, bot } = await mountOneBot()
    realUpload(bot)
    const calls = recordActions(bot)
    await bot.send(direct, h('file', { src: localSource, name: 'report.pdf' }))
    expect(calls.map((call) => call.action)).toEqual(['upload_private_file'])
    expect(calls[0]?.params).toMatchObject({ user_id: 300, name: 'report.pdf' })
    await ctx.fiber.dispose()
  })

  it('takes the file name from the URL when the element has none', async () => {
    const { ctx, bot } = await mountOneBot()
    realUpload(bot)
    const calls = recordActions(bot, (action) =>
      action === 'download_file' ? { file: '/impl/a b.pdf' } : {},
    )
    await bot.send(
      group,
      h('file', { src: 'https://example.com/docs/a%20b.pdf' }),
    )
    expect(calls[1]?.params).toMatchObject({ name: 'a b.pdf' })
    await ctx.fiber.dispose()
  })

  it('never recalls a synthesized file id', async () => {
    const { ctx, bot } = await mountOneBot()
    realUpload(bot)
    const calls = recordActions(bot)
    await bot.send(group, h('file', { src: localSource, name: 'report.pdf' }))
    await bot.deletePart({ id: 'onebot-file:abc', kind: 'file', time: 0 })
    expect(calls.map((call) => call.action)).toEqual(['upload_group_file'])
    await ctx.fiber.dispose()
  })
})
