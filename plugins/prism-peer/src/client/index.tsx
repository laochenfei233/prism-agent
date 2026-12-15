/** Browser half of Prism Peer: a sidebar device switcher and remote viewer overlay. */
import { useEffect, useState } from 'react'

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
  slots: SlotsLike
  locale: LocaleLike
}

interface PeerDevice {
  id: string
  name: string
  permission: string
  connected: boolean
}

interface PeerStatus {
  enabled: boolean
  error?: string
  identity?: { id: string; name: string }
  devices: PeerDevice[]
  discovered: { id: string; name: string; host: string; port: number }[]
}

const EN = {
  trigger: 'Devices',
  title: 'Cross-device workspaces',
  local: 'This device',
  paired: 'Paired devices',
  discovered: 'On this network',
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
  noAddress: 'No address available',
  close: 'Close',
  refresh: 'Refresh',
}

const ZH: Record<keyof typeof EN, string> = {
  trigger: '设备',
  title: '跨设备工作区',
  local: '本机',
  paired: '已配对设备',
  discovered: '本网发现的设备',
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
  noAddress: '没有可用地址',
  close: '关闭',
  refresh: '刷新',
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
}

function DevicesButton({ t, wide }: { t: (key: string) => string; wide: boolean }): JSX.Element | null {
  const viewerMode = new URLSearchParams(location.search).has('prism-peer')
  const [open, setOpen] = useState(false)
  const [status, setStatus] = useState<PeerStatus | undefined>()
  const [error, setError] = useState<string | undefined>()
  const [remote, setRemote] = useState<PeerDevice | undefined>()
  const [deviceId, setDeviceId] = useState('')
  const [host, setHost] = useState('')
  const [port, setPort] = useState('')
  const [busy, setBusy] = useState(false)

  const refresh = async (): Promise<void> => {
    try {
      const response = await fetch('/api/peer/status', { credentials: 'same-origin' })
      const body: unknown = await response.json()
      if (!response.ok || body === null || typeof body !== 'object') throw new Error('status failed')
      setStatus(body as PeerStatus)
      setError(undefined)
    } catch (failure) {
      setError(failure instanceof Error ? failure.message : 'status failed')
    }
  }

  useEffect(() => {
    if (!open) return
    void refresh()
    const timer = setInterval(() => { void refresh() }, 2_500)
    return () => { clearInterval(timer) }
  }, [open])

  const connect = async (): Promise<void> => {
    setBusy(true)
    setError(undefined)
    try {
      const candidate = host.trim() === '' || port.trim() === ''
        ? undefined
        : [{ host: host.trim(), port: Number(port) }]
      const response = await fetch('/api/peer/connect', {
        method: 'POST', credentials: 'same-origin',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ id: deviceId.trim(), ...(candidate === undefined ? {} : { candidates: candidate }) }),
      })
      const body = await response.json() as { error?: string }
      if (!response.ok || body.error !== undefined) throw new Error(body.error ?? 'connect failed')
      await refresh()
    } catch (failure) {
      setError(failure instanceof Error ? failure.message : 'connect failed')
    } finally {
      setBusy(false)
    }
  }

  const setPermission = async (device: PeerDevice, permission: string): Promise<void> => {
    const response = await fetch('/api/peer/permission', {
      method: 'POST', credentials: 'same-origin',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ id: device.id, permission }),
    })
    if (response.ok) await refresh()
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
          <div style={{ width: 560, maxWidth: '92vw', maxHeight: '80vh', overflow: 'auto', background: 'var(--surface, #fff)', color: 'var(--text, #111)', borderRadius: 10, padding: 18, boxShadow: '0 18px 60px rgba(0,0,0,.25)' }}>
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
            {status?.error !== undefined && <div role='alert' style={{ marginTop: 10, color: '#b42318' }}>{status.error}</div>}
            <h4 style={{ marginBottom: 6 }}>{t('paired')}</h4>
            {status === undefined || status.devices.length === 0
              ? <div style={{ opacity: .7 }}>{t('none')}</div>
              : status.devices.map(device => (
                <div key={device.id} style={{ display: 'flex', alignItems: 'center', gap: 10, padding: '8px 0', borderBottom: '1px solid rgba(128,128,128,.2)' }}>
                  <div style={{ flex: 1, minWidth: 0 }}>
                    <div>{device.name}</div>
                    <div style={{ fontSize: 12, opacity: .65 }}>
                      {device.id.slice(0, 10)} · {device.connected ? t('connected') : t('offline')}
                    </div>
                  </div>
                  <select value={device.permission} onChange={event => { void setPermission(device, event.target.value) }} aria-label={device.name}>
                    <option value='observe'>{t('observe')}</option>
                    <option value='control'>{t('control')}</option>
                  </select>
                  <button type='button' disabled={!device.connected} onClick={() => { setRemote(device); setOpen(false) }}>{t('open')}</button>
                </div>
              ))}
            <h4 style={{ marginBottom: 6 }}>{t('addTitle')}</h4>
            <div style={{ display: 'grid', gridTemplateColumns: '2fr 2fr 80px auto', gap: 6 }}>
              <input aria-label={t('deviceId')} placeholder={t('deviceId')} value={deviceId} onChange={event => setDeviceId(event.target.value)} />
              <input aria-label={t('host')} placeholder={t('host')} value={host} onChange={event => setHost(event.target.value)} />
              <input aria-label={t('port')} placeholder={t('port')} value={port} onChange={event => setPort(event.target.value)} inputMode='numeric' />
              <button type='button' disabled={busy || deviceId.trim() === ''} onClick={() => { void connect() }}>{t('connect')}</button>
            </div>
          </div>
        </div>
      )}
      {remote !== undefined && (
        <div style={{ position: 'fixed', inset: 0, zIndex: 8500, background: '#111', display: 'flex', flexDirection: 'column' }}>
          <div style={{ display: 'flex', alignItems: 'center', gap: 10, padding: '6px 10px', color: '#fff', background: '#181818' }}>
            <strong>{remote.name}</strong>
            <span style={{ opacity: .7, fontSize: 12 }}>{remote.id.slice(0, 10)}</span>
            <button type='button' style={{ marginLeft: 'auto' }} onClick={() => { setRemote(undefined) }}>{t('back')}</button>
          </div>
          <iframe
            title={remote.name}
            src={`/?prism-peer=${encodeURIComponent(remote.id)}`}
            style={{ flex: 1, width: '100%', border: 0, background: '#fff' }}
          />
        </div>
      )}
    </>
  )
}

/** Browser services this half needs. */
export const inject = ['slots', 'locale']
