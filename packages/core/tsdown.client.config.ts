/**
 * The self-built browser bundle of this package's client half: the repository
 * preset's subset for one single-entry plugin, with the module-table words the
 * page resolves through the injected `require` and this package's CSS Modules
 * compiled into its `meta` stylesheets.
 */
import { fileURLToPath } from 'node:url'
import { clientBundle } from '../../scripts/clientBundle.ts'

const PACKAGE_DIR = fileURLToPath(new URL('.', import.meta.url))

export default clientBundle({
  dir: PACKAGE_DIR,
  packageName: 'dsh-im-more',
  entry: 'src/client/index.tsx',
  cssModules: true,
  externals: [
    'react',
    'react/jsx-runtime',
    'react-dom',
    'react-dom/client',
    '@deepseek-ai/cordis',
    '@deepseek-ai/dsh-client-store',
    '@deepseek-ai/dsh-client-ui-primitives',
    '@deepseek-ai/dsh-client-ui-primitives/client',
  ],
})
