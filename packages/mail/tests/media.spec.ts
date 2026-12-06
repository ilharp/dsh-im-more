import { Context } from '@deepseek-ai/cordis'
import { Satori } from '@deepseek-ai/cordis-plugin-im-core'
import type { PrepareContext } from '@deepseek-ai/cordis-plugin-im-core'
import { renderContent } from '@deepseek-ai/cordis-plugin-im-core/testing'
import { h } from '@deepseek-ai/satori-element'
import { simpleParser } from 'mailparser'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { Config, decodeMessage, MailBot, MediaStaging } from '../src/adapter.ts'
import type { MailPayload } from '../src/adapter.ts'
import { FakeImap } from './fakeImap.ts'
import { ATTACH_MAIL } from './fixtures.ts'
import { BASE_CONFIG, DIRECT_TARGET, mountMail } from './mount.ts'

vi.mock('node-imap', async () => ({
  default: (await import('./fakeImap.ts')).FakeImap,
}))
vi.mock('nodemailer', async () => ({
  createTransport: (await import('./nodemailerMock.ts')).createTransport,
}))

const contexts: Context[] = []

afterEach(async () => {
  for (const ctx of contexts.splice(0)) await ctx.fiber.dispose()
})

/** Mount a connected bot over the fake mailbox with one stored message. */
async function mountConnected(
  raw: string,
  uid = 21,
): Promise<{ ctx: Context; bot: MailBot; imap: FakeImap }> {
  FakeImap.reset()
  const ctx = new Context()
  contexts.push(ctx)
  await ctx.plugin(Satori)
  await ctx.plugin(MailBot, Config(BASE_CONFIG))
  const bot = ctx.bots.find(
    (candidate) => candidate.id === 'mail:bot@example.com',
  ) as MailBot
  const imap = FakeImap.last()
  // Let the startup scan finish, so the message below is fetched by the route and not by a scan.
  await new Promise((resolve) => setTimeout(resolve, 20))
  imap.mails.push({ uid, raw })
  imap.fetches.length = 0
  return { ctx, bot, imap }
}

/** Call the attachment route directly (the same callback the `satori:` URL reaches). */
async function serve(
  bot: MailBot,
  path: string,
  query = 'box=INBOX',
): Promise<Response> {
  const response = bot._internalRouter.handle(
    bot,
    new Request(`http://internal${path}?${query}`),
    path,
    new URLSearchParams(query),
  )
  if (response === undefined)
    throw new Error('the attachment route did not match')
  return response
}

describe('inbound media routing', () => {
  it('addresses an attachment by mailbox, uid and index', async () => {
    const { ctx, bot } = await mountMail()
    contexts.push(ctx)
    const mail = await simpleParser(ATTACH_MAIL)
    const message = decodeMessage(bot, mail, {
      uid: 21,
      mailbox: 'INBOX',
      size: 1,
    })
    expect(message).toBeDefined()
    const elements = JSON.stringify(message?.content)
    expect(elements).toContain(
      'satori:mail/bot@example.com/messages/21/attachments/0?box=INBOX',
    )
    expect(elements).toContain(
      'satori:mail/bot@example.com/messages/21/attachments/1?box=INBOX',
    )
    expect(elements).not.toContain('uidvalidity')
  })

  it('serves the bytes of an attachment', async () => {
    const raw = ATTACH_MAIL
    const { bot } = await mountConnected(raw)
    const response = await serve(bot, '/messages/21/attachments/0')
    expect(response.status).toBe(200)
    const bytes = new Uint8Array(await response.arrayBuffer())
    expect(Buffer.from(bytes).toString('base64')).toBe('iVBORw0KGgo=')
  })

  it('passes the content type and disposition of the attachment through', async () => {
    const { bot } = await mountConnected(ATTACH_MAIL)
    const response = await serve(bot, '/messages/21/attachments/1')
    expect(response.headers.get('content-type')).toBe('application/pdf')
    expect(response.headers.get('content-disposition')).toBe(
      'attachment; filename="report.pdf"',
    )
  })

  it('refuses another mailbox with 404', async () => {
    const { bot } = await mountConnected(ATTACH_MAIL)
    const response = await serve(
      bot,
      '/messages/21/attachments/0',
      'box=Archive',
    )
    expect(response.status).toBe(404)
  })

  it('answers 404 for a message the mailbox no longer holds', async () => {
    const { bot } = await mountConnected(ATTACH_MAIL)
    const response = await serve(bot, '/messages/999/attachments/0')
    expect(response.status).toBe(404)
  })

  it('answers 404 for an attachment index that does not exist', async () => {
    const { bot } = await mountConnected(ATTACH_MAIL)
    const response = await serve(bot, '/messages/21/attachments/5')
    expect(response.status).toBe(404)
  })

  it('answers 502 when the mailbox fails', async () => {
    const { bot, imap } = await mountConnected(ATTACH_MAIL)
    imap.fetchError = new Error('mailbox unavailable')
    const response = await serve(bot, '/messages/21/attachments/0')
    expect(response.status).toBe(502)
  })

  it('answers 400 for invalid route parameters', async () => {
    const { bot } = await mountConnected(ATTACH_MAIL)
    expect((await serve(bot, '/messages/abc/attachments/0')).status).toBe(400)
    expect((await serve(bot, '/messages/21/attachments/-1')).status).toBe(400)
  })

  it('fetches a message only once for several of its attachments', async () => {
    const { bot, imap } = await mountConnected(ATTACH_MAIL)
    await serve(bot, '/messages/21/attachments/0')
    await serve(bot, '/messages/21/attachments/1')
    expect(imap.fetches).toHaveLength(1)
  })
})

