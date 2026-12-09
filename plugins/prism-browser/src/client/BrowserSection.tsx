/**
 * Prism Browser Settings section: the browser-control toggle, per-browser
 * install assist (open extensions page / extension folder), live connection
 * state, pairing URL copy & token rotation, and manual install steps.
 * Layout mirrors the WorkBuddy install-and-detect page.
 * @module @prism/prism-browser/client/BrowserSection
 */

import { useCallback, useEffect, useRef, useState, type ReactElement } from 'react'
import type { PropsLocale, PropsRuntime } from '@deepseek-ai/dsh-client-ui-slots'
import {
  BROWSER_OPEN_FOLDER_PATH,
  BROWSER_OPEN_PAGE_PATH,
  BROWSER_ROTATE_TOKEN_PATH,
  BROWSER_STATUS_PATH,
  BROWSER_TOGGLE_PATH,
  type BrowserExtensionStatus,
  type BrowserInstallView,
} from '../routes.ts'
import type { BrowserLocaleKey } from './locales.ts'

/** Props bound by the Settings shell for `settings.section`. */
export type BrowserSectionProps = PropsRuntime<'settings.section'> & PropsLocale<'prismBrowser.settings'>

function isStatusBody(value: unknown): value is BrowserExtensionStatus {
  if (value === null || typeof value !== 'object') return false
  const rec = value as Record<string, unknown>
  return typeof rec['connected'] === 'boolean'
    && typeof rec['tokenFingerprint'] === 'string'
    && typeof rec['extensionPath'] === 'string'
    && typeof rec['toolsEnabled'] === 'boolean'
    && Array.isArray(rec['browsers'])
}

async function fetchStatus(path: string, method: 'GET' | 'POST'): Promise<BrowserExtensionStatus> {
  const response = await fetch(path, { method })
  const body: unknown = await response.json().catch(() => undefined)
  if (!response.ok || !isStatusBody(body)) {
    throw new Error(`HTTP ${String(response.status)}`)
  }
  return body
}

/** POST one JSON action body, returning the response JSON at any status. */
async function postAction(path: string, body: Record<string, unknown>): Promise<{ ok: boolean; error?: string }> {
  const response = await fetch(path, {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify(body),
  })
  const data: unknown = await response.json().catch(() => undefined)
  if (data === null || typeof data !== 'object') {
    return { ok: false, error: `HTTP ${String(response.status)}` }
  }
  const rec = data as Record<string, unknown>
  return {
    ok: response.ok && rec['ok'] !== false && rec['error'] === undefined,
    ...(typeof rec['error'] === 'string' ? { error: rec['error'] } : {}),
  }
}

function maskPairingUrl(url: string): string {
  try {
    const parsed = new URL(url)
    const token = parsed.searchParams.get('token')
    if (token && token.length > 8) {
      // Replace in the raw href: a URL round-trip percent-encodes the bullets.
      return url.replace(token, `${token.slice(0, 6)}••••••••${token.slice(-4)}`)
    }
    return url
  } catch (error) {
    void error // Unparseable URL returns generic mask.
    return '••••••••'
  }
}

