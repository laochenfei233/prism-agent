/**
 * DOM-CUA driver: isolated-world visible interactive DOM walker with sensitive-input
 * value redaction, cross-iframe geometry probing, and trusted CDP click dispatch.
 * @module @prism/prism-browser/extension/dom-cua
 */

import {
  BROWSER_LIMITS,
  browserProviderError,
  exactRecord,
  isRecord,
  providerTabId,
} from '../protocol.ts'
import { dispatchTrustedClick, withDebugger } from './cua.ts'
import { showTargetClickAnimation } from './visual.ts'

/** Mapping from snapshot-scoped public `node_id` to its frame and in-frame ref id. */
export interface DomNodeRef {
  readonly frameId: number
  readonly localId: string
}

/** Snapshot result returned to the lease manager. */
export interface DomSnapshotResult {
  readonly snapshot: string
  readonly nodes: Map<string, DomNodeRef>
}

interface SensitiveFieldAttrs {
  readonly type?: string | null
  readonly autocomplete?: string | null
  readonly id?: string | null
  readonly name?: string | null
  readonly placeholder?: string | null
  readonly ariaLabel?: string | null
  readonly title?: string | null
}

/**
 * Pure predicate identifying sensitive form inputs whose `value` must never enter
 * a model-visible DOM snapshot (passwords, OTP/2FA, email, phone/tel, usernames,
 * and file inputs).
 * @param tag - lowercase element tag name.
 * @param attrs - inspected element attributes.
 * @returns true when the element's `value` attribute must be omitted.
 */
export function isSensitiveInput(tag: string, attrs: SensitiveFieldAttrs): boolean {
  if (tag !== 'input') return false
  const type = (attrs.type ?? '').toLowerCase()
  if (type === 'file') return true
  const typeAndName = `${attrs.type ?? ''} ${attrs.name ?? ''}`
  if (/password|email|tel|otp/iu.test(typeAndName)) return true
  const identity = [
    attrs.type,
    attrs.autocomplete,
    attrs.id,
    attrs.name,
    attrs.placeholder,
    attrs.ariaLabel,
    attrs.title,
  ].map(v => v ?? '').join(' ')
  return /user[-_ ]?name|e[-_ ]?mail|one[-_ ]?time[-_ ]?code|password|passcode|passwd|\botp\b|\b(?:2fa|mfa)\b|phone|mobile|\btel\b/i.test(identity)
}

function asRecord(value: unknown): Record<string, unknown> {
  return isRecord(value) ? value : {}
}

/** Capture visible interactive elements across all frames of `tabId`. */
export async function captureVisibleDom(tabId: number): Promise<DomSnapshotResult> {
  const results = await chrome.scripting.executeScript({
    target: { tabId, allFrames: true },
    world: 'ISOLATED',
    func: captureFrameDom,
    args: [{
      maxCharacters: BROWSER_LIMITS.domSnapshotCharacters,
      maxElements: BROWSER_LIMITS.domSnapshotElements,
    }],
  })
  const lines: string[] = []
  const nodes = new Map<string, DomNodeRef>()
  let nextId = 1
  let characters = 0
  for (const frame of results) {
    const res = asRecord(frame.result)
    const items = res['items']
    if (!Array.isArray(items)) continue
    for (const raw of items) {
      if (!isRecord(raw) || typeof raw['localId'] !== 'string' || typeof raw['line'] !== 'string') continue
      const publicId = String(nextId++)
      const line = raw['line'].replace('__NODE_ID__', publicId)
      const addition = line.length + (lines.length > 0 ? 1 : 0)
      if (lines.length >= BROWSER_LIMITS.domSnapshotElements || characters + addition > BROWSER_LIMITS.domSnapshotCharacters) {
        break
      }
      lines.push(line)
      characters += addition
      nodes.set(publicId, { frameId: frame.frameId, localId: raw['localId'] })
    }
  }
  return { snapshot: lines.join('\n'), nodes }
}

