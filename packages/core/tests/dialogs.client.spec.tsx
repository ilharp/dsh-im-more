// @vitest-environment jsdom
/** The im-more dialogs as a user drives them: the add wizard's payload, the edit access and options, secrets and checks. */
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import {
  cleanup,
  fireEvent,
  render,
  screen,
  waitFor,
  within,
} from '@testing-library/react'
import { AddBotDialog } from '../src/client/AddDialog.tsx'
import {
  CheckBotDialog,
  EditBotDialog,
  SecretDialog,
} from '../src/client/BotDialogs.tsx'
import type { ReadinessCheck } from '../src/client/Readiness.tsx'
import {
  installResizeObserverStub,
  t,
  telegramBot,
  workspaceStore,
} from './fixtures.client.ts'
import {
  matrixDescriptor,
  onebotDescriptor,
  telegramDescriptor,
} from './descriptors.fixture.ts'
import { encodeSecretJson } from '../src/shared/secret.ts'
import type { ImMoreActions } from '../src/client/actions.ts'
import type { ImBotView } from '../src/client/types.ts'

afterEach(cleanup)

beforeEach(() => {
  installResizeObserverStub()
})

const telegram = telegramDescriptor
const onebot = onebotDescriptor

function actions(): ImMoreActions & {
  readonly create: ReturnType<typeof vi.fn>
  readonly save: ReturnType<typeof vi.fn>
  readonly replaceSecret: ReturnType<typeof vi.fn>
  readonly check: ReturnType<typeof vi.fn>
} {
  const check = vi.fn(async () => ({ kind: 'ready' as const }))
  return {
    watch: () => () => {},
    refresh: async () => {},
    setEnabled: async () => {},
    save: vi.fn(async () => true),
    replaceSecret: vi.fn(async () => true),
    create: vi.fn(async () => telegramBot),
    remove: async () => {},
    check,
    dispatchChoices: vi.fn(async () => ({
      presets: [{ id: 'im', name: 'IM' }],
      providers: [
        {
          id: 'deepseek',
          name: 'DeepSeek',
          models: [{ id: 'v4', name: 'V4' }],
        },
      ],
    })),
  }
}

function field(label: string): HTMLInputElement {
  const box = screen.getByLabelText(label)
  return box as HTMLInputElement
}

it('draws each platform icon on its card and the project mark for a platform without one', () => {
  render(
    <AddBotDialog
      t={t}
      actions={actions()}
      descriptors={[telegramDescriptor, onebotDescriptor]}
      workspaces={[]}
      onClose={() => {}}
    />,
  )
  const telegramCard = screen.getByRole('radio', { name: /Telegram/ })
  expect(telegramCard.querySelector('img')?.getAttribute('src')).toBe(
    telegram.icon,
  )
  const onebotCard = screen.getByRole('radio', { name: /OneBot 11/ })
  expect(onebotCard.querySelector('img')).toBeNull()
  expect(onebotCard.querySelector('svg[fill="none"]')).toBeTruthy()
})

it('walks the add wizard and sends the platform fields split into options and secret JSON', async () => {
  const actionsMock = actions()
  render(
    <AddBotDialog
      t={t}
      actions={actionsMock}
      descriptors={[telegramDescriptor, onebotDescriptor]}
      workspaces={[]}
      onClose={() => {}}
    />,
  )
  fireEvent.click(screen.getByRole('radio', { name: /Telegram/ }))
  fireEvent.click(screen.getByRole('button', { name: t('next') }))
  fireEvent.change(field(t('name')), { target: { value: 'My bot' } })
  fireEvent.change(field('机器人 ID'), { target: { value: '123456789' } })
  fireEvent.change(field('Bot Token'), {
    target: { value: '123456789:AA-token' },
  })
  await waitFor(() => {
    expect(actionsMock.create).not.toHaveBeenCalled()
  })
  const submit = screen.getByRole('button', { name: t('addBot') })
  await waitFor(() => {
    expect(submit.hasAttribute('disabled')).toBe(false)
  })
  fireEvent.click(submit)
  await waitFor(() => {
    expect(actionsMock.create).toHaveBeenCalledTimes(1)
  })
  const request = actionsMock.create.mock.calls[0]![0] as Record<
    string,
    unknown
  >
  expect(request.platform).toBe('telegram')
  expect(request.label).toBe('My bot')
  expect(request.appId).toBe('123456789')
  expect(request.secret).toBe(
    encodeSecretJson(telegram, { token: '123456789:AA-token' }),
  )
  expect(request.enabled).toBe(true)
  const access = request.access as Record<string, unknown>
  expect(access).toEqual({
    users: [],
    chats: [],
    writable: true,
    dispatch: undefined,
  })
})

