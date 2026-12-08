/**
 * Tracks active `chrome.debugger` attachments per tab inside the MV3 service worker.
 * @module @prism/prism-browser/extension/debugger
 */

const DEBUGGER_VERSION = '1.3'
const attachedTabs = new Set<number>()

/**
 * Ensure `chrome.debugger` is attached to `tabId` (idempotent when already attached).
 * @param tabId - browser tab id.
 */
export async function acquireDebugger(tabId: number): Promise<void> {
  if (attachedTabs.has(tabId)) return
  try {
    await chrome.debugger.attach({ tabId }, DEBUGGER_VERSION)
  } catch (attachError) {
    // Re-verify in case the service worker restarted while the debugger stayed attached.
    try {
      await chrome.debugger.sendCommand({ tabId }, 'Runtime.evaluate', {
        expression: '0',
        returnByValue: true,
      })
    } catch (probeError) {
      void probeError // Probe failed; surface the original attach error.
      throw attachError
    }
  }
  attachedTabs.add(tabId)
}

/** Detach `chrome.debugger` from `tabId` and clear local tracking. */
export async function releaseDebugger(tabId: number): Promise<void> {
  attachedTabs.delete(tabId)
  try {
    await chrome.debugger.detach({ tabId })
  } catch (error) {
    void error // Detaching an already-closed or detached tab is harmless.
  }
}

/** Drop in-memory attachment state when Chrome reports `onDetach` or tab removal. */
export function forgetDebuggerAttachment(tabId: number): void {
  attachedTabs.delete(tabId)
}

/** Clear all in-memory attachment tracking during service-worker startup recovery. */
export function resetDebuggerSessions(): void {
  attachedTabs.clear()
}
