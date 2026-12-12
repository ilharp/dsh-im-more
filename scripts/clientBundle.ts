/**
 * Shared build preset for the browser bundles of the im-more packages: the
 * lazy-CJS artifact `window.__ModuleLoader__.load({ id, factory, meta })` the
 * official Web client loads for a `dsh.client` package, with module-table words
 * externalized, CSS Modules compiled to hashed class maps plus a deferred
 * stylesheet text producer, imported images inlined as data URLs, and a purity
 * gate that rejects any value import the module table cannot answer.
 *
 * The preset covers the subset these packages use: one entry, no dynamic
 * imports, and images as the only assets (a bundle is a single script, so an
 * asset URL would have nothing to resolve against).
 */
import { transform } from 'lightningcss'
import { readFile } from 'node:fs/promises'
import { dirname, relative, resolve } from 'node:path'
import type { TsdownPlugin, UserConfig } from 'tsdown'
import { Rolldown, defineConfig } from 'tsdown'

/** Options of one package's browser bundle. */
export interface ClientBundleOptions {
  /** Package root; normally `import.meta.dirname` of the package's tsdown config. */
  readonly dir: string
  /** Package name the bundle registers; the module system's row id. */
  readonly packageName: string
  /** Entry file, package-relative. */
  readonly entry: string
  /** Output file inside `lib`, default `client.js`. */
  readonly outFile?: string
  /** Module-table specifiers the injected `require` answers; everything else is bundled. */
  readonly externals?: readonly string[]
  /** Compile `*.module.css` / `*.module.scss` into hashed class maps and a `meta.stylesheets` producer. */
  readonly cssModules?: boolean
}

/** Virtual-id wrapper keeping module CSS away from tsdown's own css pipeline. */
const CSS_VIRTUAL_PREFIX = '\0im-more-css:'
const CSS_VIRTUAL_SUFFIX = '.mjs'

/** Stylesheet names the preset compiles as CSS Modules; `.scss` goes through Dart Sass first. */
const STYLESHEET_EXTENSIONS = ['.module.css', '.module.scss'] as const

/**
 * Image extensions the preset inlines. Rolldown's `dataurl` module type keeps
 * the bytes verbatim: an SVG becomes percent-encoded `image/svg+xml` text and a
 * PNG becomes base64 `image/png`, both loadable as an `<img>` source without
 * touching the artwork file.
 */
const IMAGE_LOADERS = { '.svg': 'dataurl', '.png': 'dataurl' } as const

/** Stylesheet path within the package, the key of its metadata record. */
interface CompiledClientStyle {
  readonly path: string
  readonly expression: string
}

const STYLE_MARKER = '/*__IM_MORE_STYLE_META__*/'

/**
 * Source of one CSS Modules stylesheet, as the CSS text lightningcss consumes.
 * @param fileId - absolute path of the stylesheet.
 * @returns the stylesheet's CSS bytes.
 */
async function stylesheetSource(fileId: string): Promise<Uint8Array> {
  if (!fileId.endsWith('.scss')) return new Uint8Array(await readFile(fileId))
  const sass = await import('sass-embedded')
  const { css } = await sass.compileAsync(fileId, {
    style: 'expanded',
    charset: false,
  })
  return new TextEncoder().encode(css)
}

/**
 * Build the tsdown config of one im-more package's browser bundle.
 * @param options - the package, its entry and the modules the module table answers.
 * @returns the tsdown config.
 */
