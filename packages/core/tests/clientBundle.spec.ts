/**
 * The built browser artifact: one `__ModuleLoader__.load` registration whose
 * factory keeps the module-table words external, whose stylesheets match the
 * package's CSS Modules, and whose meta factory produces their text. Runs
 * after `pnpm build` — vitest reads `lib/client.js`, so CI and local runs must
 * build first.
 */
import { readFileSync } from 'node:fs'
import { describe, expect, it } from 'vitest'

const bundle = readFileSync(
  new URL('../lib/client.js', import.meta.url),
  'utf8',
)
const body = bundle.replace(/\n\/\/# sourceMappingURL=.*\n?$/, '')

describe('client bundle', () => {
  it('registers the package once through the module loader', () => {
    expect(bundle.startsWith('window.__ModuleLoader__.load({')).toBe(true)
    expect(bundle.match(/__ModuleLoader__\.load\(/g)).toHaveLength(1)
    expect(bundle).toContain('id:`dsh-im-more`')
    expect(body.endsWith('});')).toBe(true)
  })

  it('resolves the module-table words through the injected require and nothing else', () => {
    for (const specifier of [
      'react',
      'react/jsx-runtime',
      '@deepseek-ai/dsh-client-store',
      '@deepseek-ai/dsh-client-ui-primitives/client',
    ]) {
      expect(bundle).toContain(`require("${specifier}")`)
    }
    // The connector runtime and its schemastery dependency never reach the browser.
    expect(bundle).not.toContain('schemastery')
    expect(bundle).not.toContain('registerPlatform')
  })

  it('exposes every CSS Module as a stylesheet text producer keyed by its package path', () => {
    const keys = [
      ...bundle.matchAll(/"(src\/client\/[A-Za-z.-]+\.module\.scss)":\{text:/g),
    ].map((match) => match[1])
    expect(keys).toEqual([
      'src/client/BotsPage.module.scss',
      'src/client/dialog.module.scss',
    ])
    for (const file of ['BotsPage.module.scss', 'dialog.module.scss']) {
      expect(
        readFileSync(new URL(`../src/client/${file}`, import.meta.url), 'utf8')
          .length,
      ).toBeGreaterThan(0)
    }
    expect(bundle).toContain('var(--dsw-alias-')
  })

  it('exports the plugin face the client loader activates', () => {
    expect(bundle).toContain('exports.apply=apply')
    expect(bundle).toContain('exports.inject=inject')
  })
})
