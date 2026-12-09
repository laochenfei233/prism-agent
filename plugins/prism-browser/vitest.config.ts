/**
 * Vitest configuration for `@prism/prism-browser`.
 * Reuses the checkout's `tsconfig.base.json` source-plane aliases and resolves
 * `ws` through `packages/api/gateway` so tests run directly against real source
 * without waiting for workspace artifact builds.
 */
import { createRequire } from 'node:module'
import { dirname } from 'node:path'
import { fileURLToPath } from 'node:url'
import { defineConfig } from 'vitest/config'
import tsconfigPaths from 'vite-tsconfig-paths'
import { standardDecoratorPlugin } from '../../vitest.shared.ts'

const gatewayRequire = createRequire(
  fileURLToPath(new URL('../../packages/api/gateway/package.json', import.meta.url)),
)
const wsRoot = dirname(gatewayRequire.resolve('ws/package.json'))

const clientRequire = createRequire(
  fileURLToPath(new URL('../../packages/client/ui-renderer/package.json', import.meta.url)),
)
const reactRoot = dirname(clientRequire.resolve('react/package.json'))

export default defineConfig({
  plugins: [tsconfigPaths({ projects: ['../../tsconfig.base.json'] }), standardDecoratorPlugin()],
  resolve: { alias: { ws: wsRoot, react: reactRoot } },
  test: {
    name: 'prism-browser',
    include: ['tests/**/*.spec.ts'],
    pool: 'forks',
    setupFiles: ['../../scripts/test-proxy-environment.ts'],
  },
})
