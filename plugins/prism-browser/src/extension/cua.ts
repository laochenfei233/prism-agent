/**
 * Trusted CDP input (mouse, keyboard, text) and scaled screenshot capture via `chrome.debugger`.
 * @module @prism/prism-browser/extension/cua
 */

import {
  BROWSER_LIMITS,
  browserProviderError,
  exactRecord,
  providerTabId,
  type ScreenshotResult,
} from '../protocol.ts'
import { acquireDebugger } from './debugger.ts'
import { showTargetClickAnimation } from './visual.ts'

const POST_ACTION_DELAY_MS = 75
const DEFAULT_SCREENSHOT_QUALITY = 80
const SCREENSHOT_TIMEOUT_MS = 4500

const pendingScreenshots = new Map<number, { stage: string; work: Promise<ScreenshotResult> }>()

interface Point {
  readonly x: number
  readonly y: number
}

/** Race a promise against an `AbortSignal` while preserving rejection cleanup. */
export async function abortable<T>(work: Promise<T>, signal: AbortSignal): Promise<T> {
  if (signal.aborted) {
    void work.catch(() => undefined)
    throw signal.reason
  }
  let onAbort: () => void = () => undefined
  const aborted = new Promise<never>((_resolve, reject) => {
    onAbort = () => { reject(signal.reason) }
    signal.addEventListener('abort', onAbort, { once: true })
  })
  try {
    return await Promise.race([work, aborted])
  } finally {
    signal.removeEventListener('abort', onAbort)
  }
}

/** Ensure CDP debugger is attached and execute `work` on the tab. */
export async function withDebugger<T>(
  tabId: number,
  signal: AbortSignal,
  work: (target: { tabId: number }) => Promise<T>,
): Promise<T> {
  throwIfAborted(signal)
  try {
    await acquireDebugger(tabId)
  } catch (error) {
    throw browserProviderError('unavailable', `browser debugging is unavailable: ${String(error)}`)
  }
  return work({ tabId })
}

/**
 * Dispatch a trusted CDP mouse move + press/release sequence (`click` or `double_click`).
 */
export async function dispatchTrustedClick(
  target: { tabId: number },
  at: Point,
  count: number,
  signal: AbortSignal,
  button: 'left' | 'middle' | 'right' = 'left',
  modifiers = 0,
): Promise<void> {
  await sendCdp(target, 'Input.dispatchMouseEvent', {
    type: 'mouseMoved',
    x: at.x,
    y: at.y,
    button: 'none',
    buttons: 0,
    clickCount: 0,
    modifiers,
  }, signal)
  const pressedButtons = button === 'left' ? 1 : button === 'right' ? 2 : 4
  for (let clickCount = 1; clickCount <= count; clickCount += 1) {
    await sendCdp(target, 'Input.dispatchMouseEvent', {
      type: 'mousePressed',
      x: at.x,
      y: at.y,
      button,
      buttons: pressedButtons,
      clickCount,
      modifiers,
    }, signal)
    await sendCdp(target, 'Input.dispatchMouseEvent', {
      type: 'mouseReleased',
      x: at.x,
      y: at.y,
      button,
      buttons: 0,
      clickCount,
      modifiers,
    }, signal)
  }
  await repaint(signal)
}

/** Execute a coordinate CUA or keyboard/text command over `chrome.debugger`. */
export async function executeCua(
  method: string,
  raw: Record<string, unknown>,
  signal: AbortSignal,
): Promise<null> {
  const params = exactRecord(raw, 'CUA params')
  const tabId = providerTabId(params['tabId'])
  return withDebugger(tabId, signal, async (target) => {
    switch (method) {
      case 'cua.click':
        return click(target, params, 1, signal)
      case 'cua.double_click':
        return click(target, params, 2, signal)
      case 'cua.move':
        return move(target, params, signal)
      case 'cua.drag':
        return drag(target, params, signal)
      case 'cua.scroll':
        return scroll(target, params, signal)
      case 'cua.keypress':
        return keypress(target, params['keys'], signal)
      case 'cua.type':
        return typeText(target, params['text'], signal)
      default:
        throw browserProviderError('unsupported_method', `unsupported CUA method ${method}`)
    }
  })
}

/** Wait for any in-flight screenshot setup on `tabId` before detaching its debugger. */
export async function settlePendingScreenshotSetup(tabId: number): Promise<void> {
  const pending = pendingScreenshots.get(tabId)
  if (pending?.stage === 'debugger setup') {
    await pending.work.catch(() => undefined)
  }
}

