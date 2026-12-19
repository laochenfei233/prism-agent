/**
 * The Pocket settings page: the phone verdict with its QR, the nine bot
 * channels, the push state, and the PWA install hint. It calls the host
 * routes directly over the authenticated channel.
 *
 * @module @prism/prism-pocket/client/PocketSection
 */

import { useCallback, useEffect, useRef, useState, type ReactElement } from 'react'
import type { PropsLocale, PropsRuntime } from '@deepseek-ai/dsh-client-ui-slots'
import { POCKET_BOTS_PATH, POCKET_LAN_BIND_PATH, POCKET_PAIRING_PATH, POCKET_PUSH_SUBSCRIBE_PATH, POCKET_PUSH_TEST_PATH, POCKET_QR_PATH, POCKET_REMOTE_PATH } from '../routes.ts'
import { lanCommands, remoteCommands, tunnelCommands } from '../commands.ts'
import { promptInstall, subscribeThisDevice } from './pwa.ts'
import { CHANNEL_META, type BotChannelMeta } from './channel-meta.ts'
import { phoneQrSvg } from './qr.ts'
import { qrTargetOf, readLoginTicket, ticketFor, type KeyedTicket, type LoginMode } from './login-mode.ts'
import { BindWizard } from './bind-wizard.tsx'
import type { SessionOption } from './bind-wizard.tsx'
import type { PocketLocaleKey } from './locales.ts'
import { numberOr, objectOf, readBots, readConnectorPhases, stringOf, type BotRoleView, type BotView } from './wire.ts'
import type { PocketProvider, PocketRemoteStatus } from '../types.ts'

/** Section props bound by the settings shell. */
export type PocketSectionProps = PropsRuntime<'settings.section'> & PropsLocale<'pocket.settings'> & {
  /** The client session snapshot the reverse-binding picker reads. */
  readonly listSessions: () => readonly SessionOption[]
}

/** One copyable deployment step: ordered, so the numbered marker carries information. */
interface Step {
  key: PocketLocaleKey
  code: string
}

/** Why the last QR-ticket request showed no code: a malformed body, or the route's error text. */
type TicketNote = { readonly invalid: true } | { readonly message: string }

/** Read one JSON route; failures surface as text. */
async function requestJson(url: string, init?: RequestInit): Promise<unknown> {
  const response = await fetch(url, init)
  const body: unknown = await response.json().catch(() => undefined)
  if (!response.ok) {
    const detail = typeof body === 'object' && body !== null && 'error' in body
      ? String((body as { error: unknown }).error)
      : String(response.status)
    throw new Error(detail)
  }
  return body
}

