/** Browser half of Prism Peer: a sidebar device switcher and remote viewer overlay. */
import { useEffect, useRef, useState } from 'react'

interface SlotsLike {
  inject(name: string, fn: () => unknown): void
  register(options: { name: string; id: string; order?: number }, component: (props: { wide: boolean }) => JSX.Element): unknown
}

interface LocaleLike {
  register(ns: string, dictionaries: { en: Record<string, string>; zh: Record<string, string> }): unknown
  bind(ns: string): (key: string) => string
}

interface ClientCtx {
  effect(fn: () => (() => void) | void, label?: string): unknown
  get(name: string): unknown
  slots: SlotsLike
  locale: LocaleLike
}

interface PeerDevice {
  id: string
  name: string
  permission: string
  connected: boolean
}

interface PeerSessionSummary {
  sessionId: string
  title?: string
  running: boolean
  updatedAt: number
  cwd?: string
}

interface PeerSummary {
  id: string
  total: number
  running: number
  pending: number
  sessions: PeerSessionSummary[]
}

interface PeerStatus {
  enabled: boolean
  error?: string
  identity?: { id: string; name: string }
  devices: PeerDevice[]
  discovered: { id: string; name: string; host: string; port: number }[]
}

interface ViewerHandle {
  deviceId: string
  takeSession(): string | null
  peekSession(): string | null
}

const EN = {
  trigger: 'Devices',
  title: 'Cross-device workspaces',
  local: 'This device',
  paired: 'Paired devices',
  none: 'No paired devices yet.',
  connect: 'Connect',
  connected: 'Connected',
  offline: 'Offline',
  open: 'Open remote',
  observe: 'Observe',
  control: 'Control',
  back: 'Back to this device',
  addTitle: 'Connect a trusted device',
  deviceId: 'Device ID',
  host: 'Host',
  port: 'Port',
  close: 'Close',
  revoke: 'Revoke',
  pairTitle: 'Pair a new device',
  createInvite: 'Create invitation',
  acceptInvite: 'Accept invitation',
  inviteToken: 'Invitation token',
  acceptToken: 'Acceptance token',
  pairingCode: 'Verification code',
  confirm: 'Confirm',
  complete: 'Complete pairing',
  copy: 'Copy',
  copied: 'Copied',
  pasteInvite: 'Paste an invitation token',
  pasteAccept: 'Paste the returned acceptance token',
  codePlaceholder: '6-digit code',
  pairDone: 'Device paired.',
  nearby: 'Nearby devices',
  sessions: 'Recent sessions',
  running: 'running',
  pending: 'pending approvals',
  missingCode: 'Enter the 6-digit verification code shown by the other device.',
}

const ZH: Record<keyof typeof EN, string> = {
  trigger: '设备',
  title: '跨设备工作区',
  local: '本机',
  paired: '已配对设备',
  none: '还没有配对设备。',
  connect: '连接',
  connected: '已连接',
  offline: '离线',
  open: '打开远端',
  observe: '观察',
  control: '控制',
  back: '返回本机',
  addTitle: '连接可信设备',
  deviceId: '设备 ID',
  host: '主机',
  port: '端口',
  close: '关闭',
  revoke: '撤销授权',
  pairTitle: '配对新设备',
  createInvite: '生成邀请',
  acceptInvite: '接受邀请',
  inviteToken: '邀请令牌',
  acceptToken: '应答令牌',
  pairingCode: '校验码',
  confirm: '确认',
  complete: '完成配对',
  copy: '复制',
  copied: '已复制',
  pasteInvite: '粘贴对方的邀请令牌',
  pasteAccept: '粘贴对方返回的应答令牌',
  codePlaceholder: '6 位校验码',
  pairDone: '设备已配对。',
  nearby: '局域网设备',
  sessions: '最近会话',
  running: '运行中',
  pending: '待审批',
  missingCode: '请输入对端设备显示的 6 位校验码。',
}

const NS = 'prism-peer'
const PANEL_ID = 'prism-peer-devices'

