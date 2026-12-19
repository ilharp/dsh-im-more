import type { Session } from '@deepseek-ai/cordis-plugin-im-core'
import { describe, expect, it } from 'vitest'
import { decodeEvent, decodeMessage } from '../src/adapter.ts'
import type { SlackEnvelopeLike, SlackMessageLike } from '../src/adapter.ts'
import { mountSlack } from './mount.ts'

/** One event envelope around `event`. */
function envelope(
  event: SlackMessageLike & Record<string, unknown>,
  overrides: Partial<SlackEnvelopeLike> = {},
): SlackEnvelopeLike {
  return { type: 'event_callback', event_id: 'Ev-1', event, ...overrides }
}

/** A plain message event. */
function messageEvent(
  overrides: Record<string, unknown> = {},
): SlackMessageLike & Record<string, unknown> {
  return {
    type: 'message',
    text: 'hello',
    ts: '1750000000.000100',
    event_ts: '1750000000.000100',
    channel: 'C1',
    channel_type: 'channel',
    user: 'U1',
    team: 'T1',
    ...overrides,
  }
}

/** The session a decode produced; fails the test when the event was dropped. */
function sessionOf(
  bot: Parameters<typeof decodeEvent>[0],
  payload: SlackEnvelopeLike,
): Session {
  const session = decodeEvent(bot, payload)
  if (session === undefined) throw new Error('the event was dropped')
  return session
}

/**
 * The runs of a decoded message.
 *
 * `normalize` wraps loose phrasing content in one `<p>`; unwrapping it keeps the assertions about the decoded nodes
 * rather than about that container.
 */
function contentOf(session: Session | undefined) {
  if (session?.message === undefined) throw new Error('no message decoded')
  const children = session.message.content.children
  const only = children.length === 1 ? children[0] : undefined
  return only !== undefined && only.type === 'p' ? only.children : children
}

