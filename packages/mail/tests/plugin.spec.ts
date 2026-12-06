import { Context } from '@deepseek-ai/cordis'
import { Satori, Status } from '@deepseek-ai/cordis-plugin-im-core'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { Config, MailBot } from '../src/adapter.ts'
import type { MailConfig } from '../src/adapter.ts'
import { FakeImap } from './fakeImap.ts'
import { BASE_CONFIG, mountMail } from './mount.ts'
import { resetTransporter, setVerifyFailure } from './nodemailerMock.ts'

vi.mock('node-imap', async () => ({
  default: (await import('./fakeImap.ts')).FakeImap,
}))
vi.mock('nodemailer', async () => ({
  createTransport: (await import('./nodemailerMock.ts')).createTransport,
}))

const contexts: Context[] = []

afterEach(async () => {
  setVerifyFailure(undefined)
  resetTransporter()
  for (const ctx of contexts.splice(0)) await ctx.fiber.dispose()
})

/** The bot id of the configured address. */
function botIdOf(config: Partial<MailConfig>): string {
  return `mail:${config.selfId ?? BASE_CONFIG.username}`
}

describe('plugin lifecycle', () => {
  it('fixes bot.id, selfId and the user identity at construction', async () => {
    const { ctx, bot } = await mountMail({ name: 'Mail Bot' })
    contexts.push(ctx)
    expect(bot.id).toBe('mail:bot@example.com')
    expect(bot.selfId).toBe('bot@example.com')
    expect(bot.user).toEqual({
      id: 'bot@example.com',
      name: 'Mail Bot',
      isBot: true,
    })
    expect(bot.modes.html.id).toBe('html')
    expect(bot.modeOrder).toEqual(['html'])
  })

  it('loads as a service, opens its mailbox and goes online', async () => {
    const ctx = new Context()
    contexts.push(ctx)
    await ctx.plugin(Satori)
    await ctx.plugin(MailBot, Config(BASE_CONFIG))
    const bot = ctx.bots.find(
      (candidate) => candidate.id === botIdOf({}),
    ) as MailBot
    expect(bot.status).toBe(Status.ONLINE)
    expect(FakeImap.last().openedBoxes).toEqual([
      { name: 'INBOX', readOnly: false },
    ])
  })

  it('logs a permanent connect failure and keeps the bot offline', async () => {
    FakeImap.reset()
    FakeImap.nextConnectError = Object.assign(new Error('bad credentials'), {
      source: 'authentication',
    })
    const ctx = new Context()
    contexts.push(ctx)
    await ctx.plugin(Satori)
    const errors = vi.spyOn(ctx.logger, 'error')
    await ctx.plugin(MailBot, Config(BASE_CONFIG))
    const bot = ctx.bots.find(
      (candidate) => candidate.id === botIdOf({}),
    ) as MailBot
    expect(bot.status).toBe(Status.OFFLINE)
    expect(bot.error).toBeInstanceOf(Error)
    expect(errors).toHaveBeenCalledWith(
      'mail: connect failed: %s',
      'bad credentials',
    )
  })

  it('only warns when SMTP verification fails and still goes online', async () => {
    setVerifyFailure(new Error('smtp is down'))
    const ctx = new Context()
    contexts.push(ctx)
    await ctx.plugin(Satori)
    const warnings = vi.spyOn(ctx.logger, 'warn')
    await ctx.plugin(MailBot, Config(BASE_CONFIG))
    const bot = ctx.bots.find(
      (candidate) => candidate.id === botIdOf({}),
    ) as MailBot
    expect(bot.status).toBe(Status.ONLINE)
    expect(
      warnings.mock.calls.some((call) =>
        String(call[0]).includes('SMTP verification failed'),
      ),
    ).toBe(true)
  })

  it('does not depend on the http service', async () => {
    const { ctx, bot } = await mountMail()
    contexts.push(ctx)
    expect(ctx.get('http')).toBeUndefined()
    expect(MailBot.inject).toEqual(['satori'])
    expect(bot.status).toBe(Status.OFFLINE)
  })
})
