import { useState } from 'react'
import { useTranslation } from 'react-i18next'
import { hostDisplayName } from '@shared/remote/hosts'
import { Checkbox } from '@renderer/components/ui/checkbox'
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

export function HostAccessChoice({
  access,
  disabled,
}: {
  access: ReturnType<typeof useHostAccess>
  disabled: boolean
}) {
  const { t } = useTranslation('settings')
  const { host, checked, setChoice, result } = access
  const self = useComputerName()
  const target = hostDisplayName(host)
  if (result) {
    return (
      <p className="kettu-sd__text" role="status">
        {t(`hosts.twoWay.result.${result}`, { name: target })}
      </p>
    )
  }
  return (
    <div className="kettu-sd__choice" data-checked={checked || undefined}>
      <label>
        <Checkbox
          className="mt-0.5"
          checked={checked}
          disabled={disabled}
          onCheckedChange={(value) => setChoice(value === true)}
        />
        <span className="ui-sg-label">
          <b>{t('hosts.twoWay.choice')}</b>
          <small>{t('hosts.twoWay.offer', { self, target })}</small>
          {checked && <small>{t('hosts.twoWay.permissions')}</small>}
        </span>
      </label>
      {checked && !access.ready && <EnableRemote />}
    </div>
  )
}
