import { useEffect, useState } from 'react'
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
): (() => void) | undefined {
  const keys = window.kettu.remoteDesktop.systemKeys
  if (!keys || !capturing || phase !== 'live' || mode !== 'control') return

  let cancel: (() => void) | undefined
  function stop(): void {
    cancel?.()
    cancel = undefined
  }
  const update = (): void => {
    if (document.hidden || !document.hasFocus()) return stop()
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
      if (event.type === 'key' && !document.hidden && document.hasFocus()) {
        sendRemoteDesktopKeyEvent(hostId, event.action, event, { captureShortcuts: true })
        sent = true
      }
    })
    cancel = () => {
      release()
      unsubscribe()
    }
  }
  window.addEventListener('focus', update)
  window.addEventListener('blur', stop)
  document.addEventListener('visibilitychange', update)
  update()
  return () => {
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
): boolean {
  const [missing, setMissing] = useState(false)
  useEffect(
    () => watchSystemKeys(hostId, capturing, phase, mode, setMissing),
    [hostId, capturing, phase, mode],
  )
  return missing && phase === 'live' && mode === 'control'
}