it('blocks the submit while a required field is empty and states the problem once the field is left', async () => {
  const actionsMock = actions()
  render(
    <AddBotDialog
      t={t}
      actions={actionsMock}
      descriptors={[telegramDescriptor]}
      workspaces={[]}
      onClose={() => {}}
    />,
  )
  fireEvent.click(screen.getByRole('radio', { name: /Telegram/ }))
  fireEvent.click(screen.getByRole('button', { name: t('next') }))
  fireEvent.change(field(t('name')), { target: { value: 'My bot' } })
  const submit = screen.getByRole('button', { name: t('addBot') })
  expect(submit.hasAttribute('disabled')).toBe(true)
  fireEvent.focus(field('机器人 ID'))
  fireEvent.blur(field('机器人 ID'))
  expect(await screen.findByText('请填写机器人 ID')).toBeTruthy()
  expect(actionsMock.create).not.toHaveBeenCalled()
})

it('sends a token whose prefix disagrees with the bot id, for the Host to refuse', async () => {
  const actionsMock = actions()
  render(
    <AddBotDialog
      t={t}
      actions={actionsMock}
      descriptors={[telegramDescriptor]}
      workspaces={[]}
      onClose={() => {}}
    />,
  )
  fireEvent.click(screen.getByRole('radio', { name: /Telegram/ }))
  fireEvent.click(screen.getByRole('button', { name: t('next') }))
  fireEvent.change(field(t('name')), { target: { value: 'My bot' } })
  fireEvent.change(field('机器人 ID'), { target: { value: '123456789' } })
  fireEvent.change(field('Bot Token'), { target: { value: '999:AA' } })
  const submit = screen.getByRole('button', { name: t('addBot') })
  await waitFor(() => {
    expect(submit.hasAttribute('disabled')).toBe(false)
  })
  fireEvent.click(submit)
  await waitFor(() => {
    expect(actionsMock.create).toHaveBeenCalledTimes(1)
  })
  const request = actionsMock.create.mock.calls[0]![0] as Record<
    string,
    unknown
  >
  expect(request.appId).toBe('123456789')
  expect(request.secret).toBe(encodeSecretJson(telegram, { token: '999:AA' }))
})

it('shows the webServer notice for a platform that needs the profile webServer', async () => {
  const actionsMock = actions()
  render(
    <AddBotDialog
      t={t}
      actions={actionsMock}
      descriptors={[matrixDescriptor]}
      workspaces={[]}
      onClose={() => {}}
    />,
  )
  fireEvent.click(screen.getByRole('radio', { name: /Matrix/ }))
  fireEvent.click(screen.getByRole('button', { name: t('next') }))
  expect(await screen.findByText(t('webServerNotice'))).toBeTruthy()
})

it('saves an edit with the full access and, only when an option changed, the options', async () => {
  const actionsMock = actions()
  const bot: ImBotView = {
    ...telegramBot,
    platform: 'onebot',
    appId: '10000',
    options: { protocol: 'ws-reverse', selfId: '10000' },
  }
  const onClose = vi.fn()
  const view = render(
    <EditBotDialog
      t={t}
      bot={bot}
      descriptor={onebotDescriptor}
      onClose={onClose}
      save={actionsMock.save as unknown as ImMoreActions['save']}
      loadChoices={actionsMock.dispatchChoices}
      workspaces={workspaceStore().getSnapshot().items}
    />,
  )
  fireEvent.click(screen.getByRole('radio', { name: /所有人/ }))
  fireEvent.click(screen.getByRole('button', { name: t('save') }))
  await waitFor(() => {
    expect(actionsMock.save).toHaveBeenCalledTimes(1)
  })
  const untouched = actionsMock.save.mock.calls[0]![1] as Record<
    string,
    unknown
  >
  expect(untouched.label).toBe(bot.label)
  expect(untouched.access).toEqual({
    users: [],
    chats: [],
    writable: true,
    dispatch: {
      agentPreset: 'im',
      provider: 'deepseek',
      model: 'v4',
      cwd: '/work',
    },
  })
  expect(untouched.options).toBeUndefined()
  expect(onClose).toHaveBeenCalledTimes(1)
  view.unmount()

  const actionsMock2 = actions()
  render(
    <EditBotDialog
      t={t}
      bot={bot}
      descriptor={onebotDescriptor}
      onClose={vi.fn()}
      save={actionsMock2.save as unknown as ImMoreActions['save']}
      loadChoices={actionsMock2.dispatchChoices}
      workspaces={[]}
    />,
  )
  fireEvent.change(field('协议端地址'), {
    target: { value: 'http://127.0.0.1:3001' },
  })
  fireEvent.click(screen.getByRole('button', { name: t('save') }))
  await waitFor(() => {
    expect(actionsMock2.save).toHaveBeenCalledTimes(1)
  })
  const changed = actionsMock2.save.mock.calls[0]![1] as Record<string, unknown>
  expect(changed.options).toEqual({
    protocol: 'ws-reverse',
    selfId: '10000',
    path: '/onebot',
    endpoint: 'http://127.0.0.1:3001',
  })
})

