/**
 * Prism Browser Settings section: shows live extension connection state,
 * one-click pairing URL copy & token rotation, and unpacked extension setup steps.
 * @module @prism/prism-browser/client/BrowserSection
 */

import { useCallback, useEffect, useRef, useState, type ReactElement } from 'react'
import type { PropsLocale, PropsRuntime } from '@deepseek-ai/dsh-client-ui-slots'
import {
  BROWSER_ROTATE_TOKEN_PATH,
  BROWSER_STATUS_PATH,
  type BrowserExtensionStatus,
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
}

async function fetchStatus(path: string, method: 'GET' | 'POST'): Promise<BrowserExtensionStatus> {
  const response = await fetch(path, { method })
  const body: unknown = await response.json().catch(() => undefined)
  if (!response.ok || !isStatusBody(body)) {
    throw new Error(`HTTP ${String(response.status)}`)
  }
  return body
}

function maskPairingUrl(url: string): string {
  try {
    const parsed = new URL(url)
    const token = parsed.searchParams.get('token')
    if (token && token.length > 8) {
      parsed.searchParams.set('token', `${token.slice(0, 6)}••••••••${token.slice(-4)}`)
    }
    return parsed.href
  } catch (error) {
    void error // Unparseable URL returns generic mask.
    return '••••••••'
  }
}

/** Render the Browser Extension settings page. */
export function BrowserSection({ t }: BrowserSectionProps): ReactElement {
  const [status, setStatus] = useState<BrowserExtensionStatus | null>(null)
  const [revealed, setRevealed] = useState(false)
  const [copiedKey, setCopiedKey] = useState<'url' | 'path' | null>(null)
  const [rotating, setRotating] = useState(false)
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

  const copyText = useCallback(async (text: string, which: 'url' | 'path'): Promise<void> => {
    let copied = false
    try {
      await navigator.clipboard.writeText(text)
      copied = true
    } catch (cause) {
      void cause // Clipboard API denied in insecure context; text remains selectable.
    }
    if (!copied) return
    setCopiedKey(which)
    window.setTimeout(() => {
      setCopiedKey(prev => prev === which ? null : prev)
    }, 2_000)
  }, [])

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

  return (
    <div className="pb-root">
      <header className="pb-header">
        <h2>{t('title')}</h2>
        <p className="pb-subtitle">{t('subtitle')}</p>
      </header>

      {error !== null && <p className="pb-error">{error}</p>}

      <section className="pb-card">
        <div className="pb-card-head">
          <div className="pb-status-row">
            <span className={`pb-dot${connected ? ' is-on' : ''}`} aria-hidden="true" />
            <strong>
              {status === null ? t('status.loading') : connected ? t('status.connected') : t('status.disconnected')}
            </strong>
          </div>
          <button type="button" className="pb-btn" onClick={() => { void refresh() }}>
            {t('status.refresh')}
          </button>
        </div>
        {browser !== null && (
          <div className="pb-meta">
            <div>{t('status.browserMeta', { browser: browser.browserName, version: browser.extensionVersion })}</div>
            <div>{t('status.sessions', { count: browser.activeSessions })}</div>
            <div>{t('status.controlledTabs', { count: browser.controlledTabs })}</div>
          </div>
        )}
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
        {notice !== null && <p className="pb-notice">{notice}</p>}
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