/** Capture a viewport, clipped, or full-page screenshot via CDP scaled to max 2000px. */
export async function captureScreenshot(
  params: Record<string, unknown>,
  signal: AbortSignal,
): Promise<ScreenshotResult> {
  throwIfAborted(signal)
  const tabId = providerTabId(params['tabId'])
  const deadline = new AbortController()
  const scope = AbortSignal.any([signal, deadline.signal])
  let stage = 'a previous screenshot'
  const timer = setTimeout(() => {
    deadline.abort(browserProviderError(
      'deadline_exceeded',
      `Screenshot timed out waiting for ${stage}`,
      'unknown',
      true,
    ))
  }, SCREENSHOT_TIMEOUT_MS)

  const step = async <T>(name: string, run: () => Promise<T>): Promise<T> => {
    throwIfAborted(scope)
    stage = name
    const value = await run()
    throwIfAborted(scope)
    return value
  }

  try {
    let previous = pendingScreenshots.get(tabId)
    while (previous !== undefined) {
      await abortable(previous.work.catch(() => undefined), scope)
      previous = pendingScreenshots.get(tabId)
    }
    throwIfAborted(scope)
    const work = captureScreenshotImage(params, tabId, step)
    const entry = {
      get stage() { return stage },
      work,
    }
    pendingScreenshots.set(tabId, entry)
    const forget = (): void => {
      if (pendingScreenshots.get(tabId) === entry) pendingScreenshots.delete(tabId)
    }
    void work.then(forget, forget)
    return await abortable(work, scope)
  } finally {
    clearTimeout(timer)
  }
}

async function captureScreenshotImage(
  params: Record<string, unknown>,
  tabId: number,
  step: <T>(name: string, run: () => Promise<T>) => Promise<T>,
): Promise<ScreenshotResult> {
  await step('chrome.tabs.get', async () => {
    try {
      return await chrome.tabs.get(tabId)
    } catch (error) {
      void error // Tab no longer exists.
      throw browserProviderError('tab_not_found', 'the browser tab no longer exists')
    }
  })
  const format = screenshotFormat(params['format'])
  const quality = screenshotQuality(params['quality'])
  const fullPage = params['fullPage'] === true
  const clip = screenshotClip(params['clip'])
  if (clip !== undefined && fullPage) {
    throw browserProviderError('invalid_params', 'clip and fullPage cannot be used together')
  }

  const target = { tabId }
  await step('debugger setup', async () => {
    try {
      await acquireDebugger(tabId)
    } catch (error) {
      throw browserProviderError('unavailable', `screenshot capture is blocked: ${String(error)}`)
    }
  })

  interface LayoutMetrics {
    cssVisualViewport?: { clientWidth?: number; clientHeight?: number; pageX?: number; pageY?: number }
    visualViewport?: { clientWidth?: number; clientHeight?: number; pageX?: number; pageY?: number }
    cssContentSize?: { x?: number; y?: number; width?: number; height?: number }
    contentSize?: { x?: number; y?: number; width?: number; height?: number }
  }
  const metrics = await step(
    'Page.getLayoutMetrics',
    () => chrome.debugger.sendCommand<LayoutMetrics>(target, 'Page.getLayoutMetrics', {}),
  )
  const viewport = metrics.cssVisualViewport ?? metrics.visualViewport
  const content = metrics.cssContentSize ?? metrics.contentSize
  const targetWidth = clip?.width ?? (fullPage ? content?.width : viewport?.clientWidth) ?? 1
  const targetHeight = clip?.height ?? (fullPage ? content?.height : viewport?.clientHeight) ?? 1
  const cssWidth = screenshotDimension(targetWidth, 'width')
  const cssHeight = screenshotDimension(targetHeight, 'height')

  const dpr = await step('Runtime.evaluate', () => readDevicePixelRatio(target))
  const cssScale = Math.min(1, BROWSER_LIMITS.maxScreenshotOutputDimension / Math.max(cssWidth, cssHeight))
  const captureScale = cssScale / dpr
  const width = Math.max(1, Math.round(cssWidth * cssScale))
  const height = Math.max(1, Math.round(cssHeight * cssScale))

  const captureClip = clip !== undefined
    ? { ...clip, scale: captureScale }
    : fullPage
      ? { x: content?.x ?? 0, y: content?.y ?? 0, width: cssWidth, height: cssHeight, scale: captureScale }
      : { x: viewport?.pageX ?? 0, y: viewport?.pageY ?? 0, width: cssWidth, height: cssHeight, scale: captureScale }

  const captured = await step('Page.captureScreenshot', () =>
    chrome.debugger.sendCommand<{ data?: string }>(target, 'Page.captureScreenshot', {
      format,
      ...(format === 'jpeg' ? { quality } : {}),
      clip: captureClip,
      ...(clip !== undefined || fullPage ? { captureBeyondViewport: true } : {}),
    }))

  if (typeof captured.data !== 'string' || captured.data.length === 0) {
    throw browserProviderError('internal', 'the page produced no screenshot data', 'unknown')
  }
  const estimatedBytes = Math.floor((captured.data.length * 3) / 4)
  if (estimatedBytes > BROWSER_LIMITS.screenshotBytes) {
    throw browserProviderError('resource_exhausted', 'screenshot exceeds the maximum allowed byte size', 'unknown')
  }
  return {
    data: captured.data,
    mimeType: format === 'jpeg' ? 'image/jpeg' : 'image/png',
    width,
    height,
  }
}

