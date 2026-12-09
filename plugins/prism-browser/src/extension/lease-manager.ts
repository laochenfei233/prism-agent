/**
 * Session lease manager for the Prism Browser Chrome MV3 extension.
 *
 * Enforces strict per-session tab ownership, explicit observation before claiming
 * user tabs, HTTP(S)-only page control, debugger-banner user revocation, crash
 * recovery via `chrome.storage.session`, and DOM snapshot invalidation on mutation.
 *
 * @module @prism/prism-browser/extension/lease-manager
 */

import {
  BROWSER_LIMITS,
  browserProviderError,
  exactRecord,
  isRecord,
  navigationUrl,
  originOf,
  providerTabId,
  type ChannelCleanupSummary,
  type FinalizeResult,
  type ObservedUserTab,
  type ReportedTab,
} from '../protocol.ts'
import { abortable, captureScreenshot, executeCua, settlePendingScreenshotSetup } from './cua.ts'
import { acquireDebugger, forgetDebuggerAttachment, releaseDebugger, resetDebuggerSessions } from './debugger.ts'
import { captureVisibleDom, executeDomCua, type DomNodeRef } from './dom-cua.ts'
import { forgetCursorPosition, installClaimVisualLayer, removeVisualLayers } from './visual.ts'

const JOURNAL_KEY = 'prismBrowserLeaseJournalV1'
const NAVIGATION_TIMEOUT_MS = 20_000
const CLEANUP_TOMBSTONE_MS = 180_000
const MAX_CLEANUP_TOMBSTONES = 512

interface TabObservation {
  readonly tabId: number
  readonly generation: number
  readonly origin: string
  readonly title: string
}

interface TabLease {
  readonly channelEpoch: string
  readonly tabId: number
  readonly generation: number
  readonly kind: 'claimed' | 'agent_created'
  deadline: number
  visualMarkerInstalled: boolean
  readonly preserveTabGroup: boolean
  readonly revocation: AbortController
}

interface ChannelState {
  readonly epoch: string
  readonly sessionId: string
  active: boolean
  deadline: number
  tabGroupWindowId: number | undefined
  readonly tabGroupsByWindow: Map<number, number>
  observations: Map<number, TabObservation>
  readonly domSnapshots: Map<number, Map<string, DomNodeRef>>
}

interface RunningCommand {
  readonly channelEpoch: string
  readonly commandId: number
  readonly controller: AbortController
  state: 'running' | 'terminal'
}

interface JournalEntry {
  readonly channelEpoch: string
  readonly browserTabId: number
  readonly kind: 'claimed' | 'agent_created'
  readonly preserveTabGroup?: boolean
}

export interface PopupTabView {
  readonly id: number
  readonly title: string
  readonly url: string
  readonly selected: boolean
  readonly windowFocused: boolean
  readonly kind: 'claimed' | 'agent_created'
}

export interface PopupSessionView {
  readonly id: string
  readonly channelEpoch: string
  readonly tabs: readonly PopupTabView[]
}

const MUTATING_METHODS = new Set([
  'tab.goto',
  'tab.back',
  'tab.forward',
  'tab.reload',
  'cua.click',
  'cua.double_click',
  'cua.drag',
  'cua.scroll',
  'cua.keypress',
  'cua.type',
  'dom.click',
  'dom.double_click',
  'dom.scroll',
])

export interface LeaseManagerHooks {
  /** Called when the extension closes a channel autonomously (expiry or user release). */
  readonly onChannelClosed?: (channelEpoch: string, reason: string) => void
  /** Called after lease state changes with the current total controlled tab count. */
  readonly onTabsChanged?: (controlledTabs: number) => void
}

/**
 * Coordinates channels, tab leases, visual indicators, and command execution.
 */
export class LeaseManager {
  private readonly channels = new Map<string, ChannelState>()
  private readonly leases = new Map<number, TabLease>()
  private readonly commands = new Map<number, RunningCommand>()
  private readonly leaseTasks = new WeakMap<TabLease, Set<Promise<unknown>>>()
  private readonly leaseReleases = new WeakMap<TabLease, Promise<void>>()
  private readonly cleanupTombstones = new Map<string, { result: ChannelCleanupSummary; expires: number }>()
  private readonly cleanupPromises = new Map<string, Promise<ChannelCleanupSummary>>()
  private readonly generations = new Map<number, number>()
  private nextGeneration = 1
  private initialized = false
  private initialization: Promise<void> | undefined
  private cleanupTimer: ReturnType<typeof setInterval> | undefined
  private journalWrite: Promise<void> = Promise.resolve()

  constructor(private readonly hooks: LeaseManagerHooks = {}) {}