/** Render the Pocket page. */
export function PocketSection({ t, listSessions }: PocketSectionProps): ReactElement {
  const [status, setStatus] = useState<PocketRemoteStatus | null>(null)
  const [bots, setBots] = useState<readonly BotView[]>([])
  const [connectorPhases, setConnectorPhases] = useState<Readonly<Record<string, string>>>({})
  const [wizardOpen, setWizardOpen] = useState(false)
  const [error, setError] = useState<string | null>(null)
  const [pushNote, setPushNote] = useState<string | null>(null)
  const [copied, setCopied] = useState<string | null>(null)
  const [installEvent, setInstallEvent] = useState<Event | null>(null)
  const [tunnelDraft, setTunnelDraft] = useState('')
  const [tunnelNote, setTunnelNote] = useState<string | null>(null)
  const [accessNote, setAccessNote] = useState<string | null>(null)
  const [bindNote, setBindNote] = useState<string | null>(null)
  const [binding, setBinding] = useState(false)
  const [loginMode, setLoginMode] = useState<LoginMode>('qr')
  const [ticket, setTicket] = useState<KeyedTicket | null>(null)
  const [minting, setMinting] = useState(true)
  const [ticketNote, setTicketNote] = useState<TicketNote | null>(null)
  const requestSeq = useRef(0)
  const ticketSeq = useRef(0)

  /** Ask the host for one single-use QR-login ticket; a later request supersedes one still in flight. */
  const mintTicket = useCallback((key: string): void => {
    const seq = ++ticketSeq.current
    setTicket(null)
    setTicketNote(null)
    setMinting(true)
    void requestJson(POCKET_QR_PATH, { method: 'POST' })
      .then((value) => {
        if (ticketSeq.current !== seq) return
        const next = readLoginTicket(value)
        if (next === undefined) setTicketNote({ invalid: true })
        else setTicket({ key, ticket: next })
      })
      .catch((cause: unknown) => {
        if (ticketSeq.current === seq) setTicketNote({ message: cause instanceof Error ? cause.message : String(cause) })
      })
      .finally(() => {
        if (ticketSeq.current === seq) setMinting(false)
      })
  }, [])

  /** Apply a bots-list response body to the channel list. */
  const applyList = useCallback((body: unknown): void => {
    setBots(readBots(body))
    setConnectorPhases(readConnectorPhases(body))
  }, [])

  const refresh = useCallback(async (seq: number): Promise<void> => {
    const [remote, botsBody] = await Promise.all([
      requestJson(POCKET_REMOTE_PATH),
      requestJson(POCKET_BOTS_PATH).catch(() => undefined),
    ])
    if (requestSeq.current !== seq) return
    setStatus(readStatus(remote))
    if (botsBody !== undefined) applyList(botsBody)
  }, [applyList])

  useEffect(() => {
    const seq = ++requestSeq.current
    void refresh(seq).catch((cause: unknown) => {
      if (requestSeq.current === seq) setError(cause instanceof Error ? cause.message : String(cause))
    })
    const onInstallPrompt = (event: Event): void => {
      event.preventDefault()
      setInstallEvent(event)
    }
    window.addEventListener('beforeinstallprompt', onInstallPrompt)
    const poll = setInterval(() => {
      const current = requestSeq.current
      void refresh(current).catch(() => undefined)
    }, 8000)
    return () => {
      window.removeEventListener('beforeinstallprompt', onInstallPrompt)
      clearInterval(poll)
    }
  }, [refresh])

  // A ticket belongs to one address, so QR login mints again for each address or mode it enters.
  const provider = status?.remote.provider
  const tunnelUrl = status?.remote.tunnelUrl
  const reachable = status !== null && status.phone.blocker === undefined
  const ticketKey = `${loginMode}|${provider ?? ''}|${tunnelUrl ?? ''}`
  useEffect(() => {
    if (loginMode !== 'qr' || !reachable) return
    mintTicket(ticketKey)
    return () => {
      ticketSeq.current += 1
      setMinting(false)
    }
  }, [loginMode, ticketKey, reachable, mintTicket])

  const copy = (label: string, text: string): void => {
    void navigator.clipboard.writeText(text).then(() => {
      setCopied(label)
      window.setTimeout(() => { setCopied(null) }, 1600)
    }).catch(() => {})
  }

  const act = (channel: string, action: string, body?: Record<string, unknown>): Promise<void> =>
    requestJson(POCKET_BOTS_PATH, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ channel, action, ...body }),
    }).then((value) => { applyList(value) })

  const subscribe = (): void => {
    if (status === null) return
    void (async () => {
      const publicKey = status.pocket.vapidPublicKey
      if (publicKey === '') {
        setPushNote(t('push.unsupported'))
        return
      }
      const outcome = await subscribeThisDevice(publicKey, async (subscription) => {
        await requestJson(POCKET_PUSH_SUBSCRIBE_PATH, {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify(subscription),
        })
      })
      setPushNote(outcome === 'subscribed' ? t('push.subscribed') : outcome === 'denied' ? t('push.denied') : t('push.unsupported'))
      const refreshed = await requestJson(POCKET_REMOTE_PATH)
      setStatus(readStatus(refreshed))
    })().catch((cause: unknown) => { setPushNote(cause instanceof Error ? cause.message : String(cause)) })
  }

  const test = (): void => {
    void requestJson(POCKET_PUSH_TEST_PATH, { method: 'POST' })
      .then((value) => {
        const delivered = typeof value === 'object' && value !== null && typeof (value as { delivered?: unknown }).delivered === 'number'
          ? (value as { delivered: number }).delivered
          : 0
        setPushNote(delivered > 0 ? t('push.test.ok').replace('{n}', String(delivered)) : t('push.test.none'))
      })
      .catch((cause: unknown) => { setPushNote(cause instanceof Error ? cause.message : String(cause)) })
  }

  /** Persist the chosen transport and adopt the status the host answers with. */
  const choose = (next: PocketProvider): void => {
    const tunnelUrl = status?.remote.tunnelUrl
    void requestJson(POCKET_REMOTE_PATH, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ provider: next, ...(tunnelUrl !== undefined ? { tunnelUrl } : {}) }),
    })
      .then((value) => { setStatus(readStatus(value)) })
      .catch((cause: unknown) => { setTunnelNote(cause instanceof Error ? cause.message : String(cause)) })
  }

  /** Persist the tunnel hostname; the host re-probes it before answering. */
  const saveTunnel = (): void => {
    void requestJson(POCKET_REMOTE_PATH, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ provider: 'tunnel', tunnelUrl: tunnelDraft.trim() }),
    })
      .then((value) => {
        setStatus(readStatus(value))
        setTunnelDraft('')
        setTunnelNote(t('tunnel.saved'))
      })
      .catch((cause: unknown) => { setTunnelNote(cause instanceof Error ? cause.message : String(cause)) })
  }

  /** Bind the LAN address on the running listener; the refreshed status clears the blocker. */
  const bindLan = (): void => {
    setBindNote(null)
    setBinding(true)
    void requestJson(POCKET_LAN_BIND_PATH, { method: 'POST' })
      .then((value) => {
        setStatus(readStatus(value))
        setBindNote(t('phone.bind.done'))
      })
      .catch((cause: unknown) => { setBindNote(cause instanceof Error ? cause.message : String(cause)) })
      .finally(() => { setBinding(false) })
  }

  /** Approve or deny one pending access request, then re-read the host's list. */
  const decideAccess = (id: string, decision: 'allow' | 'deny'): void => {
    setAccessNote(null)
    void requestJson(POCKET_PAIRING_PATH, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ id, decision }),
    })
      .then(async () => { setStatus(readStatus(await requestJson(POCKET_REMOTE_PATH))) })
      .catch((cause: unknown) => { setAccessNote(cause instanceof Error ? cause.message : String(cause)) })
  }

  if (error !== null) return <p className='prism-page-message' data-tone='error'>{error}</p>
  // A Host half that predates the phone block answers without one; claim nothing.
  if (status === null || (status.phone.url === undefined && status.phone.accessUrl === undefined && status.phone.blocker === undefined)) {
    return <p className='prism-page-message'>{t('phone.title')}</p>
  }

  const chosen = status.remote.provider
  const commands = chosen === 'lan'
    ? lanCommands(status.server, status.lan.ipv4)
    : chosen === 'tunnel'
      ? tunnelCommands(status.server, status.remote.tunnelUrl)
      : remoteCommands(status.server, status.tailscale)
  const { phone } = status
  const verdict = verdictOf(phone)
  const accessRequests = status.pairing.requests
  // A blocker withholds every code, including a ticket minted for the address that was live.
  const activeTicket = ticketFor(ticket, ticketKey)
  const qrTarget = reachable ? qrTargetOf(loginMode, activeTicket, phone, Date.now()) : undefined
  const qrCaption = t(loginMode === 'qr' ? 'login.mode.qr' : 'login.mode.pairing')
  const ticketMinutes = loginMode === 'qr' && qrTarget !== undefined && activeTicket !== null
    ? Math.max(1, Math.ceil((activeTicket.expiresAt - Date.now()) / 60_000))
    : undefined
  const ticketText = ticketNote === null ? null : 'invalid' in ticketNote ? t('login.qr.invalid') : ticketNote.message
  const qrEmpty = !reachable || loginMode === 'pairing'
    ? t('phone.qr.unavailable')
    : minting ? t('login.qr.loading') : ticketNote !== null ? t('login.qr.empty') : t('login.qr.expired')

  const steps: Step[] = []
  if (chosen === 'lan') {
    if (commands.bind !== undefined && phone.blocker !== undefined) {
      steps.push({ key: 'step.bind', code: commands.bind })
    }
  } else if (chosen === 'tunnel') {
    // The run steps are how the transport comes up, so they matter most in
    // the states that are still blocked (including "no hostname stored yet").
    if (phone.blocker !== undefined) {
      if (commands.run !== undefined) steps.push({ key: 'step.run', code: commands.run })
      if (commands.quick !== undefined) steps.push({ key: 'step.quick', code: commands.quick })
    }
  } else if (commands.serve !== undefined && phone.blocker === 'not-serving') {
    steps.push({ key: 'step.serve', code: commands.serve })
  }
  if (commands.trust !== undefined && phone.blocker === 'untrusted') {
    steps.push({ key: 'step.trust', code: commands.trust })
  }

  const publicOrigin = phone.url !== undefined ? new URL(phone.url).origin : undefined

  return (
    <div className='prism-page'>
      <section className='prism-panel'>
        <h3 className='prism-panel-title'>{t('phone.title')}</h3>
        <div className='prism-actions' role='group' aria-label={t('remote.provider')}>
          {(['lan', 'tailscale', 'tunnel'] as const).map(option => (
            <button
              key={option}
              type='button'
              className={chosen === option ? 'prism-button prism-button-primary' : 'prism-button prism-button-quiet'}
              aria-pressed={chosen === option}
              onClick={() => { choose(option) }}
            >
              {t(option === 'lan' ? 'remote.provider.lan' : option === 'tailscale' ? 'remote.provider.tailscale' : 'remote.provider.tunnel')}
            </button>
          ))}
        </div>
        {chosen === 'tunnel' && (
          <>
            <label className='prism-field'>
              <span className='prism-field-label'>{t('tunnel.label')}</span>
              <input
                className='prism-input'
                type='text'
                autoComplete='off'
                value={tunnelDraft !== '' ? tunnelDraft : (status.remote.tunnelUrl ?? '')}
                onChange={(event) => { setTunnelDraft(event.target.value) }}
                placeholder={t('tunnel.placeholder')}
              />
            </label>
            <p className='prism-channel-hint'>
              {status.cloudflared.available ? t('tunnel.installed') : t('tunnel.missing')}
              {status.cloudflared.version !== undefined ? ` ${status.cloudflared.version}` : ''}
              {!status.cloudflared.available && status.cloudflared.detail !== undefined ? ` · ${status.cloudflared.detail}` : ''}
            </p>
            <p className='prism-channel-hint'>{t('tunnel.hint')}</p>
            <div className='prism-actions'>
              <button
                type='button'
                className='prism-button prism-button-primary'
                disabled={tunnelDraft.trim() === ''}
                onClick={saveTunnel}
              >
                {t('tunnel.save')}
              </button>
            </div>
          </>
        )}
        {tunnelNote !== null && <p className='prism-note'>{tunnelNote}</p>}
        <div className='prism-phone'>
          <div className='prism-phone-qr'>
            <div className='prism-actions' role='group' aria-label={t('login.mode')}>
              {(['qr', 'pairing'] as const).map(option => (
                <button
                  key={option}
                  type='button'
                  className={loginMode === option ? 'prism-button prism-button-primary' : 'prism-button prism-button-quiet'}
                  aria-pressed={loginMode === option}
                  onClick={() => { setLoginMode(option) }}
                >
                  {t(option === 'qr' ? 'login.mode.qr' : 'login.mode.pairing')}
                </button>
              ))}
            </div>
            {qrTarget !== undefined
              ? <div className='prism-qr' aria-label={qrCaption} dangerouslySetInnerHTML={{ __html: phoneQrSvg(qrTarget) }} />
              : <p className='prism-qr-empty'>{qrEmpty}</p>}
            <span className='prism-qr-caption'>{qrCaption}</span>
            {loginMode === 'qr' && ticketMinutes !== undefined && (
              <span className='prism-step-hint'>{t('login.qr.hint').replace('{n}', String(ticketMinutes))}</span>
            )}
            {loginMode === 'pairing' && <span className='prism-step-hint'>{t('phone.qr.credential')}</span>}
            {loginMode === 'qr' && reachable && (
              <div className='prism-actions'>
                <button type='button' className='prism-button prism-button-quiet' disabled={minting} onClick={() => { mintTicket(ticketKey) }}>
                  {t('login.qr.refresh')}
                </button>
              </div>
            )}
            {loginMode === 'qr' && ticketText !== null && <p className='prism-note'>{ticketText}</p>}
          </div>
          <div className='prism-phone-side'>
            <div className='prism-verdict' data-tone={verdict}>
              <p className='prism-verdict-text'>{t(verdict === 'ok' ? 'phone.ready' : blameKey(phone.blocker))}</p>
              {phone.display !== undefined && <code className='prism-address'>{phone.display}</code>}
            </div>
            {accessRequests.length > 0 && (
              <div className='prism-verdict' data-tone='wait'>
                <p className='prism-verdict-text'>{t('access.pending')}</p>
                {accessRequests.map(request => (
                  <div key={request.id} className='prism-pairing'>
                    <code className='prism-code'>{request.code}</code>
                    <span className='prism-qr-caption'>
                      {t('access.from').replace('{ip}', request.sourceIp ?? t('access.unknown'))}
                      {' · '}
                      {t('access.minutes').replace('{n}', String(Math.max(1, Math.ceil(request.expiresInMs / 60_000))))}
                    </span>
                    <div className='prism-actions'>
                      <button
                        type='button'
                        className='prism-button prism-button-primary'
                        onClick={() => { decideAccess(request.id, 'allow') }}
                      >
                        {t('access.allow')}
                      </button>
                      <button
                        type='button'
                        className='prism-button prism-button-quiet'
                        onClick={() => { decideAccess(request.id, 'deny') }}
                      >
                        {t('access.deny')}
                      </button>
                    </div>
                  </div>
                ))}
                {accessNote !== null && <p className='prism-note'>{accessNote}</p>}
              </div>
            )}
            {phone.url !== undefined && (
              <div className='prism-actions'>
                <button
                  type='button'
                  className='prism-button prism-button-primary'
                  onClick={() => copy('phone', phone.url ?? '')}
                >
                  {copied === 'phone' ? t('phone.copied') : t('phone.copy')}
                </button>
              </div>
            )}
            {chosen === 'lan' && phone.blocker === 'not-bound' && (
              <div className='prism-actions'>
                <button
                  type='button'
                  className='prism-button prism-button-primary'
                  disabled={binding}
                  onClick={bindLan}
                >
                  {binding ? t('phone.bind.working') : t('phone.bind.action')}
                </button>
              </div>
            )}
            {bindNote !== null && <p className='prism-note'>{bindNote}</p>}
            {steps.length > 0 && (
              <div className='prism-steps'>
                <h4 className='prism-steps-title'>{t('phone.steps')}</h4>
                {steps.map((step, index) => (
                  <div key={step.key} className='prism-step'>
                    <span className='prism-step-number'>{index + 1}</span>
                    <div className='prism-step-body'>
                      <span className='prism-step-label'>{t(step.key)}</span>
                      <code className='prism-code'>{step.code}</code>
                      {step.key === 'step.trust' && <span className='prism-step-hint'>{t('step.trust.hint')}</span>}
                      {step.key === 'step.bind' && <span className='prism-step-hint'>{t('step.bind.hint')}</span>}
                      {step.key === 'step.trust' && commands.trustedHost !== undefined && (
                        <>
                          <span className='prism-step-hint'>{t('step.trust.cli')}</span>
                          <code className='prism-code'>{commands.trustedHost}</code>
                          <button
                            type='button'
                            className='prism-button prism-button-quiet'
                            onClick={() => copy('step.trust.cli', commands.trustedHost ?? '')}
                          >
                            {copied === 'step.trust.cli' ? t('phone.copied') : t('phone.copy')}
                          </button>
                        </>
                      )}
                      <button
                        type='button'
                        className='prism-button prism-button-quiet'
                        onClick={() => copy(step.key, step.code)}
                      >
                        {copied === step.key ? t('phone.copied') : t('phone.copy')}
                      </button>
                    </div>
                  </div>
                ))}
              </div>
            )}
          </div>
        </div>
      </section>

      <section className='prism-panel'>
        <h3 className='prism-panel-title'>{t('bots.title')}</h3>
        <p className='prism-note'>{t('bots.intro')}</p>
        <div className='prism-actions'>
          <button type='button' className='prism-button prism-button-primary' onClick={() => { setWizardOpen(true) }}>
            {t('wizard.open')}
          </button>
        </div>
        {wizardOpen && (
          <BindWizard sessionId={undefined} displayTitle='' listSessions={listSessions} t={t} onClose={() => { setWizardOpen(false) }} />
        )}
        <div className='prism-channels'>
          {CHANNEL_META.map(meta => {
            if (meta.connector === true) return <ConnectorCard key={meta.id} meta={meta} t={t} phase={connectorPhases[meta.id] ?? 'unknown'} />
            const view = bots.find(bot => bot.channel === meta.id)
            return view === undefined ? null : (
              <ChannelCard
                key={meta.id}
                meta={meta}
                view={view}
                t={t}
                copied={copied}
                onCopy={copy}
                act={act}
                publicOrigin={publicOrigin}
              />
            )
          })}
        </div>
      </section>

      <section className='prism-panel'>
        <h3 className='prism-panel-title'>{t('push.title')}</h3>
        <p className='prism-facts'>
          <span>{status.pocket.pushEnabled ? t('push.state.on') : t('push.state.off')}</span>
          <span aria-hidden='true'>·</span>
          <span>{status.pocket.barkConfigured ? t('push.bark.on') : t('push.bark.off')}</span>
          <span aria-hidden='true'>·</span>
          <span>{t('push.subscriptions').replace('{n}', String(status.pocket.subscriptions))}</span>
        </p>
        <div className='prism-actions'>
          <button type='button' className='prism-button prism-button-primary' onClick={subscribe}>{t('push.subscribe')}</button>
          <button type='button' className='prism-button prism-button-quiet' onClick={test}>{t('push.test')}</button>
        </div>
        {pushNote !== null && <p className='prism-note'>{pushNote}</p>}
      </section>

      <section className='prism-panel'>
        <h3 className='prism-panel-title'>{t('pwa.title')}</h3>
        <p className='prism-note'>{t('pwa.hint')}</p>
        {installEvent !== null && (
          <div className='prism-actions'>
            <button
              type='button'
              className='prism-button prism-button-quiet'
              onClick={() => { void promptInstall(installEvent) }}
            >
              {t('pwa.title')}
            </button>
          </div>
        )}
      </section>
    </div>
  )
}