/** Register the sidebar action and its modal panel. */
export function apply(ctx: ClientCtx): void {
  ctx.effect(() => {
    ctx.locale.register(NS, { en: EN, zh: ZH })
  }, 'prism-peer: dictionaries')
  const t = ctx.locale.bind(NS)
  ctx.slots.inject('sidebar.footer.action', () => {
    ctx.slots.register({
      name: 'sidebar.footer.action', id: PANEL_ID, order: 900,
    }, ({ wide }) => <DevicesButton t={t} wide={wide} />)
  })
  if (new URLSearchParams(location.search).has('prism-peer')) setupViewerSessionRouting(ctx)
}

function setupViewerSessionRouting(ctx: ClientCtx): void {
  let timer: ReturnType<typeof setTimeout> | undefined
  let current: string | undefined
  const cancel = (): void => {
    if (timer !== undefined) clearTimeout(timer)
    timer = undefined
    current = undefined
  }
  const request = (sessionId: string): void => {
    if (sessionId.length === 0) return
    cancel()
    current = sessionId
    let attempts = 0
    const attempt = (): void => {
      if (current !== sessionId) return
      attempts += 1
      const ui = ctx.get('uiWorkspace')
      if (ui !== null && typeof ui === 'object') {
        const open = (ui as { openSession?: unknown }).openSession
        if (typeof open === 'function') {
          try {
            (ui as { openSession(target: string): void }).openSession(sessionId)
            current = undefined
            return
          } catch {
            // The remote session list may not have arrived yet; retry until listed.
          }
        }
      }
      if (attempts >= 150) {
        current = undefined
        return
      }
      timer = setTimeout(attempt, 100)
    }
    attempt()
  }
  ctx.effect(() => {
    const globals = globalThis as { __PRISM_PEER_VIEWER__?: ViewerHandle }
    const initial = globals.__PRISM_PEER_VIEWER__?.takeSession?.()
    if (typeof initial === 'string') request(initial)
    const listener = (event: Event): void => {
      const detail = (event as CustomEvent<unknown>).detail
      if (typeof detail === 'string') request(detail)
    }
    addEventListener('prism-peer:session-request', listener)
    return () => {
      removeEventListener('prism-peer:session-request', listener)
      cancel()
    }
  }, 'prism-peer: viewer session routing')
}

function parseSummary(record: Record<string, unknown>): PeerSummary | undefined {
  if (typeof record.id !== 'string' || typeof record.total !== 'number' || typeof record.running !== 'number'
    || typeof record.pending !== 'number' || !Array.isArray(record.sessions)) return undefined
  const sessions: PeerSessionSummary[] = []
  for (const item of record.sessions) {
    if (item === null || typeof item !== 'object') continue
    const value = item as Record<string, unknown>
    if (typeof value.sessionId !== 'string' || typeof value.running !== 'boolean' || typeof value.updatedAt !== 'number') continue
    sessions.push({
      sessionId: value.sessionId, running: value.running, updatedAt: value.updatedAt,
      ...(typeof value.title === 'string' ? { title: value.title } : {}),
      ...(typeof value.cwd === 'string' ? { cwd: value.cwd } : {}),
    })
  }
  return { id: record.id, total: record.total, running: record.running, pending: record.pending, sessions }
}

function sessionLabel(session: PeerSessionSummary): string {
  if (session.title !== undefined && session.title !== '') return session.title
  if (session.cwd !== undefined && session.cwd !== '') {
    const parts = session.cwd.split(/[\\/]/u).filter(part => part.length > 0)
    const last = parts[parts.length - 1]
    if (last !== undefined) return last
  }
  return session.sessionId.slice(0, 8)
}

function clearDeviceStorage(deviceId: string): void {
  const prefix = `prism-peer:${deviceId}:`
  for (const storage of [typeof localStorage === 'undefined' ? undefined : localStorage, typeof sessionStorage === 'undefined' ? undefined : sessionStorage]) {
    if (storage === undefined) continue
    const keys: string[] = []
    for (let index = 0; index < storage.length; index += 1) {
      const key = storage.key(index)
      if (key !== null && key.startsWith(prefix)) keys.push(key)
    }
    for (const key of keys) storage.removeItem(key)
  }
}

