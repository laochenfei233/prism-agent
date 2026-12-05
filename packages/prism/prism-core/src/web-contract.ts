/**
 * Wire vocabulary shared by the prism-core Host routes and the browser
 * Curator section. These types describe JSON that crosses the Connection
 * fetch registry, so every field is plain JSON.
 * @module @prism/prism-core/web-contract
 */

/** One failed curator request, named by a stable code. */
export interface CuratorFailure {
  /** Machine-readable discriminant the section branches on. */
  readonly code: string
  /** One plain-language sentence shown to the operator. */
  readonly message: string
}

/** The envelope every curator route answers with. */
export type CuratorResponse<T> =
  | { readonly ok: true; readonly value: T }
  | { readonly ok: false; readonly error: CuratorFailure }

/** The live curator configuration and its owned rows, as the section renders it. */
export interface CuratorSettingsValue {
  /** Whether the daily passes run at all. */
  readonly enabled: boolean
  /** The hour the daily passes run at. */
  readonly hour: number
  /** Whether a finding-bearing wiki pass dispatches one lint review. */
  readonly wikiAutoReview: boolean
  /** Whether promoted memory claims are filed as wiki review candidates. */
  readonly wikiPromotion: boolean
  /** The settings namespace's current revision; a write must echo it back. */
  readonly revision: number
  /** One line per owned row, as the `/prism` command prints them. */
  readonly rows: readonly { readonly title: string; readonly state: string }[]
}

/** The body of a settings apply request; every field is optional and absent fields keep their value. */
export interface CuratorSettingsApplyRequest {
  /** The new enabled switch. */
  readonly enabled?: boolean
  /** The new hour. */
  readonly hour?: number
  /** The new auto-review switch. */
  readonly wikiAutoReview?: boolean
  /** The new promotion switch. */
  readonly wikiPromotion?: boolean
  /** The revision the section read; a stale value is refused. */
  readonly expectedRevision: number
}