describe('rich text decoding', () => {
  it('wraps styled runs in b, i, s and code', async () => {
    const { ctx, bot } = await mountSlack()
    const session = sessionOf(
      bot,
      envelope(
        messageEvent({
          text: undefined,
          blocks: [
            {
              type: 'rich_text',
              elements: [
                {
                  type: 'rich_text_section',
                  elements: [
                    { type: 'text', text: 'plain' },
                    { type: 'text', text: 'bold', style: { bold: true } },
                    {
                      type: 'text',
                      text: 'both',
                      style: { bold: true, italic: true },
                    },
                    { type: 'text', text: 'gone', style: { strike: true } },
                    { type: 'text', text: 'x = 1', style: { code: true } },
                  ],
                },
              ],
            },
          ],
        }),
      ),
    )
    const nodes = contentOf(session)
    expect(nodes[0]).toMatchObject({
      type: 'text',
      attrs: { content: 'plain' },
    })
    expect(nodes[1]).toMatchObject({
      type: 'b',
      children: [{ type: 'text', attrs: { content: 'bold' } }],
    })
    expect(nodes[2]).toMatchObject({ type: 'i', children: [{ type: 'b' }] })
    expect(nodes[3]).toMatchObject({
      type: 's',
      children: [{ type: 'text', attrs: { content: 'gone' } }],
    })
    expect(nodes[4]).toMatchObject({
      type: 'code',
      children: [{ type: 'text', attrs: { content: 'x = 1' } }],
    })
    await ctx.fiber.dispose()
  })

  it('decodes a link', async () => {
    const { ctx, bot } = await mountSlack()
    const session = sessionOf(
      bot,
      envelope(
        messageEvent({
          text: undefined,
          blocks: [
            {
              type: 'rich_text',
              elements: [
                {
                  type: 'rich_text_section',
                  elements: [
                    { type: 'link', url: 'https://example.com', text: 'docs' },
                  ],
                },
              ],
            },
          ],
        }),
      ),
    )
    expect(contentOf(session)).toMatchObject([
      {
        type: 'a',
        attrs: { href: 'https://example.com' },
        children: [{ type: 'text', attrs: { content: 'docs' } }],
      },
    ])
    await ctx.fiber.dispose()
  })

  it('decodes an emoji unicode sequence into characters', async () => {
    const { ctx, bot } = await mountSlack()
    const session = sessionOf(
      bot,
      envelope(
        messageEvent({
          text: undefined,
          blocks: [
            {
              type: 'rich_text',
              elements: [
                {
                  type: 'rich_text_section',
                  elements: [{ type: 'emoji', unicode: '1f389', name: 'tada' }],
                },
              ],
            },
          ],
        }),
      ),
    )
    expect(contentOf(session)).toMatchObject([
      { type: 'text', attrs: { content: '🎉' } },
    ])
    await ctx.fiber.dispose()
  })

  it('decodes a user node into a mention', async () => {
    const { ctx, bot } = await mountSlack()
    const session = sessionOf(
      bot,
      envelope(
        messageEvent({
          text: undefined,
          blocks: [
            {
              type: 'rich_text',
              elements: [
                {
                  type: 'rich_text_section',
                  elements: [{ type: 'user', user_id: 'U0BOT' }],
                },
              ],
            },
          ],
        }),
      ),
    )
    expect(contentOf(session)).toMatchObject([
      { type: 'at', attrs: { type: 'user', id: 'U0BOT' } },
    ])
    expect(session.message!.mentions).toEqual({
      self: true,
      all: false,
      users: [{ id: 'U0BOT' }],
    })
    await ctx.fiber.dispose()
  })

  it('maps broadcast ranges onto at[here] and at[all]', async () => {
    const { ctx, bot } = await mountSlack()
    const session = sessionOf(
      bot,
      envelope(
        messageEvent({
          text: undefined,
          blocks: [
            {
              type: 'rich_text',
              elements: [
                {
                  type: 'rich_text_section',
                  elements: [
                    { type: 'broadcast', range: 'here' },
                    { type: 'broadcast', range: 'channel' },
                    { type: 'broadcast', range: 'everyone' },
                  ],
                },
              ],
            },
          ],
        }),
      ),
    )
    expect(contentOf(session)).toMatchObject([
      { type: 'at', attrs: { type: 'here' } },
      { type: 'at', attrs: { type: 'all' } },
      { type: 'at', attrs: { type: 'all' } },
    ])
    expect(session.message!.mentions.all).toBe(true)
    await ctx.fiber.dispose()
  })

  it('decodes bullet and ordered lists', async () => {
    const { ctx, bot } = await mountSlack()
    const session = sessionOf(
      bot,
      envelope(
        messageEvent({
          text: undefined,
          blocks: [
            {
              type: 'rich_text',
              elements: [
                {
                  type: 'rich_text_list',
                  style: 'ordered',
                  elements: [
                    {
                      type: 'rich_text_section',
                      elements: [{ type: 'text', text: 'one' }],
                    },
                    {
                      type: 'rich_text_section',
                      elements: [{ type: 'text', text: 'two' }],
                    },
                  ],
                },
              ],
            },
          ],
        }),
      ),
    )
    const nodes = contentOf(session)
    expect(nodes).toHaveLength(1)
    expect(nodes[0]).toMatchObject({ type: 'ol' })
    expect(nodes[0]!.children).toHaveLength(2)
    expect(nodes[0]!.children[0]).toMatchObject({ type: 'li' })
    expect(session.message!.content.toString()).toContain('one')
    expect(session.message!.content.toString()).toContain('two')
    await ctx.fiber.dispose()
  })

  it('decodes preformatted and quoted blocks', async () => {
    const { ctx, bot } = await mountSlack()
    const session = sessionOf(
      bot,
      envelope(
        messageEvent({
          text: undefined,
          blocks: [
            {
              type: 'rich_text',
              elements: [
                {
                  type: 'rich_text_preformatted',
                  elements: [{ type: 'text', text: 'code line' }],
                },
                {
                  type: 'rich_text_quote',
                  elements: [{ type: 'text', text: 'quoted line' }],
                },
              ],
            },
          ],
        }),
      ),
    )
    expect(contentOf(session)).toMatchObject([
      { type: 'pre' },
      { type: 'blockquote' },
    ])
    await ctx.fiber.dispose()
  })

  it('decodes a section block through the mrkdwn parser', async () => {
    const { ctx, bot } = await mountSlack()
    const session = sessionOf(
      bot,
      envelope(
        messageEvent({
          text: undefined,
          blocks: [
            {
              type: 'section',
              text: { type: 'mrkdwn', text: 'hi <@U1> see <#C2> :tada:' },
            },
          ],
        }),
      ),
    )
    expect(contentOf(session)).toMatchObject([
      { type: 'text', attrs: { content: 'hi ' } },
      { type: 'at', attrs: { type: 'user', id: 'U1' } },
      { type: 'text', attrs: { content: ' see ' } },
      { type: 'channel', attrs: { id: 'C2' } },
      { type: 'text', attrs: { content: ' ' } },
      { type: 'emoji', attrs: { id: 'tada' } },
    ])
    await ctx.fiber.dispose()
  })
})