async function jsonPost(path: string, body: unknown): Promise<Record<string, unknown>> {
  const response = await fetch(path, {
    method: 'POST', credentials: 'same-origin',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify(body),
  })
  const value: unknown = await response.json()
  if (value === null || typeof value !== 'object' || Array.isArray(value)) throw new Error('peer request failed')
  const record = value as Record<string, unknown>
  if (!response.ok || record.error !== undefined) throw new Error(typeof record.error === 'string' ? record.error : 'peer request failed')
  return record
}

function DevicesButton({ t, wide }: { t: (key: string) => string; wide: boolean }): JSX.Element | null {
  const viewerMode = new URLSearchParams(location.search).has('prism-peer')
  const [open, setOpen] = useState(false)
  const [status, setStatus] = useState<PeerStatus | undefined>()
  const [error, setError] = useState<string | undefined>()
  const [notice, setNotice] = useState<string | undefined>()
  const [remotes, setRemotes] = useState<PeerDevice[]>([])
  const [activeRemote, setActiveRemote] = useState<string | undefined>()
  const [deviceId, setDeviceId] = useState('')
  const [host, setHost] = useState('')
  const [port, setPort] = useState('')
  const [inviteOut, setInviteOut] = useState('')
  const [inviteIn, setInviteIn] = useState('')
  const [acceptOut, setAcceptOut] = useState('')
  const [acceptIn, setAcceptIn] = useState('')
  const [pairingId, setPairingId] = useState('')
  const [acceptCode, setAcceptCode] = useState('')
  const [completeCode, setCompleteCode] = useState('')
  const [summaries, setSummaries] = useState<Record<string, PeerSummary>>({})
  const [busy, setBusy] = useState(false)
  const frames = useRef<Record<string, HTMLIFrameElement | null>>({})
  const loadedFrames = useRef<Record<string, boolean>>({})
  const pendingTargets = useRef<Record<string, string>>({})

  const refresh = async (): Promise<PeerStatus | undefined> => {
    try {
      const response = await fetch('/api/peer/status', { credentials: 'same-origin' })
      const body: unknown = await response.json()
      if (!response.ok || body === null || typeof body !== 'object') throw new Error('status failed')
      const next = body as PeerStatus
      setStatus(next)
      setError(undefined)
      return next
    } catch (failure) {
      setError(failure instanceof Error ? failure.message : 'status failed')
      return undefined
    }
  }

  useEffect(() => {
    if (!open) return
    setSummaries({})
    let cancelled = false
    let busyTick = false
    const tick = async (): Promise<void> => {
      if (busyTick) return
      busyTick = true
      try {
        const current = await refresh()
        if (cancelled || current === undefined) return
        const next: Record<string, PeerSummary> = {}
        for (const device of current.devices) {
          if (!device.connected) continue
          try {
            const summary = parseSummary(await jsonPost('/api/peer/summary', { id: device.id }))
            if (summary !== undefined) next[device.id] = summary
          } catch {
            // Summary is advisory; the status row still shows connection state.
          }
          if (cancelled) return
        }
        if (!cancelled) setSummaries(next)
      } finally {
        busyTick = false
      }
    }
    void tick()
    const timer = setInterval(() => { void tick() }, 2_500)
    return () => {
      cancelled = true
      clearInterval(timer)
    }
  }, [open])

  const sendSession = (deviceId: string, sessionId: string): void => {
    const frame = frames.current[deviceId]
    const target = frame?.contentWindow ?? null
    if (target === null) return
    target.postMessage({ type: 'prism-peer:open-session', deviceId, sessionId }, location.origin)
    delete pendingTargets.current[deviceId]
  }

  const openDevice = (device: PeerDevice, sessionId?: string): void => {
    setRemotes(current => current.some(item => item.id === device.id) ? current : [...current, device])
    setActiveRemote(device.id)
    if (sessionId !== undefined && sessionId !== '') {
      pendingTargets.current[device.id] = sessionId
      if (loadedFrames.current[device.id] === true) sendSession(device.id, sessionId)
    }
    setOpen(false)
  }

  const run = async (action: () => Promise<void>): Promise<void> => {
    setBusy(true)
    setError(undefined)
    setNotice(undefined)
    try {
      await action()
    } catch (failure) {
      setError(failure instanceof Error ? failure.message : 'peer request failed')
    } finally {
      setBusy(false)
    }
  }

  const connect = (): Promise<void> => run(async () => {
    const candidate = host.trim() === '' || port.trim() === ''
      ? undefined
      : [{ host: host.trim(), port: Number(port) }]
    await jsonPost('/api/peer/connect', { id: deviceId.trim(), ...(candidate === undefined ? {} : { candidates: candidate }) })
    await refresh()
  })

  const setPermission = async (device: PeerDevice, permission: string): Promise<void> => {
    try {
      await jsonPost('/api/peer/permission', { id: device.id, permission })
      await refresh()
    } catch (failure) {
      setError(failure instanceof Error ? failure.message : 'permission update failed')
    }
  }

  const revoke = (device: PeerDevice): Promise<void> => run(async () => {
    await jsonPost('/api/peer/revoke', { id: device.id })
    clearDeviceStorage(device.id)
    if (remotes.some(item => item.id === device.id)) {
      setRemotes(current => current.filter(item => item.id !== device.id))
      if (activeRemote === device.id) setActiveRemote(undefined)
    }
    delete frames.current[device.id]
    delete loadedFrames.current[device.id]
    delete pendingTargets.current[device.id]
    await refresh()
  })

  const createInvite = (): Promise<void> => run(async () => {
    const result = await jsonPost('/api/peer/invite', { candidates: [] })
    if (typeof result.token !== 'string') throw new Error('invitation token missing')
    setInviteOut(result.token)
  })

  const acceptInvite = (): Promise<void> => run(async () => {
    const result = await jsonPost('/api/peer/accept', { inviteToken: inviteIn.trim(), candidates: [] })
    if (typeof result.token !== 'string' || typeof result.code !== 'string' || typeof result.pairingId !== 'string') {
      throw new Error('acceptance response is incomplete')
    }
    setAcceptOut(result.token)
    setPairingId(result.pairingId)
    setAcceptCode(result.code)
    await refresh()
  })

  const confirmAccept = (): Promise<void> => run(async () => {
    const code = acceptCode.trim()
    if (code === '') throw new Error(t('missingCode'))
    await jsonPost('/api/peer/confirm', { pairingId, code })
    setNotice(t('pairDone'))
    setPairingId('')
    setAcceptOut('')
    setAcceptCode('')
    await refresh()
  })

  const completePairing = (): Promise<void> => run(async () => {
    const code = completeCode.trim()
    if (code === '') throw new Error(t('missingCode'))
    await jsonPost('/api/peer/complete', {
      inviteToken: inviteOut.trim(),
      acceptToken: acceptIn.trim(),
      code,
    })
    setNotice(t('pairDone'))
    setInviteOut('')
    setAcceptIn('')
    setCompleteCode('')
    await refresh()
  })

  const copy = (value: string): void => {
    void navigator.clipboard?.writeText(value).then(() => setNotice(t('copied')))
  }

  if (viewerMode) return null

  return (
    <>
      <button
        type='button'
        title={t('trigger')}
        onClick={() => { setOpen(true) }}
        style={{ border: 0, background: 'transparent', cursor: 'pointer', padding: '6px 8px', color: 'inherit' }}
      >
        {wide ? t('trigger') : '⇄'}
      </button>
      {open && (
        <div
          role='dialog'
          aria-label={t('title')}
          style={{ position: 'fixed', inset: 0, zIndex: 8000, background: 'rgba(0,0,0,.35)', display: 'flex', justifyContent: 'center', alignItems: 'flex-start', paddingTop: 80 }}
          onMouseDown={event => { if (event.target === event.currentTarget) setOpen(false) }}
        >
          <div style={{ width: 580, maxWidth: '92vw', maxHeight: '82vh', overflow: 'auto', background: 'var(--surface, #fff)', color: 'var(--text, #111)', borderRadius: 10, padding: 18, boxShadow: '0 18px 60px rgba(0,0,0,.25)' }}>
            <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', gap: 12 }}>
              <strong>{t('title')}</strong>
              <button type='button' onClick={() => { setOpen(false) }}>{t('close')}</button>
            </div>
            {status !== undefined && (
              <div style={{ marginTop: 12, fontSize: 13, opacity: .8 }}>
                {t('local')}: {status.identity?.name ?? '…'} · {status.identity?.id.slice(0, 10) ?? ''}
              </div>
            )}
            {error !== undefined && <div role='alert' style={{ marginTop: 10, color: '#b42318' }}>{error}</div>}
            {notice !== undefined && <div role='status' style={{ marginTop: 10, color: '#176b3a' }}>{notice}</div>}
            {status?.error !== undefined && <div role='alert' style={{ marginTop: 10, color: '#b42318' }}>{status.error}</div>}
            <h4 style={{ marginBottom: 6 }}>{t('paired')}</h4>
            {status === undefined || status.devices.length === 0
              ? <div style={{ opacity: .7 }}>{t('none')}</div>
              : status.devices.map(device => {
                const summary = summaries[device.id]
                return (
                  <div key={device.id} style={{ padding: '8px 0', borderBottom: '1px solid rgba(128,128,128,.2)' }}>
                    <div style={{ display: 'flex', alignItems: 'center', gap: 8 }}>
                      <div style={{ flex: 1, minWidth: 0 }}>
                        <div>{device.name}</div>
                        <div style={{ fontSize: 12, opacity: .65 }}>
                          {device.id.slice(0, 10)} · {device.connected ? t('connected') : t('offline')}
                          {summary === undefined || !device.connected ? '' : ` · ${t('running')} ${summary.running}/${summary.total} · ${t('pending')} ${summary.pending}`}
                        </div>
                      </div>
                      <select value={device.permission} onChange={event => { void setPermission(device, event.target.value) }} aria-label={device.name}>
                        <option value='observe'>{t('observe')}</option>
                        <option value='control'>{t('control')}</option>
                      </select>
                      <button type='button' disabled={!device.connected} onClick={() => { openDevice(device) }}>{t('open')}</button>
                      <button type='button' disabled={busy} onClick={() => { void revoke(device) }}>{t('revoke')}</button>
                    </div>
                    {device.connected && summary !== undefined && summary.sessions.length > 0 && (
                      <div style={{ marginTop: 6 }}>
                        <div style={{ fontSize: 11, opacity: .65, marginBottom: 3 }}>{t('sessions')}</div>
                        <div style={{ display: 'flex', flexWrap: 'wrap', gap: 6 }}>
                          {summary.sessions.slice(0, 6).map(session => (
                            <button
                              key={session.sessionId}
                              type='button'
                              disabled={!device.connected}
                              onClick={() => { openDevice(device, session.sessionId) }}
                              title={sessionLabel(session)}
                              style={{ maxWidth: 210, overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap', fontSize: 12 }}
                            >
                              {session.running ? '● ' : ''}{sessionLabel(session)}
                            </button>
                          ))}
                        </div>
                      </div>
                    )}
                  </div>
                )
              })}
            {status !== undefined && status.discovered.length > 0 && (
              <div style={{ marginTop: 10, fontSize: 12, opacity: .75 }}>
                <div>{t('nearby')}</div>
                {status.discovered.map(device => (
                  <div key={device.id}>{device.name} · {device.host}:{device.port}</div>
                ))}
              </div>
            )}
            <h4 style={{ marginBottom: 6 }}>{t('addTitle')}</h4>
            <div style={{ display: 'grid', gridTemplateColumns: '2fr 2fr 80px auto', gap: 6 }}>
              <input aria-label={t('deviceId')} placeholder={t('deviceId')} value={deviceId} onChange={event => setDeviceId(event.target.value)} />
              <input aria-label={t('host')} placeholder={t('host')} value={host} onChange={event => setHost(event.target.value)} />
              <input aria-label={t('port')} placeholder={t('port')} value={port} onChange={event => setPort(event.target.value)} inputMode='numeric' />
              <button type='button' disabled={busy || deviceId.trim() === ''} onClick={() => { void connect() }}>{t('connect')}</button>
            </div>
            <details style={{ marginTop: 14 }}>
              <summary>{t('pairTitle')}</summary>
              <div style={{ marginTop: 8 }}>
                <button type='button' disabled={busy} onClick={() => { void createInvite() }}>{t('createInvite')}</button>
              </div>
              {inviteOut !== '' && (
                <div style={{ marginTop: 6 }}>
                  <div style={{ fontSize: 12 }}>{t('inviteToken')}</div>
                  <textarea readOnly value={inviteOut} rows={3} style={{ width: '100%' }} onFocus={event => { event.currentTarget.select() }} />
                  <button type='button' onClick={() => { copy(inviteOut) }}>{t('copy')}</button>
                </div>
              )}
              <div style={{ marginTop: 10 }}>
                <div style={{ fontSize: 12 }}>{t('pasteInvite')}</div>
                <textarea value={inviteIn} rows={2} style={{ width: '100%' }} onChange={event => setInviteIn(event.target.value)} />
                <button type='button' disabled={busy || inviteIn.trim() === ''} onClick={() => { void acceptInvite() }}>{t('acceptInvite')}</button>
                {acceptOut !== '' && (
                  <>
                    <div style={{ fontSize: 12, marginTop: 6 }}>{t('acceptToken')}</div>
                    <textarea readOnly value={acceptOut} rows={3} style={{ width: '100%' }} onFocus={event => { event.currentTarget.select() }} />
                    <button type='button' onClick={() => { copy(acceptOut) }}>{t('copy')}</button>
                    <div style={{ fontSize: 12, marginTop: 6 }}>{t('pairingCode')}</div>
                    <input aria-label={t('pairingCode')} placeholder={t('codePlaceholder')} value={acceptCode} onChange={event => setAcceptCode(event.target.value)} style={{ width: 120 }} />
                    <button type='button' disabled={busy} onClick={() => { void confirmAccept() }}>{t('confirm')}</button>
                  </>
                )}
              </div>
              <div style={{ marginTop: 10 }}>
                <div style={{ fontSize: 12 }}>{t('pasteAccept')}</div>
                <textarea value={acceptIn} rows={2} style={{ width: '100%' }} onChange={event => setAcceptIn(event.target.value)} />
                <input aria-label={t('pairingCode')} placeholder={t('codePlaceholder')} value={completeCode} onChange={event => setCompleteCode(event.target.value)} style={{ width: 120 }} />
                <button type='button' disabled={busy || acceptIn.trim() === '' || inviteOut.trim() === ''} onClick={() => { void completePairing() }}>{t('complete')}</button>
              </div>
            </details>
          </div>
        </div>
      )}
      {remotes.map(device => (
        <div key={device.id} style={{ position: 'fixed', inset: 0, zIndex: 8500, background: '#111', display: activeRemote === device.id ? 'flex' : 'none', flexDirection: 'column' }}>
          <div style={{ display: 'flex', alignItems: 'center', gap: 10, padding: '6px 10px', color: '#fff', background: '#181818' }}>
            <strong>{device.name}</strong>
            <span style={{ opacity: .7, fontSize: 12 }}>{device.id.slice(0, 10)}</span>
            <button type='button' style={{ marginLeft: 'auto' }} onClick={() => { setActiveRemote(undefined) }}>{t('back')}</button>
          </div>
          <iframe
            title={device.name}
            src={`/?prism-peer=${encodeURIComponent(device.id)}`}
            ref={node => {
              frames.current[device.id] = node
            }}
            onLoad={() => {
              loadedFrames.current[device.id] = true
              const pending = pendingTargets.current[device.id]
              if (pending !== undefined) sendSession(device.id, pending)
            }}
            style={{ flex: 1, width: '100%', border: 0, background: '#fff' }}
          />
        </div>
      ))}
    </>
  )
}

/** Browser services this half needs. */
export const inject = ['slots', 'locale']
