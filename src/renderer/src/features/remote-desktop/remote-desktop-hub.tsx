// Unified Remote Desktop hub page:
// Each reachable computer is its screen in a concentric mat with one metadata/action line below;
// the entire connection lifecycle (connecting, paused with countdown ring, in its own window,
// agent operating, P2P-needed, error) stays on that card. This computer's host status and settings
// live in the title-bar popover.

import { useEffect, useId, useMemo, useRef, useState } from 'react'
import {
  Alert02Icon,
  ArrowReloadHorizontalIcon,
  ArrowRight01Icon,
  ComputerIcon,
  FullScreenIcon,
  LinkSquare02Icon,
  PlayIcon,
  PlusSignIcon,
} from '@hugeicons/core-free-icons'
import { useTranslation } from 'react-i18next'
import {
  REMOTE_DESKTOP_IDLE_SUSPEND_MS,
  type RemoteDesktopAgentOperator,
  type RemoteDesktopHostStatus,
  type RemoteDesktopRouteKind,
} from '@shared/remote-desktop'
import { isLocalHost } from '@shared/remote/address'
import { hasRelayRegionChoice, isHostOnCommunityRelay } from '@shared/remote/relay-ui-model'
import { localizedRegionName } from '@shared/remote/relay-regions'
import { productName } from '@shared/yuyu/brand-text'
import { Icon } from '@renderer/components/affect/app-shell'
import { SystemLogo } from '@renderer/components/system-logo'
import { toast } from '@renderer/components/ui/toast'
import { errorMessage } from '@renderer/lib/host'
import { Tooltip, TooltipContent, TooltipTrigger } from '@renderer/components/ui/tooltip'
import { AddHostDialog } from '@renderer/features/settings/host-add'
import { connectionText, mainRelayOrigin, routeName } from '@renderer/features/settings/host-text'
import { HostIcon } from '@renderer/features/settings/remote-parts'
import { relayLatencyTier } from '@renderer/features/settings/relay-latency'
import { useRemoteDesktopNodes } from '@renderer/features/settings/use-sponsor-nodes'
import { systemLogoOf } from '@renderer/features/settings/remote-text'
import { usePhoneWindow } from '@renderer/features/shell/narrow'
import { BarRoom, PageHead } from '@renderer/features/shell/top-bar'
import { isMac, isWeb, isWindows, multiHost } from '@renderer/lib/platform'
import { useNow, useSeconds } from '@renderer/lib/use-now'
import { isHostOnline, useHostsStore, useOtherHosts, type OtherHost } from '@renderer/stores/hosts'
import {
  connectRemoteDesktopSession,
  disconnectRemoteDesktopSession,
  isRemoteDesktopSessionAlive,
  remoteDesktopRouteCopyKey,
  remoteDesktopSessionKey,
  useRemoteDesktopSessionsStore,
  type RemoteDesktopLastConnection,
  type RemoteDesktopSessionSnapshot,
} from '@renderer/stores/remote-desktop-sessions'
import {
  useScreenWindow,
  useSmallScreen,
  useScreenWindowOpening,
  useScreenWindowsStore,
} from '@renderer/stores/screen-window-list'
import {
  cancelOpenScreenInOwnWindow,
  hasScreenWindows,
  openScreenInOwnWindow,
  showScreenWindow,
} from '@renderer/stores/screen-windows'
import { openRemoteDesktop, openSettingsRow } from '@renderer/stores/view'
import { useWebHostStore } from '@renderer/stores/web-host'
import {
  refreshRemoteDesktopHostStatus,
  retainRemoteDesktopStatusSubscription,
  useCachedRemoteDesktopStatuses,
  useRemoteDesktopHostStatus,
  useUnknownRemoteDesktopHosts,
} from './remote-desktop-client'
import { CardFailure, RelayConsent } from './hub-connection'
import { isConnectingPhase, useConnectingCards } from './use-connecting-cards'
import { preloadRemoteDesktopViews, transitionRemoteDesktopScreen } from './screen-transition'
import { ThisComputerStatusButton } from './this-computer-popover'
import './remote-desktop-hub.css'

const RING_RADIUS = 29
const RING_CIRCUMFERENCE = 2 * Math.PI * RING_RADIUS

interface HubComputer {
  key: string
  hostId: string | null
  name: string
  platform: string
  online: boolean
  routeLabel: string
  fallbackRouteKind: RemoteDesktopRouteKind
  communityRelayOnly: boolean
  status: RemoteDesktopHostStatus | null
  unknown: boolean
  session: RemoteDesktopSessionSnapshot | null
  offlineReason: string | null
}

