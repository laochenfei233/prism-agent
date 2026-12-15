/** One sticky per-opening placement for pointer- and trigger-anchored menus. */

/** Gap between the press point and the card edge, matching `.portal` in Menu.module.css. */
export const MENU_POINT_GAP = 4
/** Layout-viewport inset shared with every portalled Menu card. */
export const MENU_VIEWPORT_MARGIN = 12

/** The placement one opening pins: it never re-runs the flip fallbacks. */
export interface MenuPlacement {
  /** Pinned side: below the point, above it, or the full window frame. */
  readonly side: 'below' | 'above' | 'window'
  /** Card max-height in px on the pinned side; `undefined` lets the window rules own the cap. */
  readonly maxHeight: number | undefined
}

/**
 * Shared decision: a fully fitting side wins (below preferred), otherwise the
 * roomier side pins with a scroll cap — equal space keeps below — and only a
 * window too short for one row uses the full frame.
 */
function decide(below: number, above: number, naturalHeight: number, rowHeight: number): MenuPlacement {
  if (below < rowHeight && above < rowHeight) return { side: 'window', maxHeight: undefined }
  if (naturalHeight <= below) return { side: 'below', maxHeight: below }
  if (naturalHeight <= above) return { side: 'above', maxHeight: above }
  return below >= above ? { side: 'below', maxHeight: below } : { side: 'above', maxHeight: above }
}

/**
 * Decide one opening's side from the press point, the first visible card
 * height, one row height, and the layout-viewport height. The point is a
 * fixed-position coordinate, so the result matches the `.portal` inset
 * arithmetic.
 * @param point - press point in CSS pixels.
 * @param naturalHeight - card height at first visibility, uncapped.
 * @param rowHeight - one menu row's height, the smallest scrollable card.
 * @param viewportHeight - layout-viewport height.
 * @param windowTop - the window's top inset for the card, mirroring `--dsh-menu-window-top`.
 * @returns the pinned side and its height cap.
 */
export function decideMenuPlacement(
  point: { readonly x: number; readonly y: number },
  naturalHeight: number,
  rowHeight: number,
  viewportHeight: number,
  windowTop: number = MENU_VIEWPORT_MARGIN,
): MenuPlacement {
  const below = viewportHeight - windowTop - Math.max(windowTop, point.y + MENU_POINT_GAP)
  const above = Math.min(viewportHeight - windowTop, point.y - MENU_POINT_GAP) - windowTop
  return decide(below, above, naturalHeight, rowHeight)
}

/**
 * Decide one opening's side from a trigger element's box instead of a press
 * point: the same decision, with the element's top and bottom edges standing
 * in for the coordinate, so the pinned card never covers its trigger.
 * @param rect - trigger box in CSS pixels; only the vertical edges participate.
 * @param naturalHeight - card height at first visibility, uncapped.
 * @param rowHeight - one menu row's height, the smallest scrollable card.
 * @param viewportHeight - layout-viewport height.
 * @param windowTop - the window's top inset for the card, mirroring `--dsh-menu-window-top`.
 * @returns the pinned side and its height cap.
 */
export function decideMenuElementPlacement(
  rect: { readonly top: number; readonly bottom: number },
  naturalHeight: number,
  rowHeight: number,
  viewportHeight: number,
  windowTop: number = MENU_VIEWPORT_MARGIN,
): MenuPlacement {
  const below = viewportHeight - windowTop - Math.max(windowTop, rect.bottom + MENU_POINT_GAP)
  const above = Math.min(viewportHeight - windowTop, rect.top - MENU_POINT_GAP) - windowTop
  return decide(below, above, naturalHeight, rowHeight)
}
