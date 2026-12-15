/**
 * Standalone build for the out-of-tree Host half the Loader imports.
 *
 * Every harness import in `src/` is `import type` except `defineTool` and the
 * tool-error constructors from `@deepseek-ai/dsh-tools`, which the tools
 * registration needs as values. The harness packages stay external, resolved
 * from the profile that loads this bundle, exactly as the sibling
 * `plugins/prism-guardrails` does.
 */
import { defineConfig } from 'tsdown'

export default defineConfig({
  name: 'prism-code-map',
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
