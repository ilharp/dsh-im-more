// @vitest-environment jsdom
/**
 * Shared fixtures of the im-more Client specs: one telegram bot, its snapshot,
 * a fake `imConnector` Remote face, the watch stream and the choice readers.
 */
import { useSyncExternalStore } from 'react'
import { vi } from 'vitest'
import { Context } from '@deepseek-ai/cordis'
import { createSnapshotStore } from '@deepseek-ai/dsh-client-store'
import type { SnapshotStore } from '@deepseek-ai/dsh-client-store'
import { encodeSecretJson } from '../src/shared/secret.ts'
import { ImMoreService } from '../src/client/imMore.ts'
import type {
  DispatchChoiceReaders,
  ImBotsState,
  ImBotsStream,
  ImBotsStreamOpener,
} from '../src/client/model.ts'
import type {
  ImBotId,
  ImBotView,
  ImConnectorRemoteNamespace,
  ImConnectorSnapshot,
} from '../src/client/types.ts'
import type { PlatformDescriptor } from '../src/shared/fields.ts'
import type { ImMore } from '../src/shared/imMore.ts'
import { zh } from '../src/client/locales.ts'
import { telegramDescriptor } from './descriptors.fixture.ts'

/** The page's translator over the Chinese dictionary, as the locale seat binds it. */
export function makeTranslate(
  dicts: readonly Record<string, string>[],
): (key: string, params?: Record<string, unknown>) => string {
  return (key, params) => {
    let template = key
    for (const dict of dicts) {
      const hit = dict[key]
      if (hit !== undefined) {
        template = hit
        break
      }
    }
    if (params === undefined) return template
    return template.replace(/\{(\w+)\}/g, (match, name: string) =>
      name in params ? String(params[name]) : match,
    )
  }
}

/** The page's translator. */
export const t = makeTranslate([zh])

/** The hook face the renderer binds for one store: `(selector) => value` over `useSyncExternalStore`. */
export function bindSnapshotSelector<T>(source: {
  subscribe(fn: () => void): () => void
  getSnapshot(): T
}): <R>(selector: (value: T) => R) => R {
  return (selector) =>
    useSyncExternalStore(source.subscribe.bind(source), () =>
      selector(source.getSnapshot()),
    )
}

/** A running telegram bot that has its own dispatcher. */
export const telegramBot: ImBotView = {
  id: 'bot-1',
  platform: 'telegram',
  label: 'TG bot',
  appId: '123456789',
  enabled: true,
  options: {},
  access: {
    chats: [],
    users: [],
    writable: true,
    dispatch: {
      agentPreset: 'im',
      provider: 'deepseek',
      model: 'v4',
      cwd: '/work',
    },
  },
  state: { kind: 'running', status: 'online' },
  createdAt: 1,
  updatedAt: 2,
}

/** Both telegram and discord registered and the bot above. */
export const snapshot: ImConnectorSnapshot = {
  platforms: ['telegram', 'discord'],
  bots: [telegramBot],
}

/** The JSON secret of the fixture bot, as the add wizard would write it. */
export const telegramSecret = encodeSecretJson(telegramDescriptor, {
  token: '123456789:AA-token',
})

/** A registry holding the given descriptors, as the platform client plugins would fill it. */
export function fixtureRegistry(
  ...descriptors: readonly PlatformDescriptor[]
): ImMore {
  const registry = new ImMoreService(new Context())
  for (const descriptor of descriptors) registry.register(descriptor)
  return registry
}

/** A Remote stream handle over fixed frames whose `accept` and `dispose` are mocks. */
export function streamOf(
  frames: readonly ImConnectorSnapshot[],
  options: { hold?: boolean; fail?: unknown } = {},
): ImBotsStream {
  let release: (() => void) | undefined
  const dispose = vi.fn(async () => {
    release?.()
  })
  async function* items(): AsyncGenerator<{
    readonly generation: number
    readonly value: ImConnectorSnapshot
    readonly signal: AbortSignal
    accept(): void
  }> {
    for (const value of frames) {
      yield {
        generation: 0,
        value,
        signal: new AbortController().signal,
        accept: vi.fn(),
      }
    }
    if (options.fail !== undefined) throw options.fail
    if (options.hold === true) {
      await new Promise<void>((resolve) => {
        release = resolve
      })
      throw new Error('cancelled')
    }
  }
  const iterable = items()
  return {
    [Symbol.asyncIterator]: () => iterable,
    dispose,
  } as unknown as ImBotsStream
}