  /** Number of currently leased tabs across all active sessions. */
  get controlledTabCount(): number {
    return this.leases.size
  }

  /** Recover any stale visual markers or debugger attachments left by a prior worker life. */
  initialize(): Promise<void> {
    this.initialization ??= this.recover()
    return this.initialization
  }

  /** Open a new session channel with bounded TTL. Returns false if reused or uninitialized. */
  openChannel(channelEpoch: string, leaseTtlMs: number | undefined, sessionId: string | undefined): boolean {
    if (
      !this.initialized
      || !channelEpoch
      || this.channels.has(channelEpoch)
      || this.cleanupTombstones.has(channelEpoch)
      || this.cleanupPromises.has(channelEpoch)
    ) {
      return false
    }
    const ttl = Math.min(BROWSER_LIMITS.maxLeaseTtlMs, Math.max(1_000, leaseTtlMs ?? BROWSER_LIMITS.defaultLeaseTtlMs))
    this.channels.set(channelEpoch, {
      epoch: channelEpoch,
      sessionId: sessionId && sessionId.length > 0 ? sessionId : channelEpoch,
      active: true,
      deadline: Date.now() + ttl,
      tabGroupWindowId: undefined,
      tabGroupsByWindow: new Map<number, number>(),
      observations: new Map<number, TabObservation>(),
      domSnapshots: new Map<number, Map<string, DomNodeRef>>(),
    })
    return true
  }

  /** Extend the deadline of an active session channel and its owned leases. */
  renewChannel(channelEpoch: string, relativeDeadlineMs: number): void {
    const channel = this.channels.get(channelEpoch)
    if (!channel?.active) return
    const ttl = Math.min(BROWSER_LIMITS.maxLeaseTtlMs, Math.max(1_000, relativeDeadlineMs))
    channel.deadline = Date.now() + ttl
    for (const lease of this.leases.values()) {
      if (lease.channelEpoch === channelEpoch) {
        lease.deadline = channel.deadline
      }
    }
  }

  /** Cancel an in-flight command belonging to `channelEpoch`. */
  cancel(channelEpoch: string, commandId: number): void {
    const command = this.commands.get(commandId)
    if (command?.channelEpoch === channelEpoch) {
      command.controller.abort(new DOMException('cancelled', 'AbortError'))
    }
  }

  /** Execute one protocol command on `channelEpoch`. */
  async execute(
    channelEpoch: string,
    commandId: number,
    method: string,
    params: Record<string, unknown>,
  ): Promise<unknown> {
    this.requireChannel(channelEpoch)
    if (this.commands.has(commandId)) {
      throw browserProviderError('invalid_params', 'command id is already active')
    }
    const command: RunningCommand = {
      channelEpoch,
      commandId,
      controller: new AbortController(),
      state: 'running',
    }
    this.commands.set(commandId, command)
    try {
      return await abortable(this.perform(command, method, params), command.controller.signal)
    } finally {
      this.commands.delete(commandId)
    }
  }

  /** Abort in-flight commands and release every lease owned by `channelEpoch`. */
  cleanupChannel(channelEpoch: string, reason = 'host_close'): Promise<ChannelCleanupSummary> {
    const tombstone = this.cleanupTombstones.get(channelEpoch)
    if (tombstone !== undefined && tombstone.expires > Date.now()) {
      return Promise.resolve(tombstone.result)
    }
    const existing = this.cleanupPromises.get(channelEpoch)
    if (existing !== undefined) return existing
    const task = this.performCleanupChannel(channelEpoch, reason)
    this.cleanupPromises.set(channelEpoch, task)
    const clear = (): void => {
      if (this.cleanupPromises.get(channelEpoch) === task) {
        this.cleanupPromises.delete(channelEpoch)
      }
    }
    task.then(clear, clear)
    return task
  }

  /** Release all active channels and leases (e.g. on socket disconnect or user Stop All). */
  async cleanupAll(reason = 'host_close'): Promise<void> {
    for (const epoch of [...this.channels.keys()]) {
      await this.cleanupChannel(epoch, reason)
    }
  }

  /** Return active sessions and controlled tabs for the extension popup. */
  async popupSessions(): Promise<PopupSessionView[]> {
    const result: PopupSessionView[] = []
    const now = Date.now()
    for (const channel of this.channels.values()) {
      if (!channel.active || channel.deadline <= now) continue
      const tabs: PopupTabView[] = []
      for (const lease of this.leases.values()) {
        if (lease.channelEpoch !== channel.epoch || lease.revocation.signal.aborted) continue
        try {
          const reported = await this.reportTab(await chrome.tabs.get(lease.tabId))
          tabs.push({
            id: lease.tabId,
            title: reported.title,
            url: reported.url,
            selected: reported.selected,
            windowFocused: reported.windowFocused,
            kind: lease.kind,
          })
        } catch (error) {
          void error // Tab closed concurrently while building popup snapshot.
        }
      }
      result.push({ id: channel.sessionId, channelEpoch: channel.epoch, tabs })
    }
    return result.sort((a, b) => a.id.localeCompare(b.id))
  }

