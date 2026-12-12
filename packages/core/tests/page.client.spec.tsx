// @vitest-environment jsdom
/** The im-more page as a user drives it: platform filtering, row content, the switch, the empty state and the notices. */
import { afterEach, expect, it, vi } from 'vitest'
import {
  cleanup,
  fireEvent,
  render,
  screen,
  waitFor,
  within,
} from '@testing-library/react'
import {
  bindSnapshotSelector,
  fixtureRegistry,
  t,
  botId,
  fakeRemote,
  installResizeObserverStub,
  openerOf,
  snapshot,
  stateStore,
  telegramBot,
  workspaceStore,
} from './fixtures.client.ts'
import { onebotDescriptor, telegramDescriptor } from './descriptors.fixture.ts'
import type { PlatformClient } from '../src/shared/imMore.ts'
import { botsActions } from '../src/client/actions.ts'
import { ImMorePage } from '../src/client/BotsPage.tsx'
import type { ImMorePageProps } from '../src/client/BotsPage.tsx'
import { createBotToastSource, BotToast } from '../src/client/Toast.tsx'
import type { BotToastProps } from '../src/client/Toast.tsx'
import { ImBotsModel } from '../src/client/model.ts'
import type { ImBotsState } from '../src/client/model.ts'
import type { ImBotView } from '../src/client/types.ts'

afterEach(cleanup)

function pageProps(
  state: ImBotsState,
  workspaces?: readonly { path: string; title: string }[],
  descriptors: readonly PlatformClient[] = [telegramDescriptor],
) {
  const remote = fakeRemote({
    snapshots: [state.snapshot ?? snapshot],
    hold: false,
  })
  const model = new ImBotsModel(remote.face, remote.choices, openerOf(remote))
  const toasts = createBotToastSource()
  const props = {
    t,
    platforms: fixtureRegistry(...descriptors),
    useImBots: bindSnapshotSelector(stateStore(state)),
    useWorkspaces: bindSnapshotSelector(workspaceStore(workspaces)),
    ...botsActions(model, toasts),
  } as unknown as ImMorePageProps
  return {
    props,
    remote,
    toasts,
    toastProps: {
      t,
      useToast: bindSnapshotSelector(toasts.store),
      dismiss: toasts.dismiss,
    } as unknown as BotToastProps,
  }
}

function page(
  state: ImBotsState,
  workspaces?: readonly { path: string; title: string }[],
  descriptors: readonly PlatformClient[] = [telegramDescriptor],
) {
  installResizeObserverStub()
  const harness = pageProps(state, workspaces, descriptors)
  const view = render(
    <>
      <ImMorePage {...harness.props} />
      <BotToast {...harness.toastProps} />
    </>,
  )
  return { ...harness, view }
}

function fullState(overrides: Partial<ImBotsState> = {}): ImBotsState {
  return { phase: 'ready', snapshot, ...overrides }
}

async function row(label = telegramBot.label): Promise<HTMLElement> {
  const name = await screen.findByRole('button', {
    name: t('openEdit', { name: label }),
  })
  return name.closest('li')!
}

it('draws the platform icon in the row and the project mark for a platform without one', async () => {
  const onebotBot: ImBotView = {
    ...telegramBot,
    id: 'bot-onebot',
    platform: 'onebot',
    label: 'Relay',
  }
  page(
    fullState({
      snapshot: {
        platforms: ['telegram', 'onebot'],
        bots: [telegramBot, onebotBot],
      },
    }),
    undefined,
    [telegramDescriptor, onebotDescriptor],
  )
  const telegramRow = await row()
  expect(telegramRow.querySelector('img')?.getAttribute('src')).toBe(
    telegramDescriptor.icon,
  )
  const onebotRow = await row('Relay')
  expect(onebotRow.querySelector('img')).toBeNull()
  expect(onebotRow.querySelector('svg[fill="none"]')).toBeTruthy()
})

it('draws the project mark as a hairline glyph in the heading and the empty state', async () => {
  const { view } = page(
    fullState({ snapshot: { platforms: ['telegram'], bots: [] } }),
  )
  await screen.findByText(t('emptyTitle'))
  // The gradient belongs to the filled artwork; neither page surface draws it.
  expect(view.container.querySelector('linearGradient')).toBeNull()
  expect(view.container.querySelectorAll('svg[fill="none"]')).toHaveLength(2)
})

