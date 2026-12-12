/**
 * The im-more bots page: the bot list with its states, switches and row
 * actions, and the dialogs one row opens. Only bots whose platform belongs to
 * this project appear here — the official connector page keeps the others.
 */
import {
  useCallback,
  useEffect,
  useMemo,
  useState,
  useSyncExternalStore,
} from 'react'
import type { ReactNode } from 'react'
import {
  Button,
  IconChecklistOutlineRegular,
  IconEditOutlineRegular,
  IconEllipsisOutlineRegular,
  IconPlusOutlineRegular,
  IconTrashOutlineRegular,
  IconShieldOutlineRegular,
  Menu,
  MenuItemButton,
  StateDot,
  Switch,
  Tag,
  Tooltip,
} from '@deepseek-ai/dsh-client-ui-primitives/client'
import type { PlatformClient } from '../shared/imMore.ts'
import type {
  InjectFace,
  PropsLocale,
  PropsRuntime,
} from '@deepseek-ai/dsh-client-ui-slots/client'
import { ImMoreIconOutline } from './ImMoreIconOutline.tsx'
import { PlatformIcon } from './PlatformIcon.tsx'
import { accessText, agentText, platformName, stateText } from './copy.ts'
import type { Translate } from './copy.ts'
import type {} from '@deepseek-ai/dsh-client-ui-workspace/client'
import type { ImMorePageInjected } from './actions.ts'
import { AddBotDialog } from './AddDialog.tsx'
import {
  CheckBotDialog,
  EditBotDialog,
  RemoveBotDialog,
  SecretDialog,
} from './BotDialogs.tsx'
import { useReadinessCheck } from './Readiness.tsx'
import type { WorkspaceChoice } from './DispatchFields.tsx'
import type { NS } from './locales.ts'
import type { ImBotId, ImBotView } from './types.ts'
import css from './BotsPage.module.scss'

/** Props the `main` slot renders the page with. */
export type ImMorePageProps = PropsRuntime<'main'> &
  PropsLocale<typeof NS> &
  InjectFace<ImMorePageInjected>

/** A row action of the overflow menu. */
type RowAction = 'edit' | 'check' | 'secret' | 'remove'

/** The dialog the page shows. */
type Dialog =
  { readonly kind: 'add' } | { readonly kind: RowAction; readonly id: ImBotId }

/** One overflow menu row, which reports its action when chosen. */
function RowMenuItem({
  item,
  onSelect,
}: {
  readonly item: {
    readonly action: RowAction
    readonly label: string
    readonly icon: ReactNode
  }
  readonly onSelect: (action: RowAction) => void
}) {
  const { action, icon } = item
  const select = useCallback((): void => {
    onSelect(action)
  }, [action, onSelect])
  return (
    <MenuItemButton
      icon={icon}
      danger={action === 'remove'}
      separatorBefore={action === 'remove'}
      onSelect={select}
    >
      {item.label}
    </MenuItemButton>
  )
}

/** One stored bot as a list row: the platform mark, name, platform, state and summaries, switch and overflow menu. */
function BotRow({
  t,
  bot,
  icon,
  platformLabel,
  onAction,
  setEnabled,
}: {
  readonly t: Translate
  readonly bot: ImBotView
  /** The icon its platform registered, if any. */
  readonly icon: string | undefined
  readonly platformLabel: string
  readonly onAction: (action: RowAction, id: ImBotId) => void
  readonly setEnabled: (id: ImBotId, enabled: boolean) => Promise<void>
}) {
  const [menu, setMenu] = useState(false)
  const [pending, setPending] = useState<boolean | undefined>()
  const state = stateText(bot.state, t)
  const toggleEnabled = useCallback(
    (enabled: boolean): void => {
      setPending(enabled)
      void setEnabled(bot.id, enabled).finally(() => {
        setPending(undefined)
      })
    },
    [bot.id, setEnabled],
  )
  const closeMenu = useCallback((): void => {
    setMenu(false)
  }, [])
  const toggleMenu = useCallback((): void => {
    setMenu((open) => !open)
  }, [])
  const selectAction = useCallback(
    (action: RowAction): void => {
      setMenu(false)
      onAction(action, bot.id)
    },
    [bot.id, onAction],
  )
  const items = [
    {
      action: 'edit' as const,
      label: t('edit'),
      icon: <IconEditOutlineRegular size={14} />,
    },
    {
      action: 'check' as const,
      label: t('check'),
      icon: <IconChecklistOutlineRegular size={14} />,
    },
    {
      action: 'secret' as const,
      label: t('replaceSecret'),
      icon: <IconShieldOutlineRegular size={14} />,
    },
    {
      action: 'remove' as const,
      label: t('remove'),
      icon: <IconTrashOutlineRegular size={14} />,
    },
  ]
  return (
    <li className={css.card} data-bot-id={bot.id}>
      <div className={css.cardHead}>
        <span className={css.cardIcon} aria-hidden="true">
          <PlatformIcon icon={icon} className={css.avatar} />
        </span>
        <div className={css.cardMain}>
          <div className={css.titleRow}>
            <button
              type="button"
              className={css.cardOpen}
              aria-label={t('openEdit', { name: bot.label })}
              onClick={() => {
                onAction('edit', bot.id)
              }}
            >
              {bot.label}
            </button>
            <Tag tone="neutral" className={css.statusTag}>
              {platformLabel}
            </Tag>
          </div>
          <span className={css.cardDesc}>
            <span className={css.state}>
              <StateDot state={state.dot} />
              {state.label}
            </span>
            <span className={css.metadata}>{accessText(bot, t)}</span>
            <span className={css.metadata}>{agentText(bot, t)}</span>
          </span>
          {bot.state.kind === 'failed' ? (
            <p className={css.reason}>
              {t('failedReason', { error: bot.state.error })}
            </p>
          ) : null}
        </div>
        <div className={css.cardEnd}>
          <Switch
            label={t('enableBot', { name: bot.label })}
            checked={pending ?? bot.enabled}
            disabled={pending !== undefined}
            onChange={toggleEnabled}
          />
          <Menu
            open={menu}
            onClose={closeMenu}
            align="end"
            portal
            autoFocus
            anchor={
              <Tooltip
                label={t('moreActions')}
                side="bottom"
                portal
                disabled={menu}
              >
                <Button
                  className={css.moreButton}
                  aria-label={t('moreActionsFor', { name: bot.label })}
                  aria-haspopup="menu"
                  aria-expanded={menu}
                  onClick={toggleMenu}
                >
                  <IconEllipsisOutlineRegular size={16} />
                </Button>
              </Tooltip>
            }
          >
            {items.map((item) => (
              <RowMenuItem
                key={item.action}
                item={item}
                onSelect={selectAction}
              />
            ))}
          </Menu>
        </div>
      </div>
    </li>
  )
}

