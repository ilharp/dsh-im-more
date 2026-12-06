/**
 * `dsh-im-more` Host face: the `im-more` Loader row and the shared contract the
 * `@im-more/dsh-<platform>` connectors consume.
 *
 * The row itself does nothing: all behavior lives in the browser half
 * (`./client`) — the sidebar entry, the bots page and its dialogs read and
 * write the IM connector's bots through the `remote.imConnector` namespace that
 * the official `im-connector-ui` row mounts. The contract is re-exported here
 * so the package has one Host entry; `./shared` is the same module, and the
 * browser bundle never imports either (its imports are type-only).
 */

/** Instance id of this package's Loader row. */
export const name = 'im-more'

/** Host plugin body of the `im-more` row, which has no Host behavior. */
export function apply() {}

/** The contract of `./shared`, re-exported so the package has one Host entry. */
export * from './shared/index.ts'
