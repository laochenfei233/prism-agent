/**
 * Test configuration for the out-of-tree privacy bundle.
 *
 * The repository runner collects `packages/*\/*\/tests`, which this directory
 * is not, so the bundle carries its own config. It reuses the checkout's
 * `tsconfig.base.json` paths facade and its decorator pre-transform, so the
 * specs compose the REAL services against `src/` exactly as a workspace
 * package would.
 *
 * Run from this directory:
 *   node ../../node_modules/vitest/vitest.mjs run --config vitest.config.ts
 */
import { defineConfig } from 'vitest/config'
import tsconfigPaths from 'vite-tsconfig-paths'
import { standardDecoratorPlugin } from '../../vitest.shared.ts'

export default defineConfig({
  plugins: [tsconfigPaths({ projects: ['../../tsconfig.base.json'] }), standardDecoratorPlugin()],
  test: {
    name: 'prism-privacy',
    include: ['tests/**/*.spec.ts'],
    // The integration suites drive real Cordis services and real HTTP in one
    // process; forks keep Node's CJS lexer away from worker threads.
    pool: 'forks',
    setupFiles: ['../../scripts/test-proxy-environment.ts'],
  },
})
