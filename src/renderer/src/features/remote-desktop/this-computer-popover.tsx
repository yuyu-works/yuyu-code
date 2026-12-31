// This computer's status pill in the Remote Desktop title bar and its settings popover.
// Shares settings keys, permission polling, and update paths with Settings › Remote access.

import { useState } from 'react'
import {
  ArrowDown01Icon,
  ComputerIcon,
  SmartPhone01Icon,
  Tick02Icon,
} from '@hugeicons/core-free-icons'
import { useTranslation } from 'react-i18next'
import { offersPrivacyScreen } from '@shared/remote-desktop-privacy'
import { remoteDesktopSwitch } from '@shared/remote-desktop'
import type {
  RemoteDesktopHostStatus,
  RemoteDesktopPermissionKind,
  RemoteDesktopQuality,
  RemoteDesktopSettings,
} from '@shared/remote-desktop'
import { Icon } from '@renderer/components/affect/app-shell'
import { Popover, PopoverContent, PopoverTrigger } from '@renderer/components/ui/popover'
import { Switch } from '@renderer/components/ui/switch'
import { toast } from '@renderer/components/ui/toast'
import { Segmented } from '@renderer/features/settings/segmented'
import { errorMessage } from '@renderer/lib/host'
import { permissionDescription } from '@renderer/lib/mac-permissions'
import { isMac, isWeb, isWindows, platform } from '@renderer/lib/platform'
import { useSettingsStore } from '@renderer/stores/settings'
import { openSettingsRow } from '@renderer/stores/view'
import { PrivacyControl } from './privacy-control'
import { usePrivacyInfo } from './use-privacy-info'
import { formatRemoteDesktopRequestError } from './viewer-error'
import {
  refreshRemoteDesktopHostStatus,
  disconnectLocalRemoteDesktopViewers,
} from './remote-desktop-client'
import {
  requestOwnRemoteDesktopPermission,
  saveOwnRemoteDesktopSettings,
  useOwnRemoteDesktopStatus,
} from './own-remote-desktop'

const QUALITIES: readonly RemoteDesktopQuality[] = ['smooth', 'auto', 'crisp', 'native']

function isMobileDeviceName(name: string | undefined): boolean {
  if (!name) return false
  return /iphone|ipad|phone|android|pixel|galaxy|huawei|xiaomi|oppo|vivo/i.test(name)
}

