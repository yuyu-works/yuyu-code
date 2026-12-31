import { useCallback, useEffect, useRef, useState } from 'react'
import type { LoginItemStatus } from '@shared/ipc'
import { useSettingsStore } from '@renderer/stores/settings'
import { useViewStore } from '@renderer/stores/view'

export interface LoginItemState {
  status: LoginItemStatus | null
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
  const seq = useRef(0)

  const refresh = useCallback(async (): Promise<LoginItemStatus | null> => {
    const id = ++seq.current
    let next: LoginItemStatus | null = null
    try {
      next = await window.kettu.loginItem.getStatus()
    } catch {
      // A failed read must not leave an earlier approval on screen.
    }
    if (seq.current === id) setStatus(next)
    return next
  }, [])

  useEffect(() => {
    if (!active) return
    const read = () => void refresh()
    read()
    window.addEventListener('focus', read)
    return () => {
      seq.current++
      window.removeEventListener('focus', read)
      setStatus(null)
    }
  }, [active, openAtLogin, language, refresh])

  return { status, refresh }
}
