import type { Context } from '@deepseek-ai/cordis'
import {
  h,
  MemoryResourceCache,
  ResourceRef,
} from '@deepseek-ai/cordis-plugin-im-core'
import type { Target } from '@deepseek-ai/cordis-plugin-im-core'
import { afterEach, describe, expect, it } from 'vitest'
import { json, message, mountOnline } from './fixtures.ts'
import type { Call, Mounted } from './fixtures.ts'

const contexts: Context[] = []

afterEach(async () => {
  for (const ctx of contexts.splice(0)) await ctx.fiber.dispose()
})

function track(mounted: Mounted): Mounted {
  contexts.push(mounted.ctx)
  return mounted
}

function target(): Target {
  return { chat: { id: '200', type: 'group' } }
}

/** The `payload_json` of the last multipart POST. */
function payloadOf(call: Call): {
  attachments: { id: number; filename: string }[]
} {
  return JSON.parse(String(call.form!.get('payload_json'))) as {
    attachments: { id: number; filename: string }[]
  }
}

/** The bytes of the uploaded file of one POST. */
async function uploadedBytes(call: Call): Promise<Uint8Array> {
  const file = call.form!.get('files[0]') as File
  return new Uint8Array(await file.arrayBuffer())
}

/** Send one media source through the real upload path and return the POST it produced. */
async function sendSource(
  mounted: Mounted,
  source: string,
  tag: 'img' | 'file' = 'img',
): Promise<Call> {
  const before = mounted.calls.length
  await mounted.bot.send(
    target(),
    tag === 'img' ? h('img', { src: source }) : h('file', { src: source }),
  )
  const post = mounted.calls
    .slice(before)
    .find((call) => call.method === 'POST')
  expect(post?.form, `no multipart POST for ${source}`).toBeDefined()
  return post!
}

describe('inbound-independent upload path', () => {
  it('fetches an http source and names the upload after its type', async () => {
    const mounted = track(
      await mountOnline({
        answer: async (call) =>
          call.url.hostname === 'files.test'
            ? new Response('PNG', { headers: { 'content-type': 'image/png' } })
            : undefined,
      }),
    )
    const post = await sendSource(mounted, 'https://files.test/a.png')
    expect(await uploadedBytes(post)).toEqual(new TextEncoder().encode('PNG'))
    expect(payloadOf(post).attachments[0]!.filename).toMatch(
      /^image-[0-9a-f]{8}\.png$/,
    )
  })

  it('decodes a base64 data: source without the network', async () => {
    const mounted = track(await mountOnline())
    const post = await sendSource(mounted, 'data:image/png;base64,QUJD')
    expect(new TextDecoder().decode(await uploadedBytes(post))).toBe('ABC')
  })

  it('decodes a plain data: source', async () => {
    const mounted = track(await mountOnline())
    const post = await sendSource(
      mounted,
      'data:text/plain,hello%20world',
      'file',
    )
    expect(new TextDecoder().decode(await uploadedBytes(post))).toBe(
      'hello world',
    )
  })

  it('decodes a base64: source', async () => {
    const mounted = track(await mountOnline())
    const post = await sendSource(mounted, 'base64:QUJD', 'file')
    expect(new TextDecoder().decode(await uploadedBytes(post))).toBe('ABC')
  })

  it('prefers the name and the mime the element states over the fetched ones', async () => {
    const mounted = track(await mountOnline())
    const fetched = new TextEncoder().encode('bytes')
    const prepare = {
      target: target(),
      signal: new AbortController().signal,
      cache: new MemoryResourceCache(),
      fetch: async () => ({
        data: fetched,
        mime: 'image/png',
        name: 'server.png',
      }),
    }
    const withoutMeta = await mounted.bot.upload(
      new ResourceRef('image', 'https://example.com/a'),
      'scope',
      prepare,
    )
    expect(withoutMeta.key).toBe('server.png')
    expect(withoutMeta.extra).toEqual({ data: fetched, mime: 'image/png' })
    const withMeta = await mounted.bot.upload(
      new ResourceRef('file', 'https://example.com/b', {
        name: 'report.csv',
        mime: 'text/csv',
      }),
      'scope',
      prepare,
    )
    expect(withMeta.key).toBe('report.csv')
    expect(withMeta.extra).toEqual({ data: fetched, mime: 'text/csv' })
  })

  it('reads a satori: source through the attachment route, which re-reads the signed URL', async () => {
    const attachment = {
      id: 'att1',
      filename: 'shot.png',
      content_type: 'image/png',
      size: 3,
      width: 1,
      height: 1,
      url: 'https://cdn.test/att1?ex=1&is=2&hm=3',
      proxy_url: 'https://media.test/att1',
    }
    const mounted = track(
      await mountOnline({
        answer: async (call) => {
          if (call.path === '/channels/200/messages/900')
            return json(message({ attachments: [attachment] }))
          if (call.url.hostname === 'cdn.test') {
            return new Response('CDN', {
              headers: { 'content-type': 'image/png' },
            })
          }
          return undefined
        },
      }),
    )
    const source = mounted.bot.getInternalUrl('/attachments/200/900/att1')
    expect(source).toBe('satori:discord/10001/attachments/200/900/att1')
    const post = await sendSource(mounted, source)
    expect(new TextDecoder().decode(await uploadedBytes(post))).toBe('CDN')
  })

  it('resolves a dry run to a key without uploading anything', async () => {
    const mounted = track(await mountOnline())
    let uploads = 0
    mounted.bot.upload = async () => {
      uploads += 1
      return { key: 'never.png', extra: { data: new Uint8Array([1]) } }
    }
    const result = await mounted.bot.render(
      target(),
      h('img', { src: 'https://example.com/a.png' }),
    )
    const file = (
      result.payloads[0] as { files: { name: string; data?: unknown }[] }
    ).files[0]!
    expect(file.name).toBe('dryrun:image:https://example.com/a.png')
    expect(file.data).toBeUndefined()
    expect(uploads).toBe(0)
  })

  it('imposes no size limit of its own on the bytes it carries', async () => {
    const mounted = track(await mountOnline())
    const bytes = new Uint8Array(256 * 1_024).fill(7)
    const source = `data:application/octet-stream;base64,${Buffer.from(bytes).toString('base64')}`
    const post = await sendSource(mounted, source, 'file')
    const uploaded = await uploadedBytes(post)
    expect(uploaded.byteLength).toBe(bytes.byteLength)
    expect(uploaded[0]).toBe(7)
  })
})