function wireOsOf(platform: string): 'apple' | 'windows' | null {
  const logo = systemLogoOf(platform)
  if (logo === 'apple' || logo === 'windows') return logo
  return null
}

function routeKindOfHost(host: OtherHost): RemoteDesktopRouteKind {
  if (host.ssh) return 'ssh'
  if (host.connection.state === 'online') {
    if ('peer' in host.connection) return 'p2p'
    if ('address' in host.connection) {
      return isLocalHost(host.connection.address.host) ? 'lan-direct' : 'direct'
    }
    return host.connection.own ? 'own-relay' : 'relay'
  }
  return 'relay'
}

function formatCountdown(
  expiresAt: number | null,
  now: number,
): {
  text: string
  dashOffset: number
} {
  const remainingMs = expiresAt ? Math.max(0, expiresAt - now) : 0
  const maxSec = Math.round(REMOTE_DESKTOP_IDLE_SUSPEND_MS / 1000)
  const sec = Math.min(maxSec, Math.max(0, Math.ceil(remainingMs / 1000)))
  const min = Math.floor(sec / 60)
  const rem = sec % 60
  const fraction = Math.min(1, Math.max(0, (sec * 1000) / REMOTE_DESKTOP_IDLE_SUSPEND_MS))
  return {
    text: `${min}:${String(rem).padStart(2, '0')}`,
    dashOffset: RING_CIRCUMFERENCE * (1 - fraction),
  }
}

function PausedOverlay({ expiresAt, iconSize }: { expiresAt: number | null; iconSize: number }) {
  const { t } = useTranslation('remoteDesktop')
  const countdown = formatCountdown(expiresAt, useSeconds())
  return (
    <>
      <span className="k-rd-knob">
        <svg viewBox="0 0 60 60" aria-hidden>
          <circle cx="30" cy="30" r={RING_RADIUS} />
          <circle
            cx="30"
            cy="30"
            r={RING_RADIUS}
            strokeDasharray={RING_CIRCUMFERENCE}
            strokeDashoffset={countdown.dashOffset}
          />
        </svg>
        <Icon icon={PlayIcon} size={iconSize} stroke={1.7} />
      </span>
      <span>{t('hub.pausedOverlay', { time: countdown.text })}</span>
    </>
  )
}

function formatClockTime(timestamp: number, now: number, locale: string): string {
  const date = new Date(timestamp)
  const current = new Date(now)
  const sameDay =
    date.getFullYear() === current.getFullYear() &&
    date.getMonth() === current.getMonth() &&
    date.getDate() === current.getDate()
  const hh = String(date.getHours()).padStart(2, '0')
  const mm = String(date.getMinutes()).padStart(2, '0')
  if (sameDay) return `${hh}:${mm}`
  const monthDay = new Intl.DateTimeFormat(locale, { month: 'short', day: 'numeric' }).format(date)
  return `${monthDay} ${hh}:${mm}`
}

function formatLastDuration(
  durationMs: number,
  t: ReturnType<typeof useTranslation<'remoteDesktop'>>['t'],
): string {
  const totalSec = Math.max(1, Math.round(durationMs / 1000))
  if (totalSec < 60) return t('hub.duration.seconds', { count: totalSec })
  const totalMin = Math.floor(totalSec / 60)
  const remSec = totalSec % 60
  if (totalMin < 60) {
    return remSec > 0
      ? t('hub.duration.minutesSeconds', { minutes: totalMin, seconds: remSec })
      : t('hub.duration.minutes', { count: totalMin })
  }
  const hours = Math.floor(totalMin / 60)
  const remMin = totalMin % 60
  return remMin > 0
    ? t('hub.duration.hoursMinutes', { hours, minutes: remMin })
    : t('hub.duration.hours', { count: hours })
}

function formatLastConnectionText(
  last: RemoteDesktopLastConnection | null,
  now: number,
  t: ReturnType<typeof useTranslation<'remoteDesktop'>>['t'],
  locale: string,
): string | null {
  if (!last) return null
  const time = formatClockTime(last.endedAt, now, locale)
  const duration = formatLastDuration(Math.max(1_000, last.endedAt - last.startedAt), t)
  return t('hub.lastConnection', { time, duration })
}

/** Catch up on changes since the sidebar read, once per host on entry or reconnection. */
function PairedHostStatus({ hostId }: { hostId: string }) {
  useEffect(() => {
    const release = retainRemoteDesktopStatusSubscription(hostId)
    void refreshRemoteDesktopHostStatus(hostId)
    return release
  }, [hostId])
  return null
}

