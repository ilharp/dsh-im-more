import type { Context } from '@deepseek-ai/cordis'
import { createResourceFetcher } from '@deepseek-ai/cordis-plugin-im-core'
import type {
  SendContext,
  SentPart,
  Target,
} from '@deepseek-ai/cordis-plugin-im-core'
import { renderContent } from '@deepseek-ai/cordis-plugin-im-core/testing'
import { h } from '@deepseek-ai/satori-element'
import type { Fragment } from '@deepseek-ai/satori-element'
import nodemailer from 'nodemailer'
import type { Transport } from 'nodemailer'
import { afterEach, describe, expect, it } from 'vitest'
import type { MailPayload } from '../src/adapter.ts'
import { mountMail } from './mount.ts'

const contexts: Context[] = []

afterEach(async () => {
  for (const ctx of contexts.splice(0)) await ctx.fiber.dispose()
})

/** A direct chat with a real address. */
const DIRECT: Target = {
  chat: { id: 'private:alice@example.org', type: 'direct' },
}

/** Value of one header line of the raw MIME. */
function headerOf(raw: string, name: string): string | undefined {
  const line = raw
    .split('\r\n')
    .find((candidate) => candidate.startsWith(`${name}: `))
  return line?.slice(name.length + 2)
}

/** The reply context an inbound message would carry. */
const REFERRER = {
  address: 'alice@example.org',
  messageId: '<orig@example.org>',
  subject: 'hello',
  references: ['<root@example.org>'],
  uid: 12,
  mailbox: 'INBOX',
}

/** A transport that refuses every message without touching the network. */
class RefusingTransport implements Transport<{ messageId: string }> {
  readonly name = 'refusing'
  readonly version = '1'

  send(
    _mail: Parameters<Transport<{ messageId: string }>['send']>[0],
    callback: (error: Error | null, info: { messageId: string }) => void,
  ): void {
    callback(new Error('connection refused'), { messageId: '' })
  }

  async verify(): Promise<true> {
    return true
  }
}

interface Harness {
  bot: Awaited<ReturnType<typeof mountMail>>['bot']
  ctx: Context
  /** Raw MIME of every message the transport produced. */
  raw: string[]
  /** The live stream transporter (captures raw MIME). */
  transporter: ReturnType<typeof nodemailer.createTransport>
  /** Make the next `sendMail` answer without a Message-ID. */
  forceNoId: () => void
}

/** Mount a bot whose SMTP transport is nodemailer's real `streamTransport`, capturing the raw MIME. */
async function harness(): Promise<Harness> {
  const { ctx, bot } = await mountMail({}, { deterministicUpload: false })
  contexts.push(ctx)
  const transporter = nodemailer.createTransport({
    streamTransport: true,
    buffer: true,
  })
  const original = transporter.sendMail.bind(transporter)
  type Options = Parameters<typeof original>[0]
  const raw: string[] = []
  let noId = false
  transporter.sendMail = async (options: Options) => {
    const info = await original(options)
    raw.push((info.message as Buffer).toString())
    return noId ? { ...info, messageId: '' } : info
  }
  bot.internal.transporter = transporter
  return {
    bot,
    ctx,
    raw,
    transporter,
    forceNoId: () => {
      noId = true
    },
  }
}

/** Render one tree for the target and publish it through `sendPayload`. */
async function publish(
  run: Harness,
  content: Fragment,
  target: Target = DIRECT,
): Promise<{ payload: MailPayload; part: SentPart; raw: string }> {
  const rendered = await renderContent(run.bot, content, {
    target,
    mode: run.bot.modes.html,
    fetch: createResourceFetcher(run.ctx),
  })
  const payload = rendered.payloads[0] as MailPayload
  const context: SendContext = { index: 0, options: {}, previous: [] }
  const part = await run.bot.sendPayload(payload, target, context)
  return { payload, part, raw: run.raw.at(-1) ?? '' }
}

/** Render one tree without publishing it (payload-level assertions). */
async function render(
  run: Harness,
  content: Fragment,
  target: Target = DIRECT,
): Promise<MailPayload> {
  const rendered = await renderContent(run.bot, content, {
    target,
    mode: run.bot.modes.html,
    fetch: createResourceFetcher(run.ctx),
  })
  return rendered.payloads[0] as MailPayload
}