/** One bot channel card: chip, status, and the expandable credential form. */
function ChannelCard(props: {
  readonly meta: BotChannelMeta
  readonly view: BotView
  readonly t: (key: PocketLocaleKey) => string
  readonly copied: string | null
  readonly onCopy: (label: string, text: string) => void
  readonly act: (channel: string, action: string, body?: Record<string, unknown>) => Promise<void>
  readonly publicOrigin: string | undefined
}): ReactElement {
  const { meta, view, t, copied, onCopy, act, publicOrigin } = props
  const [expanded, setExpanded] = useState(false)
  const [values, setValues] = useState<Record<string, string>>({})
  const [personas, setPersonas] = useState<Record<string, string>>({})
  const [busy, setBusy] = useState(false)
  const [note, setNote] = useState<string | null>(null)

  const run = (action: string, body?: Record<string, unknown>): void => {
    if (busy) return
    setBusy(true)
    setNote(null)
    void act(meta.id, action, body)
      .then(() => {
        if (action === 'start') setNote(t('bots.started'))
        if (action === 'stop') setNote(t('bots.stopped'))
        if (action === 'test') setNote(t('bots.tested'))
      })
      .catch((cause: unknown) => { setNote(cause instanceof Error ? cause.message : String(cause)) })
      .finally(() => { setBusy(false) })
  }

  const save = (): void => {
    if (busy) return
    setNote(null)
    const config: Record<string, unknown> = {}
    const complete = meta.fields.every(field => {
      const value = values[field.name]
      if (typeof value === 'string' && value.trim().length > 0) {
        config[field.name] = value.trim()
        return true
      }
      // A secret already stored can stay stored: only set fields travel.
      return view.setFields.has(field.name)
    })
    if (!complete) {
      setNote(t('bots.missing'))
      return
    }
    setBusy(true)
    void act(meta.id, 'config', { config, enabled: true })
      .then(() => {
        setValues({})
        setNote(t('bots.saved'))
      })
      .catch((cause: unknown) => { setNote(cause instanceof Error ? cause.message : String(cause)) })
      .finally(() => { setBusy(false) })
  }

  /** Save one role's persona draft; an unchanged draft is a no-op, empty clears. */
  const savePersona = (role: BotRoleView): void => {
    if (busy) return
    const draft = (personas[role.id] ?? role.persona ?? '').trim()
    if (draft === (role.persona ?? '').trim()) {
      setNote(null)
      return
    }
    setBusy(true)
    setNote(null)
    void act(meta.id, 'roleUpdate', { roleId: role.id, persona: draft })
      .then(() => { setNote(t('bots.saved')) })
      .catch((cause: unknown) => { setNote(cause instanceof Error ? cause.message : String(cause)) })
      .finally(() => { setBusy(false) })
  }

  const callbackUrl = meta.callback === true && publicOrigin !== undefined
    ? `${publicOrigin}/pocket/bots/${meta.id}/callback`
    : undefined
  const statusKey = STATUS_KEYS[view.status]
  const running = view.enabled && view.status !== 'off'

  return (
    <article className='prism-channel'>
      <header className='prism-channel-head'>
        <span className='prism-channel-chip' style={{ background: meta.color }} aria-hidden='true'>{meta.chip}</span>
        <div className='prism-channel-name'>
          <span className='prism-channel-title'>{t(meta.label)}</span>
          {meta.callback === true && <span className='prism-channel-tag'>{t('bots.tag.callback')}</span>}
        </div>
        <span className='prism-channel-status' data-tone={view.status}>
          {t(statusKey)}{view.detail !== undefined && view.status === 'error' ? ` · ${view.detail}` : ''}
        </span>
        <div className='prism-channel-actions'>
          {running
            ? <button type='button' className='prism-button prism-button-quiet' disabled={busy} onClick={() => { run('stop') }}>{t('bots.stop')}</button>
            : <button type='button' className='prism-button prism-button-quiet' disabled={busy} onClick={() => { run('start') }}>{t('bots.start')}</button>}
          <button type='button' className='prism-button prism-button-quiet' disabled={busy} onClick={() => { run('test') }}>{t('bots.test')}</button>
          <button
            type='button'
            className='prism-button prism-button-quiet'
            aria-expanded={expanded}
            onClick={() => { setExpanded(value => !value) }}
          >
            {expanded ? t('bots.fold') : t('bots.configure')}
          </button>
        </div>
      </header>
      {view.roles.length > 0 && (
        <div className='prism-channel-form'>
          {view.roles.map((role, index) => (
            <div key={role.id} className='prism-pairing'>
              <span className='prism-qr-caption'>
                {role.name !== undefined && role.name.length > 0 ? role.name : index === 0 ? t('bots.role.default') : role.id}
              </span>
              <code className='prism-code'>{role.pairingCode}</code>
              <div className='prism-actions'>
                <button type='button' className='prism-button prism-button-quiet' onClick={() => { onCopy(role.id, role.pairingCode) }}>
                  {copied === role.id ? t('phone.copied') : t('phone.copy')}
                </button>
                <button type='button' className='prism-button prism-button-quiet' disabled={busy} onClick={() => { run('rotatePairing', { roleId: role.id }) }}>
                  {t('phone.pairing.rotate')}
                </button>
                <button
                  type='button'
                  className='prism-button prism-button-quiet'
                  disabled={busy || view.roles.length <= 1}
                  onClick={() => { run('roleRemove', { roleId: role.id }) }}
                >
                  {t('bots.role.remove')}
                </button>
              </div>
              {role.sessionId !== undefined
                ? <span className='prism-step-hint'>{t('bots.role.bound').replace('{id}', role.sessionId)}</span>
                : <span className='prism-step-hint'>{t('bots.role.unbound')}</span>}
              <span className='prism-step-hint'>{t('phone.pairing.hint')}</span>
              <label className='prism-field'>
                <span className='prism-field-label'>{t('bots.role.persona')}</span>
                <textarea
                  className='prism-input'
                  rows={3}
                  value={personas[role.id] ?? role.persona ?? ''}
                  onChange={(event) => { setPersonas(previous => ({ ...previous, [role.id]: event.target.value })) }}
                />
              </label>
              <div className='prism-actions'>
                <button type='button' className='prism-button prism-button-primary' disabled={busy} onClick={() => { savePersona(role) }}>
                  {t('bots.save')}
                </button>
              </div>
            </div>
          ))}
          <div className='prism-actions'>
            <button type='button' className='prism-button prism-button-quiet' disabled={busy} onClick={() => { run('roleAdd') }}>
              {t('bots.role.add')}
            </button>
          </div>
        </div>
      )}
      {expanded && (
        <div className='prism-channel-form'>
          <p className='prism-channel-hint'>{t(meta.hint)}</p>
          {meta.consoleUrl !== undefined && (
            <p className='prism-channel-hint'>
              <a className='prism-channel-link' href={meta.consoleUrl} target='_blank' rel='noreferrer'>{t('bots.console')}</a>
            </p>
          )}
          {meta.fields.map(field => (
            <label key={field.name} className='prism-field'>
              <span className='prism-field-label'>
                {t(`field.${field.name}` as PocketLocaleKey)}
                {view.setFields.has(field.name) && <span className='prism-field-set'> · {t('bots.field.stored')}</span>}
              </span>
              <input
                className='prism-input'
                type={field.secret === true ? 'password' : 'text'}
                autoComplete='off'
                value={values[field.name] ?? ''}
                onChange={(event) => { setValues(previous => ({ ...previous, [field.name]: event.target.value })) }}
                placeholder={view.setFields.has(field.name) ? t('bots.field.placeholder') : ''}
              />
            </label>
          ))}
          {callbackUrl !== undefined && (
            <div className='prism-field'>
              <span className='prism-field-label'>{t('bots.callback')}</span>
              <code className='prism-code'>{callbackUrl}</code>
              <div className='prism-actions'>
                <button type='button' className='prism-button prism-button-quiet' onClick={() => { onCopy(meta.id, callbackUrl) }}>
                  {copied === meta.id ? t('phone.copied') : t('phone.copy')}
                </button>
              </div>
              <span className='prism-step-hint'>{t('bots.callback.hint')}</span>
            </div>
          )}
          <div className='prism-actions'>
            <button type='button' className='prism-button prism-button-primary' disabled={busy} onClick={save}>{t('bots.save')}</button>
          </div>
          {note !== null && <p className='prism-note'>{note}</p>}
        </div>
      )}
    </article>
  )
}

