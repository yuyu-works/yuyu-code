import { useEffect, useState, type RefObject } from 'react'
import type { RemoteDesktopMode } from '@shared/remote-desktop'
import {
  releaseRemoteDesktopInputs,
  sendRemoteDesktopKeyEvent,
  type RemoteDesktopSessionPhase,
} from '@renderer/stores/remote-desktop-sessions'

export function watchSystemKeys(
  hostId: string | null,
  capturing: boolean,
  phase: RemoteDesktopSessionPhase,
  mode: RemoteDesktopMode,
  needsAccess: (missing: boolean) => void,
  scope: HTMLElement | 'fullscreen' | null,
  within?: (target: EventTarget | null) => boolean,
): (() => void) | undefined {
  const keys = window.kettu.remoteDesktop.systemKeys
  if (!keys || !capturing || phase !== 'live' || mode !== 'control' || !scope) return

  const stage = scope === 'fullscreen' ? null : scope
  const inside = within ?? ((target: EventTarget | null) => stage?.contains(target as Node | null))
  const focused = () =>
    !document.hidden && document.hasFocus() && (!stage || inside(document.activeElement))

  let cancel: (() => void) | undefined
  function stop(): void {
    cancel?.()
    cancel = undefined
  }
  const leaveStage = (event: FocusEvent): void => {
    if (!inside(event.relatedTarget)) stop()
  }
  const update = (): void => {
    if (!focused()) return stop()
    if (cancel) return
    let active = true
    let sent = false
    const release = () => {
      active = false
      if (sent) releaseRemoteDesktopInputs(hostId)
      sent = false
    }
    const unsubscribe = keys.capture((event) => {
      if (!active) return
      if (event.type === 'ready') needsAccess(false)
      if (event.type === 'accessibility') needsAccess(true)
      if (event.type === 'stopped') release()
      if (event.type === 'key' && focused()) {
        sendRemoteDesktopKeyEvent(hostId, event.action, event, {
          captureShortcuts: true,
          dom: false,
        })
        sent = true
      }
    })
    cancel = () => {
      release()
      unsubscribe()
    }
  }
  stage?.addEventListener('focusin', update)
  stage?.addEventListener('focusout', leaveStage)
  window.addEventListener('focus', update)
  window.addEventListener('blur', stop)
  document.addEventListener('visibilitychange', update)
  update()
  return () => {
    stage?.removeEventListener('focusin', update)
    stage?.removeEventListener('focusout', leaveStage)
    window.removeEventListener('focus', update)
    window.removeEventListener('blur', stop)
    document.removeEventListener('visibilitychange', update)
    stop()
  }
}

export function useSystemKeys(
  hostId: string | null,
  capturing: boolean,
  phase: RemoteDesktopSessionPhase,
  mode: RemoteDesktopMode,
  scope: RefObject<HTMLElement | null> | 'fullscreen',
  within: (target: EventTarget | null) => boolean,
): boolean {
  const [missing, setMissing] = useState(false)
  useEffect(
    () =>
      watchSystemKeys(
        hostId,
        capturing,
        phase,
        mode,
        setMissing,
        scope === 'fullscreen' ? scope : scope.current,
        within,
      ),
    [hostId, capturing, phase, mode, scope, within],
  )
  return missing && phase === 'live' && mode === 'control'
}
