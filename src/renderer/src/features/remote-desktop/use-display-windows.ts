import { displayController } from '@renderer/stores/remote-desktop-control'
import { useCallback, useLayoutEffect, useRef, useState } from 'react'
import type { ScreenHandover } from '@shared/screen-window'
import {
  switchDisplayControl,
  type RemoteDesktopSessionSnapshot,
} from '@renderer/stores/remote-desktop-sessions'

/** Membership follows a live viewer, never a computer name or a previous connection. */
export function useDisplayWindows(
  session: RemoteDesktopSessionSnapshot | null,
  additional?: boolean,
) {
  const [api] = useState(() => window.kettu.displayWindows)
  const hostId = session?.hostId
  const from = displayController(session)
  const activate = useCallback(() => {
    if (from && hostId) switchDisplayControl(hostId)
  }, [from, hostId])
  const opening = useRef(!!additional)
  useLayoutEffect(() => {
    if (from === null || !session?.hasFirstFrame) return
    if (opening.current && document.hasFocus()) activate()
    opening.current = false
    if (!from) return
    window.addEventListener('focus', activate)
    return () => window.removeEventListener('focus', activate)
  }, [from, session?.hasFirstFrame, activate])
  return {
    local: from !== undefined,
    activate,
    open:
      api &&
      hostId &&
      session?.ownLane &&
      session.phase === 'live' &&
      session.viewerId &&
      session.displays.length > 1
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
