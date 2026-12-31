import { useState, type ReactNode } from 'react'
import { useTranslation } from 'react-i18next'
import { remoteDesktopSwitch, type RemoteDesktopHostStatus } from '@shared/remote-desktop'
import { errorMessage } from '@renderer/lib/host'
import { isMac, isWindows } from '@renderer/lib/platform'
import { useSettingsStore } from '@renderer/stores/settings'
import { openSettingsRow } from '@renderer/stores/view'
import { ControlError, SetButton } from './controls'
import { systemHas, type RowDef } from './model'
import { group } from './section-group'
import { useLoginItemStatus } from './use-login-item'

function Action({ label, run }: { label: string; run: () => Promise<void> }) {
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState<string | null>(null)
  const apply = async () => {
    setBusy(true)
    setError(null)
    try {
      await run()
    } catch (e) {
      setError(errorMessage(e))
    } finally {
      setBusy(false)
    }
  }
  return (
    <>
      <ControlError error={error} wrap />
      <SetButton disabled={busy} onClick={() => void apply()}>
        {label}
      </SetButton>
    </>
  )
}

function ManualChecks() {
  const { t } = useTranslation('settings', { keyPrefix: 'remote.readiness' })
  const [open, setOpen] = useState(false)
  return (
    <div className="ui-sg-hint">
      <button type="button" className="k-link" aria-expanded={open} onClick={() => setOpen(!open)}>
        {t('manual')}
      </button>
      {open && (
        <ul className="list-none">
          {isMac && <li>{t('macPower')}</li>}
          {isWindows && <li>{t('windowsPower')}</li>}
          <li>{t(isMac ? 'fileVault' : 'signIn')}</li>
          {isMac && <li>{t('macLid')}</li>}
          {isWindows && <li>{t('windowsLid')}</li>}
        </ul>
      )}
    </div>
  )
}

/** The desktop rows already read permissions. This summary only consumes their snapshot. */
export function useReadinessRows(
  show: boolean,
  desktop: RemoteDesktopHostStatus | null | undefined,
  running: boolean,
): RowDef[] {
  const { t } = useTranslation('settings')
  const { t: rd } = useTranslation('remoteDesktop')
  const { status, phase, refresh } = useLoginItemStatus(show ? 'remote' : null)
  const login = phase === 'read' ? status : null
  const sleep = useSettingsStore((s) =>
    s.loaded && !s.settings.unread ? s.settings.remote.preventSleep : undefined,
  )
  const enabled = useSettingsStore((s) => (s.loaded ? remoteDesktopSwitch(s.settings) : undefined))
  if (!show) return []

  const checking = t('remote.readiness.checking')
  const unknown = t('remote.readiness.unknown')
  const on = t('remote.status.on')
  const off = t('remote.status.offLine')
  const loginOn = login?.available && login.enabled === true && !login.requiresApproval
  const awake = sleep === 'always' || sleep === 'ac'
  const available = systemHas('remote.remote-desktop') && desktop?.installed !== false
  const desktopOn = available && enabled && desktop?.permissionsReady
  const checks = group('readiness', t('remote.readiness.group'), {
    description:
      running && loginOn && awake && desktopOn ? t('remote.readiness.connected') : undefined,
    note: <ManualChecks />,
  })
  function row(
    id: string,
    setting: RowDef['setting'],
    name: string,
    text: string | undefined,
    ok: boolean | undefined,
    action?: ReactNode,
  ): RowDef {
    return {
      id: 'readiness-' + id,
      setting,
      group: checks,
      here: true,
      unsearched: true,
      item: { name },
      rich:
        text === undefined || ok ? (
          (text ?? checking)
        ) : (
          <span className="text-warning">{text}</span>
        ),
      render: () => action,
    }
  }

  const update = useSettingsStore.getState().update
  let loginText = phase === 'checking' ? undefined : unknown
  let loginAction: ReactNode
  if (login?.available && login.requiresApproval) {
    loginText = t('remote.readiness.pending')
    loginAction = (
      <Action
        label={t('remote.readiness.approve')}
        run={() => window.kettu.loginItem.openSettings()}
      />
    )
  } else if (login?.available && login.enabled !== null) {
    loginText = login.enabled ? on : off
    if (!login.enabled) {
      loginAction = (
        <Action
          label={t('remote.readiness.turnOn')}
          run={() => update({ general: { openAtLogin: true } }).finally(refresh)}
        />
      )
    }
  }

  let desktopText = enabled !== undefined && desktop === undefined ? undefined : unknown
  let target: string | undefined
  if (!available) desktopText = t('remote.remoteDesktop.noProgram')
  else if (enabled === false && desktop?.installed) {
    desktopText = off
    target = 'remote-desktop'
  } else if (desktopOn) desktopText = on
  else if (enabled && isMac && desktop) {
    const { screenRecording, accessibility } = desktop.permissions
    desktopText = rd(
      screenRecording
        ? 'hub.own.missingAccessibilityDesc'
        : accessibility
          ? 'hub.own.missingScreenDesc'
          : 'hub.own.missingBothDesc',
    )
    target = screenRecording ? 'remote-desktop-accessibility' : 'remote-desktop-screen-recording'
  }
  return [
    row(
      'login',
      'general.open-at-login',
      t('remote.readiness.login'),
      loginText,
      loginOn,
      loginAction,
    ),
    row(
      'sleep',
      'remote.prevent-sleep',
      t('remote.readiness.sleep'),
      sleep ? t(`remote.preventSleep.${sleep}`) : unknown,
      awake,
      sleep === 'off' && (
        <Action
          label={t('remote.readiness.pluggedIn')}
          run={() => update({ remote: { preventSleep: 'ac' } })}
        />
      ),
    ),
    row(
      'desktop',
      'remote.remote',
      t('remote.remoteDesktop.group'),
      desktopText,
      desktopOn,
      target && (
        <SetButton onClick={() => openSettingsRow('remote', null, target)}>
          {t('remote.readiness.go')}
        </SetButton>
      ),
    ),
  ]
}