/** Execute a DOM-CUA click, double-click, or scroll command against a captured snapshot. */
export async function executeDomCua(
  method: string,
  rawParams: Record<string, unknown>,
  nodes: ReadonlyMap<string, DomNodeRef> | undefined,
  signal: AbortSignal,
): Promise<null> {
  const params = exactRecord(rawParams, 'DOM CUA params')
  const tabId = providerTabId(params['tabId'])
  const nodeId = typeof params['node_id'] === 'string' ? params['node_id'] : ''

  if (method === 'dom.scroll' && nodeId.length === 0) {
    const x = parseFinite(params['x'] ?? 0, 'x')
    const y = parseFinite(params['y'] ?? 0, 'y')
    const results = await chrome.scripting.executeScript({
      target: { tabId },
      world: 'ISOLATED',
      func: scrollViewport,
      args: [{ x, y }],
    })
    if (signal.aborted) throw signal.reason
    const outcome = asRecord(results[0]?.result)
    if (outcome['ok'] !== true) {
      throw browserProviderError('internal', 'viewport scroll could not be applied', 'unknown')
    }
    return null
  }

  const node = nodes?.get(nodeId)
  if (node === undefined) {
    throw browserProviderError('stale_tab', 'DOM node_id is stale; call browser_dom again')
  }
  if (signal.aborted) throw signal.reason

  if (method === 'dom.click' || method === 'dom.double_click') {
    const resolved = await chrome.scripting.executeScript({
      target: { tabId, frameIds: [node.frameId] },
      world: 'ISOLATED',
      func: resolveDomActionPoint,
      args: [{ localId: node.localId }],
    })
    if (signal.aborted) throw signal.reason
    const resolution = asRecord(resolved[0]?.result)
    const pointRecord = asRecord(resolution['point'])
    const lx = pointRecord['x']
    const ly = pointRecord['y']
    if (resolution['ok'] !== true || typeof lx !== 'number' || typeof ly !== 'number') {
      throw browserProviderError('stale_tab', 'DOM node is no longer visible or connected')
    }
    const localPoint = { x: lx, y: ly }
    const inputPoint = await toTopLevelPoint(tabId, node.frameId, localPoint, signal)
    const clickCount = method === 'dom.double_click' ? 2 : 1
    const button = params['button'] === 'middle' || params['button'] === 'right' ? params['button'] : 'left'
    const modifiers = parseModifierMask(params['modifiers'])
    await showTargetClickAnimation({ tabId, frameId: node.frameId, point: localPoint }, clickCount)
    if (signal.aborted) throw signal.reason
    await withDebugger(tabId, signal, target =>
      dispatchTrustedClick(target, inputPoint, clickCount, signal, button, modifiers))
    return null
  }

  if (method === 'dom.scroll') {
    const x = parseFinite(params['x'] ?? 0, 'x')
    const y = parseFinite(params['y'] ?? 0, 'y')
    const results = await chrome.scripting.executeScript({
      target: { tabId, frameIds: [node.frameId] },
      world: 'ISOLATED',
      func: applyDomScroll,
      args: [{ localId: node.localId, x, y }],
    })
    if (signal.aborted) throw signal.reason
    const outcome = asRecord(results[0]?.result)
    if (outcome['ok'] !== true) {
      throw browserProviderError('stale_tab', 'DOM node is no longer available')
    }
    return null
  }

  throw browserProviderError('unsupported_method', `unsupported DOM method ${method}`)
}

async function toTopLevelPoint(
  tabId: number,
  frameId: number,
  localPoint: { x: number; y: number },
  signal: AbortSignal,
): Promise<{ x: number; y: number }> {
  if (frameId === 0) return localPoint
  const frames = (await chrome.webNavigation.getAllFrames({ tabId })) ?? []
  if (signal.aborted) throw signal.reason
  const byId = new Map(frames.map(frame => [frame.frameId, frame] as const))
  const visited = new Set<number>()
  let currentFrameId = frameId
  let point = localPoint
  while (currentFrameId !== 0) {
    if (visited.has(currentFrameId)) {
      throw browserProviderError('stale_tab', 'DOM frame hierarchy contains a cycle')
    }
    visited.add(currentFrameId)
    const frame = byId.get(currentFrameId)
    if (frame === undefined || frame.parentFrameId < 0) {
      throw browserProviderError('stale_tab', 'DOM frame hierarchy is stale')
    }
    const geometry = await probeChildFrameGeometry(tabId, frame.parentFrameId, currentFrameId, signal)
    point = {
      x: geometry.contentLeft + (point.x * geometry.contentWidth) / geometry.childViewportWidth,
      y: geometry.contentTop + (point.y * geometry.contentHeight) / geometry.childViewportHeight,
    }
    currentFrameId = frame.parentFrameId
  }
  return point
}