  /** Focus a controlled tab from the popup UI. */
  async focusControlledTab(tabId: number): Promise<boolean> {
    const lease = this.leases.get(tabId)
    if (lease === undefined || !this.isLeaseActive(lease.channelEpoch, lease)) return false
    try {
      const tab = await chrome.tabs.get(tabId)
      await chrome.windows.update(tab.windowId, { focused: true })
      await chrome.tabs.update(tabId, { active: true })
      return true
    } catch (error) {
      void error // Tab or window closed concurrently.
      return false
    }
  }

  /** Handle `chrome.tabs.onRemoved`. */
  async handleTabRemoved(tabId: number): Promise<void> {
    this.deleteLease(tabId)
    this.generations.delete(tabId)
    forgetCursorPosition(tabId)
    forgetDebuggerAttachment(tabId)
    for (const channel of this.channels.values()) {
      channel.observations.delete(tabId)
      channel.domSnapshots.delete(tabId)
    }
    await this.commitJournal()
  }

  /**
   * Handle `chrome.debugger.onDetach`.
   * When the user clicks Cancel on Chrome's debugging infobar (`canceled_by_user`),
   * revoke that tab's lease and remove all visual markers and tab-group membership.
   */
  async handleDebuggerDetached(tabId: number, reason: string): Promise<void> {
    forgetDebuggerAttachment(tabId)
    if (reason !== 'canceled_by_user') return
    const lease = this.leases.get(tabId)
    if (lease === undefined) return
    this.channels.get(lease.channelEpoch)?.domSnapshots.delete(tabId)
    await this.releaseLease(lease)
    await this.commitJournal()
  }

  /** Re-apply the visual claim border and invalidate cached DOM snapshots after navigation completes. */
  async handleTabUpdated(tabId: number): Promise<void> {
    const lease = this.leases.get(tabId)
    if (lease === undefined || !this.isLeaseActive(lease.channelEpoch, lease)) return
    this.channels.get(lease.channelEpoch)?.domSnapshots.delete(tabId)
    forgetCursorPosition(tabId)
    const installed = await this.withLeaseWork(lease, () => installClaimVisualLayer(tabId))
    if (!this.isLeaseActive(lease.channelEpoch, lease)) return
    lease.visualMarkerInstalled = installed
    await this.commitJournal()
  }

  /** Stop the periodic reaper timer (used in unit tests). */
  disposeTimer(): void {
    if (this.cleanupTimer !== undefined) {
      clearInterval(this.cleanupTimer)
      this.cleanupTimer = undefined
    }
  }

  private async recover(): Promise<void> {
    const oldJournal = await this.readJournal()
    for (const entry of oldJournal) {
      await removeLeasePresentation(entry.browserTabId, entry.preserveTabGroup === true)
    }
    resetDebuggerSessions()
    await this.writeJournal([])
    this.initialized = true
    this.cleanupTimer ??= setInterval(() => {
      void this.reap().catch(() => undefined)
    }, 1_000)
  }

  private async perform(
    command: RunningCommand,
    method: string,
    params: Record<string, unknown>,
  ): Promise<unknown> {
    const channel = this.requireChannel(command.channelEpoch)
    const result = await this.dispatch(channel, method, params, command.controller.signal)
    this.requireChannel(command.channelEpoch)
    command.state = 'terminal'
    return result
  }

