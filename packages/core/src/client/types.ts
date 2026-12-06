/**
 * Browser-side mirror of the `imConnector` Remote: bots without their secrets,
 * run states, readiness reports and failure codes. The namespace itself is
 * mounted by the official `im-connector-ui` row; these types only pin the wire
 * values and the method faces this page consumes.
 */

/** Local id of one connector bot (`bot-<hex>`). */
export type ImBotId = string

/** Platform options of one bot, restricted to the scalar values the page reads and writes. */
export type ImBotOptions = Readonly<Record<string, string | number | boolean>>

/**
 * The dispatcher session of a bot's messages as the page edits it. Guidance
 * text, output renderer, delivery mode and tool restrictions a bot already
 * carries are kept by an update that replaces these fields.
 */
export interface ImBotDispatchView {
  /** Agent preset of the dispatcher session. */
  readonly agentPreset: string
  /** Explicit model-provider route. */
  readonly provider: string
  /** Model id on that provider route. */
  readonly model: string
  /** Absolute working directory of the dispatcher session. */
  readonly cwd: string
}

/** Which chats and senders a bot admits, and where its messages go. */
export interface ImBotAccessView {
  /** Admitted platform chat ids; empty admits every chat that reaches the bot. */
  readonly chats: string[]
  /** Admitted sender user ids; empty admits every sender. */
  readonly users: string[]
  /** Hosted sessions may publish into the admitted chats. */
  readonly writable: boolean
  /** The dispatcher session; absent, the bot's messages are ignored. */
  readonly dispatch?: ImBotDispatchView | undefined
}

/** Connection status of a running bot's adapter; `unknown` until the adapter reports one. */
export type ImBotStatus =
  'offline' | 'online' | 'connect' | 'disconnect' | 'reconnect' | 'unknown'

/**
 * Run state of one bot.
 *
 * - `stopped` — the bot is disabled.
 * - `unavailable` — no registration of its platform is active.
 * - `conflict` — another plugin already mounts a bot with the same Satori id.
 * - `starting` — its adapter is loading.
 * - `running` — its adapter is active; `status` is its connection status.
 * - `failed` — its options, secret or adapter failed; `error` says why.
 */
export type ImBotStateView =
  | { readonly kind: 'stopped' }
  | { readonly kind: 'unavailable' }
  | { readonly kind: 'conflict' }
  | { readonly kind: 'starting' }
  | {
      readonly kind: 'running'
      readonly status: ImBotStatus
      readonly avatar?: string | undefined
    }
  | { readonly kind: 'failed'; readonly error: string }

/** One stored bot as the page reads it; its secret never leaves the Host. */
export interface ImBotView {
  readonly id: ImBotId
  /** Platform id, e.g. `telegram`. */
  readonly platform: string
  /** Name the user gave the bot. */
  readonly label: string
  /** Platform application id. */
  readonly appId: string
  /** Platform user id of the person who created the bot, when the platform reported one. */
  readonly owner?: string | undefined
  /** Avatar URL of the owner as the bot's platform derives it, when it does. */
  readonly ownerAvatar?: string | undefined
  /** Whether the bot runs while its platform is registered. */
  readonly enabled: boolean
  /** Scalar platform options as stored. */
  readonly options: ImBotOptions
  readonly access: ImBotAccessView
  readonly state: ImBotStateView
  readonly createdAt: number
  readonly updatedAt: number
}

/** Everything the page shows, as one `watch` item reports it. */
export interface ImConnectorSnapshot {
  /** Ids of the active platform registrations, in registration order. */
  readonly platforms: readonly string[]
  /** Every stored bot, in creation order. */
  readonly bots: readonly ImBotView[]
}

/** A bot created from credentials the user already has. */
export interface ImBotCreateRequest {
  readonly platform: string
  readonly label: string
  readonly appId: string
  /** Application secret; stored as the bot's credential record and never returned. */
  readonly secret: string
  readonly options?: ImBotOptions | undefined
  /** Defaults to true. */
  readonly enabled?: boolean | undefined
  readonly access: ImBotAccessView
}

/** The fields of a stored bot an update replaces; omitted fields keep their value. */
export interface ImBotUpdateRequest {
  readonly label?: string | undefined
  readonly options?: ImBotOptions | undefined
  readonly enabled?: boolean | undefined
  /** Replaces the access; an absent `dispatch` removes the bot's dispatcher session. */
  readonly access?: ImBotAccessView | undefined
}

/** One reason a platform application is not ready to run its bot. */
export interface ImBotIssueView {
  /** Platform-owned code; this project documents `credentials`, `mismatch` and `config`. */
  readonly code: string
  /** English description for codes the page does not know. */
  readonly message: string
  /** The platform names the issue is about. */
  readonly items?: readonly string[] | undefined
  /** A page where the user resolves the issue. */
  readonly url?: string | undefined
}

