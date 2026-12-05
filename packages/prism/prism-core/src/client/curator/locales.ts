/**
 * Locale dictionary for the Curator settings section, in Chinese and English.
 * @module @prism/prism-core/client/curator/locales
 */

/** The section's locale namespace. */
export const NS = 'settings.curator'

/** Every copy key this section reads. */
export type CuratorLocaleKey =
  | 'nav'
  | 'intro'
  | 'hourLabel'
  | 'hourOff'
  | 'autoReviewLabel'
  | 'autoReviewHint'
  | 'promotionLabel'
  | 'promotionHint'
  | 'rowsTitle'
  | 'save'
  | 'saving'
  | 'saved'
  | 'dirty'
  | 'loadFailed'
  | 'applyFailed'

/** Chinese copy. */
export const zh: Record<CuratorLocaleKey, string> = {
  nav: '知识管家',
  intro: '每日巡检的运行时刻与自动行为。修改无需重启，下一次调度即生效。',
  hourLabel: '运行时刻（小时）',
  hourOff: '留空关闭每日巡检',
  autoReviewLabel: '自动派发 lint 评审',
  autoReviewHint: 'wiki 巡检发现问题时自动派发一次评审会话；候选仍需人工批准。',
  promotionLabel: '记忆晋升入列',
  promotionHint: 'memory 巡检晋升的主张逐条进入 wiki 评审队列，等待人工批准。',
  rowsTitle: '巡检行',
  save: '保存',
  saving: '保存中…',
  saved: '已保存',
  dirty: '有未保存的修改',
  loadFailed: '无法读取 Curator 设置：{reason}',
  applyFailed: '保存失败：{reason}',
}

/** English copy. */
export const en: Record<CuratorLocaleKey, string> = {
  nav: 'Knowledge curator',
  intro: 'When the daily passes run and what they may do on their own. Changes apply on the next schedule tick without a restart.',
  hourLabel: 'Run hour',
  hourOff: 'Leave empty to turn the daily passes off',
  autoReviewLabel: 'Dispatch lint reviews automatically',
  autoReviewHint: 'A wiki pass that finds problems dispatches one review session; candidates still wait for approval.',
  promotionLabel: 'Promote memory claims',
  promotionHint: 'Each claim the memory pass promotes joins the wiki review queue for hand approval.',
  rowsTitle: 'Curator rows',
  save: 'Save',
  saving: 'Saving…',
  saved: 'Saved',
  dirty: 'Unsaved changes',
  loadFailed: 'Cannot read the curator settings: {reason}',
  applyFailed: 'Saving failed: {reason}',
}
