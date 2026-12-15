/**
 * The project code map: a durable, incrementally updated navigation index the
 * agent reads before surveying the repository, so a new conversation or agent
 * starts from recorded discovery instead of re-deriving it.
 *
 * The state lives in the project workspace — `.dsh/context/code-map.md` plus
 * per-partition maps under `.dsh/context/maps/` whose meta sidecar records a
 * sha256 per covered file — not in the session log: the map is never injected
 * into a prompt by this plugin, so "model-visible ⟺ logged" is satisfied by
 * the model's own logged reads of the files. Two tools own every write and
 * staleness check; `Read` remains the read path.
 *
 * @module prism-code-map
 */

import type { Context } from '@deepseek-ai/cordis'
import type { Agent } from '@deepseek-ai/dsh-agent'
import { defineTool, ToolArgsError, ToolContextUnavailableError } from '@deepseek-ai/dsh-tools'
import * as map from './map.ts'
import type { CodeMapBounds } from './map.ts'

/** Deployment configuration for the code-map entry. */
export interface Config {
  /** Character cap on the root index. Defaults to `12000`. */
  readonly rootMaxChars?: number
  /** Character cap on one partition's markdown. Defaults to `24000`. */
  readonly partitionMaxChars?: number
  /** File cap on one partition's hashed file set. Defaults to `100`. */
  readonly maxFilesPerPartition?: number
}

/** Resolved size bounds; every bound fails loud at load when unusable. */
export type Bounds = CodeMapBounds

/**
 * Validate the configured bounds.
 * @param config - the deployment's code-map configuration.
 * @returns the resolved bounds with the shipped defaults applied.
 */
export function resolveBounds(config: Config = {}): Bounds {
  const bounds: Bounds = {
    rootMaxChars: config.rootMaxChars ?? 12_000,
    partitionMaxChars: config.partitionMaxChars ?? 24_000,
    maxFilesPerPartition: config.maxFilesPerPartition ?? 100,
  }
  for (const [key, value] of Object.entries(bounds)) {
    if (!Number.isInteger(value) || value < 1) {
      throw new Error(`prism-code-map: ${key} must be an integer >= 1, received ${JSON.stringify(value)}`)
    }
  }
  return bounds
}

/** Cordis plugin name; also the `cordis.patch.yml` row id this bundle inserts. */
export const name = 'prism-code-map'

/** Registries this row contributes to. */
export const inject = ['tools', 'systemPrompt'] as const

/** Order of the map section inside the assembled prompt, next to the memory protocol. */
const SECTION_ORDER = 2400

const SECTION_TEXT = [
  'CODE MAP',
  'If the project keeps .dsh/context/code-map.md, read it before surveying the repository and follow its '
    + 'references instead of re-deriving structure; the map records entry points, module relationships, tests, and '
    + 'open questions found by earlier work.',
  'After a valuable discovery, a completed task, or a code change, update the affected partition with '
    + 'code_map_update — list the files the partition covers so their hashes are recorded — and refresh the root '
    + 'index when its summary changes. Do not rewrite partitions that did not change.',
  'Before trusting a partition, run code_map_verify and re-survey only the files it reports changed or missing. '
    + 'The map is a navigation index; source and tests remain the authority.',
].join('\n')

/**
 * The calling agent's workspace directory, rejecting a caller with no session or no cwd.
 * @param agent - the executing agent, when the caller is model-facing.
 * @returns the canonical working directory.
 */
function workspaceOf(agent: Agent | undefined): string {
  if (!agent) throw new ToolContextUnavailableError('code-map tools require an owning agent session')
  const cwd = agent.session.header.cwd
  if (cwd === undefined || cwd === '') {
    throw new ToolContextUnavailableError('code-map tools require a session with a working directory')
  }
  return cwd
}

/**
 * Rethrow one map-layer failure: the layer's own {@link map.CodeMapArgumentError}
 * becomes a model-facing argument error; environment failures (permissions,
 * disk) stay untouched so the pipeline reports them as execution failures.
 * @param run - the write or check to run.
 * @returns the run's value.
 */
async function asArgsError<T>(run: () => Promise<T>): Promise<T> {
  try {
    return await run()
  } catch (error) {
    if (error instanceof map.CodeMapArgumentError) {
      throw new ToolArgsError([error.message])
    }
    throw error
  }
}

/**
 * Install the code-map section and its two tools.
 *
 * @param ctx - plugin context; the section and tool registrations are scoped to it.
 * @param config - deployment configuration; the size bounds are validated here so a typo fails at load.
 */
