import { useCallback, useEffect, useMemo, useRef, useState } from 'react'
import { PictureInPictureExitIcon } from '@hugeicons/core-free-icons'
import { useTranslation } from 'react-i18next'
import type { ScreenHandover } from '@shared/screen-window'
import { RemoteDesktopViewer } from '@renderer/features/remote-desktop/remote-desktop-viewer'
import { hasCaptionButtons, isMac } from '@renderer/lib/platform'
import { registerScreenWindowHost } from '@renderer/stores/remote-desktop-return'
import {
  markHandBack,
  mergeWindowChoice,
  remoteDesktopHandover,
  remoteDesktopSessionKey,
  useRemoteDesktopSessionsStore,
} from '@renderer/stores/remote-desktop-sessions'
import { screenApi } from './api'
import { useSmallScreen } from '@renderer/stores/screen-window-list'

export function ScreenRoot({ target }: { target: ScreenHandover }) {
  const { t } = useTranslation('remoteDesktop')
  const { hostId, hostName } = target
  const key = remoteDesktopSessionKey(hostId)
  const small = useSmallScreen(hostId)
  const [closing, setClosing] = useState(false)
  const phase = useRemoteDesktopSessionsStore((s) => s.byKey[key]?.phase ?? null)
  const watchOnly = useRemoteDesktopSessionsStore((s) => s.byKey[key]?.watchOnly)
  const choiceAt = useRemoteDesktopSessionsStore((s) => s.byKey[key]?.choiceAt)
  const reported = useRef({ watchOnly, choiceAt })
  const viewerError = useRemoteDesktopSessionsStore((s) => s.byKey[key]?.viewerError ?? null)
  const takenRef = useRef(false)
  const failedRef = useRef(false)
  const sawAttemptRef = useRef(false)

  // The main window keeps its own connection until this one is live; if this window fails before
  // taking over, report back so main closes the hidden window instead of leaving a blank one.
  useEffect(() => {
    if (
      phase === 'connecting' ||
      phase === 'p2p' ||
      phase === 'reconnecting' ||
      phase === 'reconnecting-p2p'
    ) {
      sawAttemptRef.current = true
      return
    }
    if (phase === 'live') {
      if (
        !takenRef.current ||
        reported.current.watchOnly !== watchOnly ||
        reported.current.choiceAt !== choiceAt
      ) {
        takenRef.current = true
        reported.current = { watchOnly, choiceAt }
        screenApi.screen.taken(watchOnly, choiceAt)
      }
      return
    }
    if (!takenRef.current && !failedRef.current && sawAttemptRef.current) {
      if (phase === 'error' || phase === 'closed') {
        failedRef.current = true
        screenApi.screen.failed(
          viewerError ?? { code: 'unavailable', message: t('viewer.errorTitle') },
        )
      }
    }
  }, [phase, viewerError, watchOnly, choiceAt, t])

  const sendLastFrame = useCallback((dataUrl: string) => {
    screenApi.screen.saveLastFrame(dataUrl)
  }, [])

  const giveBack = useCallback(() => {
    const session = useRemoteDesktopSessionsStore.getState().byKey[key]
    if (session?.lastFrameDataUrl) screenApi.screen.saveLastFrame(session.lastFrameDataUrl)
    const quality = session ? session.quality : target.quality
    screenApi.screen.giveBack({
      hostId,
      hostName,
      ...(session
        ? remoteDesktopHandover(session)
        : { mode: target.mode, watchOnly: target.watchOnly, choiceAt: target.choiceAt }),
      displayIndex: session?.activeDisplayIndex,
      ...(quality ? { quality } : {}),
      routeKind: session?.routeKind ?? target.routeKind,
    })
  }, [hostId, hostName, key, target])
  useEffect(() => screenApi.screen.onAskedBack(small?.restore ?? giveBack), [small, giveBack])
  useEffect(
    () =>
      screenApi.screen.onOwner((choiceAt) =>
        mergeWindowChoice(hostId, { watchOnly: 'owner', choiceAt }),
      ),
    [hostId],
  )
  useEffect(() => registerScreenWindowHost(hostId, screenApi.screen.onHostOnline), [hostId])
  useEffect(() => screenApi.screen.onHandBack((intent) => markHandBack(hostId, intent)), [hostId])

  const attach = useMemo(
    () => ({
      initialMode: target.mode,
      displayIndex: target.displayIndex,
      additional: target.additional,
      ...(target.quality ? { quality: target.quality } : {}),
      handover: true,
      watchOnly: target.watchOnly,
      choiceAt: target.choiceAt,
      replaces: target.replaces,
    }),
    [target],
  )
  if (small || closing) return null
  return (
    <div className="k-screen-window">
      <RemoteDesktopViewer
        hostId={hostId}
        name={hostName}
        hostPlatform={target.platform}
        screenShortcuts={screenApi.screen}
        routeKind={target.routeKind ?? 'direct'}
        attach={attach}
        cornered={isMac}
        hideRouteTools
        smallWindow={{
          restore: (show) => show(),
          close: () => {
            setClosing(true)
            screenApi.screen.close()
          },
        }}
        reconnectHint="automatic"
        onThumbnail={sendLastFrame}
        barEnd={
          hasCaptionButtons && (
            <span aria-hidden data-caption-space="" className="w-(--caption-room) shrink-0" />
          )
        }
        move={
          target.additional
            ? undefined
            : { icon: PictureInPictureExitIcon, label: t('viewer.ownWindow.back'), run: giveBack }
        }
      />
    </div>
  )
}
