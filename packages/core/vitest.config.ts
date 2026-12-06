import { fileURLToPath } from 'node:url'
import { defineConfig } from 'vitest/config'

/**
 * The published `@deepseek-ai/dsh-client-ui-primitives/client` artifact is a
 * lazy-CJS module-table bundle (it registers through
 * `window.__ModuleLoader__`), so tests resolve the same exports through the
 * package's shipped sources instead, exactly like the repository's tests
 * resolve workspace imports through tsconfig paths.
 */
const PRIMITIVES_SRC = fileURLToPath(
  new URL(
    './node_modules/@deepseek-ai/dsh-client-ui-primitives/src/client/index.ts',
    import.meta.url,
  ),
)

export default defineConfig({
  test: {
    include: ['tests/**/*.spec.ts', 'tests/**/*.spec.tsx'],
    environment: 'node',
  },
  resolve: {
    alias: [
      {
        find: /^@deepseek-ai\/dsh-client-ui-primitives\/client$/,
        replacement: PRIMITIVES_SRC,
      },
    ],
  },
})