async function readDevicePixelRatio(target: { tabId: number }): Promise<number> {
  try {
    const evaluated = await chrome.debugger.sendCommand<{ result?: { value?: unknown } }>(
      target,
      'Runtime.evaluate',
      { expression: 'window.devicePixelRatio', returnByValue: true },
    )
    const value = evaluated.result?.value
    if (typeof value === 'number' && Number.isFinite(value) && value > 0) return value
  } catch (error) {
    void error // Fall back to DPR=1 when Runtime.evaluate is restricted.
  }
  return 1
}

async function click(
  target: { tabId: number },
  params: Record<string, unknown>,
  count: number,
  signal: AbortSignal,
): Promise<null> {
  const at = parsePoint(params)
  const button = parseMouseButton(params['button'])
  const modifiers = parseModifierMask(params['modifiers'])
  await showTargetClickAnimation({ tabId: target.tabId, frameId: 0, point: at }, count)
  throwIfAborted(signal)
  await dispatchTrustedClick(target, at, count, signal, button, modifiers)
  return null
}

async function move(target: { tabId: number }, params: Record<string, unknown>, signal: AbortSignal): Promise<null> {
  const at = parsePoint(params)
  await sendCdp(target, 'Input.dispatchMouseEvent', {
    type: 'mouseMoved',
    x: at.x,
    y: at.y,
    modifiers: parseModifierMask(params['modifiers']),
  }, signal)
  await repaint(signal)
  return null
}

async function drag(target: { tabId: number }, params: Record<string, unknown>, signal: AbortSignal): Promise<null> {
  const rawPath = params['path']
  if (!Array.isArray(rawPath) || rawPath.length < 2 || rawPath.length > BROWSER_LIMITS.dragPoints) {
    throw browserProviderError('invalid_params', 'drag path must contain between 2 and 256 points')
  }
  const path = rawPath.map((entry, idx) => parsePoint(exactRecord(entry, `path[${String(idx)}]`)))
  const start = path[0]!
  const end = path[path.length - 1]!
  const modifiers = parseModifierMask(params['modifiers'])
  await sendCdp(target, 'Input.dispatchMouseEvent', {
    type: 'mouseMoved', x: start.x, y: start.y, button: 'none', buttons: 0, clickCount: 0, modifiers,
  }, signal)
  await sendCdp(target, 'Input.dispatchMouseEvent', {
    type: 'mousePressed', x: start.x, y: start.y, button: 'left', buttons: 1, clickCount: 1, modifiers,
  }, signal)
  for (const at of path.slice(1)) {
    await sendCdp(target, 'Input.dispatchMouseEvent', {
      type: 'mouseMoved', x: at.x, y: at.y, button: 'left', buttons: 1, modifiers,
    }, signal)
  }
  await sendCdp(target, 'Input.dispatchMouseEvent', {
    type: 'mouseReleased', x: end.x, y: end.y, button: 'left', buttons: 0, clickCount: 1, modifiers,
  }, signal)
  await repaint(signal)
  return null
}

async function scroll(target: { tabId: number }, params: Record<string, unknown>, signal: AbortSignal): Promise<null> {
  const at = parsePoint(params)
  await sendCdp(target, 'Input.dispatchMouseEvent', {
    type: 'mouseWheel',
    x: at.x,
    y: at.y,
    deltaX: parseFinite(params['scrollX'] ?? 0, 'scrollX'),
    deltaY: parseFinite(params['scrollY'] ?? 0, 'scrollY'),
    modifiers: parseModifierMask(params['modifiers']),
  }, signal)
  await repaint(signal)
  return null
}