/** One connector channel card: the implementation note and the account status, with no credentials to store. */
function ConnectorCard(props: {
  readonly meta: BotChannelMeta
  readonly t: (key: PocketLocaleKey) => string
  readonly phase: string
}): ReactElement {
  const { meta, t, phase } = props
  const statusKey = CONNECTOR_PHASE_KEYS[phase] ?? 'bots.connector.unknown'
  return (
    <article className='prism-channel'>
      <header className='prism-channel-head'>
        <span className='prism-channel-chip' style={{ background: meta.color }} aria-hidden='true'>{meta.chip}</span>
        <div className='prism-channel-name'>
          <span className='prism-channel-title'>{t(meta.label)}</span>
          <span className='prism-channel-tag'>{t('bots.connector.tag')}</span>
        </div>
        <span className='prism-channel-status' data-tone={CONNECTOR_PHASE_TONES[phase] ?? 'off'}>{t(statusKey)}</span>
      </header>
      <div className='prism-channel-form'>
        <p className='prism-channel-hint'>{t(meta.hint)}</p>
      </div>
    </article>
  )
}

/** The status label key per connector account phase. */
const CONNECTOR_PHASE_KEYS: Record<string, PocketLocaleKey> = {
  connected: 'bots.connector.connected',
  disconnected: 'bots.connector.disconnected',
  checking: 'bots.connector.checking',
  connecting: 'bots.connector.connecting',
  unavailable: 'bots.connector.unavailable',
}

