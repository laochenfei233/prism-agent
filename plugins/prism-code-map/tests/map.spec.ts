/**
 * Behavior suite for the project code map.
 *
 * The unit half drives the map layer against temp directories; the tool half
 * drives the REAL tool runtime with a detached session whose cwd is that
 * directory, so the assertions cover what an agent can actually write and
 * verify: the files on disk, the recorded hashes, and the staleness report.
 */

import { mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, describe, expect, it } from 'vitest'
import { Context } from '@deepseek-ai/cordis'
import type { Agent } from '@deepseek-ai/dsh-agent'
import SessionStore, { Session, SESSION_FORMAT_VERSION, SessionId } from '@deepseek-ai/dsh-session'
import SessionProjectionRegistry from '@deepseek-ai/dsh-session-projection'
import SystemPrompt from '@deepseek-ai/dsh-system-prompt'
import ToolRuntime from '@deepseek-ai/dsh-tools'
import { NativeToolExecutor } from '@deepseek-ai/dsh-tool-executor-native'
import { executeModelToolFixture } from '@deepseek-ai/dsh-tool-testkit'
import * as CodeMap from '../src/index.ts'
import * as map from '../src/map.ts'

/** Directories this suite created and removes afterwards. */
const temporary: string[] = []

/** One disposable workspace directory. */
async function workspace(): Promise<string> {
  const root = await mkdtemp(join(tmpdir(), 'prism-code-map-'))
  temporary.push(root)
  return root
}

afterEach(async () => {
  const roots = temporary.splice(0)
  await Promise.all(roots.map(root => rm(root, { recursive: true, force: true })))
})

/** Boot the real tool runtime with the code-map entry and one detached session rooted at `root`. */
async function harness(root: string, config: CodeMap.Config = {}): Promise<{ ctx: Context; agent: Agent }> {
  const ctx = new Context()
  await ctx.plugin(SessionStore)
  await ctx.plugin(SessionProjectionRegistry)
  await ctx.plugin(SystemPrompt, {})
  await ctx.plugin(ToolRuntime, {})
  ctx.tools.setExecutor(new NativeToolExecutor(ctx))
  await ctx.plugin(CodeMap, config)
  const id = SessionId(`code-map-${String(temporary.length)}`)
  const session = Session.create(id, undefined, {
    version: SESSION_FORMAT_VERSION,
    id,
    createdAt: Date.now(),
    cwd: root,
    isSeeded: false,
  })
  const agent = {
    id: session.id,
    session,
    inject: () => undefined,
    options: { provider: 'mock', model: 'mock' },
  } as unknown as Agent
  return { ctx, agent }
}

/** Run one code-map tool call through the real runtime. */
async function runTool(
  ctx: Context,
  agent: Agent,
  name: string,
  args: Record<string, unknown>,
): Promise<{ isError: false; value: Record<string, unknown> } | { isError: true }> {
  const result = await executeModelToolFixture(ctx, {
    callId: 'code-map-call',
    name,
    arguments: args,
    agent,
    signal: new AbortController().signal,
  })
  return result.isError === true ? { isError: true } : { isError: false, value: result.value as Record<string, unknown> }
}

describe('map layer', () => {
  it('rejects absolute paths and workspace escapes', () => {
    expect(() => map.assertInsideWorkspace('C:\\proj', 'C:\\elsewhere\\x.ts')).toThrow('workspace-relative')
    expect(() => map.assertInsideWorkspace('C:\\proj', '..\\outside\\x.ts')).toThrow('escapes the workspace')
    expect(() => map.assertInsideWorkspace('C:\\proj', 'src\\x.ts')).not.toThrow()
  })

  it('rejects a partition name outside the grammar', () => {
    expect(() => map.partitionName('Core')).toThrow('partition name')
    expect(() => map.partitionName('a/b')).toThrow('partition name')
    expect(map.partitionName(' core-router ')).toBe('core-router')
  })

  it('hashes a missing file as null', async () => {
    const root = await workspace()
    expect(await map.hashFile(root, 'absent.ts')).toBeNull()
  })

  it('refuses an over-cap root index', async () => {
    const root = await workspace()
    await expect(map.writeRootIndex(root, 'x'.repeat(31), { rootMaxChars: 30, partitionMaxChars: 100, maxFilesPerPartition: 5 }))
      .rejects.toThrow('root index must be at most 30 characters')
  })
})