export function RemoteDesktopHub() {
  const { t, i18n } = useTranslation(['remoteDesktop', 'sidebar', 'common'])
  const { t: ts } = useTranslation('settings')
  const phone = usePhoneWindow()
  const watchCard = useConnectingCards()
  const desktopNodes = useRemoteDesktopNodes()
  const hasDesktopNodes = desktopNodes.length > 0
  const recentActivity = useRemoteDesktopSessionsStore((s) => s.recentActivity)
  const otherHosts = useOtherHosts()
  const relayNodes = useHostsStore((s) => s.status?.relayNodes ?? null)
  const webHost = useWebHostStore((s) => (isWeb ? s.host : null))
  const cachedStatuses = useCachedRemoteDesktopStatuses()
  const unknownHosts = useUnknownRemoteDesktopHosts()
  const sessionsByKey = useRemoteDesktopSessionsStore((s) => s.byKey)
  const screenWindows = useScreenWindowsStore((s) => s.windows)
  const openingWindows = useScreenWindowsStore((s) => s.opening)

  const canShowLocalHost = !isWeb && (isMac || isWindows)
  const { status: localStatus, unknown: localUnknown } = useRemoteDesktopHostStatus(
    null,
    isWeb ? webHost?.connection.state === 'online' : canShowLocalHost,
  )

  const [measuring, setMeasuring] = useState(false)
  const measure = async () => {
    setMeasuring(true)
    try {
      await window.kettu.hosts.measureRelays()
    } catch (error) {
      toast(errorMessage(error), undefined, { tone: 'warning' })
    } finally {
      setMeasuring(false)
    }
  }
  const regionChoice = hasRelayRegionChoice(relayNodes?.official ?? [])
  const [refreshing, setRefreshing] = useState(false)
  const [addOpen, setAddOpen] = useState(false)
  const pendingPageKeyRef = useRef<string | null>(null)
  const addBtnRef = useRef<HTMLButtonElement | null>(null)
  const spinTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null)

  useEffect(() => {
    preloadRemoteDesktopViews()
  }, [])

  const onlineHostIds = (webHost ? [] : otherHosts)
    .filter((host) => isHostOnline(host.connection))
    .map((host) => host.id)

  useEffect(
    () => () => {
      if (spinTimerRef.current) clearTimeout(spinTimerRef.current)
    },
    [],
  )

  // Open the viewer with the shared screen expansion as soon as a card-initiated connect goes live.
  useEffect(() => {
    const stop = useRemoteDesktopSessionsStore.subscribe((state) => {
      const key = pendingPageKeyRef.current
      if (!key) return
      const session = state.byKey[key]
      if (!session) return
      if (session.phase === 'live') {
        pendingPageKeyRef.current = null
        const { hostId, hostName } = session
        transitionRemoteDesktopScreen(hostId, () => openRemoteDesktop(hostId, hostName))
      } else if (session.phase === 'error' || session.phase === 'closed') {
        pendingPageKeyRef.current = null
      }
    })
    return () => {
      pendingPageKeyRef.current = null
      stop()
    }
  }, [])

  const now = useNow()

  // Build normalized computer list (filtering confirmed headless daemons) and split into
  // reachable screens vs quiet unreachable lines.
  const { reachable, unreachable, omitted } = useMemo(() => {
    const items: HubComputer[] = []
    let omitted = 0

    if (webHost) {
      const key = remoteDesktopSessionKey(null)
      const conn = webHost.connection
      const online = conn.state === 'online'
      const fallbackRouteKind: RemoteDesktopRouteKind =
        conn.state !== 'online'
          ? 'relay'
          : 'peer' in conn
            ? 'p2p'
            : 'address' in conn
              ? isLocalHost(conn.address.host)
                ? 'lan-direct'
                : 'direct'
              : conn.own
                ? 'own-relay'
                : 'relay'
      items.push({
        key,
        hostId: null,
        name: webHost.name,
        platform: webHost.platform ?? '',
        online,
        routeLabel: t(remoteDesktopRouteCopyKey(fallbackRouteKind, false)),
        fallbackRouteKind,
        communityRelayOnly: false,
        status: localStatus,
        unknown: localUnknown,
        session: sessionsByKey[key] ?? null,
        offlineReason: online
          ? null
          : conn.state === 'stopped'
            ? ts(
                conn.reason === 'update_client'
                  ? 'hosts.web.outdated.state'
                  : `hosts.state.${conn.reason}`,
              )
            : t('entry.offlineHint'),
      })
    } else {
      const mainOrigin = mainRelayOrigin(relayNodes)
      for (const host of otherHosts) {
        const status = cachedStatuses[host.id] ?? null
        const away = !isHostOnline(host.connection)
        const key = remoteDesktopSessionKey(host.id)
        const communityRelayOnly =
          !away && !hasDesktopNodes && isHostOnCommunityRelay(host, relayNodes, mainOrigin)
        items.push({
          key,
          hostId: host.id,
          name: host.name,
          platform: host.platform,
          online: !away,
          routeLabel: away ? '' : routeName(ts, host, relayNodes),
          fallbackRouteKind: routeKindOfHost(host),
          communityRelayOnly,
          status,
          unknown: unknownHosts.has(host.id),
          session: sessionsByKey[key] ?? null,
          offlineReason: away ? connectionText(ts, host, now) : null,
        })
      }
    }

    const up: HubComputer[] = []
    const out: HubComputer[] = []
    for (const item of items) {
      const session = item.session
      const alive = session !== null && isRemoteDesktopSessionAlive(session.phase)
      const inWindow =
        item.hostId !== null && screenWindows.some((w) => w.hostId === item.hostId && w.taken)
      const openingWin = item.hostId !== null && openingWindows[item.hostId] === true
      const ready = Boolean(
        item.online &&
        item.status?.supported &&
        item.status.installed &&
        item.status.enabled &&
        item.status.permissionsReady,
      )
      if (ready || alive || inWindow || openingWin) up.push(item)
      else if (item.status && !item.status.supported) omitted++
      else out.push(item)
    }

    up.sort((a, b) => a.name.localeCompare(b.name))
    out.sort((a, b) => a.name.localeCompare(b.name))
    return { reachable: up, unreachable: out, omitted }
  }, [
    webHost,
    localStatus,
    localUnknown,
    otherHosts,
    cachedStatuses,
    unknownHosts,
    sessionsByKey,
    screenWindows,
    openingWindows,
    relayNodes,
    hasDesktopNodes,
    now,
    t,
    ts,
  ])

  const handleRefresh = (): void => {
    setRefreshing(true)
    if (spinTimerRef.current) clearTimeout(spinTimerRef.current)
    const tasks: Promise<unknown>[] = []
    if (isWeb) {
      if (webHost?.connection.state === 'online') tasks.push(refreshRemoteDesktopHostStatus(null))
    } else if (canShowLocalHost) {
      tasks.push(refreshRemoteDesktopHostStatus(null))
    }
    for (const hostId of onlineHostIds) tasks.push(refreshRemoteDesktopHostStatus(hostId))
    const minSpin = new Promise((resolve) => {
      spinTimerRef.current = setTimeout(resolve, 520)
    })
    void Promise.allSettled([...tasks, minSpin]).finally(() => setRefreshing(false))
  }

  const disconnect = (hostId: string | null) => {
    if (hostId) window.kettu.displayWindows?.send({ type: 'disconnect', hostId })
    disconnectRemoteDesktopSession(hostId, 'user')
  }

  const handleConnectCard = (item: HubComputer): void => {
    const inWindow =
      item.hostId !== null && screenWindows.some((w) => w.hostId === item.hostId && w.taken)
    if (inWindow && item.hostId !== null) {
      showScreenWindow(item.hostId)
      return
    }
    const phase = item.session?.phase
    if (
      phase === 'paused' ||
      phase === 'live' ||
      phase === 'reconnecting' ||
      phase === 'reconnecting-p2p'
    ) {
      transitionRemoteDesktopScreen(item.hostId, () => openRemoteDesktop(item.hostId, item.name))
      return
    }
    if (isConnectingPhase(phase)) return
    pendingPageKeyRef.current = item.key
    connectRemoteDesktopSession(item.hostId, item.name, {
      intent: 'page',
      bypassP2pBackoff: true,
    })
    watchCard(item.hostId, item.name)
  }

  const handleCancelCard = (item: HubComputer): void => {
    if (pendingPageKeyRef.current === item.key) pendingPageKeyRef.current = null
    if (item.hostId !== null && openingWindows[item.hostId]) {
      cancelOpenScreenInOwnWindow(item.hostId)
      return
    }
    disconnectRemoteDesktopSession(item.hostId, 'user')
  }

  const handleOpenInWindow = (item: HubComputer): void => {
    if (item.hostId === null || !hasScreenWindows) return
    if (pendingPageKeyRef.current === item.key) pendingPageKeyRef.current = null
    openScreenInOwnWindow(item.hostId, item.name, item.fallbackRouteKind)
    watchCard(item.hostId, item.name)
  }

  const tools = (
    <span className="k-rd-tools">
      <ThisComputerStatusButton status={localStatus} unknown={localUnknown} />
      <Tooltip>
        <TooltipTrigger
          render={
            <button
              type="button"
              className="k-rd-ghost app-region-no-drag"
              data-busy={refreshing || undefined}
              aria-label={t('hub.refresh')}
              onClick={handleRefresh}
            />
          }
        >
          <Icon icon={ArrowReloadHorizontalIcon} size={16} />
        </TooltipTrigger>
        <TooltipContent side="bottom">{t('hub.refresh')}</TooltipContent>
      </Tooltip>
      {multiHost && (
        <Tooltip>
          <TooltipTrigger
            render={
              <button
                ref={addBtnRef}
                type="button"
                className="k-rd-ghost app-region-no-drag"
                aria-label={t('hub.addComputer')}
                onClick={() => setAddOpen(true)}
              />
            }
          >
            <Icon icon={PlusSignIcon} size={16} />
          </TooltipTrigger>
          <TooltipContent side="bottom">{t('hub.addComputer')}</TooltipContent>
        </Tooltip>
      )}
    </span>
  )
  const hasAnyComputer = reachable.length > 0 || unreachable.length > 0
  const singleReachable = reachable.length === 1

  return (
    <div data-kettu-region="remote-desktop" className="k-rd-hub">
      {onlineHostIds.map((hostId) => (
        <PairedHostStatus key={hostId} hostId={hostId} />
      ))}
      <PageHead page="remoteDesktop" title={t('title')}>
        <BarRoom />
        {tools}
      </PageHead>

      <div className="k-rd-hub__scroll">
        <div className="k-rd-hub__col">
          {phone && (
            <div className="k-rd-phone-head">
              <h1>{t('title')}</h1>
              {tools}
            </div>
          )}

          {isWeb && omitted > 0 ? (
            <div className="k-rd-none">{t('viewer.errors.host_unsupported')}</div>
          ) : !hasAnyComputer ? (
            <EmptyState onAdd={multiHost ? () => setAddOpen(true) : undefined} />
          ) : (
            <>
              {reachable.length === 1 ? (
                <ComputerCard
                  key={reachable[0]!.key}
                  item={reachable[0]!}
                  big={singleReachable}
                  now={now}
                  locale={i18n.language}
                  onConnect={() => handleConnectCard(reachable[0]!)}
                  onCancel={() => handleCancelCard(reachable[0]!)}
                  onOpenWindow={() => handleOpenInWindow(reachable[0]!)}
                  onDisconnect={() => disconnect(reachable[0]!.hostId)}
                />
              ) : reachable.length > 1 ? (
                <div className="k-rd-grid">
                  {reachable.map((item) => (
                    <ComputerCard
                      key={item.key}
                      item={item}
                      big={false}
                      now={now}
                      locale={i18n.language}
                      onConnect={() => handleConnectCard(item)}
                      onCancel={() => handleCancelCard(item)}
                      onOpenWindow={() => handleOpenInWindow(item)}
                      onDisconnect={() => disconnect(item.hostId)}
                    />
                  ))}
                </div>
              ) : null}

              {unreachable.length > 0 && (
                <div className="k-rd-out">
                  {unreachable.map((item) => (
                    <UnreachableRow key={item.key} item={item} />
                  ))}
                </div>
              )}
            </>
          )}
          {!isWeb && omitted > 0 && (
            <p className="text-caption text-secondary">
              {t('hub.hosts.headlessOmitted', { count: omitted })}
            </p>
          )}
          {hasDesktopNodes && (
            <details className="k-rd-details">
              <summary>
                <Icon icon={ArrowRight01Icon} size={14} />
                {t('viewer.route.rd-relay')}
              </summary>
              <div aria-live="polite">
                {desktopNodes.map((node) => (
                  <div className="k-rd-detail" key={node.id}>
                    <span>
                      {localizedRegionName(node.name, node.names, i18n.language) || node.id}
                    </span>
                    <span>
                      {relayLatencyTier(node.rtt) && node.rtt !== null
                        ? ts('remote.relay.rtt', { ms: Math.round(node.rtt) })
                        : t('viewer.hud.na')}
                    </span>
                  </div>
                ))}
              </div>
              <div className="flex flex-wrap gap-2">
                <button
                  type="button"
                  className="k-rd-btn"
                  disabled={measuring}
                  onClick={() => void measure()}
                >
                  {measuring ? ts('hosts.relayNodes.probing') : ts('remote.relay.measure')}
                </button>
                <button
                  type="button"
                  className="k-rd-btn"
                  onClick={() =>
                    openSettingsRow(
                      'remote',
                      null,
                      regionChoice ? 'relay-nodes' : 'relay-overrides',
                    )
                  }
                >
                  {regionChoice ? ts('hosts.relayNodes.group') : ts('remote.relay.overrides.name')}
                </button>
              </div>
            </details>
          )}
          {recentActivity.length > 0 && (
            <details className="k-rd-details">
              <summary>
                <Icon icon={ArrowRight01Icon} size={14} />
                {t('hub.activity.title')}
              </summary>
              {recentActivity.map((item) => (
                <div key={item.id} className="k-rd-detail">
                  <span>
                    {[
                      item.hostName,
                      item.nodeName
                        ? t('viewer.relay.via', { node: item.nodeName })
                        : item.routeKind && t(remoteDesktopRouteCopyKey(item.routeKind, true)),
                      item.status === 'paused'
                        ? t('hub.state.paused')
                        : item.status === 'live'
                          ? t('hub.state.live')
                          : item.closeReason === 'idle_timeout'
                            ? t('hub.activity.idleEnded')
                            : t('hub.activity.ended'),
                    ]
                      .filter(Boolean)
                      .join(' · ')}
                  </span>
                  <span>{formatLastDuration((item.endedAt ?? now) - item.startedAt, t)}</span>
                </div>
              ))}
            </details>
          )}
        </div>
      </div>

      {multiHost && (
        <AddHostDialog open={addOpen} onOpenChange={setAddOpen} finalFocus={addBtnRef} />
      )}
    </div>
  )
}

