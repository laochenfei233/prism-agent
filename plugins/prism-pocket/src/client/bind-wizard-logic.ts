/**
 * The bind wizard's pure logic: the step machine, the patrol timing bodies,
 * and the submit orchestration — kept free of React and UI imports so the
 * tests run in plain node.
 *
 * @module @prism/prism-pocket/client/bind-wizard-logic
 */

import type { BotRoleView } from './wire.ts'

/** The four wizard steps in order; the session step exists only without a preset session. */
export type WizardStep = 'session' | 'channel' | 'role' | 'details'

/**
 * The step the wizard shows, derived from its selections.
 * @param presetSession - the session the wizard was opened with, when preset.
 * @param sessionId - the picked session.
 * @param channel - the picked channel.
 * @param roleId - the picked role.
 * @param creatingRole - whether the new-role option is selected.
 */
export function wizardStepOf(
  presetSession: string | undefined,
  sessionId: string | undefined,
  channel: string | undefined,
  roleId: string | undefined,
  creatingRole: boolean,
): WizardStep {
  if (presetSession === undefined && sessionId === undefined) return 'session'
  if (channel === undefined) return 'channel'
  if (roleId === undefined && !creatingRole) return 'role'
  return 'details'
}

/**
 * The patrol timing one preset selection builds.
 * @param preset - the cadence the operator picked.
 * @param time - the local HH:mm time for the daily preset.
 * @param cron - the raw five-field expression for the cron preset.
 * @param zone - the IANA zone the host scheduler evaluates in.
 */
export function patrolTimingOf(preset: 'daily' | 'hourly' | 'cron', time: string, cron: string, zone: string): Record<string, unknown> {
  if (preset === 'daily') return { kind: 'daily', daily: { time: `${time}:00`, time_zone: zone } }
  if (preset === 'hourly') return { kind: 'cron', cron: { expression: '0 * * * *', time_zone: zone } }
  return { kind: 'cron', cron: { expression: cron, time_zone: zone } }
}

/**
 * Whether one role's persona differs from the draft, so the submit must update it.
 * @param role - the picked role, when an existing one was selected.
 * @param draft - the textarea draft.
 */
export function personaChanged(role: BotRoleView | undefined, draft: string): boolean {
  return draft.trim() !== (role?.persona ?? '').trim()
}

/** The selections one submit carries. */
export interface BindSubmitInput {
  readonly channel: string
  readonly roles: readonly BotRoleView[]
  readonly sessionId: string
  readonly roleId?: string
  readonly creatingRole: boolean
  readonly persona: string
  readonly patrolOn: boolean
  readonly patrolPrompt: string
  readonly patrolPreset: 'daily' | 'hourly' | 'cron'
  readonly patrolTime: string
  readonly patrolCron: string
  readonly zone: string
}

/**
 * Run the whole binding: create the role when asked (persona travels on the
 * create), bind the session, update a changed persona, and arm patrol.
 * @param post - one bots action call.
 * @param input - the wizard's selections.
 * @returns the role id the session ended up bound to.
 */
export async function runBindSubmit(
  post: (channel: string, body: Record<string, unknown>) => Promise<Record<string, unknown>>,
  input: BindSubmitInput,
): Promise<{ roleId: string }> {
  let id = input.roleId
  if (input.creatingRole || id === undefined) {
    const created = await post(input.channel, { action: 'roleAdd', persona: input.persona.trim() })
    const createdId = typeof created.created === 'string' ? created.created : undefined
    if (createdId === undefined) throw new Error('role create returned no id')
    id = createdId
  } else {
    const existing = input.roles.find(role => role.id === id)
    if (personaChanged(existing, input.persona)) {
      await post(input.channel, { action: 'roleUpdate', roleId: id, persona: input.persona.trim() })
    }
  }
  await post(input.channel, { action: 'bindSession', roleId: id, sessionId: input.sessionId })
  if (input.patrolOn && input.patrolPrompt.trim().length > 0) {
    await post(input.channel, {
      action: 'patrolCreate',
      roleId: id,
      prompt: input.patrolPrompt.trim(),
      timing: patrolTimingOf(input.patrolPreset, input.patrolTime.trim(), input.patrolCron.trim(), input.zone),
    })
  }
  return { roleId: id }
}
