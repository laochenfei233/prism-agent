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
export declare const transientProgressPattern: RegExp;
/**
 * Whether one claim carries transient-progress wording.
 * @param text - the claim a writer wants to store, in either language.
 * @returns true when the text matches the transient-progress pattern.
 */
export declare function containsTransientProgress(text: string): boolean;
//# sourceMappingURL=admission.d.ts.map