// The main window's page for a computer's screen: the viewer with the way back to the hub, or where
// the screen went when a window of its own has it.

import { useEffect, useMemo, useState, type ReactNode } from 'react'
import { ArrowLeft01Icon, LinkSquare02Icon } from '@hugeicons/core-free-icons'
import { useTranslation } from 'react-i18next'
import type { RemoteDesktopRouteKind } from '@shared/remote-desktop'
import { isLocalHost } from '@shared/remote/address'
import { backTo } from '@renderer/app/history'
import { Icon } from '@renderer/components/affect/app-shell'
import { mainRelayOrigin, routeText } from '@renderer/features/settings/host-text'
import { useCaptioned, useCornered } from '@renderer/features/shell/corner'
import { SHEET_HEAD } from '@renderer/features/shell/sheet'
import { CaptionSpace, CornerControlsSpace } from '@renderer/features/shell/top-bar'
import { cn } from '@renderer/lib/utils'
import { useFleetUpdatesStore } from '@renderer/stores/fleet-updates'
import { useHostsStore } from '@renderer/stores/hosts'
import { remoteDesktopStop } from '@renderer/stores/remote-desktop-return'
import {
  forgetRemoteDesktopHost,
  remoteDesktopSessionKey,
  useRemoteDesktopSessionsStore,
} from '@renderer/stores/remote-desktop-sessions'
import {
  bringScreenBack,
  hasScreenWindows,
  moveScreenOut,
  showScreenWindow,
} from '@renderer/stores/screen-windows'
import {
  useScreenReturn,
  useScreenWindow,
  useScreenWindowOpening,
  useSmallScreen,
} from '@renderer/stores/screen-window-list'
import {
  guardViewChange,
  openRemoteDesktop,
  openRemoteDesktopHub,
  useViewStore,
} from '@renderer/stores/view'
import { runWithoutUnsavedGuard } from '@renderer/stores/unsaved-guard'
import { useWebHostStore } from '@renderer/stores/web-host'
import { RemoteDesktopViewer } from './remote-desktop-viewer'
import { preloadRemoteDesktopViews, transitionRemoteDesktopScreen } from './screen-transition'
import './remote-desktop-viewer.css'

// Leaving does not disconnect: the viewer's unmount pauses the picture and keeps the connection.
const navigateBackToHub = (): void =>
  backTo({ kind: 'remote-desktop-hub' }, () => openRemoteDesktopHub({ forceList: true }))

function BarStart({
  hostId,
  cornered,
  divided = true,
  animate = true,
}: {
  hostId: string | null
  cornered: boolean
  divided?: boolean
  animate?: boolean
}) {
  const { t } = useTranslation('remoteDesktop')
  const onBack = (): void => {
    if (animate) transitionRemoteDesktopScreen(hostId, navigateBackToHub)
    else navigateBackToHub()
  }
  return (
    <>
      {cornered && <CornerControlsSpace />}
      <div className="k-rd-header__start">
        <button
          type="button"
          className="k-rd-back-pill app-region-no-drag"
          aria-label={t('viewer.backToHubHint')}
          title={t('viewer.backToHubHint')}
          onClick={onBack}
        >
          <Icon icon={ArrowLeft01Icon} size={16} />
          <span>{t('title')}</span>
        </button>
        {divided && <i className="k-rd-div" aria-hidden />}
      </div>
    </>
  )
}

/** A screen that moved to its own window or is no longer available to this page. */
function ScreenAway({
  small,
  hostId,
  name,
  reason,
  barStart,
  barEnd,
  cornered,
}: {
  small?: { restore: () => void; ownWindow?: boolean }
  hostId: string | null
  name: string
  reason?: string
  barStart: ReactNode
  barEnd: ReactNode
  cornered: boolean
}) {
  const { t } = useTranslation('remoteDesktop')
  return (
    <div data-kettu-region="remote-desktop" className="k-rd-page">
      <header
        data-kettu-region="topbar"
        data-corner-head=""
        className={cn('k-rd-header app-region-drag', SHEET_HEAD)}
        data-cornered={cornered || undefined}
      >
        {barStart}
        <div className="k-rd-header__left">
          <span className="k-rd-host-name">{name}</span>
        </div>
        {barEnd}
      </header>
      <div className="k-rd-stage" data-away="">
        <div className="k-rd-away" role="status">
          <div className="k-rd-away__frame" aria-hidden>
            <Icon icon={LinkSquare02Icon} size={24} stroke={1.6} />
          </div>
          {small && !reason ? (
            <>
              <h2>{t('viewer.smallWindow.title')}</h2>
              <button type="button" className="k-rd-btn" data-v="primary" onClick={small.restore}>
                {t(small.ownWindow ? 'viewer.smallWindow.restore' : 'viewer.smallWindow.back')}
              </button>
            </>
          ) : (
            <>
              <h2>{reason ? t('viewer.disconnected') : t('viewer.ownWindow.title')}</h2>
              <p>{reason ?? t('viewer.ownWindow.summary', { host: name })}</p>
              {!reason && hostId !== null && (
                <div className="k-rd-empty__actions">
                  <button
                    type="button"
                    className="k-rd-btn"
                    onClick={() => bringScreenBack(hostId)}
                  >
                    {t('viewer.ownWindow.back')}
                  </button>
                  <button
                    type="button"
                    className="k-rd-btn"
                    data-v="primary"
                    onClick={() => showScreenWindow(hostId)}
                  >
                    {t('viewer.ownWindow.show')}
                  </button>
                </div>
              )}
            </>
          )}
        </div>
      </div>
    </div>
  )
}