function ComputerCard({
  item,
  big,
  now,
  locale,
  onConnect,
  onCancel,
  onOpenWindow,
  onDisconnect,
}: {
  item: HubComputer
  big: boolean
  now: number
  locale: string
  onConnect: () => void
  onCancel: () => void
  onOpenWindow: () => void
  onDisconnect: () => void
}) {
  const { t } = useTranslation(['remoteDesktop', 'common'])
  const metaId = useId()
  const ownWin = useScreenWindow(item.hostId)
  const small = useSmallScreen(item.hostId)
  const openingWindow = useScreenWindowOpening(item.hostId)
  const inWindow = !!small || ownWin?.taken === true
  const session = item.session
  const sessionPhase = session?.phase ?? null

  const isConnecting = !inWindow && (openingWindow || isConnectingPhase(sessionPhase))
  const reconnecting = sessionPhase === 'reconnecting' || sessionPhase === 'reconnecting-p2p'
  const isPaused = !inWindow && !isConnecting && sessionPhase === 'paused'
  const isError = !inWindow && !isConnecting && sessionPhase === 'error'
  const isLive = !inWindow && !isConnecting && sessionPhase === 'live'
  const hasActivePhase = inWindow || isConnecting || isPaused || isError || isLive

  const agentOperator: RemoteDesktopAgentOperator | null =
    !inWindow && !isConnecting && !isPaused && !isError
      ? (session?.agentOperator ?? item.status?.agentOperator ?? null)
      : null

  const lastFrame = session?.lastFrameDataUrl ?? null
  const wireOs = wireOsOf(item.platform)
  const displayCount =
    (session?.displays.length ?? 0) > 0
      ? session!.displays.length
      : (item.status?.displays.length ?? 0)

  const routeText =
    item.communityRelayOnly && !hasActivePhase
      ? t('hub.p2pRouteNote')
      : session?.routeKind && (isLive || isPaused || inWindow || isConnecting)
        ? session.nodeName
          ? t('viewer.relay.via', { node: session.nodeName })
          : t(remoteDesktopRouteCopyKey(session.routeKind, isLive || isPaused || inWindow))
        : item.routeLabel

  const showDisplays = displayCount > 1 || (big && displayCount > 0)
  const lastText =
    big && !hasActivePhase
      ? formatLastConnectionText(session?.lastConnection ?? null, now, t, locale)
      : null

  const metaParts = [
    routeText,
    session && (isLive || isPaused) && session.rttMs !== null
      ? t('viewer.hud.msValue', { value: session.rttMs })
      : '',
    session && (isLive || isPaused) && session.displays.length > 0
      ? t('viewer.displayIndex', { index: session.activeDisplayIndex + 1 })
      : '',
    session && (isLive || isPaused)
      ? t(session.mode === 'view' ? 'viewer.readOnly' : 'viewer.controlling')
      : '',
    showDisplays ? t('hub.displays', { count: displayCount }) : '',
    lastText ?? '',
  ].filter(Boolean)
  const metaText = metaParts.join(t('hub.metaSeparator'))

  const iconSize = big ? 24 : 20
  const showOverlayAlways = isPaused || isConnecting || isError
  const canOpenWindow = item.hostId !== null && hasScreenWindows

  const connectingLabel = reconnecting
    ? t('viewer.reconnecting')
    : sessionPhase === 'p2p'
      ? t('hub.state.connectingP2p')
      : t('hub.state.connecting')

  const screenActionLabel = isLive
    ? t('entry.return')
    : inWindow
      ? t('hub.screenAria.showWindow', { host: item.name })
      : isPaused
        ? t('hub.screenAria.resume', { host: item.name })
        : isError
          ? t('hub.screenAria.retry', { host: item.name })
          : t('hub.screenAria.connect', { host: item.name })

  const agentTagLabel = agentOperator
    ? agentOperator.sourceHostName
      ? t('hub.state.remoteAgentActive', {
          host: agentOperator.sourceHostName,
          agent: agentOperator.agentName,
        })
      : t('hub.state.agentActive', { agent: agentOperator.agentName })
    : null

  return (
    <article aria-label={item.name} className={big ? 'k-rd-pc k-rd-one' : 'k-rd-pc'}>
      <button
        type="button"
        className="k-rd-scr"
        data-rd-screen={item.key}
        data-on={showOverlayAlways ? '' : undefined}
        disabled={isConnecting}
        aria-label={isConnecting ? connectingLabel : screenActionLabel}
        aria-describedby={metaText ? metaId : undefined}
        onClick={() => {
          if (!isConnecting) onConnect()
        }}
      >
        {lastFrame ? (
          <img src={lastFrame} alt="" draggable={false} />
        ) : (
          <span className="k-rd-wire" data-os={wireOs ?? undefined} aria-hidden>
            <HostIcon platform={item.platform} className="k-rd-wire__logo" />
          </span>
        )}

        {inWindow ? (
          <span className="k-rd-tag">
            <span>{t('hub.state.ownWindow')}</span>
          </span>
        ) : agentTagLabel ? (
          <span className="k-rd-tag">
            <span>{agentTagLabel}</span>
          </span>
        ) : null}

        <span className="k-rd-over">
          {isPaused ? (
            <PausedOverlay expiresAt={session?.pauseExpiresAt ?? null} iconSize={iconSize} />
          ) : isConnecting ? (
            <>
              <span className="k-rd-knob">
                <span className="k-rd-spin" aria-hidden />
              </span>
              <span role="status">{connectingLabel}</span>
            </>
          ) : isError ? (
            <>
              <span className="k-rd-knob">
                <Icon icon={Alert02Icon} size={iconSize} stroke={1.7} />
              </span>
              <span>{t('viewer.errorTitle')}</span>
            </>
          ) : (
            <span className="k-rd-knob">
              <Icon
                icon={inWindow ? LinkSquare02Icon : FullScreenIcon}
                size={iconSize}
                stroke={1.7}
              />
            </span>
          )}
        </span>
      </button>

      <div className="k-rd-line">
        <HostIcon platform={item.platform} className="k-rd-os" />
        <div className="k-rd-who">
          <strong className="k-rd-cut" title={item.name}>
            {item.name}
          </strong>
          {metaText && (
            <small id={metaId} className="k-rd-cut" title={metaText}>
              {metaText}
            </small>
          )}
        </div>
        <div className="k-rd-acts">
          {isConnecting ? (
            <>
              <button type="button" className="k-rd-btn" onClick={onCancel}>
                {t('hub.actions.cancel')}
              </button>
              {reconnecting && !openingWindow && (
                <button type="button" className="k-rd-btn" data-v="primary" onClick={onConnect}>
                  {t('hub.actions.return')}
                </button>
              )}
            </>
          ) : isPaused || isLive ? (
            <>
              {canOpenWindow && <OpenWindowIconButton onClick={onOpenWindow} />}
              <button type="button" className="k-rd-btn" data-v="danger" onClick={onDisconnect}>
                {t('viewer.disconnect')}
              </button>
              <button type="button" className="k-rd-btn" data-v="primary" onClick={onConnect}>
                {t(isPaused ? 'hub.actions.resume' : 'hub.actions.open')}
              </button>
            </>
          ) : inWindow ? (
            <button
              type="button"
              className="k-rd-btn"
              data-v="primary"
              onClick={small?.focus ?? onConnect}
            >
              {t('viewer.ownWindow.show')}
            </button>
          ) : isError ? (
            <>
              {canOpenWindow && <OpenWindowIconButton onClick={onOpenWindow} />}
              <button type="button" className="k-rd-btn" data-v="primary" onClick={onConnect}>
                {t('common:actions.retry')}
              </button>
            </>
          ) : (
            <>
              {canOpenWindow && <OpenWindowIconButton onClick={onOpenWindow} />}
              <button type="button" className="k-rd-btn" data-v="primary" onClick={onConnect}>
                {item.communityRelayOnly
                  ? t('hub.actions.connectDirect')
                  : t('hub.actions.connect')}
              </button>
            </>
          )}
        </div>
      </div>
      {session?.relayConsent && <RelayConsent consent={session.relayConsent} />}
      {isError && session && <CardFailure error={session.viewerError} />}
    </article>
  )
}

