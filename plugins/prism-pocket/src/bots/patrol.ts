/**
 * Patrol schedules: recurring follow-ups that drive a bot-bound session,
 * with replies reaching the chat through the normal outbox. Creation rides
 * the host ScheduleService; tasks carry a reserved title prefix, so
 * `/patrol` lists and `/patrol off` clears only the tasks the pocket
 * created, never the operator's other schedules.
 *
 * @module @prism/prism-pocket/bots
 */

/** The timing rules a patrol task may carry, mirrored from the host schema's discriminant. */
export type PatrolTimingKind = 'after' | 'at' | 'every' | 'daily' | 'weekly' | 'cron' | 'rrule'

/**
 * A patrol timing rule. Only the discriminant is pinned here — the route
 * checks it and the host service validates the full shape on create, so a
 * malformed rule fails loud at the earliest resolvable point.
 */
export type PatrolTiming = { readonly kind: PatrolTimingKind } & { readonly [field: string]: unknown }

/** The timing discriminants, in the host schema's order. */
export const PATROL_TIMING_KINDS: readonly PatrolTimingKind[] = ['after', 'at', 'every', 'daily', 'weekly', 'cron', 'rrule']

/** The reserved title prefix of every pocket-created patrol task. */
export const PATROL_TITLE_PREFIX = 'pocket-patrol:'

/** The longest prompt slice a patrol title carries. */
const PATROL_TITLE_PROMPT_CHARS = 80

/** One patrol task as the chat and the page see it. */
export interface PatrolTaskView {
  readonly id: string
  readonly title: string
}

/** What the binding and the routes need from the host scheduler. */
export interface PatrolLike {
  /**
   * Create one patrol task driving the session.
   * @param sessionId - the session every occurrence drives.
   * @param prompt - the instruction sent at each occurrence.
   * @param timing - the timing rule; the host service validates the full shape.
   * @returns the created task's id.
   */
  createForSession(sessionId: string, prompt: string, timing: PatrolTiming): Promise<{ id: string }>
  /**
   * List the pocket-created patrol tasks of one session.
   * @param sessionId - the session the tasks drive.
   */
  listForSession(sessionId: string): Promise<readonly PatrolTaskView[]>
  /**
   * Remove one patrol task by id.
   * @param id - the task id, as listed.
   */
  remove(id: string): Promise<void>
}

/**
 * The stored title of one patrol task with the given prompt.
 * @param prompt - the task's instruction.
 */
export function patrolTitle(prompt: string): string {
  return `${PATROL_TITLE_PREFIX} ${prompt.trim().slice(0, PATROL_TITLE_PROMPT_CHARS)}`
}

/**
 * Whether one stored title belongs to a pocket-created patrol task.
 * @param title - the stored task title.
 */
export function isPatrolTitle(title: string): boolean {
  return title.startsWith(PATROL_TITLE_PREFIX)
}

/**
 * The bilingual chat text listing one session's patrol tasks.
 * @param tasks - the tasks in stored order.
 */
export function patrolListText(tasks: readonly PatrolTaskView[]): string {
  if (tasks.length === 0) return '当前没有定时巡检 · No patrol tasks.'
  const lines = tasks.map(task => `- ${task.title} (${task.id})`)
  return `${tasks.length} 个巡检任务 · Patrol tasks:\n${lines.join('\n')}`
}