describe('outbound media', () => {
  /** A fetch that records every source it is asked for. */
  function recordingFetch(): {
    fetch: PrepareContext['fetch']
    calls: string[]
  } {
    const calls: string[] = []
    const fetch: PrepareContext['fetch'] = async (src) => {
      calls.push(src)
      return { data: new TextEncoder().encode('bytes'), mime: 'image/png' }
    }
    return { fetch, calls }
  }

  /** Render content with the real staging upload and a recording fetch. */
  async function render(content: Parameters<typeof renderContent>[1]) {
    const { ctx, bot } = await mountMail({}, { deterministicUpload: false })
    contexts.push(ctx)
    const recorder = recordingFetch()
    const rendered = await renderContent(bot, content, {
      target: DIRECT_TARGET,
      mode: bot.modes.html,
      fetch: recorder.fetch,
    })
    return {
      payload: rendered.payloads[0] as MailPayload,
      fetch: recorder,
      bot,
    }
  }

  it('leaves an http(s) image as a remote reference instead of downloading it', async () => {
    const { payload, fetch } = await render(
      h('p', h('img', { src: 'https://example.org/a.png' })),
    )
    expect(fetch.calls).toEqual([])
    expect(payload.attachments).toEqual([])
    expect(payload.html).toContain('<img src="https://example.org/a.png">')
  })

  it('downloads data:, file: and satori: sources into cid attachments', async () => {
    const { payload, fetch } = await render(
      h(
        'message',
        {},
        h('img', { src: 'data:image/png;base64,AAAA' }),
        h('img', { src: 'file:///tmp/a.png' }),
        h('img', {
          src: 'satori:mail/bot@example.com/messages/1/attachments/0?box=INBOX',
        }),
      ),
    )
    expect(fetch.calls).toHaveLength(3)
    expect(payload.attachments).toHaveLength(3)
    for (const attachment of payload.attachments) {
      expect(attachment.cid).toBeDefined()
      expect(payload.html).toContain(`<img src="cid:${attachment.cid}">`)
    }
  })

  it('expires staged bytes after the TTL and evicts the oldest over the byte cap', () => {
    vi.useFakeTimers()
    vi.setSystemTime(0)
    const staging = new MediaStaging(1_000, 10)
    const first = staging.stage({ data: new Uint8Array(4), name: 'a' })
    expect(staging.get(first.key)).toBeDefined()
    vi.setSystemTime(1_001)
    expect(staging.get(first.key)).toBeUndefined()

    const bounded = new MediaStaging(60_000, 6)
    const oldest = bounded.stage({ data: new Uint8Array(4), name: 'old' })
    const newest = bounded.stage({ data: new Uint8Array(4), name: 'new' })
    expect(bounded.get(oldest.key)).toBeUndefined()
    expect(bounded.get(newest.key)).toBeDefined()
    vi.useRealTimers()
  })
})
