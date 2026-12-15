// @vitest-environment jsdom
/** Sticky placement: only the side-or-cap decision is unit tested; CSS owns the geometry. */
import { describe, expect, it } from 'vitest'
import { decideMenuPlacement, decideMenuElementPlacement } from '../src/client/menu-placement.ts'

describe('decideMenuPlacement', () => {
  it('opens below when the natural height fits, capping later growth at that space', () => {
    expect(decideMenuPlacement({ x: 400, y: 300 }, 200, 34, 800))
      .toEqual({ side: 'below', maxHeight: 800 - 12 - 304 })
  })

  it('opens above when only the upper side fits, capping growth there', () => {
    expect(decideMenuPlacement({ x: 400, y: 700 }, 300, 34, 800))
      .toEqual({ side: 'above', maxHeight: 700 - 16 })
  })

  it('pins the roomier side when neither fits, scrolling within its cap', () => {
    expect(decideMenuPlacement({ x: 400, y: 200 }, 500, 34, 800))
      .toEqual({ side: 'below', maxHeight: 800 - 12 - 204 })
    expect(decideMenuPlacement({ x: 400, y: 700 }, 700, 34, 800))
      .toEqual({ side: 'above', maxHeight: 700 - 16 })
  })

  it('keeps below on equal space', () => {
    expect(decideMenuPlacement({ x: 400, y: 400 }, 500, 34, 800))
      .toEqual({ side: 'below', maxHeight: 800 - 12 - 404 })
  })

  it('uses the window frame only when neither side holds one row', () => {
    expect(decideMenuPlacement({ x: 20, y: 40 }, 100, 34, 85)).toEqual({ side: 'window', maxHeight: undefined })
    // Below holds exactly one row while above cannot: one side still pins.
    expect(decideMenuPlacement({ x: 20, y: 20 }, 100, 34, 70)).toEqual({ side: 'below', maxHeight: 34 })
  })

  it('ignores the horizontal axis entirely', () => {
    expect(decideMenuPlacement({ x: 1280, y: 300 }, 200, 34, 800))
      .toEqual({ side: 'below', maxHeight: 800 - 12 - 304 })
  })

  it('pins above a point at the bottom edge instead of taking the frame', () => {
    expect(decideMenuPlacement({ x: 20, y: 800 }, 100, 34, 800))
      .toEqual({ side: 'above', maxHeight: 800 - 12 - 12 })
  })
})

describe('decideMenuElementPlacement', () => {
  it('keeps the card clear below a trigger with room under its bottom edge', () => {
    expect(decideMenuElementPlacement({ top: 300, bottom: 324 }, 200, 34, 800))
      .toEqual({ side: 'below', maxHeight: 800 - 12 - 328 })
  })

  it('opens above when only the space over the trigger fits, never covering it', () => {
    expect(decideMenuElementPlacement({ top: 700, bottom: 724 }, 300, 34, 800))
      .toEqual({ side: 'above', maxHeight: 700 - 16 })
  })

  it('pins the roomier side when neither fits, scrolling within its cap', () => {
    expect(decideMenuElementPlacement({ top: 200, bottom: 224 }, 500, 34, 800))
      .toEqual({ side: 'below', maxHeight: 800 - 12 - 228 })
    expect(decideMenuElementPlacement({ top: 700, bottom: 724 }, 700, 34, 800))
      .toEqual({ side: 'above', maxHeight: 700 - 16 })
  })

  it('uses the window frame only when neither side holds one row', () => {
    expect(decideMenuElementPlacement({ top: 20, bottom: 44 }, 100, 34, 85))
      .toEqual({ side: 'window', maxHeight: undefined })
  })

  it('matches the point decision when the trigger collapses to its bottom edge', () => {
    expect(decideMenuElementPlacement({ top: 300, bottom: 300 }, 200, 34, 800))
      .toEqual(decideMenuPlacement({ x: 400, y: 300 }, 200, 34, 800))
  })
})
