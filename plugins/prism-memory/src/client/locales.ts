/**
 * Product copy for the memory page.
 *
 * One namespace, two dictionaries with the same key set. The page receives a
 * translator bound to this namespace and never renders a literal string, so a
 * missing translation is a compile error rather than English leaking into a
 * Chinese build.
 *
 * @module @prism/prism-memory/client/locales
 */

/** Dictionary namespace owned by this plugin. */
export const NS = 'prismMemory.panel'

/** Chinese dictionary; its key set is this plugin's copy contract. */
export const zh = {
  panel: '记忆',
  title: '长期记忆',
  counts: '共 {total} 条 · {pending} 条待审 · {layers} 个层',
  searchHint: '按关键词查找记忆',
  searchAction: '查找',
  searchClear: '清除',
  addHint: '记住一条事实：一句话，脱离本次对话也能看懂',
  addAction: '记住',
  layerLabel: '归入',
  reviewHeading: '待审（通过后才进入模型视野）',
  reviewApprove: '通过',
  reviewReject: '驳回',
  recentHeading: '最近的记忆',
  searchHeading: '匹配结果',
  empty: '还没有任何记忆。用上面的输入框记住第一条。',
  noMatch: '没有匹配的记忆。',
  loading: '读取中…',
  failed: '无法读取记忆：{reason}',
  retry: '重试',
  stored: '已记住 {id}',
  existing: '已存在同一条，复用计数 +1：{id}',
  approved: '已通过 {id}',
  rejected: '已驳回 {id}',
  editAction: '改写',
  editSave: '保存',
  editCancel: '取消',
  editHint: '改写这条主张；旧措辞留在取代链上',
  retireAction: '退役',
  edited: '已改写 {id}',
  retired: '已退役 {id}',
  scopeLabel: '范围',
  tabRecords: '记忆',
  tabPatrol: '每日巡检',
  tabListLabel: '记忆视图',
  patrolTitle: '每日巡检',
  patrolEnabledLabel: '启用每日巡检',
  patrolEnabledSummary: '每天 {time} 自动巡检记忆与 wiki；保存后下一次调度即生效。',
  patrolDisabledSummary: '已关闭：保存后删除两条巡检行，也不再创建。',
  patrolHourLabel: '运行时刻',
  patrolLocalTime: '本地时间',
  patrolAutoReviewLabel: '自动派发 lint 评审',
  patrolAutoReviewHint: 'wiki 巡检发现问题时自动派发一次评审会话；候选仍需人工批准。',
  patrolPromotionLabel: '记忆晋升入列',
  patrolPromotionHint: 'memory 巡检晋升的主张逐条进入 wiki 评审队列，等待人工批准。',
  patrolRowsTitle: '巡检行',
  patrolSave: '保存',
  patrolSaving: '保存中…',
  patrolSaved: '已保存',
  patrolDirty: '有未保存的修改',
  patrolLoadFailed: '无法读取巡检设置：{reason}',
  patrolApplyFailed: '保存失败：{reason}',
}

/** English dictionary, keyed identically to {@link zh}. */
export const en: Record<MemoryLocaleKey, string> = {
  panel: 'Memory',
  title: 'Long-term memory',
  counts: '{total} records · {pending} awaiting review · {layers} layers',
  searchHint: 'Search memory by keyword',
  searchAction: 'Search',
  searchClear: 'Clear',
  addHint: 'One fact: a sentence that stands on its own outside this conversation',
  addAction: 'Remember',
  layerLabel: 'Layer',
  reviewHeading: 'Awaiting review (nothing is injected until approved)',
  reviewApprove: 'Approve',
  reviewReject: 'Reject',
  recentHeading: 'Recent memory',
  searchHeading: 'Matches',
  empty: 'No memory yet. Use the field above to remember the first claim.',
  noMatch: 'No memory matched.',
  loading: 'Loading…',
  failed: 'Could not read memory: {reason}',
  retry: 'Retry',
  stored: 'Remembered {id}',
  existing: 'The same claim already stood; its reuse count rose: {id}',
  approved: 'Approved {id}',
  rejected: 'Rejected {id}',
  editAction: 'Edit',
  editSave: 'Save',
  editCancel: 'Cancel',
  editHint: 'Rewrite the claim; the old wording stays on the supersede chain',
  retireAction: 'Retire',
  edited: 'Rewritten {id}',
  retired: 'Retired {id}',
  scopeLabel: 'Scope',
  tabRecords: 'Memory',
  tabPatrol: 'Daily patrol',
  tabListLabel: 'Memory views',
  patrolTitle: 'Daily patrol',
  patrolEnabledLabel: 'Enable the daily patrol',
  patrolEnabledSummary: 'Runs the memory and wiki passes daily at {time}; changes apply on the next schedule tick after saving.',
  patrolDisabledSummary: 'Off: saving removes both curator rows and creates none.',
  patrolHourLabel: 'Run time',
  patrolLocalTime: 'Local time',
  patrolAutoReviewLabel: 'Dispatch lint reviews automatically',
  patrolAutoReviewHint: 'A wiki pass that finds problems dispatches one review session; candidates still wait for approval.',
  patrolPromotionLabel: 'Promote memory claims',
  patrolPromotionHint: 'Each claim the memory pass promotes joins the wiki review queue for hand approval.',
  patrolRowsTitle: 'Curator rows',
  patrolSave: 'Save',
  patrolSaving: 'Saving…',
  patrolSaved: 'Saved',
  patrolDirty: 'Unsaved changes',
  patrolLoadFailed: 'Cannot read the patrol settings: {reason}',
  patrolApplyFailed: 'Saving failed: {reason}',
}

/** Every key this namespace defines. */
export type MemoryLocaleKey = keyof typeof zh

/** Translate one key of this namespace. */
export type Translate = (key: MemoryLocaleKey, params?: Record<string, string | number>) => string
