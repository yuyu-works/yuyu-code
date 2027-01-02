import { REMOTE_DESKTOP_CONTROL_FROM } from '@shared/remote-desktop'
import { displayController, displaySwitchBlocked } from '@renderer/stores/remote-desktop-control'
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
  doc?: Document,
) {
  const [api] = useState(() =>
    typeof window === 'undefined' ? undefined : window.kettu?.displayWindows,
  )
  const hostId = session?.hostId
  const from = displayController(session)
  const activate = useCallback(
    (picture = false) => {
      if (hostId) switchDisplayControl(hostId, picture ? 'picture' : 'peer')
    },
    [hostId],
  )
  const opening = useRef(!!additional)
  const controlledHost = useRef<string | null>(null)
  useLayoutEffect(() => {
    const lostControl = controlledHost.current === hostId && session?.mode === 'view'
    controlledHost.current = session?.mode === 'control' ? (hostId ?? null) : null
    if (from === null || !session?.hasFirstFrame) return
    const page = doc ?? document
    const onFocus = () => {
      if (from && !page.hidden && page.hasFocus()) activate()
    }
    if (opening.current || lostControl) onFocus()
    opening.current = false
    const win = page.defaultView
    if (!win || !from) return
    win.addEventListener('focus', onFocus)
    return () => win.removeEventListener('focus', onFocus)
  }, [from, hostId, session?.mode, session?.hasFirstFrame, activate, doc])
  return {
    peer: from !== undefined,
    automatic: from !== undefined && !session?.watchOnly,
    blocked: displaySwitchBlocked(session),
    activate,
    open:
      api &&
      hostId &&
      session?.ownLane &&
      session.capabilities.includes(REMOTE_DESKTOP_CONTROL_FROM) &&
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