  private async performCleanupChannel(channelEpoch: string, reason: string): Promise<ChannelCleanupSummary> {
    const channel = this.channels.get(channelEpoch)
    const hadChannel = channel !== undefined
    if (channel !== undefined) channel.active = false
    let abortedCommands = 0
    for (const command of this.commands.values()) {
      if (command.channelEpoch === channelEpoch && command.state !== 'terminal') {
        abortedCommands += 1
        command.controller.abort(new DOMException('channel closed', 'AbortError'))
      }
    }
    const clearedObservations = channel?.observations.size ?? 0
    channel?.observations.clear()
    channel?.domSnapshots.clear()
    const owned = [...this.leases.values()].filter(lease => lease.channelEpoch === channelEpoch)
    for (const lease of owned) {
      lease.revocation.abort(new DOMException('lease revoked', 'AbortError'))
    }
    for (const lease of owned) {
      await this.releaseLease(lease)
    }
    await this.commitJournal()
    this.channels.delete(channelEpoch)
    const result: ChannelCleanupSummary = {
      released_leases: owned.length,
      cleared_observations: clearedObservations,
      aborted_commands: abortedCommands,
    }
    this.cleanupTombstones.set(channelEpoch, { result, expires: Date.now() + CLEANUP_TOMBSTONE_MS })
    while (this.cleanupTombstones.size > MAX_CLEANUP_TOMBSTONES) {
      const oldest = this.cleanupTombstones.keys().next().value
      if (oldest === undefined) break
      this.cleanupTombstones.delete(oldest)
    }
    if (hadChannel && reason !== 'host_close') {
      this.hooks.onChannelClosed?.(channelEpoch, reason)
    }
    return result
  }

  private async dispatch(
    channel: ChannelState,
    method: string,
    rawParams: Record<string, unknown>,
    signal: AbortSignal,
  ): Promise<unknown> {
    const params = exactRecord(rawParams, 'command params')
    switch (method) {
      case 'user.openTabs':
        return this.observeTabs(channel)
      case 'tabs.claim':
        return this.claimTab(channel, params, signal)
      case 'tabs.new':
        return this.newTab(channel, params, signal)
      case 'tabs.list':
        return this.listLeases(channel)
      case 'tabs.close':
        return this.closeTab(channel, params)
      case 'tabs.finalize':
        return this.finalize(channel, params)
      default: {
        const tabId = providerTabId(params['tabId'])
        const lease = this.requireOwned(channel.epoch, tabId, params['generation'])
        const scope = AbortSignal.any([signal, lease.revocation.signal])
        return abortable(
          this.withLeaseWork(lease, () => this.executeOnOwnedTab(channel, tabId, method, params, scope)),
          scope,
        )
      }
    }
  }

  private async executeOnOwnedTab(
    channel: ChannelState,
    tabId: number,
    method: string,
    params: Record<string, unknown>,
    signal: AbortSignal,
  ): Promise<unknown> {
    const tab = await requireTab(tabId)
    const targetUrl = method === 'tab.goto' && typeof params['url'] === 'string' ? params['url'] : (tab.url ?? '')
    navigationUrl(targetUrl)
    if (signal.aborted) throw signal.reason

    if (method === 'dom.snapshot') {
      const captured = await captureVisibleDom(tabId)
      this.requireChannel(channel.epoch)
      channel.domSnapshots.set(tabId, captured.nodes)
      return captured.snapshot
    }

    let result: unknown
    try {
      switch (method) {
        case 'tab.goto': {
          const href = navigationUrl(params['url'])
          await chrome.tabs.update(tabId, { url: href })
          await waitForTabComplete(tabId, signal)
          result = await this.reportTab(await requireTab(tabId))
          break
        }
        case 'tab.back':
          await chrome.tabs.goBack(tabId).catch((error: unknown) => {
            void error // No back history entry is non-fatal.
          })
          await waitForTabComplete(tabId, signal)
          result = await this.reportTab(await requireTab(tabId))
          break
        case 'tab.forward':
          await chrome.tabs.goForward(tabId).catch((error: unknown) => {
            void error // No forward history entry is non-fatal.
          })
          await waitForTabComplete(tabId, signal)
          result = await this.reportTab(await requireTab(tabId))
          break
        case 'tab.reload':
          await chrome.tabs.reload(tabId)
          await waitForTabComplete(tabId, signal)
          result = await this.reportTab(await requireTab(tabId))
          break
        case 'tab.focus':
          await chrome.windows.update(tab.windowId, { focused: true }).catch((error: unknown) => {
            void error // Window focus may be restricted by OS window manager.
          })
          if (signal.aborted) throw signal.reason
          await chrome.tabs.update(tabId, { active: true })
          result = await this.reportTab(await requireTab(tabId))
          break
        case 'tab.screenshot':
          result = await captureScreenshot(params, signal)
          break
        case 'dom.click':
        case 'dom.double_click':
        case 'dom.scroll':
          result = await executeDomCua(method, params, channel.domSnapshots.get(tabId), signal)
          break
        case 'cua.click':
        case 'cua.double_click':
        case 'cua.move':
        case 'cua.drag':
        case 'cua.scroll':
        case 'cua.keypress':
        case 'cua.type':
          result = await executeCua(method, params, signal)
          break
        default:
          throw browserProviderError('unsupported_method', `Extension does not implement ${method}`)
      }
    } finally {
      if (MUTATING_METHODS.has(method)) {
        channel.domSnapshots.delete(tabId)
      }
    }

    this.requireChannel(channel.epoch)
    return result
  }

