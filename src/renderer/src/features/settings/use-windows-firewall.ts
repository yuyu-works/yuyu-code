import { useEffect, useRef, useState } from 'react'
import type { RemoteStatus } from '@shared/remote/status'
import { isWeb, isWindows } from '@renderer/lib/platform'
import { useHostScope } from '@renderer/stores/host-scope'
import { relayInUse } from './relay-text'

type Warning = 'blocked' | 'settings' | 'confirming' | 'failed'

export function useWindowsFirewall(status: RemoteStatus | null) {
  const { api, hostId } = useHostScope()
  const port =
    status?.state === 'on' && status.direct.state === 'listening' ? status.direct.port : null
  const firewall =
    isWindows && !isWeb && hostId === null && port !== null ? api.remote.firewall : undefined
  const relay = relayInUse(status)
  const [warning, setWarning] = useState<Warning | null>(null)
  const revision = useRef(0)
  const prompting = useRef(false)

  useEffect(() => {
    if (!firewall) return
    let active = true
    let timer: ReturnType<typeof setTimeout> | undefined
    const check = async () => {
      // Returning from UAC can focus the window before main finishes its fresh probe.
      if (prompting.current) return
      clearTimeout(timer)
      const request = ++revision.current
      const result = await firewall.check().catch(() => null)
      if (!active || request !== revision.current) return
      if (result?.state === 'pending') {
        timer = setTimeout(check, result.retryAfterMs)
      }
      if (result?.state === 'blocked') {
        setWarning((previous) => (previous === 'failed' ? 'failed' : 'blocked'))
      } else {
        setWarning(result?.state === 'settings' ? 'settings' : null)
      }
    }
    void check()
    window.addEventListener('focus', check)
    return () => {
      active = false
      clearTimeout(timer)
      window.removeEventListener('focus', check)
    }
  }, [firewall, port, relay])

  if (!firewall || !warning) return null
  const settings = warning === 'settings' || warning === 'failed'
  const act = async () => {
    if (settings) return firewall.open().catch(() => {})
    if (prompting.current) return
    prompting.current = true
    ++revision.current
    setWarning('confirming')
    const result = await firewall.allow().catch(() => 'unknown')
    prompting.current = false
    setWarning(result === 'cancelled' ? 'blocked' : result === 'failed' ? 'failed' : null)
  }
  return { warning, settings, act }
}
