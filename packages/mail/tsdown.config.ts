import { defineConfig } from 'tsdown'

const external = ['node-imap', 'nodemailer', 'mailparser', 'html5parser']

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
    neverBundle: (specifier) => external.includes(specifier)
      || specifier.startsWith('node:') || specifier.startsWith('@deepseek-ai/'),
    alwaysBundle: () => false,
  },
})