interface ChildFrameGeometry {
  readonly contentLeft: number
  readonly contentTop: number
  readonly contentWidth: number
  readonly contentHeight: number
  readonly childViewportWidth: number
  readonly childViewportHeight: number
}

async function probeChildFrameGeometry(
  tabId: number,
  parentFrameId: number,
  childFrameId: number,
  signal: AbortSignal,
): Promise<ChildFrameGeometry> {
  const token = crypto.randomUUID()
  const installed = await chrome.scripting.executeScript({
    target: { tabId, frameIds: [parentFrameId] },
    world: 'ISOLATED',
    func: installChildFrameGeometryProbe,
    args: [{ token }],
  })
  const inst = asRecord(installed[0]?.result)
  if (inst['ok'] !== true) {
    throw browserProviderError('stale_tab', 'DOM child frame geometry is unavailable')
  }
  let resolved: Array<{ frameId: number; result?: Record<string, unknown> }>
  try {
    await chrome.scripting.executeScript({
      target: { tabId, frameIds: [childFrameId] },
      world: 'ISOLATED',
      func: announceChildFrameGeometry,
      args: [{ token }],
    })
  } finally {
    resolved = await chrome.scripting.executeScript({
      target: { tabId, frameIds: [parentFrameId] },
      world: 'ISOLATED',
      func: readChildFrameGeometryProbe,
      args: [{ token }],
    }).catch(() => [])
  }
  if (signal.aborted) throw signal.reason
  const res = asRecord(resolved[0]?.result)
  const contentLeft = res['contentLeft']
  const contentTop = res['contentTop']
  const contentWidth = res['contentWidth']
  const contentHeight = res['contentHeight']
  const childViewportWidth = res['childViewportWidth']
  const childViewportHeight = res['childViewportHeight']
  if (
    res['ok'] !== true
    || typeof contentLeft !== 'number' || !Number.isFinite(contentLeft)
    || typeof contentTop !== 'number' || !Number.isFinite(contentTop)
    || typeof contentWidth !== 'number' || !Number.isFinite(contentWidth) || contentWidth <= 0
    || typeof contentHeight !== 'number' || !Number.isFinite(contentHeight) || contentHeight <= 0
    || typeof childViewportWidth !== 'number' || !Number.isFinite(childViewportWidth) || childViewportWidth <= 0
    || typeof childViewportHeight !== 'number' || !Number.isFinite(childViewportHeight) || childViewportHeight <= 0
  ) {
    throw browserProviderError('stale_tab', 'DOM child frame geometry is unavailable')
  }
  return { contentLeft, contentTop, contentWidth, contentHeight, childViewportWidth, childViewportHeight }
}

// ── Self-contained injected page functions (must not close over module scope) ──

interface InjectedDomState {
  refs: Map<string, Element>
  ids: WeakMap<Element, string>
  next: number
}

interface FrameProbeRecord {
  listener: (event: MessageEvent) => void
  timer: number
  result?: Record<string, unknown>
}

interface InjectedGlobals {
  __prismDomCua?: InjectedDomState
  __prismDomCuaFrameProbes?: Map<string, FrameProbeRecord>
}

