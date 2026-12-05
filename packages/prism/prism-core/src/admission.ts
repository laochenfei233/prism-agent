/**
 * The shared transient-progress admission test for the family's knowledge
 * writers. Task status is not knowledge: a sentence that says work is underway
 * belongs on a task board, never in long-term memory or in the vault. The
 * memory distiller excludes such sentences from its convention rule, and the
 * `memory_remember` and `wiki_write` tools refuse or demote text carrying
 * them.
 * @module @prism/prism-core/admission
 */

/**
 * Case-insensitive bilingual matcher for transient-progress wording: English
 * progress and futurity phrases, and their Chinese counterparts, including the
 * `待X` series where X names a pending gate.
 */
export const transientProgressPattern: RegExp = new RegExp(
  String.raw`\b(?:in\s+progress|not\s+yet|pending|todo|next\s+step|working\s+on|is\s+being|are\s+being|will\s+be|has\s+not|haven't|hasn't|planned|upcoming)\b`
  + '|正在|尚未|还没|还未|进行中|待(?:验收|上线|发布|测试|评审|修复|合并|确认)|下一步|接下来|计划|即将|没做完|未完成',
  'iu',
)

/**
 * Whether one claim carries transient-progress wording.
 * @param text - the claim a writer wants to store, in either language.
 * @returns true when the text matches the transient-progress pattern.
 */
export function containsTransientProgress(text: string): boolean {
  return transientProgressPattern.test(text)
}
