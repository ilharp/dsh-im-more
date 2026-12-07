import { defineConfig } from 'tsdown'

export default defineConfig({
  entry: { index: 'lib/types/index.js' },
  outDir: 'lib',
  format: 'esm',
  platform: 'node',
  target: 'es2024',
  fixedExtension: false,
  dts: false,
  clean: false,
  sourcemap: true,
  deps: {
    neverBundle: (specifier: string) =>
      specifier === 'xml2js' ||
      specifier.startsWith('node:') ||
      specifier.startsWith('@deepseek-ai/') ||
      specifier === 'dsh-im-more',
    alwaysBundle: () => false,
  },
})
