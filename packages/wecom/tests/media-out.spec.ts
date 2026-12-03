import type { Context } from '@deepseek-ai/cordis'
import {
  MemoryResourceCache,
  ResourceRef,
} from '@deepseek-ai/cordis-plugin-im-core'
import type { PrepareContext } from '@deepseek-ai/cordis-plugin-im-core'
import { h } from '@deepseek-ai/satori-element'
import { afterEach, describe, expect, it } from 'vitest'
import { MEDIA_LIFETIME_MS, mediaTypeOf, uploadMedia } from '../src/index.ts'
import type { WecomPayload } from '../src/index.ts'
import {
  answering,
  bodyOf,
  callsTo,
  formOf,
  hookApi,
  jsonAnswer,
  mountWecom,
  payloadsOf,
  renderMarkdown,
  TARGET,
} from './mount.ts'
import type { ApiCall } from './mount.ts'

const contexts: Context[] = []

afterEach(async () => {
  for (const ctx of contexts.splice(0)) await ctx.fiber.dispose()
})

const GET_TOKEN = '/cgi-bin/gettoken'
const UPLOAD = '/cgi-bin/media/upload'
const SEND = '/cgi-bin/message/send'

/** The platform stand-in: a token, an upload and a send that always succeed. */
function platform(createdAt = 1_700_000_000) {
  return answering({
    [GET_TOKEN]: () =>
      jsonAnswer({ errcode: 0, access_token: 'token-1', expires_in: 7_200 }),
    [UPLOAD]: (call) =>
      jsonAnswer({
        errcode: 0,
        type: call.query.get('type'),
        media_id: 'media-1',
        created_at: createdAt,
      }),
    [SEND]: () => jsonAnswer({ errcode: 0, msgid: 'msg-1' }),
  })
}

/** One message send body of the recorded calls. */
function sendBody(call: ApiCall): Record<string, unknown> {
  return bodyOf(call)
}

describe('media message types', () => {
  it('maps audio to voice and the other three resource kinds to their own msgtype', async () => {
    const rendered = await renderMarkdown([
      h('img', { src: 'https://example.com/a.png' }),
      h('audio', { src: 'https://example.com/a.opus', name: 'a.opus' }),
      h('video', { src: 'https://example.com/a.mp4', name: 'a.mp4' }),
      h('file', { src: 'https://example.com/a.pdf', name: 'a.pdf' }),
    ])
    const payloads = payloadsOf(rendered)
    expect(payloads.map((payload) => payload.msgtype)).toEqual([
      'image',
      'voice',
      'video',
      'file',
    ])
    expect(
      payloads.map((payload) =>
        payload.msgtype === 'video' ? payload.video.title : undefined,
      ),
    ).toEqual([undefined, undefined, 'a.mp4', undefined])
  })

  it('names the upload type after the resource kind', () => {
    expect(mediaTypeOf('image')).toBe('image')
    expect(mediaTypeOf('audio')).toBe('voice')
    expect(mediaTypeOf('video')).toBe('video')
    expect(mediaTypeOf('file')).toBe('file')
  })
})

describe('the three-step upload', () => {
  it('uploads each kind under its platform type and sends the returned media id', async () => {
    const { ctx, bot } = await mountWecom({}, { realUpload: true })
    contexts.push(ctx)
    const calls = hookApi(ctx, platform())
    const sources = [
      h('img', { src: 'data:image/png;base64,iVBORw0KGgo=' }),
      h('audio', { src: 'data:audio/amr;base64,IyFBTVI=' }),
      h('video', { src: 'data:video/mp4;base64,AAAA' }),
      h('file', { src: 'data:application/pdf;base64,JVBERi0=' }),
    ]
    for (const content of sources) {
      await bot.send(TARGET, content)
    }
    expect(
      callsTo(calls, UPLOAD).map((call) => call.query.get('type')),
    ).toEqual(['image', 'voice', 'video', 'file'])
    expect(callsTo(calls, SEND).map((call) => sendBody(call).msgtype)).toEqual([
      'image',
      'voice',
      'video',
      'file',
    ])
    expect(sendBody(callsTo(calls, SEND)[0]!)).toEqual({
      touser: TARGET.chat.id,
      agentid: 218,
      msgtype: 'image',
      image: { media_id: 'media-1' },
    })
  })

  it('posts one multipart part under the field name media, with the file name and MIME type', async () => {
    const { ctx, bot } = await mountWecom({}, { realUpload: true })
    contexts.push(ctx)
    const calls = hookApi(ctx, platform())
    await bot.send(
      TARGET,
      h('file', {
        src: 'data:application/pdf;base64,JVBERi0=',
        name: 'report.pdf',
      }),
    )
    const form = formOf(callsTo(calls, UPLOAD)[0]!)
    const media = form.get('media') as File
    expect(typeof media.arrayBuffer).toBe('function')
    expect(media.name).toBe('report.pdf')
    expect(media.size).toBe(Buffer.from('JVBERi0=', 'base64').byteLength)
    expect(media.type).toBe('application/pdf')
  })

  it('carries the three-day media lifetime so the cache re-uploads after it', async () => {
    const { ctx, bot } = await mountWecom({}, { realUpload: true })
    contexts.push(ctx)
    hookApi(ctx, platform(1_700_000_000))
    const context: PrepareContext = {
      target: TARGET,
      signal: new AbortController().signal,
      cache: new MemoryResourceCache(),
      fetch: async (src) => ({
        data: Buffer.from(src),
        mime: 'image/png',
        name: 'a.png',
      }),
    }
    const resolved = await uploadMedia(
      bot,
      new ResourceRef('image', 'https://example.com/a.png'),
      context,
    )
    expect(resolved.key).toBe('media-1')
    expect(resolved.expiresAt).toBe(1_700_000_000 * 1_000 + MEDIA_LIFETIME_MS)
    expect(resolved.extra).toMatchObject({
      type: 'image',
      name: 'a.png',
      mime: 'image/png',
    })
  })

  it('scopes uploads to the bot, because a media id is application-level', async () => {
    const { ctx, bot } = await mountWecom()
    contexts.push(ctx)
    expect(bot.resourceScope(TARGET, 'image')).toBe('wecom:218')
    expect(
      bot.resourceScope({ chat: { id: 'other', type: 'direct' } }, 'file'),
    ).toBe('wecom:218')
  })

  it('classifies a refused upload as a platform refusal with nothing published', async () => {
    const { ctx, bot } = await mountWecom({}, { realUpload: true })
    contexts.push(ctx)
    hookApi(
      ctx,
      answering({
        [GET_TOKEN]: () =>
          jsonAnswer({
            errcode: 0,
            access_token: 'token-1',
            expires_in: 7_200,
          }),
        [UPLOAD]: () =>
          jsonAnswer({ errcode: 40007, errmsg: 'invalid media_id' }),
      }),
    )
    await expect(
      bot.send(TARGET, h('img', { src: 'data:image/png;base64,iVBORw0KGgo=' })),
    ).rejects.toMatchObject({
      name: 'PlatformError',
      kind: 'invalid',
      published: 'no',
    })
  })

  it('passes a dry-run key through serialize unchanged', async () => {
    const { ctx, bot } = await mountWecom()
    contexts.push(ctx)
    const rendered = await bot.render(
      TARGET,
      h('img', { src: 'https://example.com/a.png' }),
    )
    const payload = rendered.payloads[0] as {
      msgtype: string
      image: { media_id: string }
    }
    expect(payload.msgtype).toBe('image')
    expect(payload.image.media_id).toBe(
      'dryrun:image:https://example.com/a.png',
    )
  })
})