/** Self-contained isolated-world DOM walker injected by `chrome.scripting.executeScript` (exported for direct testing). */
export function captureFrameDom(options: { maxCharacters: number; maxElements: number }): { items: Array<{ localId: string; line: string }> } {
  const root = globalThis as typeof globalThis & InjectedGlobals
  const state: InjectedDomState = (root.__prismDomCua ??= {
    refs: new Map<string, Element>(),
    ids: new WeakMap<Element, string>(),
    next: 1,
  })
  state.refs.clear()

  const interactiveTags = new Set(['a', 'button', 'details', 'input', 'option', 'select', 'summary', 'textarea'])
  const interactiveRoles = new Set([
    'button', 'checkbox', 'combobox', 'link', 'menuitem', 'menuitemcheckbox',
    'menuitemradio', 'option', 'radio', 'slider', 'spinbutton', 'switch', 'tab', 'textbox',
  ])
  const popupRoles = new Set(['menu', 'listbox', 'dialog', 'alertdialog'])
  const labelTags = new Set(['div', 'span', 'li', 'label', 'p'])

  const normalize = (value: string): string => value.replace(/\s+/gu, ' ').trim()
  const escape = (value: string): string => value
    .replaceAll('&', '&amp;')
    .replaceAll('<', '&lt;')
    .replaceAll('>', '&gt;')
    .replaceAll('"', '&quot;')
    .replaceAll('\r', '&#13;')
    .replaceAll('\n', '&#10;')
    .replaceAll('\t', '&#9;')

  const isVisible = (element: Element): boolean => {
    const style = getComputedStyle(element)
    if (style.display === 'none' || style.visibility !== 'visible' || style.pointerEvents === 'none' || Number(style.opacity) <= 0.01) {
      return false
    }
    return [...element.getClientRects()].some(
      rect => rect.width > 0 && rect.height > 0 && rect.bottom > 0 && rect.right > 0 && rect.top < innerHeight && rect.left < innerWidth,
    )
  }

  const isSensitive = (element: Element, tag: string): boolean => {
    if (tag !== 'input') return false
    const type = (element.getAttribute('type') ?? '').toLowerCase()
    if (type === 'file') return true
    if (/password|email|tel|otp/iu.test(`${element.getAttribute('type') ?? ''} ${element.getAttribute('name') ?? ''}`)) {
      return true
    }
    const identity = ['type', 'autocomplete', 'id', 'name', 'placeholder', 'aria-label', 'title']
      .map(attr => element.getAttribute(attr) ?? '')
      .join(' ')
    return /user[-_ ]?name|e[-_ ]?mail|one[-_ ]?time[-_ ]?code|password|passcode|passwd|\botp\b|\b(?:2fa|mfa)\b|phone|mobile|\btel\b/i.test(identity)
  }

  const formAttributes = (element: Element, tag: string, sensitive: boolean): string[] => {
    const attrs: string[] = []
    const nativeForm = ['input', 'textarea', 'select', 'option', 'button', 'optgroup', 'fieldset'].includes(tag)
    const inputEl = element as HTMLInputElement
    const value = nativeForm && typeof inputEl.value === 'string' ? inputEl.value : element.getAttribute('value')
    if (!sensitive && value !== null && value.length > 0 && !(tag === 'input' && inputEl.type?.toLowerCase() === 'file')) {
      attrs.push(`value="${escape(value)}"`)
    }
    if (!nativeForm) return attrs
    if ((inputEl.type === 'checkbox' || inputEl.type === 'radio') && typeof inputEl.checked === 'boolean') {
      attrs.push(`checked="${String(inputEl.checked)}"`)
    }
    if (element.matches(':disabled')) attrs.push('disabled="true"')
    if (inputEl.readOnly === true) attrs.push('readonly="true"')
    if (inputEl.required === true) attrs.push('required="true"')
    if (tag === 'select') {
      const selectEl = element as HTMLSelectElement
      const selected = Array.from(selectEl.selectedOptions, option => ({ value: option.value, label: option.label }))
      attrs.push(`selected-options="${escape(JSON.stringify(selected))}"`)
    }
    return attrs
  }

  const foreground: Element[] = []
  const background: Element[] = []
  const controlledPopups = new Set<Element>()

  const registerControls = (container: Document | ShadowRoot): void => {
    for (const trigger of container.querySelectorAll('[aria-expanded="true"][aria-controls]')) {
      for (const id of (trigger.getAttribute('aria-controls') ?? '').split(/\s+/u)) {
        if (!id) continue
        const target = container.getElementById(id)
        if (target) controlledPopups.add(target)
      }
    }
  }

  const visit = (element: Element, inPopup = false, inControl = false): void => {
    const tag = element.localName.toLowerCase()
    if (
      element.id.startsWith('prism-browser-layer-')
      || element.hasAttribute('hidden')
      || element.getAttribute('aria-hidden') === 'true'
      || ['script', 'style', 'template', 'noscript'].includes(tag)
    ) {
      return
    }
    const role = element.getAttribute('role')?.trim().toLowerCase()
    const rawTabIndex = element.getAttribute('tabindex')
    const hasFocusableTabIndex = rawTabIndex !== null && rawTabIndex.trim().length > 0 && Number(rawTabIndex) >= 0
    const interactive = interactiveTags.has(tag)
      || element.hasAttribute('href')
      || element.hasAttribute('onclick')
      || element.hasAttribute('contenteditable')
      || (role !== undefined && interactiveRoles.has(role))
      || hasFocusableTabIndex

    let isPopup = popupRoles.has(role ?? '') || controlledPopups.has(element) || (tag === 'dialog' && element.hasAttribute('open'))
    if (element.hasAttribute('popover')) {
      try {
        isPopup ||= element.matches(':popover-open')
      } catch (error) {
        void error // Older engines without :popover-open pseudo-class ignore popover check.
      }
    }
    const foregroundElement = inPopup || isPopup
    const insideControl = !isPopup && inControl
    const popupLabel = foregroundElement && !insideControl && labelTags.has(tag) && element.children.length === 0 && normalize(element.textContent ?? '').length > 0
    const bucket = foregroundElement ? foreground : background
    if (bucket.length < options.maxElements && (interactive || popupLabel) && isVisible(element)) {
      bucket.push(element)
    }
    if (element.shadowRoot) {
      registerControls(element.shadowRoot)
      for (const child of element.shadowRoot.children) {
        visit(child, foregroundElement, insideControl || interactive)
      }
    }
    for (const child of element.children) {
      visit(child, foregroundElement, insideControl || interactive)
    }
  }

  registerControls(document)
  if (document.documentElement) visit(document.documentElement)

  const items: Array<{ localId: string; line: string }> = []
  let characters = 0
  for (const element of [...foreground, ...background]) {
    if (items.length >= options.maxElements || characters >= options.maxCharacters) break
    const tag = element.localName.toLowerCase()
    let localId = state.ids.get(element)
    if (!localId) {
      localId = String(state.next++)
      state.ids.set(element, localId)
    }
    state.refs.set(localId, element)
    const sensitive = isSensitive(element, tag)
    const attrs = ['node_id="__NODE_ID__"']
    for (const name of ['aria-label', 'href', 'name', 'placeholder', 'role', 'title', 'type']) {
      const value = element.getAttribute(name)
      if (value) attrs.push(`${name}="${escape(value)}"`)
    }
    attrs.push(...formAttributes(element, tag, sensitive))
    const text = tag === 'textarea' ? '' : normalize(element.textContent ?? '').slice(0, 160)
    const line = text ? `<${tag} ${attrs.join(' ')}>${escape(text)}</${tag}>` : `<${tag} ${attrs.join(' ')} />`
    const addition = line.length + (items.length > 0 ? 1 : 0)
    if (characters + addition <= options.maxCharacters) {
      items.push({ localId, line })
      characters += addition
    }
  }
  return { items }
}