describe('outbound sending', () => {
  it('addresses the direct chat by stripping the private: prefix', async () => {
    const run = await harness()
    const { raw } = await publish(run, 'hello')
    expect(headerOf(raw, 'To')).toBe('alice@example.org')
  })

  it('answers Reply-To instead of the chat address when the referrer names one', async () => {
    const run = await harness()
    const target: Target = {
      ...DIRECT,
      referrer: { ...REFERRER, replyTo: 'noreply@example.org' },
    }
    const { raw } = await publish(run, 'hello', target)
    expect(headerOf(raw, 'To')).toBe('noreply@example.org')
  })

  it('prefixes the answered subject with Re:', async () => {
    const run = await harness()
    const target: Target = { ...DIRECT, referrer: REFERRER }
    const { raw } = await publish(run, 'hello', target)
    expect(headerOf(raw, 'Subject')).toBe('Re: hello')
  })

  it('falls back to the configured subject without a referrer', async () => {
    const run = await harness()
    const { raw } = await publish(run, 'hello')
    expect(headerOf(raw, 'Subject')).toBe('Koishi')
  })

  it('keeps In-Reply-To but drops References when the answered message is not stored', async () => {
    const run = await harness()
    const { payload, raw } = await publish(
      run,
      h(
        'message',
        {},
        h('quote', { id: '<orig@example.org>' }),
        h('p', 'hello'),
      ),
      DIRECT,
    )
    expect(payload.inReplyTo).toBe('<orig@example.org>')
    expect(headerOf(raw, 'In-Reply-To')).toBe('<orig@example.org>')
    expect(headerOf(raw, 'References')).toBeUndefined()
  })

  it('appends the quoted id to the referrer chain', async () => {
    const run = await harness()
    const target: Target = { ...DIRECT, referrer: REFERRER }
    const { payload, raw } = await publish(
      run,
      h(
        'message',
        {},
        h('quote', { id: '<orig@example.org>' }),
        h('p', 'hello'),
      ),
      target,
    )
    expect(payload.references).toEqual([
      '<root@example.org>',
      '<orig@example.org>',
    ])
    expect(headerOf(raw, 'References')).toBe(
      '<root@example.org> <orig@example.org>',
    )
  })

  it('reports the generated Message-ID as the sent part id', async () => {
    const run = await harness()
    const { part, raw } = await publish(run, 'hello')
    expect(part.kind).toBe('message')
    expect(headerOf(raw, 'Message-ID')).toBe(part.id)
    expect(part.id.startsWith('<')).toBe(true)
  })

  it('sends a <pre>-wrapped HTML part and an unescaped text part', async () => {
    const run = await harness()
    const { raw } = await publish(run, h('p', 'a < b'))
    expect(raw).toContain('Content-Type: multipart/alternative')
    expect(raw).toContain('<pre><p>a &lt; b</p></pre>')
    expect(raw).toContain('a < b\n\n')
  })

  it('sends an empty body for a media-only message', async () => {
    const run = await harness()
    const { payload, raw } = await publish(
      run,
      h('file', { src: 'data:application/pdf;base64,JVBERi0=' }),
    )
    expect(payload.html).toBe('<pre></pre>')
    expect(payload.text).toBe('')
    expect(raw).toContain('<pre></pre>')
  })

  it('marks a missing Message-ID as a published outcome with an unknown id', async () => {
    const run = await harness()
    run.forceNoId()
    await expect(publish(run, 'hello')).rejects.toMatchObject({
      name: 'PlatformError',
      kind: 'invalid',
      published: 'unknown',
    })
  })

  it('keeps the attachment order with cid for inline media and none for files', async () => {
    const run = await harness()
    const { payload, raw } = await publish(
      run,
      h(
        'message',
        {},
        h('img', { src: 'data:image/png;base64,AAAA' }),
        h('file', {
          src: 'data:application/pdf;base64,JVBERi0=',
          name: 'report.pdf',
        }),
      ),
    )
    expect(payload.attachments).toHaveLength(2)
    const [image, file] = payload.attachments
    expect(image?.cid).toBeDefined()
    expect(image?.contentType).toBe('image/png')
    expect(file?.cid).toBeUndefined()
    expect(file?.filename).toBe('report.pdf')
    expect(file?.contentType).toBe('application/pdf')
    expect(raw).toContain('Content-Type: multipart/related')
    expect(raw).toContain(`Content-ID: <${image?.cid}>`)
    expect(raw).toContain('Content-Disposition: inline')
    expect(raw).toContain(
      'Content-Disposition: attachment; filename=report.pdf',
    )
    expect(raw.indexOf('image/png')).toBeGreaterThan(-1)
    expect(raw.indexOf('application/pdf')).toBeGreaterThan(
      raw.indexOf('image/png'),
    )
  })

  it('releases staged bytes only after the server accepted the message', async () => {
    const run = await harness()
    const payload = await render(
      run,
      h('img', { src: 'data:image/png;base64,AAAA' }),
    )
    const key = payload.attachments[0]!.key
    expect(run.bot.staging.get(key)).toBeDefined()
    await run.bot.sendPayload(payload, DIRECT, {
      index: 0,
      options: {},
      previous: [],
    })
    expect(run.bot.staging.get(key)).toBeUndefined()
  })

  it('keeps staged bytes when the send fails, so a retry finds them', async () => {
    const run = await harness()
    const payload = await render(
      run,
      h('img', { src: 'data:image/png;base64,AAAA' }),
    )
    run.bot.internal.transporter = nodemailer.createTransport(
      new RefusingTransport(),
    )
    await expect(
      run.bot.sendPayload(payload, DIRECT, {
        index: 0,
        options: {},
        previous: [],
      }),
    ).rejects.toThrow('connection refused')
    expect(run.bot.staging.get(payload.attachments[0]!.key)).toBeDefined()
  })

  it('does not strip an existing Re: prefix from the answered subject', async () => {
    const run = await harness()
    const target: Target = {
      ...DIRECT,
      referrer: { ...REFERRER, subject: 'Re: hello' },
    }
    const { raw } = await publish(run, 'hello', target)
    expect(headerOf(raw, 'Subject')).toBe('Re: Re: hello')
  })

  it('refuses a thread-chat target before producing any mail', async () => {
    const run = await harness()
    await expect(
      run.bot.send(
        { chat: { id: DIRECT.chat.id, type: 'thread' } },
        h('p', 'hello'),
      ),
    ).rejects.toMatchObject({ kind: 'invalid', published: 'no' })
    expect(run.raw).toHaveLength(0)
    expect(run.bot.threadChat).toBeUndefined()
  })
})
