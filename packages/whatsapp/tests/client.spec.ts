/** The WhatsApp browser half: it registers the platform, with its icon, with the im-more page. */
import { describe, expect, it, vi } from 'vitest'
import { apply, inject } from '../src/client/index.ts'
import { descriptor } from '../src/descriptor.ts'

describe('whatsapp client plugin', () => {
  it('depends on the page registry', () => {
    expect(inject).toEqual(['imMore'])
  })

  it('registers the descriptor with the page service', () => {
    const register = vi.fn()
    apply({ imMore: { register } } as never)
    const platform = register.mock.calls[0]?.[0] as { readonly icon?: string }
    expect(platform).toMatchObject(descriptor)
    expect(typeof platform.icon).toBe('string')
  })
})