export function clientBundle(options: ClientBundleOptions): UserConfig {
  const packageDir = options.dir
  const packageName = options.packageName
  const entryFile = options.outFile ?? 'client.js'
  const externals = new Set(options.externals ?? [])
  const cssModules = options.cssModules === true
  const styles = new Map<string, CompiledClientStyle>()

  /** Package-relative stylesheet path of one physical file. */
  function stylePathOf(fileId: string): string {
    const path = relative(packageDir, fileId)
    if (path.startsWith('..'))
      throw new Error(
        `${packageName} client bundle: stylesheet ${fileId} is outside the package`,
      )
    return path.split('\\').join('/')
  }

  function clientPlugins(): TsdownPlugin[] {
    const plugins: TsdownPlugin[] = [
      {
        // One build's stylesheet records must not leak into the next (watch rebuilds).
        name: 'im-more-style-reset',
        buildStart() {
          styles.clear()
        },
      },
      {
        // Build-time mirror of the module-edge rules: the declared externals stay external, and every other
        // @deepseek-ai value import is a build error.
        name: 'im-more-bundle-purity',
        resolveId(source: string) {
          if (!source.startsWith('@deepseek-ai/')) return null
          if (externals.has(source)) return null
          throw new Error(
            `${packageName} client bundle: "${source}" is not in the module-table externals — ` +
              'cross-plugin value imports are forbidden; consume mounted cordis services instead ' +
              '(type-only imports are erased and never reach this gate)',
          )
        },
      },
    ]
    if (cssModules) {
      plugins.push(
        {
          name: 'im-more-css-modules-inline',
          resolveId(source: string, importer: string | undefined) {
            if (
              !STYLESHEET_EXTENSIONS.some((extension) =>
                source.endsWith(extension),
              )
            )
              return null
            if (importer === undefined) return null
            return (
              CSS_VIRTUAL_PREFIX +
              resolve(dirname(importer), source) +
              CSS_VIRTUAL_SUFFIX
            )
          },
          async load(virtualId: string) {
            if (!virtualId.startsWith(CSS_VIRTUAL_PREFIX)) return null
            const fileId = virtualId.slice(
              CSS_VIRTUAL_PREFIX.length,
              -CSS_VIRTUAL_SUFFIX.length,
            )
            const compiled = transform({
              filename: fileId,
              code: await stylesheetSource(fileId),
              cssModules: { pattern: '[hash]_[local]' },
              minify: true,
            })
            const classMap: Record<string, string> = {}
            for (const [local, exp] of Object.entries(compiled.exports ?? {}))
              classMap[local] = exp.name
            styles.set(virtualId, {
              path: stylePathOf(fileId),
              expression: JSON.stringify(compiled.code.toString()),
            })
            return {
              code: `export default ${JSON.stringify(classMap)};`,
              moduleSideEffects: 'no-treeshake',
            }
          },
        },
        {
          name: 'im-more-style-factory',
          renderChunk(code: string) {
            const marker = code.indexOf(STYLE_MARKER)
            if (
              marker < 0 ||
              code.includes(STYLE_MARKER, marker + STYLE_MARKER.length)
            ) {
              throw new Error(
                `${packageName} client bundle: missing or repeated style factory marker`,
              )
            }
            const resources = [...styles.values()]
            const expression = resources
              .map(
                (style) =>
                  `${JSON.stringify(style.path)}: { text: (context) => ${style.expression} }`,
              )
              .join(',')
            const replacement =
              resources.length === 0
                ? ''
                : `, meta: () => ({ stylesheets: {${expression}} })`
            const output = new Rolldown.RolldownMagicString(code)
            output.overwrite(marker, marker + STYLE_MARKER.length, replacement)
            return output
          },
        },
      )
    }
    return plugins
  }

  return defineConfig({
    entry: { client: options.entry },
    outDir: 'lib',
    format: 'cjs',
    platform: 'browser',
    target: 'es2024',
    dts: false,
    sourcemap: true,
    minify: { compress: false, mangle: false },
    clean: false,
    deps: {
      neverBundle: (specifier: string) => externals.has(specifier),
      alwaysBundle: (specifier: string) => !externals.has(specifier),
    },
    inputOptions: {
      resolve: {
        conditionNames: [
          'production',
          'browser',
          'import',
          'module',
          'default',
        ],
      },
    },
    loader: IMAGE_LOADERS,
    define: {
      'process.env.NODE_ENV': JSON.stringify(
        process.env.NODE_ENV ?? 'production',
      ),
      'import.meta.env.MODE': JSON.stringify(
        process.env.NODE_ENV ?? 'production',
      ),
      'import.meta.env': JSON.stringify({
        MODE: process.env.NODE_ENV ?? 'production',
      }),
    },
    plugins: clientPlugins(),
    outputOptions: {
      entryFileNames: entryFile,
      chunkFileNames: '[name].js',
      banner: `window.__ModuleLoader__.load({ id: ${JSON.stringify(packageName)}, factory: (require) => {`,
      intro: 'var module = { exports: {} }; var exports = module.exports;',
      footer: `return module.exports; }${STYLE_MARKER} });`,
    },
  })
}
