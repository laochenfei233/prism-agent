/**
 * Page visual feedback layer injected into controlled tabs via closed Shadow DOM.
 * Draws a subtle breathing Prism border, animated pointer cursor, and click pulse ring.
 * @module @prism/prism-browser/extension/visual
 */

export const CLAIM_LAYER_ROOT_ID = 'prism-browser-layer-claim'
export const ACTION_LAYER_ROOT_ID = 'prism-browser-layer-action'

/** Minimal crisp pointer SVG rendered inside the closed shadow root. */
const PRISM_CURSOR_SVG = '<svg xmlns="http://www.w3.org/2000/svg" width="20" height="24" viewBox="0 0 20 24"><path d="M2.5 2.2L17.2 11.4L10.3 12.8L7.4 19.8L2.5 2.2Z" fill="#4F46E5" stroke="#FFFFFF" stroke-width="1.8" stroke-linejoin="round"/></svg>'

interface Point {
  readonly x: number
  readonly y: number
}

interface VisualLayerOptions {
  readonly rootId: string
  readonly cursorSvg: string
  readonly showFrame?: boolean
  readonly showCursor?: boolean
  readonly from?: Point
  readonly to?: Point
  readonly clickCount?: number
}

const lastPositions = new Map<number, { frameId: number; point: Point }>()

/**
 * Self-contained page function injected by `chrome.scripting.executeScript`.
 * Must not close over module-scope bindings.
 */
function installPrismVisualLayer(options: VisualLayerOptions): boolean | Promise<boolean> {
  const CURSOR_WIDTH = 20
  const CURSOR_HEIGHT = 24
  const HOTSPOT_X = 2.5
  const HOTSPOT_Y = 2.2
  const MOVE_DURATION_MS = 240

  document.getElementById(options.rootId)?.remove()
  const root = document.createElement('div')
  root.id = options.rootId
  Object.assign(root.style, {
    all: 'initial',
    position: 'fixed',
    inset: '0',
    width: '100vw',
    height: '100vh',
    pointerEvents: 'none',
    zIndex: '2147483647',
  })
  const shadow = root.attachShadow({ mode: 'closed' })

  if (options.showFrame !== false) {
    const frame = document.createElement('div')
    Object.assign(frame.style, {
      all: 'initial',
      display: 'block',
      position: 'fixed',
      inset: '0',
      boxSizing: 'border-box',
      background:
        'radial-gradient(ellipse 72% 8px at 50% 0%, rgba(99, 102, 241, 0.7), rgba(56, 189, 248, 0.18) 50%, transparent 100%), '
        + 'radial-gradient(ellipse 72% 8px at 50% 100%, rgba(99, 102, 241, 0.6), rgba(56, 189, 248, 0.16) 50%, transparent 100%), '
        + 'radial-gradient(ellipse 8px 72% at 0% 50%, rgba(99, 102, 241, 0.6), rgba(56, 189, 248, 0.16) 50%, transparent 100%), '
        + 'radial-gradient(ellipse 8px 72% at 100% 50%, rgba(99, 102, 241, 0.6), rgba(56, 189, 248, 0.16) 50%, transparent 100%)',
      boxShadow: 'inset 0 0 12px rgba(79, 70, 229, 0.22), inset 0 0 28px rgba(56, 189, 248, 0.08)',
      opacity: '0.45',
      pointerEvents: 'none',
      willChange: 'opacity, box-shadow',
    })
    frame.animate(
      [
        { opacity: 0.38, boxShadow: 'inset 0 0 10px rgba(79, 70, 229, 0.18), inset 0 0 24px rgba(56, 189, 248, 0.06)' },
        { opacity: 0.88, boxShadow: 'inset 0 0 20px rgba(79, 70, 229, 0.36), inset 0 0 44px rgba(56, 189, 248, 0.16)' },
      ],
      { duration: 2200, direction: 'alternate', easing: 'ease-in-out', iterations: Infinity },
    )
    shadow.append(frame)
  }

  const host = document.documentElement || document.body
  if (!host) return false
  host.append(root)

  if (options.showCursor === false) return true

  const transformAt = (x: number, y: number): string => `translate3d(${String(x - HOTSPOT_X)}px, ${String(y - HOTSPOT_Y)}px, 0)`
  const start = options.from ?? { x: Math.round(window.innerWidth / 2), y: Math.round(window.innerHeight / 2) }
  const target = options.to

  const cursor = document.createElement('div')
  Object.assign(cursor.style, {
    all: 'initial',
    display: 'block',
    position: 'fixed',
    left: '0',
    top: '0',
    width: `${String(CURSOR_WIDTH)}px`,
    height: `${String(CURSOR_HEIGHT)}px`,
    pointerEvents: 'none',
    userSelect: 'none',
    transform: transformAt(start.x, start.y),
    willChange: 'transform',
    filter: 'drop-shadow(0 2px 6px rgba(15, 23, 42, 0.28))',
  })
  const parsed = new DOMParser().parseFromString(options.cursorSvg, 'image/svg+xml')
  if (!parsed.querySelector('parsererror')) {
    const svg = document.importNode(parsed.documentElement, true)
    svg.setAttribute('width', '100%')
    svg.setAttribute('height', '100%')
    cursor.append(svg)
  }
  shadow.append(cursor)

  if (!target) return true
  if (document.visibilityState === 'hidden') {
    cursor.style.transform = transformAt(target.x, target.y)
    return true
  }

  const movement = cursor.animate(
    [{ transform: transformAt(start.x, start.y) }, { transform: transformAt(target.x, target.y) }],
    { duration: MOVE_DURATION_MS, easing: 'cubic-bezier(0.22, 1, 0.36, 1)', fill: 'forwards' },
  )
  window.setTimeout(() => { movement.finish() }, MOVE_DURATION_MS + 50)

  const pulse = (delay: number): void => {
    const render = (): void => {
      if (!root.isConnected) return
      const ring = document.createElement('div')
      Object.assign(ring.style, {
        all: 'initial',
        display: 'block',
        position: 'fixed',
        left: `${String(target.x - 13)}px`,
        top: `${String(target.y - 13)}px`,
        width: '26px',
        height: '26px',
        boxSizing: 'border-box',
        border: '2px solid rgba(79, 70, 229, 0.92)',
        borderRadius: '999px',
        background: 'rgba(99, 102, 241, 0.2)',
        pointerEvents: 'none',
        transform: 'scale(0.35)',
        opacity: '1',
      })
      shadow.append(ring)
      const anim = ring.animate(
        [{ transform: 'scale(0.35)', opacity: 1 }, { transform: 'scale(1.9)', opacity: 0 }],
        { duration: 420, easing: 'cubic-bezier(0.2, 0.8, 0.2, 1)', fill: 'forwards' },
      )
      void anim.finished.catch(() => undefined).finally(() => { ring.remove() })
    }
    if (delay === 0) render()
    else window.setTimeout(render, delay)
  }

  const clickCount = options.clickCount ?? 0
  return movement.finished.catch(() => undefined).then(() => {
    cursor.style.transform = transformAt(target.x, target.y)
    for (let i = 0; i < clickCount; i += 1) pulse(i * 120)
    return true
  })
}