describe('message content fallbacks', () => {
  it('decodes the text field when the message has no blocks', async () => {
    const { ctx, bot } = await mountSlack()
    const session = sessionOf(bot, envelope(messageEvent()))
    expect(contentOf(session)).toMatchObject([
      { type: 'text', attrs: { content: 'hello' } },
    ])
    await ctx.fiber.dispose()
  })

  it('decodes the text field when the blocks carry nothing', async () => {
    const { ctx, bot } = await mountSlack()
    const session = sessionOf(
      bot,
      envelope(
        messageEvent({
          text: 'fallback text',
          blocks: [
            { type: 'header', text: { type: 'plain_text', text: 'Title' } },
          ],
        }),
      ),
    )
    expect(contentOf(session)).toMatchObject([
      { type: 'text', attrs: { content: 'fallback text' } },
    ])
    await ctx.fiber.dispose()
  })

  it('decodes a file_share message like a plain one', async () => {
    const { ctx, bot } = await mountSlack()
    const session = sessionOf(
      bot,
      envelope(messageEvent({ subtype: 'file_share', text: 'see attached' })),
    )
    expect(contentOf(session)).toMatchObject([
      { type: 'text', attrs: { content: 'see attached' } },
    ])
    await ctx.fiber.dispose()
  })

  it('decodes a thread_broadcast message like a plain one', async () => {
    const { ctx, bot } = await mountSlack()
    const session = sessionOf(
      bot,
      envelope(
        messageEvent({
          subtype: 'thread_broadcast',
          text: 'announcing',
          thread_ts: '1750000000.000001',
        }),
      ),
    )
    expect(session.message!.chat).toEqual({
      id: 'C1#1750000000.000001',
      type: 'thread',
      parent: { id: 'C1', type: 'group' },
      rootMessageId: '1750000000.000001',
    })
    await ctx.fiber.dispose()
  })

  it('falls back to a raw element when nothing decodes', async () => {
    const { ctx, bot } = await mountSlack()
    const session = sessionOf(bot, envelope(messageEvent({ text: undefined })))
    expect(contentOf(session)).toMatchObject([
      { type: 'raw', attrs: { platform: 'slack' } },
    ])
    await ctx.fiber.dispose()
  })
})

describe('event discrimination', () => {
  it('drops a bot_message', async () => {
    const { ctx, bot } = await mountSlack()
    expect(
      decodeEvent(
        bot,
        envelope(messageEvent({ subtype: 'bot_message', bot_id: 'B1' })),
      ),
    ).toBeUndefined()
    await ctx.fiber.dispose()
  })

  it('drops a message_changed', async () => {
    const { ctx, bot } = await mountSlack()
    expect(
      decodeEvent(
        bot,
        envelope(messageEvent({ subtype: 'message_changed', message: {} })),
      ),
    ).toBeUndefined()
    await ctx.fiber.dispose()
  })

  it("drops the bot's own message", async () => {
    const { ctx, bot } = await mountSlack()
    expect(
      decodeEvent(bot, envelope(messageEvent({ user: 'U0BOT' }))),
    ).toBeUndefined()
    await ctx.fiber.dispose()
  })

  it('drops an unrelated event type', async () => {
    const { ctx, bot } = await mountSlack()
    expect(
      decodeEvent(bot, envelope({ type: 'channel_left', channel: 'C1' })),
    ).toBeUndefined()
    await ctx.fiber.dispose()
  })

  it('decodes a message deletion', async () => {
    const { ctx, bot } = await mountSlack()
    const session = sessionOf(
      bot,
      envelope(
        messageEvent({
          subtype: 'message_deleted',
          previous_message: {
            ts: '1750000000.000100',
            user: 'U1',
            channel: 'C1',
          },
        }),
      ),
    )
    expect(session.type).toBe('message-deleted')
    expect(session.event.deleted).toEqual({
      id: '1750000000.000100',
      chat: { id: 'C1', type: 'group' },
    })
    await ctx.fiber.dispose()
  })

  it('decodes an added reaction', async () => {
    const { ctx, bot } = await mountSlack()
    const session = sessionOf(
      bot,
      envelope({
        type: 'reaction_added',
        user: 'U1',
        reaction: 'thumbsup',
        item: { type: 'message', channel: 'C1', ts: '1750000000.000100' },
        event_ts: '1750000001.000200',
      }),
    )
    expect(session.type).toBe('reaction-added')
    expect(session.event.reaction).toEqual({
      message: { id: '1750000000.000100', chat: { id: 'C1', type: 'group' } },
      emoji: 'thumbsup',
      user: { id: 'U1' },
    })
    await ctx.fiber.dispose()
  })

  it('decodes a removed reaction', async () => {
    const { ctx, bot } = await mountSlack()
    const session = sessionOf(
      bot,
      envelope({
        type: 'reaction_removed',
        user: 'U1',
        reaction: 'tada',
        item: { channel: 'D1', ts: '1750000000.000100' },
        event_ts: '1750000001.000200',
      }),
    )
    expect(session.type).toBe('reaction-removed')
    expect(session.event.reaction!.message.chat).toEqual({
      id: 'D1',
      type: 'direct',
    })
    await ctx.fiber.dispose()
  })
})