  private async observeTabs(channel: ChannelState): Promise<ObservedUserTab[]> {
    const tabs = await chrome.tabs.query({ url: ['http://*/*', 'https://*/*'] })
    tabs.sort((a, b) => (b.lastAccessed ?? 0) - (a.lastAccessed ?? 0))
    const observations = new Map<number, TabObservation>()
    const visible: ObservedUserTab[] = []
    for (const tab of tabs.slice(0, 64)) {
      if (tab.id === undefined || this.leases.has(tab.id)) continue
      const origin = originOf(tab.url ?? '')
      if (origin === undefined) continue
      const reported = await this.reportTab(tab)
      this.requireChannel(channel.epoch)
      observations.set(tab.id, {
        tabId: tab.id,
        generation: reported.generation,
        origin,
        title: reported.title,
      })
      visible.push({
        id: reported.id,
        generation: reported.generation,
        origin,
        title: reported.title,
        selected: reported.selected,
        windowFocused: reported.windowFocused,
      })
    }
    this.requireChannel(channel.epoch)
    channel.observations = observations
    return visible
  }

  private async claimTab(
    channel: ChannelState,
    params: Record<string, unknown>,
    signal: AbortSignal,
  ): Promise<ReportedTab | null> {
    const tabId = providerTabId(params['tabId'])
    const observation = channel.observations.get(tabId)
    if (observation === undefined || observation.generation !== params['generation']) {
      throw browserProviderError('claim_required', 'list user tabs again before claiming')
    }
    const existingOwner = this.leases.get(tabId)
    if (existingOwner !== undefined && (existingOwner.channelEpoch !== channel.epoch || existingOwner.revocation.signal.aborted)) {
      channel.observations.delete(tabId)
      return null
    }
    const tab = await requireTab(tabId)
    const win = await chrome.windows.get(tab.windowId).catch(() => undefined)
    if (originOf(tab.url ?? '') !== observation.origin || (tab.title ?? '') !== observation.title) {
      throw browserProviderError('stale_tab', 'the tab changed since it was observed')
    }
    if (signal.aborted) throw signal.reason
    this.requireChannel(channel.epoch)
    const confirmedOwner = this.leases.get(tabId)
    if (confirmedOwner !== undefined) {
      if (confirmedOwner.channelEpoch !== channel.epoch || confirmedOwner.revocation.signal.aborted) {
        channel.observations.delete(tabId)
        return null
      }
      return this.reportTab(tab)
    }

    const preserveTabGroup = win?.type !== 'normal'
    const lease: TabLease = {
      channelEpoch: channel.epoch,
      tabId,
      generation: observation.generation,
      kind: 'claimed',
      deadline: channel.deadline,
      visualMarkerInstalled: false,
      preserveTabGroup,
      revocation: new AbortController(),
    }
    this.leases.set(tabId, lease)
    await this.commitJournal()
    this.requireChannel(channel.epoch)
    if (!preserveTabGroup) {
      await this.withLeaseWork(lease, () => this.moveIntoChannelGroup(channel, tabId, tab.windowId))
    }
    lease.visualMarkerInstalled = await this.withLeaseWork(lease, () => installClaimVisual(tabId))
    if (!this.isLeaseActive(channel.epoch, lease)) {
      throw browserProviderError('unavailable', 'the tab lease was revoked')
    }
    await this.commitJournal()
    this.requireChannel(channel.epoch)
    return this.reportTab(await requireTab(tabId))
  }