export function ThisComputerStatusButton({
  status: hubStatus,
  unknown = false,
}: {
  unknown?: boolean
  status: RemoteDesktopHostStatus | null
}) {
  const { t } = useTranslation('remoteDesktop')
  const { t: ts } = useTranslation('settings')
  const { t: tc } = useTranslation('common')
  const [open, setOpen] = useState(false)
  const [disconnecting, setDisconnecting] = useState(false)
  const [requestingPerm, setRequestingPerm] = useState<RemoteDesktopPermissionKind | null>(null)

  const allowed = useSettingsStore((s) => remoteDesktopSwitch(s.loaded ? s.settings : undefined))
  const rdSettings = useSettingsStore((s) => s.settings.remoteDesktop)
  const remoteEnabled = useSettingsStore((s) => s.settings.remote.enabled)
  const allowRemoteAgent = useSettingsStore(
    (s) => s.settings.computerUse.allowRemoteAgentAutomation,
  )
  const updateLocalSettings = useSettingsStore((s) => s.update)

  // While the popover is open, actively poll macOS permissions just like Settings › Remote access.
  const [polledStatus, setPolledStatus] = useOwnRemoteDesktopStatus(open && !isWeb && isMac)
  const status = (open && polledStatus) || hubStatus
  const privacyEnabled = !isWeb && offersPrivacyScreen(platform)
  const privacy = usePrivacyInfo(
    privacyEnabled && open && allowed === true && status?.installed !== false,
  )

  if (isWeb || (!isMac && !isWindows)) return null

  const machineKey = isMac ? 'mac' : 'pc'
  const noProgram = status !== null && !status.installed
  const enabled = allowed === true && !noProgram
  const viewerCount = status?.viewerCount ?? 0
  const activeController = status?.activeController ?? null
  const failed = unknown && !status
  const checking = allowed === undefined || (enabled && !status && !failed)
  const pendingLabel = failed ? t('hub.out.unknown') : checking ? t('entry.checking') : null
  const missingScreen = isMac && enabled && status !== null && !status.permissions.screenRecording
  const missingAccessibility =
    isMac && enabled && status !== null && !status.permissions.accessibility
  const missingPermissions = isMac && enabled && status !== null && !status.permissionsReady

  const buttonTone: 'on' | 'off' | 'warn' | 'live' =
    viewerCount > 0
      ? 'live'
      : !enabled || !remoteEnabled
        ? 'off'
        : missingPermissions || failed
          ? 'warn'
          : 'on'

  const buttonLabel =
    pendingLabel && !viewerCount
      ? pendingLabel
      : noProgram && !viewerCount
        ? t('hub.local.unavailable')
        : buttonTone === 'live'
          ? activeController
            ? t(`hub.own.controlling.${machineKey}`, { device: activeController.deviceName })
            : t(`hub.own.connectedCount.${machineKey}`, { count: viewerCount })
          : buttonTone === 'warn'
            ? t(`hub.own.missingPermissions.${machineKey}`)
            : buttonTone === 'off'
              ? t(`hub.own.off.${machineKey}`)
              : t(`hub.own.on.${machineKey}`)

  const allowDesc = pendingLabel
    ? pendingLabel
    : noProgram
      ? ts('remote.remoteDesktop.noProgram')
      : !enabled
        ? t('hub.own.allowOffDesc')
        : !remoteEnabled
          ? ts('remote.remoteDesktop.needsRemote')
          : missingScreen && missingAccessibility
            ? t('hub.own.missingBothDesc')
            : missingScreen
              ? t('hub.own.missingScreenDesc')
              : missingAccessibility
                ? t('hub.own.missingAccessibilityDesc')
                : t('hub.own.allowOnDesc')

  const updateRd = (patch: Partial<RemoteDesktopSettings>): void => {
    void saveOwnRemoteDesktopSettings(patch)
      .then(() => refreshRemoteDesktopHostStatus(null))
      .catch((error: unknown) => toast(errorMessage(error), undefined, { tone: 'warning' }))
  }

  const refreshLocal = async () => {
    const next = await refreshRemoteDesktopHostStatus(null)
    setPolledStatus(next)
    return next
  }

  const handleDisconnectAll = async (): Promise<void> => {
    setDisconnecting(true)
    try {
      await disconnectLocalRemoteDesktopViewers(
        t,
        (message) => toast(message, undefined, { tone: 'warning' }),
        { refresh: refreshLocal },
      )
    } finally {
      setDisconnecting(false)
    }
  }

  const handleRequestPermission = async (kind: RemoteDesktopPermissionKind): Promise<void> => {
    setRequestingPerm(kind)
    try {
      const next = await requestOwnRemoteDesktopPermission(kind)
      setPolledStatus(next)
      void refreshRemoteDesktopHostStatus(null)
    } catch (error) {
      toast(formatRemoteDesktopRequestError(error, t), undefined, { tone: 'warning' })
    } finally {
      setRequestingPerm(null)
    }
  }

  const qualityOptions = QUALITIES.map((quality) => ({
    value: quality,
    label: ts(`remote.remoteDesktop.quality.${quality}`),
  }))
  const otherViewers = activeController ? Math.max(0, viewerCount - 1) : 0

  return (
    <Popover
      open={open}
      onOpenChange={(next) => {
        setOpen(next)
        if (!next) setPolledStatus(null)
      }}
    >
      <PopoverTrigger
        render={
          <button
            type="button"
            className="k-rd-own app-region-no-drag"
            data-k={buttonTone}
            aria-label={buttonLabel}
            title={buttonLabel}
          />
        }
      >
        <span className="k-rd-cut">{buttonLabel}</span>
        <Icon icon={ArrowDown01Icon} size={12} stroke={2.2} />
      </PopoverTrigger>

      <PopoverContent
        align="end"
        side="bottom"
        sideOffset={8}
        className="k-rd-pop"
        aria-label={t(`hub.own.dialogLabel.${machineKey}`)}
      >
        {viewerCount > 0 && (
          <div className="k-rd-pop__row k-rd-pop__guest">
            <Icon
              icon={
                isMobileDeviceName(activeController?.deviceName) ? SmartPhone01Icon : ComputerIcon
              }
              size={20}
              stroke={1.7}
            />
            <span className="k-rd-pop__text">
              <strong className="k-rd-pop__guest-title">
                {activeController
                  ? t('hub.own.guestControlling', { device: activeController.deviceName })
                  : t('hub.own.guestConnected', { count: viewerCount })}
              </strong>
              {!activeController && <small>{t('viewer.readOnlyHint')}</small>}
              <small>{t('hub.local.activeNotice')}</small>
              {otherViewers > 0 && (
                <small>{t('hub.own.otherViewers', { count: otherViewers })}</small>
              )}
            </span>
            <button
              type="button"
              className="k-rd-btn"
              data-v="danger"
              disabled={disconnecting}
              onClick={() => void handleDisconnectAll()}
            >
              {t('hub.local.disconnectAll')}
            </button>
          </div>
        )}

        <div className="k-rd-pop__row k-rd-pop__row--tall">
          <span className="k-rd-pop__text">
            <span>{t('hub.own.allow')}</span>
            <small>{allowDesc}</small>
            {failed && (
              <button type="button" className="k-rd-btn" onClick={() => void refreshLocal()}>
                {tc('actions.retry')}
              </button>
            )}
          </span>
          <Switch
            aria-label={t('hub.own.allow')}
            checked={enabled}
            disabled={noProgram || allowed === undefined}
            onCheckedChange={(on) => updateRd({ enabled: on })}
          />
        </div>

        <div className="k-rd-pop__row k-rd-pop__row--tall">
          <span className="k-rd-pop__text">
            <span>{t('hub.own.allowAgent')}</span>
            <small>{t('hub.local.allowRemoteAgentDesc')}</small>
          </span>
          <Switch
            aria-label={t('hub.own.allowAgent')}
            checked={allowRemoteAgent}
            disabled={allowed === undefined}
            onCheckedChange={(on) => {
              void updateLocalSettings({
                computerUse: { allowRemoteAgentAutomation: on },
              }).catch((error: unknown) =>
                toast(errorMessage(error), undefined, { tone: 'warning' }),
              )
            }}
          />
        </div>

        {enabled && (
          <>
            <div className="k-rd-pop__row k-rd-pop__quality">
              <span>{t('hub.own.quality')}</span>
              <Segmented<RemoteDesktopQuality>
                size="md"
                fullWidth
                label={t('hub.own.quality')}
                value={rdSettings.defaultQuality}
                options={qualityOptions}
                onChange={(defaultQuality) => updateRd({ defaultQuality })}
              />
            </div>

            <div className="k-rd-pop__row">
              <span className="k-rd-pop__text">{ts('remote.remoteDesktop.lock.name')}</span>
              <Switch
                aria-label={ts('remote.remoteDesktop.lock.name')}
                checked={rdSettings.autoLockOnDisconnect}
                onCheckedChange={(autoLockOnDisconnect) => updateRd({ autoLockOnDisconnect })}
              />
            </div>

            <div className="k-rd-pop__row">
              <span className="k-rd-pop__text">{ts('remote.remoteDesktop.clipboard.name')}</span>
              <Switch
                aria-label={ts('remote.remoteDesktop.clipboard.name')}
                checked={rdSettings.shareClipboard}
                onCheckedChange={(shareClipboard) => updateRd({ shareClipboard })}
              />
            </div>

            <div className="k-rd-pop__row">
              <span className="k-rd-pop__text">{ts('remote.remoteDesktop.modifiers.name')}</span>
              <Switch
                aria-label={ts('remote.remoteDesktop.modifiers.name')}
                checked={rdSettings.smartModifierMap}
                onCheckedChange={(smartModifierMap) => updateRd({ smartModifierMap })}
              />
            </div>

            {privacyEnabled && privacy.supported && (
              <div className="k-rd-pop__row k-rd-pop__quality kettu-sd">
                <PrivacyControl text={ts('remote.remoteDesktop.privacy.name')} {...privacy} />
              </div>
            )}
            {isMac && (
              <>
                <PermissionRow
                  label={t('hub.own.screenRecording')}
                  description={permissionDescription(
                    ts('remote.remoteDesktop.screenRecording.description'),
                    'screen-recording',
                    status?.permissions.screenRecording === true,
                  )}
                  granted={status?.permissions.screenRecording === true}
                  busy={requestingPerm !== null || checking}
                  onGrant={() => void handleRequestPermission('screenRecording')}
                />
                <PermissionRow
                  label={t('hub.own.accessibility')}
                  description={permissionDescription(
                    ts('remote.remoteDesktop.accessibility.description'),
                    'accessibility',
                    status?.permissions.accessibility === true,
                  )}
                  granted={status?.permissions.accessibility === true}
                  busy={requestingPerm !== null || checking}
                  onGrant={() => void handleRequestPermission('accessibility')}
                />
              </>
            )}
          </>
        )}
        <div className="k-rd-pop__row">
          <span>{t(isMac ? 'hub.local.allowMac' : 'hub.local.allowOther')}</span>
          <button
            type="button"
            className="k-rd-btn"
            onClick={() => {
              setOpen(false)
              setPolledStatus(null)
              openSettingsRow('remote', null, 'remote-desktop')
            }}
          >
            {t('hub.local.manage')}
          </button>
        </div>
      </PopoverContent>
    </Popover>
  )
}

function PermissionRow({
  label,
  description,
  granted,
  busy,
  onGrant,
}: {
  label: string
  description: string
  granted: boolean
  busy: boolean
  onGrant: () => void
}) {
  const { t } = useTranslation('remoteDesktop')
  return (
    <div className="k-rd-pop__row">
      <span className="k-rd-pop__text">
        {label}
        {!granted && <small>{description}</small>}
      </span>
      {granted ? (
        <span className="k-rd-ok">
          <Icon icon={Tick02Icon} size={14} stroke={2.2} />
          <span>{t('hub.own.granted')}</span>
        </span>
      ) : (
        <button
          type="button"
          className="k-rd-btn"
          disabled={busy}
          aria-label={`${t('hub.own.grant')} ${label}`}
          onClick={onGrant}
        >
          {t('hub.own.grant')}
        </button>
      )}
    </div>
  )
}