function OpenWindowIconButton({ onClick }: { onClick: () => void }) {
  const { t } = useTranslation(['remoteDesktop', 'common'])
  const label = t('viewer.ownWindow.open')
  return (
    <Tooltip>
      <TooltipTrigger
        render={
          <button type="button" className="k-rd-ghost" aria-label={label} onClick={onClick} />
        }
      >
        <Icon icon={LinkSquare02Icon} size={17} stroke={1.7} />
      </TooltipTrigger>
      <TooltipContent side="top">{label}</TooltipContent>
    </Tooltip>
  )
}

function UnreachableRow({ item }: { item: HubComputer }) {
  const { t } = useTranslation(['remoteDesktop', 'common'])
  const reasonId = useId()
  const canRetry = item.online && item.unknown

  let reason: string
  if (!item.online) reason = item.offlineReason ?? t('entry.offlineHint')
  else if (item.unknown) reason = t('hub.out.unknown')
  else if (!item.status) reason = t('entry.checking')
  else if (!item.status.installed) reason = t('entry.updateLocalHint')
  else if (!item.status.enabled) reason = t('hub.out.enableLocal')
  else reason = t('entry.permissionLocalHint')

  return (
    <div
      className="k-rd-out__row"
      role="group"
      aria-label={item.name}
      aria-describedby={reasonId}
      tabIndex={canRetry ? undefined : 0}
    >
      <HostIcon platform={item.platform} className="k-rd-os" />
      <div className="k-rd-out__text">
        <strong className="k-rd-cut" title={item.name}>
          {item.name}
        </strong>
        <small id={reasonId} className="k-rd-cut" title={reason}>
          {reason}
        </small>
        {!item.status && item.session?.phase === 'error' && (
          <CardFailure error={item.session.viewerError} />
        )}
      </div>
      {canRetry && (
        <button
          type="button"
          className="k-rd-btn k-rd-out__retry"
          aria-describedby={reasonId}
          onClick={() => void refreshRemoteDesktopHostStatus(item.hostId)}
        >
          {t('common:actions.retry')}
        </button>
      )}
    </div>
  )
}

function EmptyState({ onAdd }: { onAdd?: () => void }) {
  const { t, i18n } = useTranslation(['remoteDesktop', 'common'])
  const selfLogo = isWeb ? null : isMac ? 'apple' : isWindows ? 'windows' : null
  return (
    <div className="k-rd-pc">
      <div className="k-rd-none">
        <div className="k-rd-pair" aria-hidden>
          <span>
            {selfLogo ? (
              <SystemLogo name={selfLogo} className="k-rd-os" />
            ) : (
              <Icon icon={ComputerIcon} size={26} />
            )}
          </span>
          <i />
          <span>
            <Icon icon={PlusSignIcon} size={24} stroke={1.6} />
          </span>
        </div>
        <strong>{t('hub.empty.title')}</strong>
        <p>{t('hub.empty.summary', { product: productName(i18n.language) })}</p>
        {onAdd && (
          <button type="button" className="k-rd-btn" data-v="primary" onClick={onAdd}>
            {t('hub.addComputer')}
          </button>
        )}
      </div>
    </div>
  )
}

export default RemoteDesktopHub