async function keypress(target: { tabId: number }, rawKeys: unknown, signal: AbortSignal): Promise<null> {
  const keys = parseKeySequence(rawKeys)
  const modifiers = parseModifierMask(keys)
  const ordinary = keys.filter(key => !isModifierKey(key))
  for (const key of ordinary.length > 0 ? ordinary : keys) {
    const mapped = mapKey(key)
    const commands = editingCommands(keys, key)
    // keyDown with text performs the text insertion itself; a separate char event would double it.
    const emitText = mapped.text !== undefined && (modifiers & 7) === 0
    await sendCdp(target, 'Input.dispatchKeyEvent', {
      type: emitText ? 'keyDown' : 'rawKeyDown',
      key: mapped.key,
      code: mapped.code,
      windowsVirtualKeyCode: mapped.virtualKey,
      modifiers,
      ...(emitText ? { text: mapped.text, unmodifiedText: mapped.text } : {}),
      ...(commands.length > 0 ? { commands } : {}),
    }, signal)
    await sendCdp(target, 'Input.dispatchKeyEvent', {
      type: 'keyUp',
      key: mapped.key,
      code: mapped.code,
      windowsVirtualKeyCode: mapped.virtualKey,
      modifiers,
    }, signal)
  }
  await repaint(signal)
  return null
}

async function typeText(target: { tabId: number }, value: unknown, signal: AbortSignal): Promise<null> {
  if (typeof value !== 'string' || value.length > BROWSER_LIMITS.textCharacters) {
    throw browserProviderError('invalid_params', 'text must be a bounded string')
  }
  await sendCdp(target, 'Input.insertText', { text: value }, signal)
  await repaint(signal)
  return null
}

async function sendCdp(
  target: { tabId: number },
  method: string,
  params: Record<string, unknown>,
  signal: AbortSignal,
): Promise<Record<string, unknown>> {
  throwIfAborted(signal)
  const result = await chrome.debugger.sendCommand(target, method, params)
  throwIfAborted(signal)
  return result
}

function editingCommands(keys: readonly string[], key: string): string[] {
  if (key.toLowerCase() !== 'a') return []
  const hasSelectMod = keys.some(v => ['ctrl', 'control', 'meta', 'cmd', 'command'].includes(v.toLowerCase()))
  return hasSelectMod ? ['selectAll'] : []
}

function parsePoint(value: Record<string, unknown>): Point {
  const x = parseFinite(value['x'], 'x')
  const y = parseFinite(value['y'], 'y')
  if (x < 0 || y < 0) throw browserProviderError('invalid_params', 'coordinates must be non-negative')
  return { x, y }
}

function parseFinite(value: unknown, label: string): number {
  if (typeof value !== 'number' || !Number.isFinite(value)) {
    throw browserProviderError('invalid_params', `${label} must be a finite number`)
  }
  return value
}

function parseMouseButton(value: unknown): 'left' | 'middle' | 'right' {
  if (value === undefined || value === 1 || value === 'left') return 'left'
  if (value === 2 || value === 'middle') return 'middle'
  if (value === 3 || value === 'right') return 'right'
  throw browserProviderError('invalid_params', 'button must be left, middle, or right')
}

function parseKeySequence(value: unknown): string[] {
  const items = typeof value === 'string' ? value.split('+') : value
  if (
    !Array.isArray(items)
    || items.length === 0
    || items.length > BROWSER_LIMITS.keySequence
    || items.some(item => typeof item !== 'string' || item.trim().length === 0)
  ) {
    throw browserProviderError('invalid_params', 'keys must be a non-empty bounded key sequence')
  }
  return items.map(item => String(item).trim())
}

function parseModifierMask(value: unknown): number {
  if (value === undefined) return 0
  const keys = Array.isArray(value) && value.every(v => typeof v === 'string') ? value : parseKeySequence(value)
  return keys.reduce((mask, key) => {
    switch (key.toLowerCase()) {
      case 'alt':
      case 'option':
        return mask | 1
      case 'ctrl':
      case 'control':
        return mask | 2
      case 'meta':
      case 'cmd':
      case 'command':
        return mask | 4
      case 'shift':
        return mask | 8
      default:
        return mask
    }
  }, 0)
}

function isModifierKey(value: string): boolean {
  return ['alt', 'option', 'ctrl', 'control', 'meta', 'cmd', 'command', 'shift'].includes(value.toLowerCase())
}

