/**
 * Prism core: the Prism family's Host-side core package.
 *
 * The service owns the family status surface and the curator scheduling that
 * runs the memory and wiki hygiene passes on the host schedule service; the
 * client face carries the family's About section and official brand. The
 * model never addresses this package directly — the curator conversation is
 * an ordinary scheduled session this package furnishes with report frames.
 * @module @prism/prism-core
 */

export { PrismCoreService as default, PrismCoreService } from './service.ts'
export type { Config } from './service.ts'
export { FAMILY_MEMBERS, familyOf } from './family.ts'
export type { PrismFamilyEntry, PrismFamilyMember } from './family.ts'
export { containsTransientProgress, transientProgressPattern } from './admission.ts'
export type { CuratorSettingsApplyRequest, CuratorSettingsValue } from './web-contract.ts'