function resolveDomActionPoint(input: { localId: string }): { ok: true; point: { x: number; y: number } } | { ok: false } {
  const root = globalThis as typeof globalThis & InjectedGlobals
  const element = root.__prismDomCua?.refs.get(input.localId)
  if (!element?.isConnected) return { ok: false }
  element.scrollIntoView({ block: 'nearest', inline: 'nearest' })
  const center = (rect: DOMRect): { x: number; y: number } | null => {
    const left = Math.max(0, rect.left)
    const right = Math.min(innerWidth, rect.right)
    const top = Math.max(0, rect.top)
    const bottom = Math.min(innerHeight, rect.bottom)
    return right > left && bottom > top ? { x: Math.round((left + right) / 2), y: Math.round((top + bottom) / 2) } : null
  }
  for (const rect of element.getClientRects()) {
    const pt = center(rect)
    if (pt) return { ok: true, point: pt }
  }
  const fallback = center(element.getBoundingClientRect())
  return fallback ? { ok: true, point: fallback } : { ok: false }
}

function applyDomScroll(input: { localId: string; x: number; y: number }): { ok: boolean } {
  const root = globalThis as typeof globalThis & InjectedGlobals
  const element = root.__prismDomCua?.refs.get(input.localId)
  if (!element?.isConnected) return { ok: false }
  element.scrollIntoView({ block: 'nearest', inline: 'nearest' })
  if (typeof element.scrollBy === 'function') element.scrollBy(input.x, input.y)
  else scrollBy(input.x, input.y)
  return { ok: true }
}