  private async newTab(
    channel: ChannelState,
    params: Record<string, unknown>,
    signal: AbortSignal,
  ): Promise<ReportedTab> {
    const url = typeof params['url'] === 'string' ? navigationUrl(params['url']) : undefined
    const tab = await chrome.tabs.create({
      ...(url !== undefined ? { url } : {}),
      ...(channel.tabGroupWindowId !== undefined ? { windowId: channel.tabGroupWindowId } : {}),
      active: false,
    })
    if (tab.id === undefined) {
      throw browserProviderError('internal', 'Browser returned no id for the new tab', 'unknown')
    }
    const tabId = tab.id
    if (signal.aborted || !this.channels.get(channel.epoch)?.active) {
      await chrome.tabs.remove(tabId).catch((error: unknown) => {
        void error // Best-effort cleanup of orphaned tab created during abort/close.
      })
      if (signal.aborted) throw signal.reason
      throw browserProviderError('unavailable', 'the browser session channel is not active', 'not_started', true)
    }
    const lease: TabLease = {
      channelEpoch: channel.epoch,
      tabId,
      generation: this.generationOf(tabId),
      kind: 'agent_created',
      deadline: channel.deadline,
      visualMarkerInstalled: false,
      preserveTabGroup: false,
      revocation: new AbortController(),
    }
    this.leases.set(tabId, lease)
    await this.commitJournal()
    if (!this.isLeaseActive(channel.epoch, lease)) {
      throw browserProviderError('unavailable', 'the tab lease was revoked')
    }
    await this.withLeaseWork(lease, () => this.moveIntoChannelGroup(channel, tabId, tab.windowId))
    try {
      if (url !== undefined) await waitForTabComplete(tabId, signal)
      if (signal.aborted) throw signal.reason
    } catch (error) {
      if (this.isLeaseActive(channel.epoch, lease)) {
        await this.releaseLease(lease, () => chrome.tabs.remove(tabId).catch(() => undefined))
        this.generations.delete(tabId)
        await this.commitJournal()
      }
      throw error
    }
    if (!this.isLeaseActive(channel.epoch, lease)) {
      throw browserProviderError('unavailable', 'the tab lease was revoked')
    }
    lease.visualMarkerInstalled = await this.withLeaseWork(lease, () => installClaimVisual(tabId))
    if (!this.isLeaseActive(channel.epoch, lease)) {
      throw browserProviderError('unavailable', 'the tab lease was revoked')
    }
    await this.commitJournal()
    this.requireChannel(channel.epoch)
    return this.reportTab(await requireTab(tabId))
  }

  private async listLeases(channel: ChannelState): Promise<ReportedTab[]> {
    const result: ReportedTab[] = []
    for (const lease of [...this.leases.values()]) {
      if (lease.channelEpoch !== channel.epoch || lease.revocation.signal.aborted) continue
      try {
        const reported = await this.reportTab(await chrome.tabs.get(lease.tabId))
        if (this.isLeaseActive(channel.epoch, lease)) result.push(reported)
      } catch (error) {
        void error // Prune tabs closed outside extension hooks.
        if (this.leases.get(lease.tabId) === lease) {
          this.deleteLease(lease.tabId)
          this.generations.delete(lease.tabId)
        }
      }
    }
    await this.commitJournal()
    return result
  }

  private async closeTab(channel: ChannelState, params: Record<string, unknown>): Promise<null> {
    const tabId = providerTabId(params['tabId'])
    const lease = this.requireOwned(channel.epoch, tabId, params['generation'])
    await this.releaseLease(lease, () => chrome.tabs.remove(tabId).catch(() => undefined))
    channel.domSnapshots.delete(tabId)
    this.generations.delete(tabId)
    await this.commitJournal()
    return null
  }

  private async finalize(channel: ChannelState, params: Record<string, unknown>): Promise<FinalizeResult> {
    const keepRaw = Array.isArray(params['keep']) ? params['keep'] : []
    const keepIds = new Set<number>()
    for (const entry of keepRaw) {
      if (typeof entry === 'string' || typeof entry === 'number') {
        const id = providerTabId(entry)
        this.requireOwned(channel.epoch, id, undefined)
        keepIds.add(id)
      } else {
        const rec = exactRecord(entry, 'keep entry')
        const id = providerTabId(rec['id'])
        this.requireOwned(channel.epoch, id, rec['generation'])
        keepIds.add(id)
      }
    }
    const closed: string[] = []
    const released: string[] = []
    for (const lease of [...this.leases.values()]) {
      if (lease.channelEpoch !== channel.epoch) continue
      if (lease.kind === 'agent_created' && !keepIds.has(lease.tabId)) {
        await this.releaseLease(lease, () => chrome.tabs.remove(lease.tabId).catch(() => undefined))
        this.generations.delete(lease.tabId)
        channel.domSnapshots.delete(lease.tabId)
        closed.push(String(lease.tabId))
      } else {
        await this.releaseLease(lease)
        released.push(String(lease.tabId))
      }
    }
    await this.commitJournal()
    return { closed, released }
  }

  private generationOf(tabId: number): number {
    let gen = this.generations.get(tabId)
    if (gen === undefined) {
      gen = this.nextGeneration++
      this.generations.set(tabId, gen)
    }
    return gen
  }

  private async reportTab(tab: ChromeTab): Promise<ReportedTab> {
    if (tab.id === undefined) {
      throw browserProviderError('internal', 'Browser returned a tab without an id', 'unknown')
    }
    let windowFocused = false
    try {
      windowFocused = (await chrome.windows.get(tab.windowId)).focused === true
    } catch (error) {
      void error // Window may have closed concurrently.
    }
    return {
      id: String(tab.id),
      generation: this.generationOf(tab.id),
      url: tab.url ?? '',
      title: tab.title ?? '',
      selected: tab.active === true,
      windowFocused,
    }
  }

