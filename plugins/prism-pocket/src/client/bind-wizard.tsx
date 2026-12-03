/**
 * The bind wizard: three short steps — channel, role, persona and optional
 * patrol — that point one session's bot traffic at one role entry. Opened
 * with a preset session from the sidebar menu, or without one from the
 * settings page, where a session-picker step comes first.
 *
 * @module @prism/prism-pocket/client/bind-wizard
 */

import { useEffect, useState, type ReactElement } from 'react'
import { Modal } from '@deepseek-ai/dsh-client-ui-primitives'
import { POCKET_BOTS_PATH } from '../routes.ts'
import { CHANNEL_META, type BotChannelMeta } from './channel-meta.ts'
import type { PocketLocaleKey } from './locales.ts'
import { readBots, stringOf, type BotRoleView, type BotView } from './wire.ts'

/** One session option the wizard can bind. */
export interface SessionOption {
  readonly id: string
  readonly title: string
}

/** Wizard props; the session is preset from the sidebar or picked in-step. */
export interface BindWizardProps {
  readonly sessionId: string | undefined
  readonly displayTitle: string
  readonly listSessions: () => readonly SessionOption[]
  readonly t: (key: PocketLocaleKey) => string
  readonly onClose: () => void
}

/** The host's local zone name for patrol timings. */
const LOCAL_ZONE = Intl.DateTimeFormat().resolvedOptions().timeZone

/** POST one bots action; failures surface as the wizard's note line. */
async function postAction(channel: string, body: Record<string, unknown>): Promise<Record<string, unknown>> {
  const response = await fetch(POCKET_BOTS_PATH, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ channel, ...body }),
  })
  const parsed: unknown = await response.json().catch(() => undefined)
  if (!response.ok) {
    const detail = stringOf((parsed as { error?: unknown } | undefined)?.error) ?? String(response.status)
    throw new Error(detail)
  }
  return typeof parsed === 'object' && parsed !== null ? parsed as Record<string, unknown> : {}
}

/** The patrol timing one preset selection builds. */
function patrolTiming(preset: 'daily' | 'hourly' | 'cron', time: string, cron: string): Record<string, unknown> {
  if (preset === 'daily') return { kind: 'daily', daily: { time: `${time}:00`, time_zone: LOCAL_ZONE } }
  if (preset === 'hourly') return { kind: 'cron', cron: { expression: '0 * * * *', time_zone: LOCAL_ZONE } }
  return { kind: 'cron', cron: { expression: cron, time_zone: LOCAL_ZONE } }
}

