/** Standalone build for the Host half of the out-of-tree Prism Peer bundle. */
import { defineConfig } from 'tsdown'

const ID = '@prism/prism-peer'

export default defineConfig({
  name: ID,
  entry: ['src/index.ts'],
  outDir: 'lib',
  format: ['esm'],
  platform: 'node',
  target: 'es2024',
  dts: false,
  clean: true,
  fixedExtension: false,
  deps: { neverBundle: ['@deepseek-ai/cordis', '@deepseek-ai/schemastery'] },
})