  private requireChannel(channelEpoch: string): ChannelState {
    const channel = this.channels.get(channelEpoch)
    if (channel === undefined || !channel.active || channel.deadline <= Date.now()) {
      throw browserProviderError('unavailable', 'the browser session channel is not active', 'unknown', true)
    }
    return channel
  }

  private requireOwned(channelEpoch: string, tabId: number, generation: unknown): TabLease {
    const lease = this.leases.get(tabId)
    if (lease === undefined || lease.revocation.signal.aborted) {
      throw browserProviderError('claim_required', 'claim or open this tab first')
    }
    if (lease.channelEpoch !== channelEpoch) {
      throw browserProviderError('tab_not_owned', 'this tab belongs to another session')
    }
    if (generation !== undefined && lease.generation !== generation) {
      throw browserProviderError('stale_tab', 'the tab generation is stale')
    }
    return lease
  }

  private isLeaseActive(channelEpoch: string, lease: TabLease): boolean {
    const channel = this.channels.get(channelEpoch)
    return !lease.revocation.signal.aborted
      && channel !== undefined
      && channel.active
      && channel.deadline > Date.now()
      && this.leases.get(lease.tabId) === lease
  }

  private withLeaseWork<T>(lease: TabLease, operation: () => Promise<T>): Promise<T> {
    if (!this.isLeaseActive(lease.channelEpoch, lease)) {
      return Promise.reject(browserProviderError('unavailable', 'the tab lease was revoked'))
    }
    const pending = this.leaseTasks.get(lease) ?? new Set<Promise<unknown>>()
    this.leaseTasks.set(lease, pending)
    const task = operation()
    pending.add(task)
    task.then(() => { pending.delete(task) }, () => { pending.delete(task) })
    return task
  }

  private releaseLease(
    lease: TabLease,
    cleanup: () => Promise<unknown> = () => removeLeasePresentation(lease.tabId, lease.preserveTabGroup),
  ): Promise<void> {
    const existing = this.leaseReleases.get(lease)
    if (existing !== undefined) return existing
    const release = this.performReleaseLease(lease, cleanup)
    this.leaseReleases.set(lease, release)
    return release
  }

  private async performReleaseLease(lease: TabLease, cleanup: () => Promise<unknown>): Promise<void> {
    if (this.leases.get(lease.tabId) !== lease) return
    lease.revocation.abort(new DOMException('lease revoked', 'AbortError'))
    await Promise.allSettled(this.leaseTasks.get(lease) ?? [])
    if (this.leases.get(lease.tabId) !== lease) return
    await cleanup()
    if (this.leases.get(lease.tabId) === lease) {
      this.deleteLease(lease.tabId)
    }
  }

  private deleteLease(tabId: number): TabLease | undefined {
    const lease = this.leases.get(tabId)
    if (lease === undefined) return undefined
    this.leases.delete(tabId)
    lease.revocation.abort(new DOMException('lease revoked', 'AbortError'))
    this.channels.get(lease.channelEpoch)?.domSnapshots.delete(tabId)
    if (![...this.leases.values()].some(other => other.channelEpoch === lease.channelEpoch)) {
      const channel = this.channels.get(lease.channelEpoch)
      if (channel !== undefined) {
        channel.tabGroupsByWindow.clear()
        channel.tabGroupWindowId = undefined
      }
    }
    return lease
  }

  private async moveIntoChannelGroup(channel: ChannelState, tabId: number, windowId: number): Promise<void> {
    const groupId = await moveIntoAgentGroup(tabId, windowId, channel.tabGroupsByWindow.get(windowId))
    if (groupId === undefined) channel.tabGroupsByWindow.delete(windowId)
    else channel.tabGroupsByWindow.set(windowId, groupId)
    channel.tabGroupWindowId ??= windowId
  }

  private async reap(): Promise<void> {
    const now = Date.now()
    for (const [epoch, channel] of [...this.channels]) {
      if (channel.deadline <= now) {
        await this.cleanupChannel(epoch, 'lease_expired')
      }
    }
    for (const [epoch, tombstone] of [...this.cleanupTombstones]) {
      if (tombstone.expires <= now) this.cleanupTombstones.delete(epoch)
    }
  }

