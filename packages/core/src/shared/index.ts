/**
 * Host-side barrel of the shared module the `@im-more/dsh-<platform>`
 * connectors consume. The browser bundle never imports this barrel: it pulls
 * `@deepseek-ai/schemastery`, which has no browser module-table row. The
 * client imports the pure-data modules (`fields.ts`, `secret.ts`,
 * `imMore.ts`) directly instead.
 */
export * from './check.ts'
export * from './fields.ts'
export type * from './imMore.ts'
export * from './platform.ts'
export * from './schema.ts'
export * from './secret.ts'
export type { ThreadScope } from './threadScope.ts'