/** The status tone per connector account phase. */
const CONNECTOR_PHASE_TONES: Record<string, 'off' | 'starting' | 'online' | 'error'> = {
  connected: 'online',
  disconnected: 'off',
  checking: 'starting',
  connecting: 'starting',
  unavailable: 'error',
}

/** The status label key per wire status. */
const STATUS_KEYS: Record<BotView['status'], PocketLocaleKey> = {
  off: 'status.off',
  starting: 'status.starting',
  online: 'status.online',
  error: 'status.error',
}

/** The verdict tone the stylesheet colors the strip with. */
type Verdict = 'ok' | 'wait' | 'blocked'

/** Map the host's blocker to one tone: fixed, one step left, or no route at all. */
function verdictOf(phone: PocketRemoteStatus['phone']): Verdict {
  if (phone.blocker === undefined) return 'ok'
  if (phone.blocker === 'not-serving' || phone.blocker === 'untrusted') return 'wait'
  return 'blocked'
}

/** The sentence explaining the current blocker. */
function blameKey(blocker: PocketRemoteStatus['phone']['blocker']): PocketLocaleKey {
  switch (blocker) {
    case 'loopback': return 'phone.blocked.loopback'
    case 'no-tailscale': return 'phone.blocked.noTailscale'
    case 'no-lan': return 'phone.blocked.noLan'
    case 'not-bound': return 'phone.blocked.notBound'
    case 'no-tunnel-url': return 'phone.blocked.noTunnelUrl'
    case 'not-serving': return 'phone.blocked.notServing'
    case 'untrusted': return 'phone.blocked.untrusted'
    default: return 'phone.ready'
  }
}

