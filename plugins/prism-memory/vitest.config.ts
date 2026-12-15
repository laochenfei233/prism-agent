/**
 * Test configuration for the out-of-tree bundle.
 *
 * The repository runner collects `packages/*\/*\/tests`, which this directory
 * is not, so the bundle carries its own config. It reuses the checkout's
 * `tsconfig.base.json` paths facade and its decorator pre-transform, so the
 * specs compose the REAL services against `src/` exactly as a workspace package
 * would, instead of a hand-built stand-in.
 *
 * Run from this directory:
 *   node ../../node_modules/vitest/vitest.mjs run --config vitest.config.ts
 */
import { createRequire } from 'node:module'
import { dirname } from 'node:path'
import { fileURLToPath } from 'node:url'
import { defineConfig } from 'vitest/config'
import tsconfigPaths from 'vite-tsconfig-paths'
import { standardDecoratorPlugin } from '../../vitest.shared.ts'

// The bundle sits outside the pnpm workspace, so it has no dependency tree of
// its own. `zod` is a real runtime import; resolve it through the checkout
// package that declares it, exactly as tsconfig.json does for the typecheck.
const checkoutRequire = createRequire(
  fileURLToPath(new URL('../../packages/storage/storage-domain/package.json', import.meta.url)),
)
const zodRoot = dirname(checkoutRequire.resolve('zod/package.json'))
// The out-of-tree plugin has no dependency tree of its own, so React resolves
// through the workspace package that declares it, matching the browser face.
const checkoutReactRequire = createRequire(
  fileURLToPath(new URL('../../packages/prism/prism-core/package.json', import.meta.url)),
)
const reactRoot = dirname(checkoutReactRequire.resolve('react/package.json'))
const reactDomRoot = dirname(checkoutReactRequire.resolve('react-dom/package.json'))
// The browser module table resolves the package root to the client exports, not
// the Host entry the base paths map it to.
const primitivesClient = fileURLToPath(new URL('../../packages/client/ui-primitives/src/client/index.ts', import.meta.url))

export default defineConfig({
  plugins: [tsconfigPaths({ projects: ['../../tsconfig.base.json'] }), standardDecoratorPlugin()],
  resolve: {
    alias: {
      zod: zodRoot,
      react: reactRoot,
      'react-dom': reactDomRoot,
      '@deepseek-ai/dsh-client-ui-primitives': primitivesClient,
    },
  },
  test: {
    name: 'prism-memory',
    include: ['tests/**/*.spec.{ts,tsx}'],
    // These suites drive real Cordis services in one process; forks keep Node's
    // CJS lexer away from worker threads, matching the repository runner.
    pool: 'forks',
    // `scripts/test-invariants.ts` was removed with the upstream invariant
    // rework; the proxy environment setup is the only remaining prerequisite.
    setupFiles: ['../../scripts/test-proxy-environment.ts'],
  },
})
