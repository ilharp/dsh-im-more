/** The `imMore` service: platform registration, lookup, snapshots and duplicate refusal. */
import { describe, expect, it, vi } from 'vitest'
import { Context } from '@deepseek-ai/cordis'
import { ImMoreService } from '../src/client/imMore.ts'
import { onebotDescriptor, telegramDescriptor } from './descriptors.fixture.ts'

/** One service over its own root context, as the im-more client plugin provides it. */
function makeService(): ImMoreService {
  return new ImMoreService(new Context())
}

describe('platform registry', () => {
  it('registers descriptors in order and exposes them by id', () => {
    const registry = makeService()
    expect(registry.snapshot()).toEqual([])
    registry.register(telegramDescriptor)
    registry.register(onebotDescriptor)
    expect(registry.snapshot().map((descriptor) => descriptor.id)).toEqual([
      'telegram',
      'onebot',
    ])
    expect(registry.descriptorOf('onebot')).toBe(onebotDescriptor)
    expect(registry.descriptorOf('matrix')).toBeUndefined()
  })

  it('keeps the snapshot array until a registration changes', () => {
    const registry = makeService()
    registry.register(telegramDescriptor)
    const snapshot = registry.snapshot()
    expect(registry.snapshot()).toBe(snapshot)
    const dispose = registry.register(onebotDescriptor)
    expect(registry.snapshot()).not.toBe(snapshot)
    dispose()
    expect(registry.snapshot()).not.toBe(snapshot)
  })

  it('removes a descriptor when its registration is disposed, once', () => {
    const registry = makeService()
    const listener = vi.fn()
    registry.subscribe(listener)
    const dispose = registry.register(telegramDescriptor)
    expect(listener).toHaveBeenCalledTimes(1)
    dispose()
    dispose()
    expect(listener).toHaveBeenCalledTimes(2)
    expect(registry.descriptorOf('telegram')).toBeUndefined()
  })

  it('refuses a duplicate platform id', () => {
    const registry = makeService()
    registry.register(telegramDescriptor)
    expect(() => registry.register(telegramDescriptor)).toThrow(
      /already registered/,
    )
    expect(registry.snapshot()).toHaveLength(1)
  })

  it('stops notifying a listener after it unsubscribes', () => {
    const registry = makeService()
    const listener = vi.fn()
    const unsubscribe = registry.subscribe(listener)
    unsubscribe()
    registry.register(telegramDescriptor)
    expect(listener).not.toHaveBeenCalled()
  })
})
