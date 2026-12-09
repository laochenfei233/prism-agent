/**
 * Standalone multi-target build for `@prism/prism-browser`:
 * 1. Host ESM bundle (`lib/index.js`) with `ws` bundled so the out-of-tree plugin
 *    needs no separate runtime install when loaded by a profile.
 * 2. Web Client CJS bundle (`lib/client.js`) registered via `window.__ModuleLoader__.load`,
 *    keeping React and Cordis shell baselines external.
 * 3. Chrome MV3 extension bundles (`extension/background.js`, `extension/popup.js`).
 */
import { createRequire } from 'node:module'
import { dirname } from 'node:path'
import { fileURLToPath } from 'node:url'
import { defineConfig } from 'tsdown'

const ID = '@prism/prism-browser'

const gatewayRequire = createRequire(
  fileURLToPath(new URL('../../packages/api/gateway/package.json', import.meta.url)),
)
const wsRoot = dirname(gatewayRequire.resolve('ws/package.json'))

const CLIENT_BASELINE = [
  'react',
  'react/jsx-runtime',
  'react-dom',
  'react-dom/client',
  '@deepseek-ai/cordis',
  '@deepseek-ai/dsh-client-store',
  '@deepseek-ai/dsh-client-ui-slots',
  '@deepseek-ai/dsh-client-ui-primitives',
]

export default defineConfig([
  {
    name: ID,
    entry: ['src/index.ts'],
    outDir: 'lib',
    format: ['esm'],
    platform: 'node',
    target: 'es2024',
    dts: false,
    clean: true,
    fixedExtension: false,
    alias: { ws: wsRoot },
    tsconfig: 'tsconfig.json',
    deps: {
      neverBundle: [/^@deepseek-ai\//u],
      alwaysBundle: ['ws'],
      onlyBundle: ['ws'],
    },
  },
  {
    name: `${ID}/client`,
    entry: { client: 'src/client/index.tsx' },
    outDir: 'lib',
    format: ['cjs'],
    platform: 'browser',
    target: 'es2024',
    tsconfig: 'tsconfig.client.json',
    dts: false,
    clean: false,
    sourcemap: true,
    fixedExtension: false,
    deps: { neverBundle: CLIENT_BASELINE },
    outputOptions: {
      entryFileNames: 'client.js',
      banner: `window.__ModuleLoader__.load({ id: ${JSON.stringify(ID)}, factory: (require) => {`,
      intro: 'var module = { exports: {} }; var exports = module.exports;',
      footer: 'return module.exports; } });',
    },
  },
  {
    name: `${ID}/extension`,
    entry: {
      background: 'src/extension/background.ts',
      popup: 'src/extension/popup.ts',
    },
    outDir: 'extension',
    format: ['esm'],
    platform: 'browser',
    target: 'es2022',
    tsconfig: 'tsconfig.extension.json',
    dts: false,
    clean: false,
    fixedExtension: false,
    outputOptions: {
      entryFileNames: '[name].js',
    },
  },
])
