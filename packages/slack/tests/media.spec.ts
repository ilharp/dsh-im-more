import type { Context } from '@deepseek-ai/cordis'
import { describe, expect, it } from 'vitest'
import { decodeMessage } from '../src/adapter.ts'
import { answering, hookApi, jsonAnswer, mountSlack } from './mount.ts'

/** One attachment as a message carries it. */
function attachment(mimetype: string, name = 'a.bin') {
  return { id: 'F1', mimetype, name, title: null }
}

/** The elements of a message that carries one attachment. */
function elementsOf(
  bot: Awaited<ReturnType<typeof mountSlack>>['bot'],
  files: unknown[],
) {
  const message = decodeMessage(bot, {
    ts: '1750000000.000100',
    files: files as never,
  })
  return message.content.children.flatMap((node) =>
    node.type === 'p' ? node.children : [node],
  )
}

describe('inbound attachments', () => {
  it('serves an image from the bot route instead of url_private', async () => {
    const { ctx, bot } = await mountSlack()
    expect(elementsOf(bot, [attachment('image/png')])).toMatchObject([
      { type: 'img', attrs: { src: 'satori:slack/U0BOT/files/F1' } },
    ])
    await ctx.fiber.dispose()
  })

  it('maps an audio file to audio rather than video', async () => {
    const { ctx, bot } = await mountSlack()
    const elements = elementsOf(bot, [attachment('audio/ogg')])
    expect(elements[0]).toMatchObject({ type: 'audio' })
    expect(elements[0]!.type).not.toBe('video')
    await ctx.fiber.dispose()
  })

  it('maps a video file to video', async () => {
    const { ctx, bot } = await mountSlack()
    expect(elementsOf(bot, [attachment('video/mp4')])).toMatchObject([
      { type: 'video' },
    ])
    await ctx.fiber.dispose()
  })

  it('maps anything else to a file with its name', async () => {
    const { ctx, bot } = await mountSlack()
    expect(
      elementsOf(bot, [attachment('application/pdf', 'report.pdf')]),
    ).toMatchObject([
      {
        type: 'file',
        attrs: { src: 'satori:slack/U0BOT/files/F1', name: 'report.pdf' },
      },
    ])
    await ctx.fiber.dispose()
  })
})

/** Resolve one `satori:` file route the way the host does. */
async function route(
  ctx: Context,
  bot: Awaited<ReturnType<typeof mountSlack>>['bot'],
): Promise<Response> {
  return await ctx.satori.handleInternalRoute(
    new Request(bot.getInternalUrl('/files/F1')),
  )
}

describe('the satori file route', () => {
  it('fetches the file with the bot token and streams it back', async () => {
    const { ctx, bot } = await mountSlack()
    const calls = hookApi(
      ctx,
      answering({
        '/api/files.info': () =>
          jsonAnswer({
            ok: true,
            file: {
              url_private: 'https://files.slack.com/files-pri/T1-F1/pic.png',
            },
          }),
        '/files-pri/T1-F1/pic.png': () =>
          new Response(new Uint8Array([1, 2, 3]), {
            headers: { 'content-type': 'image/png' },
          }),
      }),
    )
    const response = await route(ctx, bot)
    expect(response.status).toBe(200)
    expect(response.headers.get('content-type')).toBe('image/png')
    expect(new Uint8Array(await response.arrayBuffer())).toEqual(
      new Uint8Array([1, 2, 3]),
    )
    expect(calls[1]!.headers.get('authorization')).toBe('Bearer xoxb-test')
    await ctx.fiber.dispose()
  })

  it('refuses a remote file and never sends the token to its host', async () => {
    const { ctx, bot } = await mountSlack()
    const calls = hookApi(ctx, () =>
      jsonAnswer({
        ok: true,
        file: { url_private: 'https://cdn.example.com/pic.png' },
      }),
    )
    const response = await route(ctx, bot)
    expect(response.status).toBe(502)
    expect(calls.map((call) => call.path)).toEqual(['/api/files.info'])
    await ctx.fiber.dispose()
  })

  it('refuses a host that only looks like a Slack host', async () => {
    const { ctx, bot } = await mountSlack()
    const calls = hookApi(ctx, () =>
      jsonAnswer({
        ok: true,
        file: { url_private: 'https://files.slack.com.evil.example/pic.png' },
      }),
    )
    const response = await route(ctx, bot)
    expect(response.status).toBe(502)
    expect(calls.map((call) => call.path)).toEqual(['/api/files.info'])
    await ctx.fiber.dispose()
  })

  it('answers 502 when files.info refuses the file', async () => {
    const { ctx, bot } = await mountSlack()
    hookApi(ctx, () => jsonAnswer({ ok: false, error: 'file_not_found' }))
    const response = await route(ctx, bot)
    expect(response.status).toBe(502)
    await ctx.fiber.dispose()
  })
})
