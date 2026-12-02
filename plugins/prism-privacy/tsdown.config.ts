/**
 * Standalone build for the out-of-tree Host half the Loader imports.
 *
 * Every harness import in `src/` is `import type` except `CommandDefinitionId`
 * from `@deepseek-ai/dsh-commands/brand`; the harness packages, schemastery,
 * and cosmokit stay external, resolved from the profile that loads this
 * bundle, so a deployment installs nothing of its own.
 */
import { defineConfig } from 'tsdown'

export default defineConfig({
  name: 'prism-privacy',
  entry: ['src/index.ts'],
  outDir: 'lib',
  format: ['esm'],
  platform: 'node',
  target: 'es2024',
  dts: false,
  clean: true,
  fixedExtension: false,
  deps: { neverBundle: [/^@deepseek-ai\//u] },
})