function removePrismVisualLayer(rootId: string): void {
  document.getElementById(rootId)?.remove()
}

/** Forget remembered cursor coordinates for a tab (e.g. after navigation or close). */
export function forgetCursorPosition(tabId: number): void {
  lastPositions.delete(tabId)
}

/** Install the persistent claim border + resting cursor on a controlled tab. */
export async function installClaimVisualLayer(tabId: number): Promise<boolean> {
  forgetCursorPosition(tabId)
  await removeActionLayers(tabId)
  try {
    await chrome.scripting.executeScript({
      target: { tabId },
      func: installPrismVisualLayer,
      args: [{ rootId: CLAIM_LAYER_ROOT_ID, cursorSvg: PRISM_CURSOR_SVG }],
    })
    return true
  } catch (error) {
    void error // Pages still loading or restricted frames fail injection non-fatally.
    return false
  }
}

/** Animate cursor movement and click pulse ring on the target frame. */
export async function showTargetClickAnimation(
  target: { readonly tabId: number; readonly frameId: number; readonly point: Point },
  clickCount: number,
): Promise<void> {
  const previous = lastPositions.get(target.tabId)
  try {
    await removeActionLayers(target.tabId)
    if (target.frameId === 0) {
      await chrome.scripting.executeScript({
        target: { tabId: target.tabId, frameIds: [0] },
        func: installPrismVisualLayer,
        args: [{
          rootId: CLAIM_LAYER_ROOT_ID,
          cursorSvg: PRISM_CURSOR_SVG,
          ...(previous?.frameId === 0 ? { from: previous.point } : {}),
          to: target.point,
          clickCount,
        }],
      })
      lastPositions.set(target.tabId, { frameId: 0, point: target.point })
      return
    }
    await chrome.scripting.executeScript({
      target: { tabId: target.tabId, frameIds: [0] },
      func: installPrismVisualLayer,
      args: [{ rootId: CLAIM_LAYER_ROOT_ID, cursorSvg: PRISM_CURSOR_SVG, showCursor: false }],
    })
    await chrome.scripting.executeScript({
      target: { tabId: target.tabId, frameIds: [target.frameId] },
      func: installPrismVisualLayer,
      args: [{
        rootId: ACTION_LAYER_ROOT_ID,
        cursorSvg: PRISM_CURSOR_SVG,
        showFrame: false,
        ...(previous?.frameId === target.frameId ? { from: previous.point } : {}),
        to: target.point,
        clickCount,
      }],
    })
    lastPositions.set(target.tabId, { frameId: target.frameId, point: target.point })
  } catch (error) {
    void error // Visual animation is best-effort and must never block the actual CDP click.
  }
}

/** Remove all Prism visual overlays from every frame of a tab. */
export async function removeVisualLayers(tabId: number): Promise<void> {
  forgetCursorPosition(tabId)
  await removeActionLayers(tabId)
  try {
    await chrome.scripting.executeScript({
      target: { tabId },
      func: removePrismVisualLayer,
      args: [CLAIM_LAYER_ROOT_ID],
    })
  } catch (error) {
    void error // Tab may already be closed or navigated to a restricted URL.
  }
}

async function removeActionLayers(tabId: number): Promise<void> {
  try {
    await chrome.scripting.executeScript({
      target: { tabId, allFrames: true },
      func: removePrismVisualLayer,
      args: [ACTION_LAYER_ROOT_ID],
    })
  } catch (error) {
    void error // Best-effort cleanup across frames.
  }
}