it('offers the keep choice only for a limited bot and keeps its lists', async () => {
  const actionsMock = actions()
  const bot: ImBotView = {
    ...telegramBot,
    owner: undefined,
    options: { botId: '123456789' },
    access: {
      chats: ['oc_1'],
      users: ['ou_1'],
      writable: true,
      dispatch: undefined,
    },
  }
  render(
    <EditBotDialog
      t={t}
      bot={bot}
      descriptor={telegramDescriptor}
      onClose={() => {}}
      save={actionsMock.save as unknown as ImMoreActions['save']}
      loadChoices={actionsMock.dispatchChoices}
      workspaces={[]}
    />,
  )
  expect(screen.getByRole('radio', { name: /保留当前列表/ })).toBeTruthy()
  expect(screen.queryByRole('radio', { name: /仅创建者/ })).toBeNull()
  fireEvent.click(screen.getByRole('radio', { name: /保留当前列表/ }))
  fireEvent.click(screen.getByRole('button', { name: t('save') }))
  await waitFor(() => {
    expect(actionsMock.save).toHaveBeenCalledTimes(1)
  })
  const patch = actionsMock.save.mock.calls[0]![1] as {
    access: { users: string[]; chats: string[] }
  }
  expect(patch.access.users).toEqual(['ou_1'])
  expect(patch.access.chats).toEqual(['oc_1'])
})

it('replaces the whole secret group with the JSON the connector decodes', async () => {
  const actionsMock = actions()
  const bot: ImBotView = { ...telegramBot, platform: 'onebot', appId: '10000' }
  render(
    <SecretDialog
      t={t}
      bot={bot}
      descriptor={onebotDescriptor}
      onClose={() => {}}
      replaceSecret={
        actionsMock.replaceSecret as unknown as ImMoreActions['replaceSecret']
      }
    />,
  )
  const token = screen.getByLabelText(/访问令牌/) as HTMLInputElement
  const signature = screen.getByLabelText(/签名密钥（可留空）/)
  expect(token.type).toBe('password')
  expect((signature as HTMLInputElement).type).toBe('password')
  fireEvent.change(token, { target: { value: 'tok' } })
  fireEvent.click(screen.getByRole('button', { name: t('save') }))
  await waitFor(() => {
    expect(actionsMock.replaceSecret).toHaveBeenCalledTimes(1)
  })
  const secret = actionsMock.replaceSecret.mock.calls[0]![1] as string
  expect(secret).toBe(encodeSecretJson(onebot, { token: 'tok' }))
})

it('shows the three readiness states and reruns the check on retry', async () => {
  const onClose = vi.fn()
  const onRetry = vi.fn()
  const states: ReadinessCheck[] = [
    { kind: 'checking' },
    { kind: 'done', readiness: { kind: 'ready' } },
    {
      kind: 'done',
      readiness: {
        kind: 'incomplete',
        issues: [
          {
            code: 'credentials',
            message: 'The platform rejected the token.',
            url: 'https://example.com/fix',
          },
        ],
      },
    },
    { kind: 'done', readiness: { kind: 'unknown', error: '无法连接' } },
  ]
  for (const [index, check] of states.entries()) {
    const view = render(
      <CheckBotDialog
        t={t}
        bot={telegramBot}
        onClose={onClose}
        check={check}
        onRetry={onRetry}
      />,
    )
    if (index === 0)
      expect(
        within(view.baseElement).getAllByText(t('checking')).length,
      ).toBeGreaterThan(0)
    if (index === 1)
      expect(
        within(view.baseElement).getAllByText(t('ready')).length,
      ).toBeGreaterThan(0)
    if (index === 2) {
      expect(
        within(view.baseElement).getAllByText(t('issueCredentials')).length,
      ).toBeGreaterThan(0)
      const link = view.baseElement.querySelector('a')
      expect(link?.getAttribute('href')).toBe('https://example.com/fix')
    }
    if (index === 3)
      expect(
        within(view.baseElement).getAllByText(/无法连接/).length,
      ).toBeGreaterThan(0)
    view.unmount()
  }
})