export function RemoteDesktopPage({
  hostId,
  hostName,
}: {
  hostId: string | null
  hostName?: string
}) {
  const { t } = useTranslation('remoteDesktop')
  const { t: ts } = useTranslation('settings')
  const cornered = useCornered()
  const captioned = useCaptioned()
  const own = useScreenWindow(hostId)
  const small = useSmallScreen(hostId)
  const opening = useScreenWindowOpening(hostId)
  const returning = useScreenReturn(hostId)
  // A later list can restore the computer, but only the user can open a new viewer.
  const [stop, setStop] = useState(() => remoteDesktopStop(hostId))
  useEffect(() => {
    if (stop) return
    const check = () => {
      const reason = remoteDesktopStop(hostId)
      if (!reason) return
      forgetRemoteDesktopHost(hostId)
      setStop((previous) => previous ?? reason)
    }
    check()
    return hostId === null ? useWebHostStore.subscribe(check) : useHostsStore.subscribe(check)
  }, [hostId, stop])
  const movable = useRemoteDesktopSessionsStore((s) => {
    const session = s.byKey[remoteDesktopSessionKey(hostId)]
    return session?.phase === 'live' && session.ownLane
  })

  useEffect(() => {
    preloadRemoteDesktopViews()
  }, [])

  const desktopHost = useHostsStore((s) =>
    hostId ? (s.status?.hosts?.find((h) => h.id === hostId) ?? null) : null,
  )
  const relayNodes = useHostsStore((s) => s.status?.relayNodes ?? null)
  const webHost = useWebHostStore((s) => (hostId === null ? s.host : null))
  const connection = desktopHost?.connection ?? webHost?.connection
  const updating = useFleetUpdatesStore(
    (s) => hostId !== null && Boolean(s.restartSessions[hostId]),
  )
  const reconnectHint =
    connection?.state === 'offline' || connection?.state === 'connecting'
      ? (connection.closing ?? (updating ? 'updating' : 'offline'))
      : undefined
  const sessionRoute =
    desktopHost?.connection.state === 'online'
      ? routeText(ts, desktopHost, mainRelayOrigin(relayNodes), relayNodes)
      : undefined

  const displayName = hostName || desktopHost?.name || webHost?.name || t('title')
  const fallbackRouteKind: RemoteDesktopRouteKind = useMemo(() => {
    if (hostId !== null) {
      if (desktopHost?.ssh) return 'ssh'
      if (desktopHost?.connection.state === 'online') {
        if ('peer' in desktopHost.connection) return 'p2p'
        if ('address' in desktopHost.connection) {
          return isLocalHost(desktopHost.connection.address.host) ? 'lan-direct' : 'direct'
        }
        return desktopHost.connection.own ? 'own-relay' : 'relay'
      }
      return 'relay'
    }
    if (webHost?.connection.state === 'online') {
      if ('peer' in webHost.connection) return 'p2p'
      if ('address' in webHost.connection) {
        return isLocalHost(webHost.connection.address.host) ? 'lan-direct' : 'direct'
      }
      return webHost.connection.own ? 'own-relay' : 'relay'
    }
    return 'local'
  }, [hostId, desktopHost, webHost])

  const barEnd = captioned && <CaptionSpace />

  if (stop || small || (hostId !== null && own?.taken && !returning)) {
    const name = displayName
    const reason = !stop
      ? undefined
      : stop === 'unknown_host'
        ? ts('hosts.failed.unknown_host', { name })
        : stop === 'wrong_account' || stop === 'signed_out'
          ? ts(`hosts.state.relay.${stop}`)
          : ts(`hosts.page.${stop}.title`, { name })
    return (
      <ScreenAway
        reason={reason}
        small={
          small ??
          (own?.small && hostId !== null
            ? { restore: () => bringScreenBack(hostId), ownWindow: true }
            : undefined)
        }
        hostId={hostId}
        name={displayName}
        barStart={<BarStart hostId={hostId} cornered={cornered} divided={false} animate={false} />}
        barEnd={barEnd}
        cornered={cornered}
      />
    )
  }
  const move =
    hostId !== null && hasScreenWindows
      ? {
          icon: LinkSquare02Icon,
          label: opening ? t('viewer.ownWindow.opening') : t('viewer.ownWindow.open'),
          disabled: !movable || opening,
          busy: opening,
          run: () => moveScreenOut(hostId),
        }
      : undefined
  return (
    <RemoteDesktopViewer
      hostId={hostId}
      name={displayName}
      hostPlatform={desktopHost?.platform ?? webHost?.platform ?? undefined}
      routeKind={fallbackRouteKind}
      sessionRoute={sessionRoute}
      reconnectHint={reconnectHint}
      barStart={<BarStart hostId={hostId} cornered={cornered} />}
      barEnd={barEnd}
      cornered={cornered}
      attach={returning ?? undefined}
      move={move}
      split={hostId && move ? (index) => moveScreenOut(hostId, index) : undefined}
      smallWindow={{
        restore(show) {
          window.kettu.screenWindows?.showMain()
          guardViewChange(() => {
            if (show()) runWithoutUnsavedGuard(() => openRemoteDesktop(hostId, displayName))
          })
        },
        close() {
          const { main } = useViewStore.getState()
          if (main.kind === 'remote-desktop' && main.hostId === hostId)
            useViewStore.setState({ main: { kind: 'remote-desktop-hub' } })
        },
      }}
    />
  )
}

export default RemoteDesktopPage
