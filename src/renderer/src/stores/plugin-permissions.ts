import { create } from 'zustand'
import type { HostEvent } from '@shared/agent-host'
import type { PluginPermissionAsk } from '@shared/plugins'

export const usePluginPermissions = create<{ pending: PluginPermissionAsk[] }>(() => ({
  pending: [],
}))

export function dismissPermission(requestId: string): void {
  usePluginPermissions.setState(({ pending }) => ({
    pending: pending.filter((ask) => ask.requestId !== requestId),
  }))
}

/** Only the desktop window on the installation host can show or settle a first-use prompt. */
export function receivePluginPermission(
  event: HostEvent,
  hostId: string | null,
  web: boolean,
): boolean {
  if (event.type !== 'plugins.permissionAsked' && event.type !== 'plugins.permissionSettled')
    return false
  if (web || hostId !== null) return true
  if (event.type === 'plugins.permissionSettled') {
    dismissPermission(event.requestId)
    return true
  }
  const { ask } = event
  if (ask.expiresAt > Date.now()) {
    usePluginPermissions.setState(({ pending }) => {
      const duplicate = pending.some((item) => item.requestId === ask.requestId)
      return duplicate ? { pending } : { pending: [...pending, ask] }
    })
  }
  return true
}
