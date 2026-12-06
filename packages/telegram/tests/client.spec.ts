/** The Telegram browser half: it registers the platform's descriptor with the im-more page. */
import { describe, expect, it, vi } from 'vitest'
import { apply, inject } from '../src/client/index.ts'
import { descriptor } from '../src/descriptor.ts'

describe('telegram client plugin', () => {
  it('depends on the page registry', () => {
    expect(inject).toEqual(['imMore'])
  })

  it('registers the descriptor with the page service', () => {
    const register = vi.fn()
    apply({ imMore: { register } } as never)
    expect(register).toHaveBeenCalledWith(descriptor)
  })
})