/** The fake Remote's face and the choice readers, with every method as a mock. */
export interface FakeRemote {
  readonly face: ImConnectorRemoteNamespace
  readonly choices: DispatchChoiceReaders
  readonly watch: ReturnType<typeof vi.fn>
  readonly create: ReturnType<typeof vi.fn>
  readonly update: ReturnType<typeof vi.fn>
  readonly setSecret: ReturnType<typeof vi.fn>
  readonly removeBot: ReturnType<typeof vi.fn>
  readonly check: ReturnType<typeof vi.fn>
}

/** Every direct call answers ok with the given value. */
function ok<T>(value: T): { ok: true; value: T } {
  return { ok: true, value }
}

/**
 * Build the fake Remote face.
 * @param options.hold - keep the watch stream open after the first snapshot.
 * @param options.fail - reject the watch stream with this error.
 * @param options.snapshots - the snapshots the stream yields before holding or failing.
 */
export function fakeRemote(
  options: {
    hold?: boolean
    fail?: unknown
    snapshots?: readonly ImConnectorSnapshot[]
  } = {},
): FakeRemote {
  const watch = vi.fn((_signal?: AbortSignal) =>
    streamOf(options.snapshots ?? [snapshot], {
      hold: options.hold ?? true,
      fail: options.fail,
    }),
  )
  const face: ImConnectorRemoteNamespace = {
    watch: watch as unknown as ImConnectorRemoteNamespace['watch'],
    create: vi.fn(async () => ok(telegramBot)),
    update: vi.fn(async () => ok(telegramBot)),
    setSecret: vi.fn(async () => ok(undefined)),
    removeBot: vi.fn(async () => ok(undefined)),
    check: vi.fn(async () =>
      ok({ kind: 'ready' }),
    ) as unknown as ImConnectorRemoteNamespace['check'],
  }
  return {
    face,
    choices: {
      presets: vi.fn(async () => [{ id: 'im', name: 'IM' }]),
      providers: vi.fn(async () => [
        {
          id: 'deepseek',
          name: 'DeepSeek',
          models: [{ id: 'v4', name: 'V4' }],
        },
      ]),
    },
    watch,
    create: face.create as unknown as FakeRemote['create'],
    update: face.update as unknown as FakeRemote['update'],
    setSecret: face.setSecret as unknown as FakeRemote['setSecret'],
    removeBot: face.removeBot as unknown as FakeRemote['removeBot'],
    check: face.check as unknown as FakeRemote['check'],
  }
}

/** An opener wired to one fake remote, so the page's model follows its stream. */
export function openerOf(_remote: FakeRemote): ImBotsStreamOpener {
  return (open) => open(new AbortController().signal) as ImBotsStream
}

/** A page state store already past loading, for specs that render without the model. */
export function stateStore(state: ImBotsState): SnapshotStore<ImBotsState> {
  return createSnapshotStore<ImBotsState>(state)
}

/** The workspaces provide seat the page reads its cwd choices from. */
export function workspaceStore(
  items: readonly { path: string; title: string }[] = [
    { path: '/work', title: 'Work' },
  ],
): SnapshotStore<{
  readonly items: readonly { path: string; title: string }[]
}> {
  return createSnapshotStore<{
    readonly items: readonly { path: string; title: string }[]
  }>({ items })
}

/** Bot id of the fixture bot, typed for the request shapes. */
export const botId: ImBotId = telegramBot.id

/** jsdom ships no ResizeObserver; the dialog bodies measure their scrollbar gutter with one. */
export function installResizeObserverStub(): void {
  if (typeof globalThis.ResizeObserver === 'undefined') {
    globalThis.ResizeObserver = class ResizeObserverStub {
      observe(): void {}
      unobserve(): void {}
      disconnect(): void {}
    }
  }
}
