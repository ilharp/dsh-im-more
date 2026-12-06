import { Context } from '@deepseek-ai/cordis'
import Http from '@deepseek-ai/cordis-plugin-http'
import { Satori, Status } from '@deepseek-ai/cordis-plugin-im-core'
import { mkdtemp, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { describe, expect, it, vi } from 'vitest'
import { TelegramApiError } from '../src/errors.ts'
import { Config, TelegramBot } from '../src/adapter.ts'
import type { TelegramConfig } from '../src/adapter.ts'

/** Answer every Bot API call the polling startup makes. */
function answer(url: URL): Response {
  const method = url.pathname.split('/').pop() ?? ''
  const result = (() => {
    switch (method) {
      case 'getMe':
        return {
          id: 123456,
          is_bot: true,
          first_name: 'Bot',
          username: 'dsh_bot',
        }
      case 'getWebhookInfo':
        return {
          url: '',
          has_custom_certificate: false,
          pending_update_count: 0,
        }
      case 'getUpdates':
        return []
      default:
        return true
    }
  })()
  return new Response(JSON.stringify({ ok: true, result }), {
    headers: { 'content-type': 'application/json' },
  })
}

describe('plugin lifecycle', () => {
  it('loads as a service, resolves identity and starts polling', async () => {
    const ctx = new Context()
    await ctx.plugin(Http)
    await ctx.plugin(Satori)
    ctx.on('http/fetch', (url) => {
      if (!url.pathname.includes('/bot123456:secret/'))
        throw new Error(`unexpected request ${url.href}`)
      return Promise.resolve(answer(url))
    })
    await ctx.plugin(
      TelegramBot,
      Config({ token: '123456:secret' } as TelegramConfig),
    )
    const bot = ctx.bots.find(
      (candidate) => candidate.id === 'telegram:123456',
    ) as TelegramBot | undefined
    expect(bot).toBeDefined()
    expect(bot?.selfId).toBe('123456')
    expect(bot?.status).toBe(Status.ONLINE)
    await ctx.fiber.dispose()
  })

  it('applies its schema to the raw config a profile row supplies', async () => {
    const ctx = new Context()
    await ctx.plugin(Http)
    await ctx.plugin(Satori)
    ctx.on('http/fetch', (url) => {
      if (!url.pathname.includes('/bot123456:secret/'))
        throw new Error(`unexpected request ${url.href}`)
      return Promise.resolve(answer(url))
    })
    // A Loader row hands over the patch config as written: only the class's static
    // `Config` turns it into a complete config, so this call must not pre-normalize.
    await ctx.plugin(TelegramBot, { token: '123456:secret' } as TelegramConfig)
    const bot = ctx.bots.find(
      (candidate) => candidate.id === 'telegram:123456',
    ) as TelegramBot | undefined
    expect(bot?.config.transport).toBe('polling')
    expect(bot?.config.files).toEqual({ local: false })
    expect(bot?.config.polling.mediaGroupWindowMs).toBe(1_200)
    expect(bot?.status).toBe(Status.ONLINE)
    await ctx.fiber.dispose()
  })

  it('exposes the vendored Bot API surface on bot.internal', async () => {
    const ctx = new Context()
    await ctx.plugin(Http)
    await ctx.plugin(Satori)
    ctx.on('http/fetch', (url) => {
      if (!url.pathname.includes('/bot123456:secret/'))
        throw new Error(`unexpected request ${url.href}`)
      return Promise.resolve(answer(url))
    })
    await ctx.plugin(
      TelegramBot,
      Config({ token: '123456:secret' } as TelegramConfig),
    )
    const bot = ctx.bots.find(
      (candidate) => candidate.id === 'telegram:123456',
    ) as TelegramBot | undefined
    expect(typeof bot?.internal.getMe).toBe('function')
    await expect(bot?.internal.getMe()).resolves.toMatchObject({
      id: 123456,
      username: 'dsh_bot',
    })
    await ctx.fiber.dispose()
  })

  it('logs and keeps the bot offline when getMe fails during connect', async () => {
    const ctx = new Context()
    await ctx.plugin(Http)
    await ctx.plugin(Satori)
    const errors = vi.spyOn(ctx.logger, 'error')
    ctx.on('http/fetch', () =>
      Promise.resolve(
        new Response(
          JSON.stringify({
            ok: false,
            error_code: 401,
            description: 'Unauthorized',
          }),
          { headers: { 'content-type': 'application/json' } },
        ),
      ),
    )
    await ctx.plugin(
      TelegramBot,
      Config({ token: '123456:secret' } as TelegramConfig),
    )
    const bot = ctx.bots.find(
      (candidate) => candidate.id === 'telegram:123456',
    ) as TelegramBot | undefined
    expect(bot?.status).toBe(Status.OFFLINE)
    expect(bot?.error).toBeInstanceOf(TelegramApiError)
    expect(errors).toHaveBeenCalledWith(
      'telegram: connect failed: %s',
      'telegram getMe answered 401: Unauthorized',
    )
    await ctx.fiber.dispose()
  })

  it('logs the identity mismatch when getMe returns another bot', async () => {
    const ctx = new Context()
    await ctx.plugin(Http)
    await ctx.plugin(Satori)
    const errors = vi.spyOn(ctx.logger, 'error')
    ctx.on('http/fetch', () =>
      Promise.resolve(
        new Response(
          JSON.stringify({
            ok: true,
            result: { id: 999_999, is_bot: true, first_name: 'Other' },
          }),
          { headers: { 'content-type': 'application/json' } },
        ),
      ),
    )
    await ctx.plugin(
      TelegramBot,
      Config({ token: '123456:secret' } as TelegramConfig),
    )
    const bot = ctx.bots.find(
      (candidate) => candidate.id === 'telegram:123456',
    ) as TelegramBot | undefined
    expect(bot?.status).toBe(Status.OFFLINE)
    expect(errors).toHaveBeenCalledWith(
      'telegram: connect failed: %s',
      'telegram: token belongs to bot 123456 but getMe returned bot 999999',
    )
    await ctx.fiber.dispose()
  })

  it('logs a webhook start failure once and keeps the bot offline', async () => {
    const ctx = new Context()
    await ctx.plugin(Http)
    await ctx.plugin(Satori)
    const errors = vi.spyOn(ctx.logger, 'error')
    ctx.on('http/fetch', (url) => {
      if (!url.pathname.includes('/bot123456:secret/'))
        throw new Error(`unexpected request ${url.href}`)
      return Promise.resolve(answer(url))
    })
    await ctx.plugin(
      TelegramBot,
      Config({
        token: '123456:secret',
        transport: 'webhook',
        webhook: { publicUrl: 'https://example.com' },
      } as TelegramConfig),
    )
    const bot = ctx.bots.find(
      (candidate) => candidate.id === 'telegram:123456',
    ) as TelegramBot | undefined
    expect(bot?.status).toBe(Status.OFFLINE)
    expect(String(bot?.error)).toContain('profile-provided webServer')
    expect(errors).toHaveBeenCalledTimes(1)
    expect(errors).toHaveBeenCalledWith(
      expect.stringContaining('profile-provided webServer'),
    )
    await ctx.fiber.dispose()
  })

  it('serves a local Bot API file when files.local is on', async () => {
    const directory = await mkdtemp(join(tmpdir(), 'telegram-local-'))
    try {
      const path = join(directory, 'note.txt')
      await writeFile(path, 'local file bytes')
      const ctx = new Context()
      await ctx.plugin(Http)
      await ctx.plugin(Satori)
      const bot = new TelegramBot(
        ctx,
        Config({
          token: '123456:secret',
          files: { local: true },
        } as TelegramConfig),
      )
      // `connect` normally sets this from `getMe`; the internal route needs it.
      bot.selfId = '123456'
      bot.internal.getFile = async () => ({ file_path: path })
      const response = await ctx.satori.handleInternalRoute(
        new Request(bot.getInternalUrl('/files/doc-1')),
      )
      expect(response.status).toBe(200)
      expect(response.headers.get('content-type')).toBe('text/plain')
      expect(await response.text()).toBe('local file bytes')
      await ctx.fiber.dispose()
    } finally {
      await rm(directory, { recursive: true, force: true })
    }
  })

  it('answers 404 for a missing local file and 502 for any other failure', async () => {
    const directory = await mkdtemp(join(tmpdir(), 'telegram-local-'))
    try {
      const ctx = new Context()
      await ctx.plugin(Http)
      await ctx.plugin(Satori)
      const warnings = vi.spyOn(ctx.logger, 'warn')
      const bot = new TelegramBot(
        ctx,
        Config({
          token: '123456:secret',
          files: { local: true },
        } as TelegramConfig),
      )
      bot.selfId = '123456'
      const serve = (fileId: string) =>
        ctx.satori.handleInternalRoute(
          new Request(bot.getInternalUrl(`/files/${fileId}`)),
        )

      bot.internal.getFile = async () => ({
        file_path: join(directory, 'missing.txt'),
      })
      expect((await serve('missing')).status).toBe(404)
      expect(warnings).not.toHaveBeenCalled()

      bot.internal.getFile = async () => {
        throw new Error('getFile refused')
      }
      expect((await serve('broken')).status).toBe(502)
      expect(warnings).toHaveBeenCalledWith(
        'telegram: file %s could not be served: %s',
        'broken',
        'getFile refused',
      )
      await ctx.fiber.dispose()
    } finally {
      await rm(directory, { recursive: true, force: true })
    }
  })
})
