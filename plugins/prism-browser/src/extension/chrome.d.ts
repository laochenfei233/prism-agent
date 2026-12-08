/** Minimal strict Chrome MV3 API declarations used by the Prism Browser extension. */

interface ChromeTab {
  id?: number
  windowId: number
  url?: string
  title?: string
  active: boolean
  status?: string
  lastAccessed?: number
  groupId?: number
}

interface ChromeTabChangeInfo {
  status?: string
  url?: string
  title?: string
}

interface ChromeStorageArea {
  get(keys?: string | string[] | Record<string, unknown> | null): Promise<Record<string, unknown>>
  set(items: Record<string, unknown>): Promise<void>
  remove(keys: string | string[]): Promise<void>
}

interface ChromeDebuggee {
  tabId?: number
}

interface ChromeApi {
  readonly runtime: {
    readonly id: string
    readonly lastError: { message?: string } | undefined
    getManifest(): { version: string; name: string }
    sendMessage<T = unknown>(message: unknown): Promise<T>
    readonly onMessage: {
      addListener(
        callback: (
          message: unknown,
          sender: unknown,
          sendResponse: (response?: unknown) => void,
        ) => boolean | void,
      ): void
    }
  }
  readonly i18n: {
    getMessage(key: string, substitutions?: string | string[]): string
    getUILanguage(): string
  }
  readonly alarms: {
    create(name: string, alarmInfo: { periodInMinutes?: number }): Promise<void>
    readonly onAlarm: {
      addListener(callback: (alarm: { name: string }) => void): void
    }
  }
  readonly storage: {
    readonly local: ChromeStorageArea
    readonly session: ChromeStorageArea
  }
  readonly windows: {
    get(windowId: number): Promise<{ id?: number; focused?: boolean; type?: string }>
    update(windowId: number, updateInfo: { focused?: boolean }): Promise<{ id?: number; focused?: boolean; type?: string }>
  }
  readonly tabs: {
    get(tabId: number): Promise<ChromeTab>
    query(queryInfo: { url?: string | string[]; active?: boolean }): Promise<ChromeTab[]>
    create(createProperties: { url?: string; windowId?: number; active?: boolean }): Promise<ChromeTab>
    update(tabId: number, updateProperties: { url?: string; active?: boolean }): Promise<ChromeTab>
    reload(tabId: number): Promise<void>
    goBack(tabId: number): Promise<void>
    goForward(tabId: number): Promise<void>
    remove(tabIds: number | number[]): Promise<void>
    group?: (options: { tabIds: number | number[]; groupId?: number; createProperties?: { windowId?: number } }) => Promise<number>
    ungroup?: (tabIds: number | number[]) => Promise<void>
    readonly onRemoved: {
      addListener(callback: (tabId: number) => void): void
      removeListener(callback: (tabId: number) => void): void
    }
    readonly onUpdated: {
      addListener(callback: (tabId: number, changeInfo: ChromeTabChangeInfo) => void): void
      removeListener(callback: (tabId: number, changeInfo: ChromeTabChangeInfo) => void): void
    }
  }
  readonly tabGroups?: {
    get?: (groupId: number) => Promise<{ id: number; windowId: number; title?: string; color?: string }>
    update?: (groupId: number, updateProperties: { title?: string; color?: string }) => Promise<{ id: number; windowId: number; title?: string; color?: string }>
  }
  readonly webNavigation: {
    getAllFrames(details: { tabId: number }): Promise<Array<{ frameId: number; parentFrameId: number; url: string }> | null>
  }
  readonly scripting: {
    executeScript<Args extends unknown[], R>(injection: {
      target: { tabId: number; frameIds?: number[]; allFrames?: boolean }
      world?: 'ISOLATED' | 'MAIN'
      func: (...args: Args) => R
      args?: Args
    }): Promise<Array<{ frameId: number; result?: Awaited<R> }>>
  }
  readonly debugger: {
    attach(target: ChromeDebuggee, requiredVersion: string): Promise<void>
    detach(target: ChromeDebuggee): Promise<void>
    sendCommand<R = Record<string, unknown>>(
      target: ChromeDebuggee,
      method: string,
      commandParams?: Record<string, unknown>,
    ): Promise<R>
    readonly onDetach: {
      addListener(callback: (source: ChromeDebuggee, reason: string) => void): void
    }
  }
}

declare const chrome: ChromeApi

interface NavigatorUADataBrand {
  brand: string
  version: string
}

interface Navigator {
  userAgentData?: {
    brands?: NavigatorUADataBrand[]
  }
}
