// Shared local host status polling and settings update helpers for Settings › Remote access and
// the Remote Desktop hub's This Computer popover.

import { useEffect, useEffectEvent, useLayoutEffect, useRef, useState } from 'react'
import type {
  RemoteDesktopHostStatus,
  RemoteDesktopPermissionKind,
  RemoteDesktopSettings,
} from '@shared/remote-desktop'
import { isMac } from '@renderer/lib/platform'
import { useSettingsStore } from '@renderer/stores/settings'

/** How often macOS is asked again while the user is in System Settings. */
const PERMISSION_POLL_MS = 1_500

/**
 * Tracks this computer's own Remote Desktop status while `active` is true, polling macOS system
 * permissions while Remote Desktop is on and still waiting for Screen Recording or Accessibility.
 */
export function useOwnRemoteDesktopStatus(active: boolean) {
  const on = useSettingsStore((s) => s.settings.remoteDesktop.enabled)
  const [status, setStatus] = useState<RemoteDesktopHostStatus | null>(null)
  const [phase, setPhase] = useState<'checking' | 'read' | 'failed'>('checking')
  const seq = useRef(0)
  const reading = useRef(false)
  const waiting = on && isMac && status !== null && status.installed && !status.permissionsReady

  // A plugin can publish status before failing to start. Only a probe can confirm this read.
  const read = useEffectEvent(() => {
    const id = ++seq.current
    reading.current = true
    window.kettu.remoteDesktop.request('remoteDesktop.probePermissions', {}).then(
      (next) => {
        if (id !== seq.current) return
        reading.current = false
        setStatus(next)
        setPhase('read')
      },
      () => {
        if (id !== seq.current) return
        reading.current = false
        setPhase('failed')
      },
    )
  })

  useLayoutEffect(() => {
    if (!active) return
    let live = true
    read()
    const off = window.kettu.remoteDesktop.onEvent((event) => {
      if (live && event.type === 'remoteDesktop.status') setStatus(event.status)
    })
    return () => {
      live = false
      seq.current += 1
      reading.current = false
      setPhase('checking')
      off()
    }
  }, [active, on])

  // Keep the previous result visible while polling so the readiness row and focus stay put.
  const poll = useEffectEvent(() => {
    if (reading.current) return
    read()
  })
  useEffect(() => {
    if (!active || !waiting) return
    const timer = setInterval(poll, PERMISSION_POLL_MS)
    return () => clearInterval(timer)
  }, [active, waiting])

  return [status, setStatus, phase] as const
}

/** Updates one or more `remoteDesktop` settings keys on this computer. */
export function saveOwnRemoteDesktopSettings(patch: Partial<RemoteDesktopSettings>): Promise<void> {
  return window.kettu.settings.update({ remoteDesktop: patch }).then(() => undefined)
}

/** Requests a macOS permission for this computer's Remote Desktop host. */
export function requestOwnRemoteDesktopPermission(
  kind: RemoteDesktopPermissionKind,
): Promise<RemoteDesktopHostStatus> {
  return window.kettu.remoteDesktop.request('remoteDesktop.requestPermission', { permission: kind })
}