export function apply(ctx: Context, config: Config = {}): void {
  const bounds = resolveBounds(config)

  ctx.systemPrompt.section({ name: 'prism-code-map', order: SECTION_ORDER, text: SECTION_TEXT })

  ctx.effect(() => ctx.tools.register(defineTool({
    name: 'code_map_update',
    description: 'Write the project code map: the root index (.dsh/context/code-map.md) or one partition map under '
      + '.dsh/context/maps/. The content REPLACES the target file. For a partition, also list the workspace-relative '
      + 'files it covers so their hashes are recorded for staleness checks.',
    parameters: {
      target: {
        type: 'string',
        required: true,
        enum: ['root', 'partition'],
        description: 'Which map file to write: the root index or one named partition.',
      },
      name: {
        type: 'string',
        description: 'The partition name (lowercase letters, digits, hyphens). Required when target is partition.',
      },
      content: {
        type: 'string',
        required: true,
        description: 'The complete markdown content, replacing any previous content.',
      },
      files: {
        type: 'array',
        items: { type: 'string' },
        description: 'Workspace-relative paths the partition covers; required when target is partition. Each file\'s '
          + 'sha256 is recorded so code_map_verify can detect staleness.',
      },
    },
    output: {
      schema: {
        type: 'object',
        additionalProperties: false,
        properties: {
          path: { type: 'string', required: true },
          hashedFiles: { type: 'integer', required: true },
        },
      },
      render: (_args, value) => [{
        type: 'text',
        text: value.hashedFiles > 0
          ? `Code map updated: ${value.path} (${String(value.hashedFiles)} hashed files).`
          : `Code map updated: ${value.path}.`,
      }],
    },
    async execute(args, exec) {
      const cwd = workspaceOf(exec.agent)
      if (args.target === 'partition') {
        if (args.name === undefined || args.name.trim() === '') {
          throw new ToolArgsError(['name is required when target is partition'])
        }
        if (args.files === undefined || args.files.length === 0) {
          throw new ToolArgsError(['files is required when target is partition: list the workspace-relative files the partition covers'])
        }
        return Promise.resolve(await asArgsError(async () => {
          const partitionName = map.partitionName(args.name!)
          for (const relPath of args.files!) map.assertInsideWorkspace(cwd, relPath)
          const path = await map.writePartition(cwd, partitionName, args.content, args.files!, bounds)
          return { path, hashedFiles: args.files!.length }
        }))
      }
      if (args.name !== undefined && args.name.trim() !== '') {
        throw new ToolArgsError(['name is only accepted when target is partition'])
      }
      if (args.files !== undefined && args.files.length > 0) {
        throw new ToolArgsError(['files is only accepted when target is partition'])
      }
      const path = await asArgsError(() => map.writeRootIndex(cwd, args.content, bounds))
      return Promise.resolve({ path, hashedFiles: 0 })
    },
    presentCall: args => ({ card: 'generic', title: 'Update code map', kind: 'other', rawInput: args }),
  })), 'prism-code-map.updateTool')

  ctx.effect(() => ctx.tools.register(defineTool({
    name: 'code_map_verify',
    description: 'Re-check one partition map against the current files: every covered file\'s recorded hash is '
      + 'compared with the file as it is now. Re-survey only the files reported changed or missing; unchanged '
      + 'entries stay valid.',
    parameters: {
      name: {
        type: 'string',
        required: true,
        description: 'The partition name to verify (lowercase letters, digits, hyphens).',
      },
    },
    output: {
      schema: {
        type: 'object',
        additionalProperties: false,
        properties: {
          changed: { type: 'array', required: true, items: { type: 'string' } },
          missing: { type: 'array', required: true, items: { type: 'string' } },
          fresh: { type: 'integer', required: true },
        },
      },
      render: (_args, value) => [{
        type: 'text',
        text: value.changed.length === 0 && value.missing.length === 0
          ? `Partition is fresh: all ${String(value.fresh)} covered files match their recorded hashes.`
          : `Stale entries: ${String(value.changed.length)} changed, ${String(value.missing.length)} missing, `
            + `${String(value.fresh)} still fresh. Re-survey only the changed and missing files, then update the partition.`,
      }],
    },
    async execute(args, exec) {
      const cwd = workspaceOf(exec.agent)
      return Promise.resolve(await asArgsError(async () => {
        const partitionName = map.partitionName(args.name)
        const meta = await map.readPartitionMeta(cwd, partitionName)
        if (meta === null) {
          throw new Error(`partition "${partitionName}" has never been written; update it with code_map_update first`)
        }
        return map.staleness(cwd, meta)
      }))
    },
    presentCall: args => ({ card: 'generic', title: 'Verify code map partition', kind: 'other', rawInput: args }),
  })), 'prism-code-map.verifyTool')
}