/** The wizard dialog. */
export function BindWizard(props: BindWizardProps): ReactElement {
  const { sessionId: presetSession, displayTitle, listSessions, t, onClose } = props
  const [bots, setBots] = useState<readonly BotView[]>([])
  const [sessionId, setSessionId] = useState<string | undefined>(presetSession)
  const [channel, setChannel] = useState<string | undefined>(undefined)
  const [roleId, setRoleId] = useState<string | undefined>(undefined)
  const [creatingRole, setCreatingRole] = useState(false)
  const [persona, setPersona] = useState('')
  const [patrolOn, setPatrolOn] = useState(false)
  const [patrolPreset, setPatrolPreset] = useState<'daily' | 'hourly' | 'cron'>('daily')
  const [patrolTime, setPatrolTime] = useState('09:00')
  const [patrolCron, setPatrolCron] = useState('0 9 * * *')
  const [patrolPrompt, setPatrolPrompt] = useState('')
  const [busy, setBusy] = useState(false)
  const [note, setNote] = useState<string | null>(null)

  useEffect(() => {
    let alive = true
    void fetch(POCKET_BOTS_PATH).then(response => response.json()).then((body: unknown) => {
      if (alive) setBots(readBots(body))
    }).catch(() => undefined)
    return () => { alive = false }
  }, [])

  const readyChannels = bots.filter(bot => bot.enabled && bot.roles.length > 0)
  const channelView = readyChannels.find(bot => bot.channel === channel)
  const metaOf = (id: string): BotChannelMeta | undefined => CHANNEL_META.find(entry => entry.id === id)
  const steps: readonly ('session' | 'channel' | 'role' | 'details')[] = presetSession === undefined
    ? ['session', 'channel', 'role', 'details']
    : ['channel', 'role', 'details']
  const step = sessionId === undefined && presetSession === undefined
    ? 'session' as const
    : channel === undefined
      ? 'channel' as const
      : roleId === undefined && !creatingRole
        ? 'role' as const
        : 'details' as const
  const stepIndex = steps.indexOf(step)

  /** Run the whole binding: create the role when asked, bind, save persona, arm patrol. */
  const submit = (): void => {
    if (busy || channelView === undefined) return
    const target = sessionId
    if (target === undefined) { setNote(t('wizard.session.missing')); return }
    setBusy(true)
    setNote(null)
    void (async () => {
      let id = roleId
      if (creatingRole || id === undefined) {
        const created = await postAction(channelView.channel, { action: 'roleAdd', persona: persona.trim() })
        const createdId = stringOf(created.created)
        if (createdId === undefined) throw new Error(t('wizard.failed'))
        id = createdId
      } else if (persona.trim() !== (channelView.roles.find(role => role.id === id)?.persona ?? '').trim()) {
        await postAction(channelView.channel, { action: 'roleUpdate', roleId: id, persona: persona.trim() })
      }
      await postAction(channelView.channel, { action: 'bindSession', roleId: id, sessionId: target })
      if (patrolOn && patrolPrompt.trim().length > 0) {
        await postAction(channelView.channel, {
          action: 'patrolCreate',
          roleId: id,
          prompt: patrolPrompt.trim(),
          timing: patrolTiming(patrolPreset, patrolTime.trim(), patrolCron.trim()),
        })
      }
    })()
      .then(onClose)
      .catch((cause: unknown) => { setNote(cause instanceof Error ? cause.message : String(cause)) })
      .finally(() => { setBusy(false) })
  }

  const advance = (): void => {
    if (step === 'session' && sessionId === undefined) { setNote(t('wizard.session.missing')); return }
    if (step === 'role' && roleId === undefined && !creatingRole) { setNote(t('wizard.role.missing')); return }
    setNote(null)
  }
  const back = (): void => {
    setNote(null)
    if (step === 'role') { setChannel(undefined); setRoleId(undefined); setCreatingRole(false) }
    else if (step === 'details') { setRoleId(undefined); setCreatingRole(false) }
    else if (step === 'session') onClose()
  }
  const stepLabel = (key: typeof steps[number]): string =>
    key === 'session' ? t('wizard.step.session')
      : key === 'channel' ? t('wizard.step.channel')
        : key === 'role' ? t('wizard.step.role')
          : t('wizard.step.details')

  return (
    <Modal
      open
      onClose={onClose}
      title={t('wizard.title')}
      closeLabel={t('wizard.close')}
      {...(displayTitle.length > 0 ? { description: displayTitle } : {})}
      contentClassName='prism-wizard-body'
      footer={(
        <div className='prism-actions'>
          {stepIndex > 0 && <button type='button' className='prism-button prism-button-quiet' disabled={busy} onClick={back}>{t('wizard.back')}</button>}
          {step === 'details'
            ? <button type='button' className='prism-button prism-button-primary' disabled={busy} onClick={submit}>{t('wizard.done')}</button>
            : <button type='button' className='prism-button prism-button-primary' disabled={busy} onClick={advance}>{t('wizard.next')}</button>}
        </div>
      )}
    >
      <p className='prism-step-hint'>{stepLabel(step)}</p>
      {step === 'session' && (
        <div className='prism-channel-form'>
          <p className='prism-channel-hint'>{t('wizard.session.hint')}</p>
          {listSessions().slice(0, 50).map(option => (
            <label key={option.id} className='prism-field'>
              <input
                type='radio'
                name='pocket-wizard-session'
                checked={sessionId === option.id}
                onChange={() => { setSessionId(option.id) }}
              />
              <span>{option.title}</span>
            </label>
          ))}
          {listSessions().length === 0 && <p className='prism-channel-hint'>{t('wizard.session.empty')}</p>}
        </div>
      )}
      {step === 'channel' && (
        <div className='prism-channel-form'>
          {readyChannels.map(view => {
            const meta = metaOf(view.channel)
            return (
              <label key={view.channel} className='prism-field'>
                <input
                  type='radio'
                  name='pocket-wizard-channel'
                  checked={channel === view.channel}
                  onChange={() => { setChannel(view.channel); setRoleId(undefined); setCreatingRole(false) }}
                />
                <span>{meta === undefined ? view.channel : t(meta.label)}</span>
              </label>
            )
          })}
          {readyChannels.length === 0 && <p className='prism-channel-hint'>{t('wizard.none')}</p>}
        </div>
      )}
      {step === 'role' && channelView !== undefined && (
        <div className='prism-channel-form'>
          {channelView.roles.map((role, index) => (
            <label key={role.id} className='prism-field'>
              <input
                type='radio'
                name='pocket-wizard-role'
                checked={roleId === role.id && !creatingRole}
                onChange={() => { setRoleId(role.id); setCreatingRole(false); setPersona(role.persona ?? '') }}
              />
              <span>
                {role.name !== undefined && role.name.length > 0 ? role.name : index === 0 ? t('bots.role.default') : role.id}
                {role.sessionId !== undefined ? ` · ${t('bots.role.bound').replace('{id}', role.sessionId)}` : ''}
              </span>
            </label>
          ))}
          <label className='prism-field'>
            <input
              type='radio'
              name='pocket-wizard-role'
              checked={creatingRole}
              onChange={() => { setCreatingRole(true); setRoleId(undefined); setPersona('') }}
            />
            <span>{t('wizard.role.new')}</span>
          </label>
        </div>
      )}
      {step === 'details' && (
        <div className='prism-channel-form'>
          <label className='prism-field'>
            <span className='prism-field-label'>{t('bots.role.persona')}</span>
            <textarea className='prism-input' rows={3} value={persona} onChange={event => { setPersona(event.target.value) }} />
          </label>
          <label className='prism-field'>
            <input type='checkbox' checked={patrolOn} onChange={event => { setPatrolOn(event.target.checked) }} />
            <span>{t('wizard.patrol')}</span>
          </label>
          {patrolOn && (
            <>
              <div className='prism-actions'>
                {(['daily', 'hourly', 'cron'] as const).map(preset => (
                  <button
                    key={preset}
                    type='button'
                    className={patrolPreset === preset ? 'prism-button prism-button-primary' : 'prism-button prism-button-quiet'}
                    aria-pressed={patrolPreset === preset}
                    onClick={() => { setPatrolPreset(preset) }}
                  >
                    {t(preset === 'daily' ? 'wizard.patrol.daily' : preset === 'hourly' ? 'wizard.patrol.hourly' : 'wizard.patrol.cron')}
                  </button>
                ))}
              </div>
              {patrolPreset === 'daily' && (
                <label className='prism-field'>
                  <span className='prism-field-label'>HH:mm</span>
                  <input className='prism-input' type='time' value={patrolTime} onChange={event => { setPatrolTime(event.target.value) }} />
                </label>
              )}
              {patrolPreset === 'cron' && (
                <label className='prism-field'>
                  <span className='prism-field-label'>cron</span>
                  <input className='prism-input' type='text' value={patrolCron} onChange={event => { setPatrolCron(event.target.value) }} />
                </label>
              )}
              <label className='prism-field'>
                <span className='prism-field-label'>{t('wizard.patrol.prompt')}</span>
                <textarea className='prism-input' rows={2} value={patrolPrompt} onChange={event => { setPatrolPrompt(event.target.value) }} />
              </label>
            </>
          )}
          {sessionId !== undefined && <span className='prism-step-hint'>{t('wizard.session.bound').replace('{id}', sessionId)}</span>}
        </div>
      )}
      {note !== null && <p className='prism-note'>{note}</p>}
    </Modal>
  )
}

/** Re-exported so the settings section and the slot share one role-view type. */
export type { BotRoleView, BotView }
