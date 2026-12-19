/** The `matrix` platform registration: id, field mapping, secret decoding and the readiness answer. */
import { afterEach, describe, expect, it, vi } from 'vitest'
import type { ImBot, ImBotId } from '@deepseek-ai/dsh-im-connector'
import { decodeSecretJson, encodeSecretJson } from 'dsh-im-more/shared'
import { descriptor } from '../src/descriptor.ts'
import { platform } from '../src/index.ts'
import { MatrixBot } from '../src/adapter.ts'

const AS_TOKEN = 'as-token-1'
const HS_TOKEN = 'hs-token-1'
const USER_ID = '@bot:example.org'

/** One stored bot whose appId is the Application Service user ID. */
function botOf(appId = USER_ID): ImBot {
  return {
    id: 'bot-1' as ImBotId,
    platform: 'matrix',
    label: 'Test bot',
    appId,
    satoriId: `matrix:${appId}`,
    options: { userId: appId, endpoint: 'https://matrix.example.org' },
    enabled: true,
    access: { chats: [], users: [], writable: true },
    createdAt: 0,
    updatedAt: 0,
  }
}

/** The JSON secret carrying the registration's two tokens. */
function secretOf(): string {
  return encodeSecretJson(descriptor, { asToken: AS_TOKEN, hsToken: HS_TOKEN })
}

afterEach(() => {
  vi.unstubAllGlobals()
})

describe('matrix platform registration', () => {
  it('uses the adapter and the descriptor id, and prefixes the satori id with the platform', () => {
    expect(platform.id).toBe('matrix')
    expect(platform.adapter).toBe(MatrixBot)
    expect(platform.satoriId(USER_ID)).toBe('matrix:@bot:example.org')
  })

  it('parses the user ID into the adapter host and id, and maps the tokens', () => {
    const bot = botOf()
    const config = platform.adapterConfig(
      bot,
      platform.options(bot.options),
      secretOf(),
    )
    expect(config).toEqual({
      endpoint: 'https://matrix.example.org',
      host: 'example.org',
      id: 'bot',
      asToken: AS_TOKEN,
      hsToken: HS_TOKEN,
      path: '/matrix',
      autoJoin: true,
      threadScope: 'thread',
    })
  })

  it('refuses a secret JSON the page cannot have written, and a secret missing a required token', () => {
    const bot = botOf()
    const options = platform.options(bot.options)
    expect(() =>
      platform.adapterConfig(bot, options, '{"broken":true}'),
    ).toThrow()
    expect(() =>
      platform.adapterConfig(bot, options, '{"v":1,"secret":{}}'),
    ).toThrow(/secret/)
  })

  it('refuses a user ID that is not @localpart:server, at construction time', () => {
    const bot = botOf('plain-id')
    const options = platform.options(bot.options)
    expect(() => platform.adapterConfig(bot, options, secretOf())).toThrow(
      /must be/,
    )
  })

  it('answers unknown until the Homeserver callback is live, without calling any API', async () => {
    const fetcher = vi.fn()
    vi.stubGlobal('fetch', fetcher)
    const bot = botOf()
    const readiness = await platform.check!(
      bot,
      platform.options(bot.options),
      secretOf(),
      new AbortController().signal,
    )
    expect(readiness).toEqual({
      kind: 'unknown',
      error: expect.stringContaining('homeserver callback'),
    })
    expect(fetcher).not.toHaveBeenCalled()
  })

  it('keeps the descriptor and the decoded secret in step', () => {
    const values = decodeSecretJson(descriptor, secretOf())
    expect(values.asToken).toBe(AS_TOKEN)
    expect(values.hsToken).toBe(HS_TOKEN)
  })
})