/** Render the Browser Extension settings page. */
export function BrowserSection({ t }: BrowserSectionProps): ReactElement {
  const [status, setStatus] = useState<BrowserExtensionStatus | null>(null)
  const [revealed, setRevealed] = useState(false)
  const [copiedKey, setCopiedKey] = useState<'url' | 'path' | 'page' | null>(null)
  const [rotating, setRotating] = useState(false)
  const [toggling, setToggling] = useState(false)
  const [notice, setNotice] = useState<string | null>(null)
  const [error, setError] = useState<string | null>(null)
  const seqRef = useRef(0)

  const refresh = useCallback(async (): Promise<void> => {
    const seq = ++seqRef.current
    try {
      const next = await fetchStatus(BROWSER_STATUS_PATH, 'GET')
      if (seqRef.current === seq) {
        setStatus(next)
        setError(null)
      }
    } catch (cause) {
      if (seqRef.current === seq) {
        setError(t('error.load', { detail: cause instanceof Error ? cause.message : String(cause) }))
      }
    }
  }, [t])

  useEffect(() => {
    void refresh()
    const timer = window.setInterval(() => { void refresh() }, 5_000)
    return () => { window.clearInterval(timer) }
  }, [refresh])

  const copyText = useCallback(async (text: string, which: 'url' | 'path' | 'page'): Promise<boolean> => {
    try {
      await navigator.clipboard.writeText(text)
    } catch (cause) {
      void cause // Clipboard API denied in insecure context; text remains selectable.
      return false
    }
    setCopiedKey(which)
    window.setTimeout(() => {
      setCopiedKey(prev => prev === which ? null : prev)
    }, 2_000)
    return true
  }, [])

  const onToggle = useCallback(async (enabled: boolean): Promise<void> => {
    const seq = ++seqRef.current
    setToggling(true)
    setNotice(null)
    try {
      const response = await fetch(BROWSER_TOGGLE_PATH, {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ enabled }),
      })
      const body: unknown = await response.json().catch(() => undefined)
      if (response.ok && isStatusBody(body) && seqRef.current === seq) {
        setStatus(body)
        setError(null)
        setNotice(enabled ? t('toggle.onNotice') : t('toggle.offNotice'))
      } else if (seqRef.current === seq) {
        setError(t('error.action', { detail: `HTTP ${String(response.status)}` }))
      }
    } catch (cause) {
      if (seqRef.current === seq) {
        setError(t('error.action', { detail: cause instanceof Error ? cause.message : String(cause) }))
      }
    } finally {
      setToggling(false)
    }
  }, [t])

  const onOpenExtensionsPage = useCallback(async (browser: BrowserInstallView): Promise<void> => {
    setNotice(null)
    let outcome: { ok: boolean; error?: string }
    try {
      outcome = await postAction(BROWSER_OPEN_PAGE_PATH, { browser: browser.id })
    } catch (cause) {
      outcome = { ok: false, error: cause instanceof Error ? cause.message : String(cause) }
    }
    if (!outcome.ok) {
      setError(t('error.action', { detail: outcome.error ?? 'unknown' }))
      return
    }
    setError(null)
    const copied = await copyText(browser.extensionsUrl, 'page')
    if (copied) setNotice(t('install.openPage.copied'))
  }, [copyText, t])

  const onOpenFolder = useCallback(async (): Promise<void> => {
    setNotice(null)
    try {
      const outcome = await postAction(BROWSER_OPEN_FOLDER_PATH, {})
      if (!outcome.ok) {
        setError(t('error.action', { detail: outcome.error ?? 'unknown' }))
        return
      }
      setError(null)
    } catch (cause) {
      setError(t('error.action', { detail: cause instanceof Error ? cause.message : String(cause) }))
    }
  }, [t])

  const onRotate = useCallback(async (): Promise<void> => {
    const seq = ++seqRef.current
    setRotating(true)
    setNotice(null)
    try {
      const next = await fetchStatus(BROWSER_ROTATE_TOKEN_PATH, 'POST')
      if (seqRef.current === seq) {
        setStatus(next)
        setError(null)
        setNotice(t('pairing.rotated'))
      }
    } catch (cause) {
      if (seqRef.current === seq) {
        setError(t('error.rotate', { detail: cause instanceof Error ? cause.message : String(cause) }))
      }
    } finally {
      setRotating(false)
    }
  }, [t])

  const connected = status?.connected === true
  const browser = status?.browser ?? null
  const pairingUrl = status?.pairingUrl ?? null
  const installedBrowsers = (status?.browsers ?? []).filter(entry => entry.installed)

  const controlSubtitle = status === null
    ? t('status.loading')
    : !status.toolsEnabled
      ? t('control.subtitle.off')
      : connected && browser !== null
        ? t('status.browserMeta', { browser: browser.browserName, version: browser.extensionVersion })
        : t('control.subtitle.onDisconnected')

  return (
    <div className="pb-root">
      <header className="pb-header">
        <div className="pb-title-row">
          <h2>{t('title')}</h2>
          <span className="pb-beta">{t('beta')}</span>
        </div>
        <p className="pb-subtitle">{t('subtitle')}</p>
      </header>

      {error !== null && <p className="pb-error">{error}</p>}

      <section className="pb-card">
        <div className="pb-control-row">
          <div className="pb-control-copy">
            <span className="pb-control-title">{t('control.title')}</span>
            <span className="pb-control-sub">{controlSubtitle}</span>
          </div>
          <button
            type="button"
            role="switch"
            aria-checked={status?.toolsEnabled === true}
            className={`pb-switch${status?.toolsEnabled === true ? ' is-on' : ''}`}
            disabled={status === null || toggling}
            onClick={() => { void onToggle(status?.toolsEnabled !== true) }}
          >
            <span className="pb-visually-hidden">{t('control.title')}</span>
          </button>
        </div>
        {browser !== null && status?.toolsEnabled === true && (
          <div className="pb-meta">
            <div>{t('status.sessions', { count: browser.activeSessions })}</div>
            <div>{t('status.controlledTabs', { count: browser.controlledTabs })}</div>
          </div>
        )}
        {notice !== null && <p className="pb-notice">{notice}</p>}
      </section>

      <section className="pb-card">
        <div className="pb-card-head">
          <h3 className="pb-card-title">{t('install.assist.title')}</h3>
          <button type="button" className="pb-btn" onClick={() => { void refresh() }}>
            {t('status.refresh')}
          </button>
        </div>
        <div className="pb-browser-rows">
          {installedBrowsers.length === 0 && status !== null && (
            <div className="pb-browser-row">
              <div className="pb-browser-main">
                <span className="pb-browser-hint">{t('fallback.hint')}</span>
              </div>
            </div>
          )}
          {installedBrowsers.map((entry) => (
            <div key={entry.id} className="pb-browser-row">
              <span className="pb-brand-dot" style={{ background: entry.color }} aria-hidden="true">
                {entry.name.slice(0, 1)}
              </span>
              <div className="pb-browser-main">
                <span className="pb-browser-name">{entry.name}</span>
                <span className="pb-browser-hint">{t('install.row.hint')}</span>
              </div>
              <button
                type="button"
                className="pb-btn"
                onClick={() => { void onOpenExtensionsPage(entry) }}
              >
                {copiedKey === 'page' ? t('install.openPage.copied') : t('install.openPage')}
              </button>
            </div>
          ))}
        </div>
        <div className="pb-fallback">
          <div className="pb-fallback-copy">
            <span className="pb-fallback-title">{t('fallback.title')}</span>
            <span className="pb-browser-hint">{t('fallback.hint')}</span>
          </div>
          <button type="button" className="pb-btn" onClick={() => { void onOpenFolder() }}>
            {t('fallback.openFolder')}
          </button>
        </div>
      </section>

      <section className="pb-card">
        <h3 className="pb-card-title">{t('pairing.title')}</h3>
        <p className="pb-meta">{t('pairing.hint')}</p>
        {pairingUrl !== null ? (
          <div className="pb-code">{revealed ? pairingUrl : maskPairingUrl(pairingUrl)}</div>
        ) : (
          <p className="pb-meta">{t('pairing.unavailable')}</p>
        )}
        <div className="pb-actions">
          <button
            type="button"
            className="pb-btn pb-btn-primary"
            disabled={pairingUrl === null}
            onClick={() => { if (pairingUrl !== null) void copyText(pairingUrl, 'url') }}
          >
            {copiedKey === 'url' ? t('pairing.copied') : t('pairing.copy')}
          </button>
          <button
            type="button"
            className="pb-btn"
            disabled={pairingUrl === null}
            onClick={() => { setRevealed(prev => !prev) }}
          >
            {revealed ? t('pairing.hide') : t('pairing.show')}
          </button>
          <button
            type="button"
            className="pb-btn"
            disabled={rotating}
            onClick={() => { void onRotate() }}
          >
            {rotating ? t('pairing.rotating') : t('pairing.rotate')}
          </button>
        </div>
        {status !== null && (
          <div className="pb-meta">{t('pairing.fingerprint', { fingerprint: status.tokenFingerprint })}</div>
        )}
      </section>

      <section className="pb-card">
        <h3 className="pb-card-title">{t('install.title')}</h3>
        {status !== null && (
          <>
            <span className="pb-meta">{t('install.pathLabel')}</span>
            <div className="pb-code">{status.extensionPath}</div>
            <div className="pb-actions">
              <button
                type="button"
                className="pb-btn"
                onClick={() => { void copyText(status.extensionPath, 'path') }}
              >
                {copiedKey === 'path' ? t('pairing.copied') : t('install.copyPath')}
              </button>
            </div>
          </>
        )}
        <ol className="pb-steps">
          <li>{t('install.step1')}</li>
          <li>{t('install.step2')}</li>
          <li>{t('install.step3')}</li>
        </ol>
      </section>
    </div>
  )
}

export type { BrowserLocaleKey }