it('renders only the bots of this project, with platform, state, access and agent summaries', async () => {
  const officialBot: ImBotView = {
    ...telegramBot,
    id: 'bot-lark',
    platform: 'lark',
    label: 'Official bot',
  }
  page(
    fullState({
      snapshot: {
        platforms: ['telegram', 'lark'],
        bots: [telegramBot, officialBot],
      },
    }),
  )
  const item = await row()
  expect(within(item).getByText('Telegram')).toBeTruthy()
  expect(within(item).getByText(t('stateOnline'))).toBeTruthy()
  expect(within(item).getByText(t('accessAnyone'))).toBeTruthy()
  expect(within(item).getByText('im 以 deepseek/v4 应答')).toBeTruthy()
  expect(screen.getByRole('list', { name: t('list') }).children).toHaveLength(1)
})

it('shows a failed bot with its reason', async () => {
  const failed: ImBotView = {
    ...telegramBot,
    label: 'Broken',
    state: { kind: 'failed', error: 'bad secret' },
  }
  page(
    fullState({ snapshot: { platforms: snapshot.platforms, bots: [failed] } }),
  )
  const item = await row('Broken')
  expect(within(item).getByText(t('stateFailed'))).toBeTruthy()
  expect(
    within(item).getByText(t('failedReason', { error: 'bad secret' })),
  ).toBeTruthy()
})

it('centers the empty state with its add action, and disables it while no platform of this project is on', async () => {
  page(fullState({ snapshot: { platforms: ['telegram'], bots: [] } }))
  const empty = (await screen.findByText(t('emptyTitle'))).parentElement!
  expect(within(empty).getByText(t('emptyDescription'))).toBeTruthy()
  fireEvent.click(within(empty).getByRole('button', { name: t('addBot') }))
  expect(screen.getByRole('dialog', { name: t('addTitle') })).toBeTruthy()
  cleanup()
  page(fullState({ snapshot: { platforms: [], bots: [] } }))
  await screen.findByText(t('emptyTitle'))
  for (const button of screen.getAllByRole('button', { name: t('addBot') })) {
    expect(button.hasAttribute('disabled')).toBe(true)
  }
})

it('flips the switch and reports a failed switch as a notice without leaving the row stuck', async () => {
  const { remote } = page(fullState())
  remote.update.mockResolvedValueOnce({
    ok: false,
    error: Object.assign(new Error('nope'), { code: 'gateway/internal' }),
  })
  const item = await row()
  fireEvent.click(
    within(item).getByRole('switch', {
      name: t('enableBot', { name: telegramBot.label }),
    }),
  )
  await waitFor(() => {
    expect(remote.update).toHaveBeenCalledWith(
      botId,
      { enabled: false },
      expect.anything(),
    )
  })
  const notice = await screen.findByRole('alert')
  expect(notice.textContent).toContain(
    t('toastSwitchFailed', { reason: t('errorGeneric') }),
  )
  expect(notice.textContent).toContain(t('errorGeneric'))
  await waitFor(() => {
    expect(within(item).getByRole('switch').hasAttribute('disabled')).toBe(
      false,
    )
  })
})

it('offers a retry after the stream failed for good, beside the retained rows', async () => {
  const { remote } = page(fullState({ phase: 'failed', snapshot }))
  const notice = await screen.findByRole('alert')
  expect(within(notice).getByText(t('loadFailed'))).toBeTruthy()
  fireEvent.click(within(notice).getByRole('button', { name: t('retry') }))
  await waitFor(() => {
    expect(remote.watch).toHaveBeenCalled()
  })
})

it('shows skeleton rows while loading and nothing else', () => {
  page({ phase: 'loading', snapshot: undefined })
  expect(screen.queryByRole('list', { name: t('list') })).toBeNull()
  expect(document.querySelectorAll('li').length).toBeGreaterThan(0)
})

it('warns about registered platforms this page does not know', async () => {
  const warn = vi.spyOn(console, 'warn').mockImplementation(() => {})
  page(
    fullState({ snapshot: { platforms: ['telegram', 'mystery'], bots: [] } }),
  )
  await screen.findByText(t('emptyTitle'))
  await waitFor(() => {
    expect(warn).toHaveBeenCalledWith(expect.stringContaining('mystery'))
  })
  warn.mockRestore()
})

it('opens the add dialog from the header action', async () => {
  page(fullState())
  fireEvent.click(await screen.findByRole('button', { name: t('addBot') }))
  expect(screen.getByRole('dialog', { name: t('addTitle') })).toBeTruthy()
})
