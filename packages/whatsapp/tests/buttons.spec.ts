import { h } from '@deepseek-ai/satori-element'
import { describe, expect, it } from 'vitest'
import { bodiesOf, mountWhatsapp, payloadsOf, renderText } from './mount.ts'

/** One action button. */
function actionButton(id: string, title: string) {
  return h('button', { type: 'action', id }, title)
}

describe('reply buttons', () => {
  it('sends an action button as an interactive reply button', async () => {
    const rendered = await renderText(actionButton('btn-1', 'Yes'))
    expect(payloadsOf(rendered)[0]).toEqual({
      messaging_product: 'whatsapp',
      recipient_type: 'individual',
      to: '15550001111',
      type: 'button',
      body: { text: ' ' },
      action: { buttons: [{ type: 'reply', id: 'btn-1', title: 'Yes' }] },
    })
  })

  it('splits four buttons into two messages', async () => {
    const rendered = await renderText([
      actionButton('b1', 'One'),
      actionButton('b2', 'Two'),
      actionButton('b3', 'Three'),
      actionButton('b4', 'Four'),
    ])
    const payloads = payloadsOf(rendered)
    expect(payloads).toHaveLength(2)
    expect(payloads[0]).toMatchObject({
      type: 'button',
      body: { text: ' ' },
    })
    expect(
      payloads[0]?.type === 'button' ? payloads[0].action.buttons : [],
    ).toHaveLength(3)
    expect(payloads[1]).toMatchObject({
      type: 'button',
      body: { text: ' ' },
      action: { buttons: [{ type: 'reply', id: 'b4', title: 'Four' }] },
    })
  })

  it('puts the body on the first group only', async () => {
    const rendered = await renderText([
      h('p', 'Pick one:'),
      actionButton('b1', 'One'),
      actionButton('b2', 'Two'),
      actionButton('b3', 'Three'),
      actionButton('b4', 'Four'),
    ])
    const payloads = payloadsOf(rendered)
    expect(payloads).toHaveLength(2)
    expect(payloads[0]).toMatchObject({
      type: 'button',
      body: { text: 'Pick one:\n\n' },
    })
    expect(payloads[1]).toMatchObject({ type: 'button', body: { text: ' ' } })
  })

  it('degrades a link button to a link in the body', async () => {
    const rendered = await renderText([
      h(
        'p',
        h('button', { type: 'link', href: 'https://example.com/open' }, 'Open'),
      ),
    ])
    expect(bodiesOf(rendered)).toEqual(['Open (https://example.com/open)\n\n'])
    expect(rendered.report.degraded).toContainEqual(
      expect.objectContaining({ tag: 'button', variant: 'link' }),
    )
  })

  it('refuses a button title over twenty characters before sending', async () => {
    const { ctx, bot } = await mountWhatsapp()
    try {
      const rendered = await renderText(actionButton('btn-1', 'x'.repeat(21)))
      const violations = bot.modes.text.check!(rendered.drafts[0] as never)
      expect(violations).toHaveLength(1)
      expect(violations[0]).toMatchObject({
        kind: 'size',
        limit: 20,
        actual: 21,
      })
      // `check()` names no `limit.*` key: a button title is not one of the declared bounds.
      expect(violations[0]?.key).toBeUndefined()
      // The send pipeline runs the same check and refuses before any request is made.
      await expect(
        bot.send(
          { chat: { id: '15550001111', type: 'direct' } },
          actionButton('btn-1', 'x'.repeat(21)),
        ),
      ).rejects.toMatchObject({ kind: 'limit', published: 'no' })
    } finally {
      await ctx.fiber.dispose()
    }
  })

  it('passes a button group through to the buttons it holds', async () => {
    const rendered = await renderText([
      h('button-group', actionButton('b1', 'One'), actionButton('b2', 'Two')),
    ])
    const payloads = payloadsOf(rendered)
    expect(payloads).toHaveLength(1)
    expect(
      payloads[0]?.type === 'button'
        ? payloads[0].action.buttons.map((button) => button.id)
        : [],
    ).toEqual(['b1', 'b2'])
    expect(rendered.report.degraded.map((item) => item.tag)).not.toContain(
      'button-group',
    )
  })
})
