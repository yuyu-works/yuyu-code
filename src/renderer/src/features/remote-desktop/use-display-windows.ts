import { useCallback, useLayoutEffect, useRef, useState } from 'react'
import type { DisplayUpdate, ScreenHandover } from '@shared/screen-window'
import {
  displayViewerId,
  switchDisplayControl,
  type RemoteDesktopSessionSnapshot,
} from '@renderer/stores/remote-desktop-sessions'

/** Membership follows a live viewer, never a computer name or a previous connection. */
export function useDisplayWindows(
  session: RemoteDesktopSessionSnapshot | null,
  additional?: boolean,
) {
  const [api] = useState(() => window.kettu.displayWindows)
  const [update, setUpdate] = useState<DisplayUpdate>()
  const hostId = session?.hostId
  const id =
    api && hostId && session?.ownLane && session.phase === 'live' && session.displays.length > 1
      ? displayViewerId(session)
      : null
  const index = session?.activeDisplayIndex
  const control = session?.mode === 'control'
  const controller = control ? id : (session?.activeController?.viewerId ?? null)
  const enabled =
    !!session?.hasFirstFrame &&
    !session.watchOnly &&
    !session.agentOperator &&
    !session.locked &&
    session.notice?.code !== 'permission_lost'
  const peers = update?.viewerId === id ? update : undefined
  // A new renderer sees session.ready before the main process returns its peer list.
  const local = !!(
    (id && !peers) ||
    peers?.moving ||
    (controller && peers?.peers.includes(controller))
  )
  const activate = useCallback(() => {
    if (api && id) api.send({ type: 'activate', viewerId: id })
  }, [api, id])

  useLayoutEffect(() => {
    if (!api || !hostId || !id) return
    const unsubscribe = api.subscribe((next) => {
      if (next.viewerId !== id) return
      setUpdate(next)
      if (next.action === 'release' || (next.action === 'request' && document.hasFocus()))
        switchDisplayControl(hostId, id, next.action)
    })
    window.addEventListener('focus', activate)
    return () => {
      window.removeEventListener('focus', activate)
      unsubscribe()
      api.send({ type: 'leave', viewerId: id })
    }
  }, [api, hostId, id, activate])

  useLayoutEffect(() => {
    if (api && id && hostId && index !== undefined)
      api.send({ type: 'state', viewerId: id, hostId, index, control, controller, enabled })
  }, [api, id, hostId, index, control, controller, enabled])

  const opening = useRef(!!additional)
  useLayoutEffect(() => {
    if (!id || !enabled || !opening.current) return
    opening.current = false
    if (document.hasFocus()) activate()
  }, [id, enabled, activate])

  useLayoutEffect(() => {
    if (!id || !hostId || !control || !peers?.peers.length) return
    const release = () => switchDisplayControl(hostId, id, 'release')
    window.addEventListener('beforeunload', release)
    return () => window.removeEventListener('beforeunload', release)
  }, [id, hostId, control, peers?.peers.length])
  return {
    local,
    activate,
    open:
      api && id && hostId && session
        ? (displayIndex: number, platform: ScreenHandover['platform']) => {
            api.send({
              type: 'open',
              target: {
                hostId,
                hostName: session.hostName,
                platform,
                mode: 'view',
                quality: session.quality,
                routeKind: session.routeKind,
                displayIndex,
                watchOnly: session.watchOnly,
                choiceAt: session.choiceAt,
              },
            })
          }
        : undefined,
  }
}