/** First-read placeholders in the row layout. */
function ListSkeleton() {
  return (
    <ul className={css.cards} aria-hidden="true">
      {[0, 1, 2].map((index) => (
        <li key={String(index)} className={css.card}>
          <div className={css.cardHead}>
            <span className={`${css.cardIcon} ${css.skeletonIcon}`}>
              <span
                className={css.skeletonFill}
                style={{ width: 28, height: 28 }}
              />
            </span>
            <div className={css.cardMain}>
              <span
                className={css.skeletonFill}
                style={{ width: 'min(180px, 60%)', height: 12 }}
              />
              <span
                className={`${css.skeletonFill} ${css.skeletonText}`}
                style={{ width: 'min(280px, 85%)', height: 10 }}
              />
            </div>
          </div>
        </li>
      ))}
    </ul>
  )
}

/**
 * The im-more bots page body.
 * @param props - the injected bot state and callbacks, and the translator.
 * @returns the page.
 */
export function ImMorePage(props: ImMorePageProps): ReactNode {
  const {
    t,
    useImBots,
    useWorkspaces,
    platforms: registry,
    watch,
    refresh,
    setEnabled,
    save,
    replaceSecret,
    remove,
  } = props
  const { create, check, dispatchChoices } = props
  const { phase, snapshot } = useImBots((value) => value)
  const descriptors = useSyncExternalStore(
    registry.subscribe,
    registry.snapshot,
  )
  const byId = useMemo(
    () => new Map(descriptors.map((descriptor) => [descriptor.id, descriptor])),
    [descriptors],
  )
  const workspaceItems = useWorkspaces((value) => value.items)
  const workspaces = useMemo<WorkspaceChoice[]>(
    () =>
      workspaceItems.map((workspace: { path: string; title: string }) => ({
        path: workspace.path,
        title: workspace.title,
      })),
    [workspaceItems],
  )
  const [dialog, setDialog] = useState<Dialog | undefined>()
  const [readiness, startCheck] = useReadinessCheck(check)
  useEffect(() => watch(), [watch])
  const platforms = useMemo<readonly PlatformClient[]>(
    () =>
      (snapshot?.platforms ?? []).flatMap((id) => {
        const platform = byId.get(id)
        return platform === undefined ? [] : [platform]
      }),
    [byId, snapshot],
  )
  const unknownPlatforms = useMemo(
    () => (snapshot?.platforms ?? []).filter((id) => !byId.has(id)),
    [byId, snapshot],
  )
  useEffect(() => {
    // A registration this project does not describe means a version mismatch; the page stays usable without it.
    for (const id of unknownPlatforms)
      console.warn(
        `im-more: platform ${id} is registered but unknown to this page`,
      )
  }, [unknownPlatforms])
  const bots = useMemo(
    () => (snapshot?.bots ?? []).filter((bot) => byId.has(bot.platform)),
    [byId, snapshot],
  )
  const target =
    dialog === undefined || dialog.kind === 'add'
      ? undefined
      : bots.find((bot) => bot.id === dialog.id)
  const close = useCallback((): void => {
    setDialog(undefined)
  }, [])
  const addBot = useCallback((): void => {
    setDialog({ kind: 'add' })
  }, [])
  const retryLoad = useCallback((): void => {
    void refresh()
  }, [refresh])
  const openRowDialog = useCallback(
    (action: RowAction, id: ImBotId): void => {
      if (action === 'check') startCheck(id)
      setDialog({ kind: action, id })
    },
    [startCheck],
  )
  const retryCheck = useCallback((): void => {
    if (target === undefined) return
    startCheck(target.id)
  }, [startCheck, target])
  const confirmRemove = useCallback((): void => {
    if (target === undefined) return
    void remove(target.id)
  }, [remove, target])
  const canAdd = platforms.length > 0

  const body = (() => {
    if (snapshot === undefined) {
      if (phase === 'loading') return <ListSkeleton />
      return (
        <div className={css.empty} role="alert">
          <h2 className={css.emptyTitle}>{t('loadFailed')}</h2>
          <Button
            variant="outline"
            className={css.emptyAction}
            onClick={retryLoad}
          >
            {t('retry')}
          </Button>
        </div>
      )
    }
    if (bots.length === 0) {
      return (
        <div className={css.empty} role="status">
          <ImMoreIconOutline className={css.emptyGlyph} />
          <h2 className={css.emptyTitle}>{t('emptyTitle')}</h2>
          <p className={css.emptyText}>{t('emptyDescription')}</p>
          <Button
            variant="outline"
            className={css.emptyAction}
            disabled={!canAdd}
            onClick={addBot}
          >
            {t('addBot')}
          </Button>
        </div>
      )
    }
    return (
      <ul className={css.cards} aria-label={t('list')}>
        {bots.map((bot) => (
          <BotRow
            key={bot.id}
            t={t}
            bot={bot}
            icon={byId.get(bot.platform)?.icon}
            platformLabel={platformName(byId.get(bot.platform), bot.platform)}
            setEnabled={setEnabled}
            onAction={openRowDialog}
          />
        ))}
      </ul>
    )
  })()

  return (
    <section className={css.page} aria-label={t('title')}>
      <div className={css.pageScroll}>
        <div className={css.pageContent}>
          <div className={css.pageHeading}>
            <div className={css.headingText}>
              <h1 className={css.titleLine}>
                <ImMoreIconOutline className={css.titleIcon} />
                {t('title')}
              </h1>
              <p className={css.intro}>{t('intro')}</p>
            </div>
            <Button
              variant="primary"
              size="sm"
              className={css.headerAction}
              icon={<IconPlusOutlineRegular size={13} />}
              disabled={!canAdd}
              onClick={addBot}
            >
              {t('addBot')}
            </Button>
          </div>
          {snapshot !== undefined && !canAdd ? (
            <div className={css.notice} role="status">
              <p className={css.noticeText}>{t('noPlatforms')}</p>
            </div>
          ) : null}
          {snapshot !== undefined && phase === 'failed' ? (
            <div className={css.notice} role="alert">
              <p className={css.noticeText}>{t('loadFailed')}</p>
              <Button variant="outline" size="sm" onClick={retryLoad}>
                {t('retry')}
              </Button>
            </div>
          ) : null}
          {body}
        </div>
      </div>
      {dialog?.kind === 'add' ? (
        <AddBotDialog
          t={t}
          actions={{ create, check, dispatchChoices }}
          descriptors={platforms}
          workspaces={workspaces}
          onClose={close}
        />
      ) : null}
      {dialog !== undefined &&
      dialog.kind !== 'add' &&
      target !== undefined &&
      dialog.kind === 'edit' ? (
        <EditBotDialog
          t={t}
          bot={target}
          descriptor={byId.get(target.platform)}
          onClose={close}
          save={save}
          loadChoices={dispatchChoices}
          workspaces={workspaces}
        />
      ) : null}
      {dialog !== undefined &&
      dialog.kind !== 'add' &&
      target !== undefined &&
      dialog.kind === 'check' ? (
        <CheckBotDialog
          t={t}
          bot={target}
          onClose={close}
          check={readiness ?? { kind: 'checking' }}
          onRetry={retryCheck}
        />
      ) : null}
      {dialog !== undefined &&
      dialog.kind !== 'add' &&
      target !== undefined &&
      dialog.kind === 'secret' ? (
        <SecretDialog
          t={t}
          bot={target}
          descriptor={byId.get(target.platform)}
          onClose={close}
          replaceSecret={replaceSecret}
        />
      ) : null}
      {dialog !== undefined &&
      dialog.kind !== 'add' &&
      target !== undefined &&
      dialog.kind === 'remove' ? (
        <RemoveBotDialog
          t={t}
          bot={target}
          onClose={close}
          onConfirm={confirmRemove}
        />
      ) : null}
    </section>
  )
}
