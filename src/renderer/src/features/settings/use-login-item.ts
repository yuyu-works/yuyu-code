import { useCallback, useEffect, useRef, useState } from 'react'
import type { LoginItemStatus } from '@shared/ipc'
import { useSettingsStore } from '@renderer/stores/settings'
import { useViewStore } from '@renderer/stores/view'

export interface LoginItemState {
  status: LoginItemStatus | null
  phase: 'checking' | 'read' | 'failed'
  refresh(): Promise<LoginItemStatus | null>
}

/** Only the visible settings page reads the login item, including on return from System Settings. */
export function useLoginItemStatus(
  section: 'general' | 'remote' | null = 'general',
): LoginItemState {
  const openAtLogin = useSettingsStore((s) => s.settings.general.openAtLogin)
  const language = useSettingsStore((s) => s.settings.general.language)
  const active = useViewStore(
    (s) => s.settings.open && (s.settings.section ?? 'general') === section,
  )
  const [status, setStatus] = useState<LoginItemStatus | null>(null)
  const [phase, setPhase] = useState<LoginItemState['phase']>('checking')
  const seq = useRef(0)

  const read = useCallback(async (): Promise<LoginItemStatus | null> => {
    const id = ++seq.current
    let next: LoginItemStatus | null = null
    try {
      next = await window.kettu.loginItem.getStatus()
    } catch {
      // General keeps the last known value while the summary reports this read's failure.
    }
    if (seq.current === id) {
      const unreadable = next?.available && next.enabled === null
      if (next) {
        // Keep the last OS value and approval state, but show the latest write error.
        setStatus((last) =>
          unreadable && last?.available && last.enabled !== null
            ? { ...last, error: next.error }
            : next,
        )
      }
      setPhase(next && !unreadable ? 'read' : 'failed')
    }
    return next
  }, [])

  const refresh = useCallback(() => {
    setPhase('checking')
    return read()
  }, [read])

  useEffect(() => {
    if (!active) return
    void read()
    window.addEventListener('focus', refresh)
    return () => {
      seq.current++
      window.removeEventListener('focus', refresh)
      setPhase('checking')
    }
  }, [active, openAtLogin, language, read, refresh])

  return { status, refresh, phase }
}
