/**
 * The Prism family catalog: which packages belong, what each is for, and the
 * Host service name whose presence marks a member as loaded.
 *
 * Membership is static; presence is probed against the live context at read
 * time through the loader's string-keyed service read, so the catalog needs
 * no dependency on any member package.
 *
 * @module @prism/prism-core/family
 */

import type { Context } from '@deepseek-ai/cordis'

/** One known Prism family member. */
export interface PrismFamilyMember {
  /** Stable family id used by the `/prism` output. */
  readonly id: string
  /** The package name as shipped. */
  readonly packageName: string
  /** Host service name whose provision marks the member as loaded. */
  readonly serviceKey: string
  /** One-line role shown by `/prism`. */
  readonly role: string
}

/** The known members, in presentation order. */
export const FAMILY_MEMBERS: readonly PrismFamilyMember[] = [
  {
    id: 'core',
    packageName: '@prism/prism-core',
    serviceKey: 'prismCore',
    role: 'Family status and the scheduled curator passes for memory and wiki',
  },
  {
    id: 'memory',
    packageName: '@prism/prism-memory',
    serviceKey: 'prismMemory',
    role: 'Durable long-term memory with tail recall, tools, and the /memory command',
  },
  {
    id: 'wiki',
    packageName: '@prism/prism-wiki',
    serviceKey: 'wikiVault',
    role: 'LLM-maintained knowledge vault with tools, /wiki, and the Knowledge page',
  },
  {
    id: 'meeting',
    packageName: '@prism/prism-meeting',
    serviceKey: 'meetingMinutes',
    role: 'Meeting records, transcription, configured summaries, and answers',
  },
  {
    id: 'microcompact',
    packageName: '@prism/prism-microcompact',
    serviceKey: 'microcompact',
    role: 'Model-free clearing of stale tool results before summarization compaction',
  },
  {
    id: 'autonomy',
    packageName: '@prism/prism-autonomy',
    serviceKey: 'prism-autonomy',
    role: 'Autonomous approvals preset that keeps deny rails under human control',
  },
]

/** One member with its live presence. */
export interface PrismFamilyEntry extends PrismFamilyMember {
  /** Whether the member's service is provided on the probed context. */
  readonly loaded: boolean
}

/**
 * Probe the family against one context.
 * @param ctx - the context whose provided services mark members as loaded.
 * @returns one entry per family member, in presentation order.
 */
export function familyOf(ctx: Context): PrismFamilyEntry[] {
  return FAMILY_MEMBERS.map((member) => {
    // The string overload reads service names outside this package's typed
    // surface; a member is loaded exactly when its service is provided and
    // its fiber active.
    const probe: unknown = ctx.get(member.serviceKey)
    return { ...member, loaded: probe !== undefined }
  })
}