describe('code-map tools', () => {
  it('writes the root index and one hashed partition, then reports fresh', async () => {
    const root = await workspace()
    await mkdir(join(root, 'src'), { recursive: true })
    await writeFile(join(root, 'src', 'core.ts'), 'export const core = 1\n')
    const { ctx, agent } = await harness(root)

    const rootWrite = await runTool(ctx, agent, 'code_map_update', { target: 'root', content: '# Code map\n- core: src/core.ts' })
    expect(rootWrite).toEqual({ isError: false, value: { path: join(root, '.dsh', 'context', 'code-map.md'), hashedFiles: 0 } })
    expect(await readFile(join(root, '.dsh', 'context', 'code-map.md'), 'utf8')).toContain('# Code map')

    const partitionWrite = await runTool(ctx, agent, 'code_map_update', {
      target: 'partition',
      name: 'core',
      content: '## core\n- src/core.ts: the only export',
      files: ['src/core.ts'],
    })
    expect(partitionWrite).toEqual({ isError: false, value: { path: join(root, '.dsh', 'context', 'maps', 'core.md'), hashedFiles: 1 } })
    const meta: unknown = JSON.parse(await readFile(join(root, '.dsh', 'context', 'maps', 'core.meta.json'), 'utf8'))
    expect(meta).toEqual({ files: { 'src/core.ts': expect.stringMatching(/^[0-9a-f]{64}$/u) } })

    const verify = await runTool(ctx, agent, 'code_map_verify', { name: 'core' })
    expect(verify).toEqual({ isError: false, value: { changed: [], missing: [], fresh: 1 } })
  })

  it('marks a changed file stale and reports the rest fresh', async () => {
    const root = await workspace()
    await mkdir(join(root, 'src'), { recursive: true })
    await writeFile(join(root, 'src', 'a.ts'), 'a\n')
    await writeFile(join(root, 'src', 'b.ts'), 'b\n')
    const { ctx, agent } = await harness(root)
    await runTool(ctx, agent, 'code_map_update', {
      target: 'partition',
      name: 'src',
      content: '## src',
      files: ['src/a.ts', 'src/b.ts'],
    })

    await writeFile(join(root, 'src', 'a.ts'), 'a changed\n')
    const verify = await runTool(ctx, agent, 'code_map_verify', { name: 'src' })
    expect(verify).toEqual({ isError: false, value: { changed: ['src/a.ts'], missing: [], fresh: 1 } })
  })

  it('reports a deleted file as missing', async () => {
    const root = await workspace()
    await mkdir(join(root, 'src'), { recursive: true })
    await writeFile(join(root, 'src', 'gone.ts'), 'gone\n')
    const { ctx, agent } = await harness(root)
    await runTool(ctx, agent, 'code_map_update', {
      target: 'partition',
      name: 'src',
      content: '## src',
      files: ['src/gone.ts'],
    })

    await rm(join(root, 'src', 'gone.ts'))
    const verify = await runTool(ctx, agent, 'code_map_verify', { name: 'src' })
    expect(verify).toEqual({ isError: false, value: { changed: [], missing: ['src/gone.ts'], fresh: 0 } })
  })

  it('rejects a partition write whose file escapes the workspace, writing nothing', async () => {
    const root = await workspace()
    const { ctx, agent } = await harness(root)
    const result = await runTool(ctx, agent, 'code_map_update', {
      target: 'partition',
      name: 'escape',
      content: '## escape',
      files: ['../outside.ts'],
    })
    expect(result.isError).toBe(true)
    await expect(readFile(join(root, '.dsh', 'context', 'maps', 'escape.meta.json'))).rejects.toThrow()
  })

  it('rejects a partition listing a missing file, writing nothing', async () => {
    const root = await workspace()
    const { ctx, agent } = await harness(root)
    const result = await runTool(ctx, agent, 'code_map_update', {
      target: 'partition',
      name: 'absent',
      content: '## absent',
      files: ['src/absent.ts'],
    })
    expect(result.isError).toBe(true)
    await expect(readFile(join(root, '.dsh', 'context', 'maps', 'absent.meta.json'))).rejects.toThrow()
  })

  it('fails loud when a meta sidecar exists but is corrupt', async () => {
    const root = await workspace()
    await mkdir(join(root, '.dsh', 'context', 'maps'), { recursive: true })
    await writeFile(join(root, '.dsh', 'context', 'maps', 'broken.meta.json'), '{ not json')
    const { ctx, agent } = await harness(root)
    const result = await runTool(ctx, agent, 'code_map_verify', { name: 'broken' })
    expect(result.isError).toBe(true)
  })

  it('fails loud at load on an unusable bound', async () => {
    const ctx = new Context()
    await ctx.plugin(SessionStore)
    await ctx.plugin(SessionProjectionRegistry)
    await ctx.plugin(SystemPrompt, {})
    await ctx.plugin(ToolRuntime, {})
    ctx.tools.setExecutor(new NativeToolExecutor(ctx))
    let message = ''
    try {
      await ctx.plugin(CodeMap, { rootMaxChars: 0 })
    } catch (error) {
      message = error instanceof Error ? error.message : String(error)
    }
    expect(message).toContain('rootMaxChars must be an integer >= 1')
  })

  it('mounts the section that points the agent at the map', async () => {
    const root = await workspace()
    const { ctx, agent } = await harness(root)
    const { renderPrompt } = await import('@deepseek-ai/dsh-system-prompt')
    const prompt = renderPrompt(await ctx.systemPrompt.assemble({ agent, scope: agent }))
    expect(prompt).toContain('CODE MAP')
    expect(prompt).toContain('.dsh/context/code-map.md')
    expect(prompt).toContain('code_map_verify')
  })
})