/** Readiness of one bot's platform application: ready, missing `issues`, or not inspectable. */
export type ImBotReadinessView =
  | { readonly kind: 'ready' }
  | { readonly kind: 'incomplete'; readonly issues: readonly ImBotIssueView[] }
  | { readonly kind: 'unknown'; readonly error: string }

/** What one direct Remote call resolves to. */
export type RemoteResult<T> =
  | { readonly ok: true; readonly value: T }
  | { readonly ok: false; readonly error: Error }

/**
 * The `remote.imConnector` namespace as this page calls it, mounted by the
 * official `im-connector-ui` row. This page mounts no Remote of its own, so
 * the interface only covers the methods it consumes.
 */
export interface ImConnectorRemoteNamespace {
  /**
   * Follow the platforms and every stored bot, again after each change.
   * @param signal - the observation lifetime.
   */
  watch(signal: AbortSignal): AsyncIterable<ImConnectorSnapshot>
  /**
   * Store a bot from credentials the user already has.
   * @param request - the bot's fields and secret.
   * @param signal - request cancellation.
   */
  create(
    request: ImBotCreateRequest,
    signal: AbortSignal,
  ): Promise<RemoteResult<ImBotView>>
  /**
   * Replace fields of one bot; new options restart its adapter.
   * @param id - the bot id.
   * @param patch - the fields to replace.
   * @param signal - request cancellation.
   */
  update(
    id: ImBotId,
    patch: ImBotUpdateRequest,
    signal: AbortSignal,
  ): Promise<RemoteResult<ImBotView>>
  /**
   * Replace the secret of one bot and restart its adapter.
   * @param id - the bot id.
   * @param secret - the new JSON secret.
   * @param signal - request cancellation.
   */
  setSecret(
    id: ImBotId,
    secret: string,
    signal: AbortSignal,
  ): Promise<RemoteResult<void>>
  /**
   * Stop and delete one bot with its admission rule and secret.
   * @param id - the bot id.
   * @param signal - request cancellation.
   */
  removeBot(id: ImBotId, signal: AbortSignal): Promise<RemoteResult<void>>
  /**
   * Ask the platform whether one bot's application is ready to run.
   * @param id - the bot id.
   * @param signal - aborts the inspection.
   */
  check(
    id: ImBotId,
    signal: AbortSignal,
  ): Promise<RemoteResult<ImBotReadinessView>>
}

/** The `remote.agentPresets` namespace as this page reads it. */
export interface AgentPresetsRemoteNamespace {
  /**
   * List the agent presets a dispatcher can use.
   * @param signal - request cancellation.
   */
  list(signal?: AbortSignal): Promise<
    RemoteResult<{
      readonly presets: readonly {
        readonly id: string
        readonly name?: string | undefined
        readonly broken?: unknown
      }[]
    }>
  >
}

/** The `remote.models` namespace as this page reads it. */
export interface ModelsRemoteNamespace {
  /**
   * Read the routable model catalog.
   * @param signal - request cancellation.
   */
  catalog(signal?: AbortSignal): Promise<
    RemoteResult<{
      readonly groups: readonly {
        readonly id: string
        readonly name: string
        readonly models: readonly {
          readonly id: string
          readonly name: string
        }[]
      }[]
    }>
  >
}

/**
 * Namespace map contributions this page consumes. The official generated
 * remotes own the real declarations; these mirror the shapes this page reads,
 * so it compiles without mounting anything itself.
 */
declare module '@deepseek-ai/dsh-typert-protocol' {
  interface TypertRemoteNamespaceMap {
    imConnector: ImConnectorRemoteNamespace
    agentPresets: AgentPresetsRemoteNamespace
    models: ModelsRemoteNamespace
  }
}

/** Code of one Remote failure, carried on the error. */
export type ImConnectorErrorCode =
  | 'imConnector/configuration'
  | 'imConnector/conflict'
  | 'imConnector/not-found'
  | 'imConnector/unavailable'
  | 'gateway/internal'

/** A Remote failure: the wire turns every Host error into one of these. */
export class RemoteError extends Error {
  /** The failure code, e.g. `imConnector/conflict`. */
  readonly code: string

  constructor(code: string, message: string) {
    super(message)
    this.name = 'RemoteError'
    this.code = code
  }
}

/** Read the failure code of any thrown value. */
export function errorCodeOf(error: unknown): string | undefined {
  return error instanceof Error &&
    'code' in error &&
    typeof error.code === 'string'
    ? error.code
    : undefined
}
