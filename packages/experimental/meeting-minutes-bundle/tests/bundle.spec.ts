// Proves the bundle's SHIPPED cordis.patch.yml composes the whole capability: the
// patch file is composed over the shipped base bundle through the boot's own
// algorithm, booted through the real Loader, and the seam, the recognizer, and the
// model-facing tool all come up.
import { mkdtemp, rm, writeFile } from 'node:fs/promises'
import { readFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { fileURLToPath, pathToFileURL } from 'node:url'
import { afterEach, describe, expect, it } from 'vitest'
import { Context } from '@deepseek-ai/cordis'
import Include from '@deepseek-ai/cordis-plugin-include'
import Loader, { type ModuleLoaderV2 } from '@deepseek-ai/cordis-plugin-loader'
import { MemorySessionDataService } from '@deepseek-ai/dsh-agent-loop-testkit'
import { bundlePatchPaths, composeEntries, loadOverlayPatches } from '@deepseek-ai/dsh-app-boot'
import * as SpeechToTextDefinition from '@deepseek-ai/dsh-experimental-speech-to-text'
import * as DashScopeProvider from '@deepseek-ai/dsh-experimental-speech-to-text-dashscope'
import * as MeetingMinutesTool from '@deepseek-ai/dsh-experimental-tool-meeting-minutes'
import FileSystemLocal from '@deepseek-ai/dsh-fs-local'
import * as NativeToolRegistry from '@deepseek-ai/dsh-tool-registry-native'
import SessionProjectionRegistry from '@deepseek-ai/dsh-session-projection'
import SystemPrompt from '@deepseek-ai/dsh-system-prompt'
import ToolRuntime from '@deepseek-ai/dsh-tools'

/** Plugin name prefix the bundle's patch rows carry. */
const BUNDLE_DIR = fileURLToPath(new URL('..', import.meta.url))
/** The shipped base bundle, whose speech rows the bundle's id-targeted overrides target. */
const BASE_DIR = fileURLToPath(new URL('../../../bundle/base', import.meta.url))

interface BundleManifest {
  readonly dsh: { readonly bundle: { readonly patch: string | string[] } }
}

/** The ids the bundle contributes to a profile: the two overridden speech rows and the inserted tool row. */
const BUNDLE_ROW_IDS = ['speech-to-text', 'speech-to-text-dashscope', 'tool-meeting-minutes']

/**
 * The bundle's rows as a profile composes them: its patch over the shipped base bundle, which inserts the speech
 * rows the overrides target.
 */
function rows(): { id?: string; name?: string; config?: unknown }[] {
  const manifest = JSON.parse(readFileSync(join(BUNDLE_DIR, 'package.json'), 'utf8')) as BundleManifest
  const patches = bundlePatchPaths(BUNDLE_DIR, manifest.dsh.bundle).flatMap(file => loadOverlayPatches('dsh', file))
  const baseManifest = JSON.parse(readFileSync(join(BASE_DIR, 'package.json'), 'utf8')) as BundleManifest
  const base = bundlePatchPaths(BASE_DIR, baseManifest.dsh.bundle).flatMap(file => loadOverlayPatches('dsh', file))
  return composeEntries([base, patches])
    .filter(row => typeof row.id === 'string' && BUNDLE_ROW_IDS.includes(row.id))
}

let root: string | undefined
let context: Context | undefined

afterEach(async () => {
  await context?.fiber.dispose()
  context = undefined
  if (root !== undefined) await rm(root, { recursive: true, force: true })
  root = undefined
})

/** Import mapped source modules without claiming support for Node's HMR internals. */
function sourceModuleLoader(importModule: (specifier: string) => Promise<unknown>): ModuleLoaderV2 {
  return {
    version: 'v2',
    import: importModule,
    loadCache: new Map(),
    register(): never { throw new Error('unexpected module hook registration') },
    getOrCreateModuleJob(): never { throw new Error('unexpected module job creation') },
    resolveSync(): never { throw new Error('unexpected synchronous module resolution') },
    load(): never { throw new Error('unexpected module load') },
  }
}

/**
 * Boot the shipped patch's rows through the real Loader.
 * @returns the booted context.
 */
async function boot(): Promise<Context> {
  root = await mkdtemp(join(tmpdir(), 'dsh-meeting-bundle-'))
  const configPath = join(root, 'cordis.yml')
  await writeFile(configPath, [
    // The surrounding composition a profile supplies: the projection registry
    // the prompt provider waits for, the tool runtime with its native root
    // registry, and a filesystem backend. The bundle's own patch adds only its rows.
    "- name: '@deepseek-ai/dsh-session-projection'",
    "- name: '@deepseek-ai/dsh-system-prompt'",
    "- name: '@deepseek-ai/dsh-tools'",
    "- name: '@deepseek-ai/dsh-tool-registry-native'",
    "- name: '@deepseek-ai/dsh-fs-local'",
    ...rows().map(row => [
      `- id: ${row.id ?? ''}`,
      `  name: '${row.name ?? ''}'`,
      ...row.config === undefined || row.config === null
        ? []
        : [`  config: ${JSON.stringify(row.config)}`],
    ].join('\n')),
    '',
  ].join('\n'))

  const ctx = new Context()
  context = ctx
  ctx.baseUrl = pathToFileURL(root).href + '/'
  // The composed session-projection row registers its units' state on
  // `sessionData`, so a provider must be live before the Loader mounts rows.
  await ctx.plugin(MemorySessionDataService)
  await ctx.plugin(Loader)
  ctx.loader.builtins.include = Include
  const modules = new Map<string, unknown>([
    ['@deepseek-ai/dsh-session-projection', SessionProjectionRegistry],
    ['@deepseek-ai/dsh-system-prompt', SystemPrompt],
    ['@deepseek-ai/dsh-tools', ToolRuntime],
    ['@deepseek-ai/dsh-tool-registry-native', NativeToolRegistry],
    ['@deepseek-ai/dsh-fs-local', FileSystemLocal],
    ['@deepseek-ai/dsh-experimental-speech-to-text', SpeechToTextDefinition],
    ['@deepseek-ai/dsh-experimental-speech-to-text-dashscope', DashScopeProvider],
    ['@deepseek-ai/dsh-experimental-tool-meeting-minutes', MeetingMinutesTool],
  ])
  ctx.loader.internal = sourceModuleLoader(async (specifier) => {
    if (!modules.has(specifier)) throw new Error(`unexpected Loader import: ${specifier}`)
    return modules.get(specifier)
  })
  await ctx.loader.create({ name: 'cordis:include', config: { path: pathToFileURL(configPath).href } })
  await ctx.loader.await()
  for (const entry of ctx.loader.entries()) await entry.fiber?.await()
  return ctx
}

describe('the meeting-minutes bundle patch', () => {
  it('overrides the base speech rows and inserts the tool row, in that order', () => {
    expect(rows().map(row => row.id)).toEqual(['speech-to-text', 'speech-to-text-dashscope', 'tool-meeting-minutes'])
    // The overrides keep the packages the base bundle declared; only the tool row is the bundle's own insert.
    expect(rows().map(row => row.name)).toEqual([
      '@deepseek-ai/dsh-experimental-speech-to-text',
      '@deepseek-ai/dsh-experimental-speech-to-text-dashscope',
      '@deepseek-ai/dsh-experimental-tool-meeting-minutes',
    ])
    expect(rows().find(row => row.id === 'speech-to-text')?.config).toEqual({
      defaultProvider: 'dashscope-funasr',
      language: 'zh',
    })
    expect(rows().find(row => row.id === 'speech-to-text-dashscope')?.config).toEqual({ providerId: 'dashscope-funasr' })
  })

  it('boots the bundled capability with the configured default recognizer', async () => {
    const ctx = await boot()
    expect(ctx.get('speechToText')).toBeDefined()
    expect(ctx.get('speechToText')?.listProviders()).toEqual([
      {
        id: 'dashscope-funasr',
        name: 'DashScope fun-asr-realtime',
        location: 'cloud',
        languages: ['auto', 'zh'],
        model: 'fun-asr-realtime',
        maxAudioSeconds: 14400,
      },
    ])
    const tool = ctx.tools.getAll().find(definition => definition.name === 'meeting_minutes')
    expect(tool).toBeDefined()
    expect(tool?.description).toContain('16 kHz mono 16-bit PCM WAV')
  }, 60_000)
})
