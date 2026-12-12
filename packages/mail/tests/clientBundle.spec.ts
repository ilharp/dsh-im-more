/**
 * The built browser artifact: one `__ModuleLoader__.load` registration for
 * this package, with no module-table words and no stylesheets (the client half
 * only registers its descriptor). Runs after `pnpm build` — vitest reads
 * `lib/client.js`, so build first.
 */
import { readFileSync } from 'node:fs'
import { describe, expect, it } from 'vitest'

const bundle = readFileSync(
  new URL('../lib/client.js', import.meta.url),
  'utf8',
)
const body = bundle.replace(/\n\/\/# sourceMappingURL=.*\n?$/, '')

describe('mail client bundle', () => {
  it('registers the package once under its package name', () => {
    expect(bundle.startsWith('window.__ModuleLoader__.load({')).toBe(true)
    expect(bundle.match(/__ModuleLoader__\.load\(/g)).toHaveLength(1)
    expect(bundle).toContain('id:`@im-more/dsh-mail`')
    expect(body.endsWith('});')).toBe(true)
  })

  it('exports the plugin face the client loader activates', () => {
    expect(bundle).toContain('exports.apply=apply')
    expect(bundle).toContain('exports.inject=inject')
  })

  it('has no module-table requests and no stylesheet metadata', () => {
    expect(bundle).not.toContain('require("')
    expect(bundle).not.toContain('meta:')
  })

  it('carries no artwork, so the page draws its own mark for this platform', () => {
    expect(bundle).not.toContain('data:image/')
  })
})