function scrollViewport(input: { x: number; y: number }): { ok: boolean } {
  scrollBy(input.x, input.y)
  return { ok: true }
}

function installChildFrameGeometryProbe(input: { token: string }): { ok: boolean } {
  const root = globalThis as typeof globalThis & InjectedGlobals
  const probes = (root.__prismDomCuaFrameProbes ??= new Map<string, FrameProbeRecord>())
  const previous = probes.get(input.token)
  if (previous) {
    clearTimeout(previous.timer)
    removeEventListener('message', previous.listener)
    probes.delete(input.token)
  }
  const probe: FrameProbeRecord = {
    listener: (event: MessageEvent) => {
      const data = event.data && typeof event.data === 'object' ? event.data as Record<string, unknown> : {}
      if (data['type'] !== 'prism-dom-cua-frame' || data['token'] !== input.token || typeof data['width'] !== 'number' || typeof data['height'] !== 'number') {
        return
      }
      for (const candidate of document.querySelectorAll('iframe, frame')) {
        const frame = candidate as HTMLIFrameElement
        if (frame.contentWindow !== event.source) continue
        const rect = frame.getBoundingClientRect()
        const scaleX = frame.offsetWidth > 0 ? rect.width / frame.offsetWidth : 1
        const scaleY = frame.offsetHeight > 0 ? rect.height / frame.offsetHeight : 1
        probe.result = {
          ok: true,
          contentLeft: rect.left + frame.clientLeft * scaleX,
          contentTop: rect.top + frame.clientTop * scaleY,
          contentWidth: frame.clientWidth * scaleX,
          contentHeight: frame.clientHeight * scaleY,
          childViewportWidth: data['width'],
          childViewportHeight: data['height'],
        }
        clearTimeout(probe.timer)
        removeEventListener('message', probe.listener)
        return
      }
    },
    timer: 0,
  }
  probe.timer = window.setTimeout(() => {
    probe.result = { ok: false }
    removeEventListener('message', probe.listener)
  }, 500)
  probes.set(input.token, probe)
  addEventListener('message', probe.listener)
  return { ok: true }
}

function readChildFrameGeometryProbe(input: { token: string }): Promise<Record<string, unknown>> {
  const root = globalThis as typeof globalThis & InjectedGlobals
  return new Promise((resolve) => {
    const deadline = Date.now() + 500
    const poll = (): void => {
      const probe = root.__prismDomCuaFrameProbes?.get(input.token)
      if (probe?.result || !probe || Date.now() >= deadline) {
        if (probe) {
          clearTimeout(probe.timer)
          removeEventListener('message', probe.listener)
          root.__prismDomCuaFrameProbes?.delete(input.token)
        }
        resolve(probe?.result ?? { ok: false })
        return
      }
      setTimeout(poll, 10)
    }
    poll()
  })
}

async function announceChildFrameGeometry(input: { token: string }): Promise<{ ok: boolean }> {
  const message = {
    type: 'prism-dom-cua-frame',
    token: input.token,
    width: innerWidth,
    height: innerHeight,
  }
  for (const delay of [0, 10, 25, 50]) {
    if (delay > 0) await new Promise(resolve => setTimeout(resolve, delay))
    parent.postMessage(message, '*')
  }
  return { ok: true }
}

function parseFinite(value: unknown, label: string): number {
  if (typeof value !== 'number' || !Number.isFinite(value)) {
    throw browserProviderError('invalid_params', `${label} must be a finite number`)
  }
  return value
}

function parseModifierMask(value: unknown): number {
  if (value === undefined) return 0
  const keys = typeof value === 'string' ? value.split('+') : Array.isArray(value) ? value : []
  return keys.reduce<number>((mask, raw) => {
    if (typeof raw !== 'string') return mask
    switch (raw.trim().toLowerCase()) {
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
