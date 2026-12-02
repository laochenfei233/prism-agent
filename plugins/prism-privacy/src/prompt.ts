/**
 * The model-facing guidance for placeholder handles.
 *
 * Roughly 45 tokens: the model must treat a `__PV_…__` token as the real
 * value, keep it verbatim, and never ask for the original — that is what
 * keeps answers useful without the plaintext ever leaving the machine.
 *
 * @module prism-privacy/prompt
 */

/** The section text, mounted when `injectPromptGuidance` is on. */
export const PRIVACY_GUIDANCE = [
  'Local privacy placeholders `__PV_<TYPE>_<ID>__` stand in for real credentials and personal values from this machine.',
  'Treat each placeholder as the real value: keep it verbatim in answers, file edits, and commands — the harness substitutes the original automatically.',
  'Never invent, shorten, or reformat one, and never ask the user to paste the original.',
].join(' ')
