/**
 * Patrol schedule helpers: the reserved title prefix, the title builder,
 * and the bilingual list text.
 *
 * @module @prism/prism-pocket/tests/bots
 */

import { describe, expect, it } from 'vitest'
import { isPatrolTitle, patrolListText, patrolTitle, PATROL_TITLE_PREFIX, type PatrolTaskView } from '../../src/bots/patrol.ts'

describe('patrol titles', () => {
  it('prefixes and trims the prompt, capping the title length', () => {
    expect(patrolTitle('  逐日检查构建  ')).toBe(`${PATROL_TITLE_PREFIX} 逐日检查构建`)
    const long = 'x'.repeat(200)
    expect(patrolTitle(long).length).toBeLessThanOrEqual(PATROL_TITLE_PREFIX.length + 1 + 80)
    expect(isPatrolTitle(patrolTitle('x'))).toBe(true)
    expect(isPatrolTitle('daily build check')).toBe(false)
  })
})

describe('patrolListText', () => {
  it('reads empty as none and lists every task otherwise', () => {
    expect(patrolListText([])).toContain('没有定时巡检')
    const tasks: PatrolTaskView[] = [
      { id: 'schedule-a', title: `${PATROL_TITLE_PREFIX} morning check` },
      { id: 'schedule-b', title: `${PATROL_TITLE_PREFIX} hourly check` },
    ]
    const text = patrolListText(tasks)
    expect(text).toContain('2 个巡检任务')
    expect(text).toContain('schedule-a')
    expect(text).toContain('hourly check')
  })
})
