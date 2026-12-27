import { useState, type ReactNode } from 'react'
import { Shield01Icon } from '@hugeicons/core-free-icons'
import { useTranslation } from 'react-i18next'
import { markHidden } from '@shared/hidden-text'
import { hostDisplayName } from '@shared/remote/hosts'
import { Icon } from '@renderer/components/affect/app-shell'
import { Checkbox } from '@renderer/components/ui/checkbox'
import { TurnDots } from '@renderer/features/session/turn-dots'
import { useRemoteStore } from '@renderer/stores/remote'
import { useSettingsStore } from '@renderer/stores/settings'
import { SetButton } from './controls'
import { useComputerName, type useHostAccess } from './use-two-way-pairing'

/** Remote access affects all paired devices, so it needs its own explicit action. */
export function EnableRemote() {
  const { t } = useTranslation('settings')
  const enabled = useSettingsStore((s) => s.settings.remote.enabled)
  const state = useRemoteStore((s) => s.status?.state)
  const [busy, setBusy] = useState(false)
  const [failed, setFailed] = useState(false)
  if (enabled && state === 'on') return null
  if (failed || (enabled && state === 'failed')) {
    return (
      <p role="alert" className="kettu-sd__error">
        {t('hosts.connectPhone.failed')}
      </p>
    )
  }
  if (busy || enabled) {
    return (
      <p role="status" className="kettu-sd__hint">
        {t('hosts.connectPhone.starting')}
      </p>
    )
  }
  return (
    <div className="kettu-sd__stack">
      <p className="kettu-sd__hint">{t('hosts.twoWay.enableHint')}</p>
      <SetButton
        type="button"
        className="justify-self-start"
        onClick={() => {
          setBusy(true)
          void window.kettu.settings
            .update({ remote: { enabled: true } })
            .catch(() => setFailed(true))
        }}
      >
        {t('hosts.twoWay.enable')}
      </SetButton>
    </div>
  )
}

/**
 * The offer to let the host just added access this computer too: one checkbox, not a picked tile,
 * and once asked, how it went in the callout the one-way note uses.
 */
export function HostAccessChoice({
  access,
  disabled,
  action,
}: {
  access: ReturnType<typeof useHostAccess>
  disabled: boolean
  /** Shown under the text while checked and remote access is on. */
  action?: ReactNode
}) {
  const { t } = useTranslation('settings')
  const { host, checked, setChoice, result } = access
  const self = useComputerName()
  const target = markHidden(hostDisplayName(host))
  if (result === 'waiting') {
    return (
      <p role="status" className="kettu-sd__status">
        <TurnDots phase="working" className="size-3" />
        {t('hosts.twoWay.result.waiting', { name: target })}
      </p>
    )
  }
  if (result) {
    return (
      <div role="status" className="k-inset k-inset--callout k-inset--info">
        <Icon icon={Shield01Icon} size={16} />
        <span>{t(`hosts.twoWay.result.${result}`, { name: target })}</span>
      </div>
    )
  }
  const extra = checked && (access.ready ? action : <EnableRemote />)
  return (
    <div className="kettu-sd__choice">
      <label>
        <Checkbox
          className="mt-0.5"
          checked={checked}
          disabled={disabled}
          onCheckedChange={(value) => setChoice(value === true)}
        />
        <span className="ui-sg-label">
          <b>{t('hosts.twoWay.choice')}</b>
          <small>{t('hosts.twoWay.choiceHint', { self, target })}</small>
        </span>
      </label>
      {extra && <div className="kettu-sd__choice-extra">{extra}</div>}
    </div>
  )
}
