import { useState, type ReactNode } from 'react'
import { Shield01Icon } from '@hugeicons/core-free-icons'
import { useTranslation } from 'react-i18next'
import { markHidden } from '@shared/hidden-text'
import { Trans } from '@renderer/components/trans'
import { DEVICE_NAME_CHARS } from '@shared/remote/device'
import { hostDisplayName, type HostStatus } from '@shared/remote/hosts'
import { Icon } from '@renderer/components/affect/app-shell'
import { TurnDots } from '@renderer/features/session/turn-dots'
import { useHostsStore } from '@renderer/stores/hosts'
import { changeHost, hostHasDualRelay, mainRelayOrigin, platformName, routeText } from './host-text'
import { Pill, SetButton } from './controls'
import { HostAccessChoice } from './two-way-pairing'
import { useComputerName, useHostAccess } from './use-two-way-pairing'
import { DeviceTile, HostIcon } from './remote-parts'
import {
  DIALOG_FIELD,
  SettingsDialogBody,
  SettingsDialogFooter,
  SettingsDialogHeader,
  SettingsField,
} from './settings-dialog'

/** Confirmation after a one-way pairing or a relay update. */
export function Added({
  host,
  updated = false,
  discoveredAccount,
  title,
  note,
  onDone,
}: {
  host: HostStatus
  /** True when the link updated an already-paired host rather than adding a new one. */
  updated?: boolean
  discoveredAccount?: string
  /** The dialog's title, when it is not the default connected title. */
  title?: string
  /** Optional supplemental note rendered below the connection callout. */
  note?: ReactNode
  onDone: () => void
}) {
  const { t } = useTranslation('settings')
  const relayNodes = useHostsStore((s) => s.status?.relayNodes ?? null)
  const mainRelayUrl = mainRelayOrigin(relayNodes)
  const selfName = useComputerName()
  const access = useHostAccess(host, updated, discoveredAccount)
  const displayName = markHidden(hostDisplayName(host))
  const dualRelay = hostHasDualRelay(host, mainRelayUrl, relayNodes)
  const [name, setName] = useState(host.deviceName)
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState<string | null>(null)
  const trimmed = name.trim()
  const valid = updated || (trimmed.length > 0 && [...trimmed].length <= DEVICE_NAME_CHARS)
  const submit = async (): Promise<void> => {
    if (!valid || busy || access.waiting || (access.checked && !access.ready)) return
    if (!updated && trimmed !== host.deviceName && !access.requested) {
      setBusy(true)
      const failed = await changeHost(t, host, () => window.kettu.hosts.rename(host.id, trimmed))
      setBusy(false)
      if (failed) return setError(failed)
    }
    if (access.checked) return access.send()
    onDone()
  }
  const summaryParts = [
    platformName(host.platform),
    host.version.trim() ? t('hosts.version', { version: host.version.trim() }) : null,
    routeText(t, host, mainRelayUrl, relayNodes),
    dualRelay ? t('hosts.via.dualRelayBadge') : null,
  ].filter((part): part is string => !!part)

  return (
    <form
      className="contents"
      onSubmit={(event) => {
        event.preventDefault()
        // Pressing Enter in the rename field must never request more permissions.
        if (!access.checked) void submit()
      }}
    >
      <SettingsDialogHeader
        title={
          title ??
          t(updated ? 'hosts.add.updated' : 'hosts.add.connectedTitle', { name: displayName })
        }
      />
      <SettingsDialogBody>
        <div className="k-inset kettu-sd__row kettu-sd__device">
          <DeviceTile large icon={<HostIcon platform={host.platform} />} />
          <span className="ui-sg-label">
            <b className="k-row-title">
              <span className="k-name">{displayName}</span>
              <Pill tone="success">{t('hosts.add.connectedPill')}</Pill>
            </b>
            <small>{summaryParts.join(' \u00b7 ')}</small>
          </span>
        </div>
        {updated ? (
          <p className="kettu-sd__text">{t('hosts.add.updatedBody', { name: displayName })}</p>
        ) : access.eligible ? (
          <HostAccessChoice access={access} disabled={busy} />
        ) : (
          <div className="k-inset k-inset--callout k-inset--info">
            <Icon icon={Shield01Icon} size={16} />
            <span>
              <Trans
                t={t}
                i18nKey="hosts.add.oneWayCallout"
                values={{ self: selfName, target: displayName }}
                components={{ strong: <strong /> }}
              />
            </span>
          </div>
        )}
        {note}
        {!updated && !access.requested && (
          <SettingsField
            label={t('hosts.add.nameLabel', { name: displayName })}
            htmlFor="host-device-name"
            hint={
              error ? (
                <span className="kettu-sd__error">{error}</span>
              ) : (
                t('hosts.add.nameHint', { name: displayName })
              )
            }
          >
            <input
              id="host-device-name"
              value={name}
              autoFocus
              disabled={busy}
              autoComplete="off"
              spellCheck={false}
              className={DIALOG_FIELD}
              aria-invalid={!valid || error !== null || undefined}
              onFocus={(event) => event.currentTarget.select()}
              onChange={(event) => {
                setName(event.target.value)
                setError(null)
              }}
            />
          </SettingsField>
        )}
      </SettingsDialogBody>
      <SettingsDialogFooter>
        <SetButton
          size="md"
          variant="primary"
          type={access.checked ? 'button' : 'submit'}
          onClick={access.checked ? () => void submit() : undefined}
          autoFocus={updated}
          disabled={!valid || busy || access.waiting || (access.checked && !access.ready)}
          icon={
            busy || access.waiting ? <TurnDots phase="working" className="size-3" /> : undefined
          }
        >
          {t(access.checked ? 'hosts.twoWay.request' : 'hosts.add.done')}
        </SetButton>
      </SettingsDialogFooter>
    </form>
  )
}