function mapKey(value: string): { key: string; code: string; virtualKey: number; text?: string } {
  const aliases: Record<string, readonly [string, string, number]> = {
    enter: ['Enter', 'Enter', 13],
    return: ['Enter', 'Enter', 13],
    tab: ['Tab', 'Tab', 9],
    escape: ['Escape', 'Escape', 27],
    esc: ['Escape', 'Escape', 27],
    backspace: ['Backspace', 'Backspace', 8],
    delete: ['Delete', 'Delete', 46],
    space: [' ', 'Space', 32],
    arrowup: ['ArrowUp', 'ArrowUp', 38],
    arrowdown: ['ArrowDown', 'ArrowDown', 40],
    arrowleft: ['ArrowLeft', 'ArrowLeft', 37],
    arrowright: ['ArrowRight', 'ArrowRight', 39],
    home: ['Home', 'Home', 36],
    end: ['End', 'End', 35],
    pageup: ['PageUp', 'PageUp', 33],
    pagedown: ['PageDown', 'PageDown', 34],
    alt: ['Alt', 'AltLeft', 18],
    option: ['Alt', 'AltLeft', 18],
    ctrl: ['Control', 'ControlLeft', 17],
    control: ['Control', 'ControlLeft', 17],
    meta: ['Meta', 'MetaLeft', 91],
    cmd: ['Meta', 'MetaLeft', 91],
    command: ['Meta', 'MetaLeft', 91],
    shift: ['Shift', 'ShiftLeft', 16],
  }
  const alias = aliases[value.toLowerCase()]
  if (alias !== undefined) {
    const text = alias[0] === 'Enter' ? '\r' : alias[0] === ' ' ? ' ' : undefined
    return { key: alias[0], code: alias[1], virtualKey: alias[2], ...(text !== undefined ? { text } : {}) }
  }
  if ([...value].length === 1) {
    const upper = value.toUpperCase()
    const code = /^[A-Z]$/u.test(upper) ? `Key${upper}` : /^[0-9]$/u.test(value) ? `Digit${value}` : ''
    return { key: value, code, virtualKey: upper.charCodeAt(0), text: value }
  }
  throw browserProviderError('invalid_params', `unsupported key ${value}`)
}

function screenshotFormat(value: unknown): 'jpeg' | 'png' {
  if (value === undefined || value === 'jpeg') return 'jpeg'
  if (value === 'png') return 'png'
  throw browserProviderError('invalid_params', 'screenshot format must be png or jpeg')
}

function screenshotQuality(value: unknown): number {
  if (value === undefined) return DEFAULT_SCREENSHOT_QUALITY
  if (typeof value === 'number' && Number.isInteger(value) && value >= 1 && value <= 100) return value
  throw browserProviderError('invalid_params', 'screenshot quality must be an integer from 1 through 100')
}

function screenshotClip(value: unknown): { x: number; y: number; width: number; height: number } | undefined {
  if (value === undefined) return undefined
  const clip = exactRecord(value, 'screenshot clip', ['x', 'y', 'width', 'height'])
  const x = parseClipNum(clip['x'], 'clip.x', true)
  const y = parseClipNum(clip['y'], 'clip.y', true)
  const width = screenshotDimension(parseClipNum(clip['width'], 'clip.width', false), 'clip.width')
  const height = screenshotDimension(parseClipNum(clip['height'], 'clip.height', false), 'clip.height')
  return { x, y, width, height }
}

function parseClipNum(value: unknown, label: string, allowZero: boolean): number {
  if (typeof value !== 'number' || !Number.isFinite(value) || (allowZero ? value < 0 : value <= 0)) {
    throw browserProviderError('invalid_params', `${label} is invalid`)
  }
  return value
}

function screenshotDimension(value: number, label: string): number {
  const rounded = Math.round(value)
  if (rounded < 1 || rounded > BROWSER_LIMITS.screenshotDimension) {
    throw browserProviderError('invalid_params', `screenshot ${label} exceeds the dimension limit`)
  }
  return rounded
}

function throwIfAborted(signal: AbortSignal): void {
  if (signal.aborted) throw signal.reason
}

function repaint(signal: AbortSignal): Promise<void> {
  if (signal.aborted) return Promise.reject(signal.reason)
  return new Promise((resolve, reject) => {
    const onAbort = (): void => {
      clearTimeout(timer)
      reject(signal.reason)
    }
    const timer = setTimeout(() => {
      signal.removeEventListener('abort', onAbort)
      resolve()
    }, POST_ACTION_DELAY_MS)
    signal.addEventListener('abort', onAbort, { once: true })
  })
}