  private async readJournal(): Promise<JournalEntry[]> {
    const stored = await chrome.storage.session.get(JOURNAL_KEY).catch(() => ({} as Record<string, unknown>))
    const raw = stored[JOURNAL_KEY]
    if (!Array.isArray(raw)) return []
    const entries: JournalEntry[] = []
    for (const item of raw) {
      if (
        isRecord(item)
        && typeof item['channelEpoch'] === 'string'
        && typeof item['browserTabId'] === 'number'
        && (item['kind'] === 'claimed' || item['kind'] === 'agent_created')
      ) {
        entries.push({
          channelEpoch: item['channelEpoch'],
          browserTabId: item['browserTabId'],
          kind: item['kind'],
          ...(item['preserveTabGroup'] === true ? { preserveTabGroup: true } : {}),
        })
      }
    }
    return entries
  }

  private async commitJournal(): Promise<void> {
    const entries: JournalEntry[] = [...this.leases.values()].map(lease => ({
      channelEpoch: lease.channelEpoch,
      browserTabId: lease.tabId,
      kind: lease.kind,
      ...(lease.preserveTabGroup ? { preserveTabGroup: true } : {}),
    }))
    this.hooks.onTabsChanged?.(this.leases.size)
    await this.writeJournal(entries)
  }

  private async writeJournal(entries: JournalEntry[]): Promise<void> {
    const write = this.journalWrite.then(
      () => chrome.storage.session.set({ [JOURNAL_KEY]: entries }),
      () => chrome.storage.session.set({ [JOURNAL_KEY]: entries }),
    )
    this.journalWrite = write
    await write
  }
}

async function requireTab(rawId: unknown): Promise<ChromeTab> {
  try {
    return await chrome.tabs.get(providerTabId(rawId))
  } catch (error) {
    void error // Tab no longer exists.
    throw browserProviderError('tab_not_found', 'the browser tab no longer exists')
  }
}

async function waitForTabComplete(tabId: number, signal: AbortSignal): Promise<void> {
  if (signal.aborted) throw signal.reason
  await new Promise<void>((resolve) => {
    let settled = false
    const finish = (): void => {
      if (settled) return
      settled = true
      chrome.tabs.onUpdated.removeListener(onUpdated)
      chrome.tabs.onRemoved.removeListener(onRemoved)
      signal.removeEventListener('abort', finish)
      clearTimeout(timer)
      resolve()
    }
    const onUpdated = (id: number, change: ChromeTabChangeInfo): void => {
      if (id === tabId && change.status === 'complete') finish()
    }
    const onRemoved = (id: number): void => {
      if (id === tabId) finish()
    }
    const timer = setTimeout(finish, NAVIGATION_TIMEOUT_MS)
    chrome.tabs.onUpdated.addListener(onUpdated)
    chrome.tabs.onRemoved.addListener(onRemoved)
    signal.addEventListener('abort', finish, { once: true })
    chrome.tabs.get(tabId).then((tab) => {
      if (tab.status === 'complete') finish()
    }, finish)
  })
  if (signal.aborted) throw signal.reason
}

async function moveIntoAgentGroup(
  tabId: number,
  windowId: number,
  existingGroupId: number | undefined,
): Promise<number | undefined> {
  if (typeof chrome.tabs.group !== 'function') return undefined
  let assignedGroupId: number | undefined
  if (existingGroupId !== undefined) {
    try {
      const group = await chrome.tabGroups?.get?.(existingGroupId)
      if (group?.windowId === windowId) {
        assignedGroupId = await chrome.tabs.group({ tabIds: tabId, groupId: existingGroupId })
      }
    } catch (error) {
      void error // Group was closed; create a fresh group below.
    }
  }
  if (assignedGroupId === undefined) {
    try {
      assignedGroupId = await chrome.tabs.group({ tabIds: tabId, createProperties: { windowId } })
    } catch (error) {
      void error // Tab grouping is unsupported in popup/app windows.
      return undefined
    }
  }
  try {
    await chrome.tabGroups?.update?.(assignedGroupId, { title: 'Prism', color: 'blue' })
  } catch (error) {
    void error // Group styling update is best-effort.
  }
  return assignedGroupId
}

async function installClaimVisual(tabId: number): Promise<boolean> {
  await acquireDebugger(tabId).catch((error: unknown) => {
    void error // Debugger attaches lazily on next CDP action if initial attach is deferred.
  })
  return installClaimVisualLayer(tabId)
}

async function removeLeasePresentation(tabId: number, preserveTabGroup: boolean): Promise<void> {
  await settlePendingScreenshotSetup(tabId)
  await releaseDebugger(tabId)
  await removeVisualLayers(tabId)
  if (!preserveTabGroup) {
    try {
      await chrome.tabs.ungroup?.([tabId])
    } catch (error) {
      void error // Tab may already be ungrouped or closed.
    }
  }
}
