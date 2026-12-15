/**
 * Session Controller desktop-open behavior: the fork's session spellings hand
 * the request to the composed `desktopFiles` owner untouched, without
 * activating an Agent, and fail loud when that owner is not composed. Path
 * verification and native-command classification belong to the owner and are
 * covered by the workspace-files suite.
 */

import { Context } from '@deepseek-ai/cordis'
import type { DesktopFileOpenRequest, DesktopFileOpenValue, DesktopFiles } from '@deepseek-ai/dsh-api-workspace-files'
import AgentRegistry from '@deepseek-ai/dsh-agent'
import SessionProjectionRegistry from '@deepseek-ai/dsh-session-projection'
import SessionStore from '@deepseek-ai/dsh-session-store'
import { RemoteError } from '@deepseek-ai/dsh-typert-protocol'
import { describe, expect, it, onTestFinished, vi } from 'vitest'
import { createSessionTestController, createSessionTestRemote } from './test-remote.ts'

async function context(): Promise<Context> {
  const ctx = new Context()
  await ctx.plugin(SessionStore)
  await ctx.plugin(SessionProjectionRegistry)
  await ctx.plugin(AgentRegistry)
  onTestFinished(() => ctx.fiber.dispose())
  return ctx
}

/** Structural `desktopFiles` double covering the two re-exposed session spellings. */
function desktopStub(overrides: Partial<Pick<DesktopFiles, 'open' | 'applications'>> = {}): Pick<DesktopFiles, 'open' | 'applications'> {
  return {
    open: vi.fn<(request: DesktopFileOpenRequest, signal: AbortSignal) => Promise<DesktopFileOpenValue>>(
      (_request, _signal) => Promise.resolve({ opened: true }),
    ),
    applications: vi.fn(() => Promise.resolve([])),
    ...overrides,
  }
}

const defaults = {
  defaultModelSelection: () => ({ provider: 'p', model: 'm' }),
  cwd: '/default',
}

describe('session/openWorkspacePath', () => {
  it('hands a Client-resolved workspace path to the composed desktop owner without activating an Agent', async () => {
    const ctx = await context()
    const open = vi.fn(() => Promise.resolve({ opened: true as const }))
    ctx.provide('desktopFiles', desktopStub({ open }) as never)
    const remote = await createSessionTestRemote(ctx, defaults)

    await expect(remote.openWorkspacePath({ path: '/workspace/project/src/a.ts' }))
      .resolves.toEqual({ ok: true, value: { opened: true } })
    expect(open).toHaveBeenCalledWith({ path: '/workspace/project/src/a.ts' }, expect.any(AbortSignal))
    expect(ctx.agents.list()).toEqual([])
  })

  it('forwards reveal and explicit-application requests untouched', async () => {
    const ctx = await context()
    const open = vi.fn<(request: DesktopFileOpenRequest, signal: AbortSignal) => Promise<DesktopFileOpenValue>>(
      () => Promise.resolve({ opened: true }),
    )
    ctx.provide('desktopFiles', desktopStub({ open }) as never)
    const controller = await createSessionTestController(ctx, defaults)

    await controller.openWorkspacePath({ path: '/workspace/report.txt', action: 'reveal' }, new AbortController().signal)
    await controller.openWorkspacePath({ path: '/file.mp3', application: 'music-app' }, new AbortController().signal)
    expect(open.mock.calls.map(([request]) => request)).toEqual([
      { path: '/workspace/report.txt', action: 'reveal' },
      { path: '/file.mp3', application: 'music-app' },
    ])
  })

  it('queries desktop applications through the composed owner', async () => {
    const ctx = await context()
    const applications = [{ id: '/Applications/Music.app', name: 'Music', default: true, icon: null }]
    const query = vi.fn(() => Promise.resolve(applications))
    ctx.provide('desktopFiles', desktopStub({ applications: query }) as never)
    const remote = await createSessionTestRemote(ctx, defaults)

    await expect(remote.workspacePathApplications({ path: '/file.mp3' }))
      .resolves.toEqual({ ok: true, value: applications })
    expect(query).toHaveBeenCalledWith({ path: '/file.mp3' }, expect.any(AbortSignal))
  })

  it('preserves owner failure and cancellation classifications', async () => {
    const ctx = await context()
    const open = vi.fn()
      .mockRejectedValueOnce(new Error('native opener failed'))
      .mockRejectedValueOnce(new RemoteError('gateway/cancelled', 'path open was aborted', {}))
    ctx.provide('desktopFiles', desktopStub({ open }) as never)
    const remote = await createSessionTestRemote(ctx, defaults)

    await expect(remote.openWorkspacePath({ path: '/report.html' })).resolves.toMatchObject({
      ok: false,
      error: { code: 'gateway/internal', message: 'native opener failed' },
    })
    await expect(remote.openWorkspacePath({ path: '/report.html' })).resolves.toMatchObject({
      ok: false,
      error: { code: 'gateway/cancelled' },
    })
  })

  it('fails loud when the workspace-files plugin is not composed', async () => {
    const ctx = await context()
    const remote = await createSessionTestRemote(ctx, defaults)

    await expect(remote.openWorkspacePath({ path: '/report.html' })).resolves.toMatchObject({
      ok: false,
      error: { code: 'gateway/internal', message: expect.stringContaining('workspace-files') },
    })
    await expect(remote.workspacePathApplications({ path: '/report.html' })).resolves.toMatchObject({
      ok: false,
      error: { code: 'gateway/internal' },
    })
  })
})
