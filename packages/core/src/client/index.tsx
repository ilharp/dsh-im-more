/**
 * Browser entry of the im-more bots page: the `imMore` platform service, the
 * sidebar entry, its `main` page and the outcome notices. The surfaces wait
 * for the `remote.imConnector` namespace the official `im-connector-ui` row
 * mounts; this package mounts no Remote of its own.
 */
import type { Context } from '@deepseek-ai/cordis'
import type {} from '@deepseek-ai/dsh-api-gateway/client'
import type {} from '@deepseek-ai/dsh-api-remotes/client'
import type {} from '@deepseek-ai/dsh-client-locale/client'
import type { MainPanelId } from '@deepseek-ai/dsh-client-ui-layout/client'
import type {} from '@deepseek-ai/dsh-client-ui-renderer/client'
import type {} from '@deepseek-ai/dsh-client-ui-sidebar/client'
import type {} from '@deepseek-ai/dsh-client-ui-slots/client'
import { botsActions } from './actions.ts'
import type { ImMorePageInjected } from './actions.ts'
import { ImBotsModel } from './model.ts'
import type { DispatchChoiceReaders, ImBotsStreamOpener } from './model.ts'
import { ImMoreService } from './imMore.ts'
import { en, NS, zh } from './locales.ts'
import { createBotToastSource, BotToast } from './Toast.tsx'
import type { BotToastInjected } from './Toast.tsx'
import { ImMoreIconOutline } from './ImMoreIconOutline.tsx'
import { ImMorePage } from './BotsPage.tsx'

export type { ImMoreActions } from './actions.ts'
export type { ImMorePageProps } from './BotsPage.tsx'
export type { ImMorePageInjected } from './actions.ts'
export type { BotToast, BotToastProps, BotToastInjected } from './Toast.tsx'
export type { DispatchChoices, ImBotsState } from './model.ts'

declare module '@deepseek-ai/dsh-client-ui-slots/client' {
  interface LocaleNamespaceMap {
    imMoreUi: import('./locales.ts').ImMoreUiKey
  }
}

/** Services the plugin needs before it mounts its surfaces. */
export const inject = ['remote', 'slots', 'locale']

/**
 * Services the surfaces need once they mount; `remote.imConnector` is mounted
 * by the official `im-connector-ui` row, and the preset roster and model
 * catalog fill the dispatcher choices.
 */
const PAGE_INJECT = [
  'remote.imConnector',
  'remote.agentPresets',
  'remote.models',
  'slots',
  'locale',
  'layout',
]

/** Identity shared by the sidebar entry and its `main` page. */
const PANEL_ID = 'im-more-bots' as MainPanelId

function choiceReaders(ctx: Context): DispatchChoiceReaders {
  return {
    presets: async () => {
      const result = await ctx.remote.agentPresets.list()
      if (!result.ok) return undefined
      return result.value.presets
        .filter((row) => row.broken === undefined)
        .map((row) => ({ id: row.id, name: row.name ?? row.id }))
    },
    providers: async () => {
      const result = await ctx.remote.models.catalog()
      if (!result.ok) return undefined
      return result.value.groups.map((group) => ({
        id: group.id,
        name: group.name,
        models: group.models.map((model) => ({
          id: model.id,
          name: model.name,
        })),
      }))
    },
  }
}

function streamOpener(ctx: Context): ImBotsStreamOpener {
  return (open, carrierFailed) =>
    ctx.remote.$stream({
      name: 'im-more bots',
      open,
      ended: () => new Error('im-more bots stream ended'),
      carrierFailed,
    })
}

function registerUi(ctx: Context, platforms: ImMoreService): void {
  ctx.effect(() => ctx.locale.register(NS, { zh, en }), 'im-more: dictionaries')
  const t = ctx.locale.bind(NS)
  const model = new ImBotsModel(
    ctx.remote.imConnector,
    choiceReaders(ctx),
    streamOpener(ctx),
  )
  ctx.effect(
    () => () => {
      model.dispose()
    },
    'im-more: bot model',
  )
  const toasts = createBotToastSource()
  const page: ImMorePageInjected = {
    hooks: { imBots: model.store },
    platforms,
    ...botsActions(model, toasts),
  }
  const toast: BotToastInjected = {
    hooks: { toast: toasts.store },
    dismiss: toasts.dismiss,
  }
  ctx.slots.inject('shell.overlay', () =>
    ctx.slots.register(
      {
        name: 'shell.overlay',
        id: 'im-more.toast',
        locale: NS,
        inject: () => toast,
      },
      BotToast,
    ),
  )
  ctx.slots.inject('main', () =>
    ctx.slots.register(
      {
        name: 'main',
        key: PANEL_ID,
        locale: NS,
        inject: () => page,
      },
      ImMorePage,
    ),
  )
  ctx.slots.inject('sidebar.panellist', () =>
    ctx.slots.register(
      {
        name: 'sidebar.panellist',
        id: PANEL_ID,
        order: 21,
        locale: NS,
        label: () => t('panel'),
      },
      ImMoreIconOutline,
    ),
  )
}

/**
 * Provide the `imMore` platform service and register the bots surfaces. The
 * service is provided before the page's own services, so platform client
 * plugins can register while this row is still activating, or while the
 * page's data services are missing; the surfaces wait for those services in a
 * child fiber and withdraw with this plugin's fiber.
 * @param ctx - browser plugin context.
 */
export function apply(ctx: Context): void {
  const platforms = new ImMoreService(ctx)
  ctx.inject(PAGE_INJECT, (ctx) => {
    registerUi(ctx, platforms)
  })
}