const BLOCKERS: ReadonlySet<string> = new Set(['loopback', 'no-tailscale', 'no-lan', 'not-bound', 'no-tunnel-url', 'not-serving', 'untrusted'])

/**
 * Narrow the status body field by field without trusting the wire; a
 * malformed body reads as the empty status rather than crashing the page.
 */
function readStatus(value: unknown): PocketRemoteStatus {
  const root = objectOf(value)
  const server = objectOf(root?.server)
  const lan = objectOf(root?.lan)
  const tailscale = objectOf(root?.tailscale)
  const cloudflared = objectOf(root?.cloudflared)
  const remote = objectOf(root?.remote)
  const pocket = objectOf(root?.pocket)
  const pairing = objectOf(root?.pairing)
  const phone = objectOf(root?.phone)
  const publicUrl = stringOf(server?.publicUrl)
  const lanIpv4 = stringOf(lan?.ipv4)
  const lanDetail = stringOf(lan?.detail)
  const dnsName = stringOf(tailscale?.dnsName)
  const ipv4 = stringOf(tailscale?.ipv4)
  const detail = stringOf(tailscale?.detail)
  const cloudflaredVersion = stringOf(cloudflared?.version)
  const cloudflaredDetail = stringOf(cloudflared?.detail)
  const tunnelUrl = stringOf(remote?.tunnelUrl)
  const blocker = typeof phone?.blocker === 'string' && BLOCKERS.has(phone.blocker)
    ? phone.blocker as NonNullable<PocketRemoteStatus['phone']['blocker']>
    : undefined
  const phoneUrl = stringOf(phone?.url)
  const phoneAccessUrl = stringOf(phone?.accessUrl)
  const phoneDisplay = stringOf(phone?.display)
  const vapidPublicKey = stringOf(pocket?.vapidPublicKey)
  return {
    server: {
      host: stringOf(server?.host) ?? '',
      port: numberOr(server?.port, 0),
      ...(publicUrl !== undefined ? { publicUrl } : {}),
      trustedHosts: Array.isArray(server?.trustedHosts) ? server.trustedHosts.filter(entry => typeof entry === 'string') : [],
    },
    lan: {
      available: lan?.available === true,
      ...(lanIpv4 !== undefined ? { ipv4: lanIpv4 } : {}),
      ...(lanDetail !== undefined ? { detail: lanDetail } : {}),
    },
    tailscale: {
      available: tailscale?.available === true,
      ...(dnsName !== undefined ? { dnsName } : {}),
      ...(ipv4 !== undefined ? { ipv4 } : {}),
      ...(detail !== undefined ? { detail } : {}),
    },
    cloudflared: {
      available: cloudflared?.available === true,
      ...(cloudflaredVersion !== undefined ? { version: cloudflaredVersion } : {}),
      ...(cloudflaredDetail !== undefined ? { detail: cloudflaredDetail } : {}),
    },
    remote: {
      provider: remote?.provider === 'tunnel' ? 'tunnel' : remote?.provider === 'tailscale' ? 'tailscale' : 'lan',
      ...(tunnelUrl !== undefined ? { tunnelUrl } : {}),
    },
    phone: {
      trusted: phone?.trusted === true,
      ...(blocker !== undefined ? { blocker } : {}),
      ...(phoneAccessUrl !== undefined ? { accessUrl: phoneAccessUrl } : {}),
      ...(phoneUrl !== undefined ? { url: phoneUrl } : {}),
      ...(phoneDisplay !== undefined ? { display: phoneDisplay } : {}),
    },
    pairing: {
      requests: (Array.isArray(pairing?.requests) ? pairing.requests : []).flatMap(entry => {
        const row = objectOf(entry)
        if (row === undefined) return []
        const id = stringOf(row.id)
        const code = stringOf(row.code)
        if (id === undefined || code === undefined) return []
        const sourceIp = stringOf(row.sourceIp)
        return [{
          id,
          code,
          ...(sourceIp !== undefined ? { sourceIp } : { sourceIp: null }),
          expiresInMs: numberOr(row.expiresInMs, 0),
        }]
      }),
    },
    pocket: {
      pushEnabled: pocket?.pushEnabled === true,
      notifyTurnComplete: pocket?.notifyTurnComplete === true,
      barkConfigured: pocket?.barkConfigured === true,
      ...(vapidPublicKey !== undefined ? { vapidPublicKey } : { vapidPublicKey: '' }),
      subscriptions: numberOr(pocket?.subscriptions, 0),
    },
  }
}
