import type { Context } from '@deepseek-ai/cordis'
import { afterEach, describe, expect, it } from 'vitest'
import { establishIdentity, matrixUserId } from '../src/identity.ts'
import {
  answering,
  bodyOf,
  hookApi,
  jsonAnswer,
  mountMatrix,
  SELF_ID,
} from './mount.ts'

const contexts: Context[] = []

afterEach(async () => {
  for (const ctx of contexts.splice(0)) await ctx.fiber.dispose()
})

const REGISTER = '/_matrix/client/v3/register'
const LOGIN = '/_matrix/client/v3/login'
const PROFILE = `/_matrix/client/v3/profile/${SELF_ID}`

describe('identity', () => {
  it('falls back from register to login when the virtual user already exists', async () => {
    const { ctx, bot } = await mountMatrix()
    contexts.push(ctx)
    expect(matrixUserId(bot.config)).toBe(SELF_ID)
    const calls = hookApi(
      ctx,
      answering({
        [REGISTER]: () =>
          jsonAnswer({ errcode: 'M_USER_IN_USE' }, { status: 400 }),
        [LOGIN]: () =>
          jsonAnswer({
            user_id: SELF_ID,
            access_token: 'token-1',
            device_id: 'DEV',
          }),
        [PROFILE]: () => jsonAnswer({ displayname: 'Bot' }),
      }),
    )
    await establishIdentity(bot)
    expect(calls.map((call) => call.path)).toEqual([REGISTER, LOGIN, PROFILE])
    expect(calls[1]!.headers.get('authorization')).toBe('Bearer as-secret')
    expect(bot.request.token).toBe('token-1')
  })

  it('fails when the answered user id is not the configured virtual user', async () => {
    const { ctx, bot } = await mountMatrix()
    contexts.push(ctx)
    hookApi(ctx, () =>
      jsonAnswer({ user_id: '@someone:else.test', access_token: 'token-1' }),
    )
    await expect(establishIdentity(bot)).rejects.toThrow(/users namespaces/)
  })

  it('reads the profile into the bot user and rewrites the avatar to the internal route', async () => {
    const { ctx, bot } = await mountMatrix()
    contexts.push(ctx)
    hookApi(
      ctx,
      answering({
        [REGISTER]: () =>
          jsonAnswer({ user_id: SELF_ID, access_token: 'token-1' }),
        [PROFILE]: () =>
          jsonAnswer({
            displayname: 'Bot',
            avatar_url: 'mxc://matrix.test/avatar-1',
          }),
      }),
    )
    await establishIdentity(bot)
    expect(bot.user).toMatchObject({ id: SELF_ID, name: 'Bot', isBot: true })
    expect(bot.user?.avatar).toBe(
      bot.getInternalUrl('/media', { mxc: 'matrix.test/avatar-1' }),
    )
  })

  it('writes the configured display name and avatar back to the account', async () => {
    const { ctx, bot } = await mountMatrix({
      name: 'DSH',
      avatar: 'https://cdn.test/a.png',
    })
    contexts.push(ctx)
    const calls = hookApi(
      ctx,
      answering({
        [REGISTER]: () =>
          jsonAnswer({ user_id: SELF_ID, access_token: 'token-1' }),
        [`${PROFILE}/displayname`]: () => jsonAnswer({}),
        '/a.png': () =>
          new Response(new Uint8Array([1, 2, 3]), {
            headers: { 'content-type': 'image/png' },
          }),
        '/_matrix/media/v3/upload': () =>
          jsonAnswer({ content_uri: 'mxc://matrix.test/uploaded' }),
        [`${PROFILE}/avatar_url`]: () => jsonAnswer({}),
        [PROFILE]: () =>
          jsonAnswer({
            displayname: 'DSH',
            avatar_url: 'mxc://matrix.test/uploaded',
          }),
      }),
    )
    await establishIdentity(bot)
    expect(
      bodyOf(calls.find((call) => call.path === `${PROFILE}/displayname`)!),
    ).toEqual({ displayname: 'DSH' })
    const upload = calls.find(
      (call) => call.path === '/_matrix/media/v3/upload',
    )!
    expect(upload.query.get('filename')).toBe('avatar')
    expect(upload.headers.get('content-type')).toBe('image/png')
    expect(
      bodyOf(calls.find((call) => call.path === `${PROFILE}/avatar_url`)!),
    ).toEqual({
      avatar_url: 'mxc://matrix.test/uploaded',
    })
  })
})