describe('session fields', () => {
  it('takes the chat type from channel_type and falls back to the id prefix', async () => {
    const { ctx, bot } = await mountSlack()
    const im = sessionOf(
      bot,
      envelope(messageEvent({ channel: 'D1', channel_type: 'im' })),
    )
    expect(im.message!.chat).toEqual({ id: 'D1', type: 'direct' })
    const noType = sessionOf(
      bot,
      envelope(messageEvent({ channel: 'D2', channel_type: undefined })),
    )
    expect(noType.message!.chat).toEqual({ id: 'D2', type: 'direct' })
    const group = sessionOf(
      bot,
      envelope(messageEvent({ channel: 'C2', channel_type: undefined })),
    )
    expect(group.message!.chat).toEqual({ id: 'C2', type: 'group' })
    await ctx.fiber.dispose()
  })

  it('turns thread_ts into a thread chat, the quote and the referrer in thread mode', async () => {
    const { ctx, bot } = await mountSlack()
    const session = sessionOf(
      bot,
      envelope(messageEvent({ thread_ts: '1750000000.000001' })),
    )
    expect(session.message!.chat).toEqual({
      id: 'C1#1750000000.000001',
      type: 'thread',
      parent: { id: 'C1', type: 'group' },
      rootMessageId: '1750000000.000001',
    })
    expect(session.message!.quote).toEqual({ id: '1750000000.000001' })
    expect(session.message!.referrer).toEqual({
      channel: 'C1',
      ts: '1750000000.000100',
      threadTs: '1750000000.000001',
      team: 'T1',
    })
    await ctx.fiber.dispose()
  })

  it('merges thread replies into the channel in chat mode', async () => {
    const { ctx, bot } = await mountSlack({ threadScope: 'chat' })
    const session = sessionOf(
      bot,
      envelope(messageEvent({ thread_ts: '1750000000.000001' })),
    )
    expect(session.message!.chat).toEqual({ id: 'C1', type: 'group' })
    expect(session.message!.quote).toEqual({ id: '1750000000.000001' })
    expect(session.message!.referrer).toMatchObject({
      channel: 'C1',
      threadTs: '1750000000.000001',
    })
    await ctx.fiber.dispose()
  })

  it('keeps the thread root message itself in the channel', async () => {
    const { ctx, bot } = await mountSlack()
    const session = sessionOf(
      bot,
      envelope(
        messageEvent({
          ts: '1750000000.000001',
          thread_ts: '1750000000.000001',
        }),
      ),
    )
    expect(session.message!.chat).toEqual({ id: 'C1', type: 'group' })
    await ctx.fiber.dispose()
  })

  it('uses event_id as the session id and synthesizes one without it', async () => {
    const { ctx, bot } = await mountSlack()
    const withId = sessionOf(bot, envelope(messageEvent()))
    expect(withId.event.id).toBe('Ev-1')
    const without = sessionOf(bot, {
      type: 'event_callback',
      event: messageEvent(),
    })
    expect(without.event.id).toBe('message:1750000000.000100:C1')
    await ctx.fiber.dispose()
  })

  it('reports the platform timestamp in milliseconds', async () => {
    const { ctx, bot } = await mountSlack()
    const message = decodeMessage(bot, messageEvent())
    expect(message.time).toBe(1_750_000_000_000)
    expect(message.id).toBe('1750000000.000100')
    await ctx.fiber.dispose()
  })

  it('marks a bot sender from bot_id', async () => {
    const { ctx, bot } = await mountSlack()
    const message = decodeMessage(
      bot,
      messageEvent({ user: undefined, bot_id: 'B9', username: 'webhook' }),
    )
    expect(message.sender).toEqual({ id: 'B9', isBot: true })
    await ctx.fiber.dispose()
  })
})
