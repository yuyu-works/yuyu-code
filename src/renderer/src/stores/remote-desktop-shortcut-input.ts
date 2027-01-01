import type { RemoteDesktopInputEvent } from '@shared/remote-desktop'
import { shortcutEvents, type ShortcutKey, type ShortcutOS } from '@shared/remote-desktop-shortcuts'
import type { ManagedSession } from './remote-desktop-session-model'

export function needsLiteralControl(os: ShortcutOS, key: ShortcutKey): boolean {
  return os === 'mac' && key.modifiers.includes('ctrl')
}

// Never let a pending decode or a key waiting on a paste cross to another canvas.
export function forgetShortcutFrame(entry: ManagedSession): void {
  entry.jpeg = null
  entry.decodeStartByTs.clear()
  entry.clipboard.cancelInput()
}

export function createShortcutSender(
  controlled: (hostId: string | null) => ManagedSession | null,
  send: (hostId: string | null, event: RemoteDesktopInputEvent) => void,
) {
  return (hostId: string | null, key: ShortcutKey, os: ShortcutOS): void => {
    const entry = controlled(hostId)
    if (!entry?.snapshot.shortcutFrame || entry.snapshot.heldFrame || entry.snapshot.locked) return
    const literal = needsLiteralControl(os, key)
    if (literal && !entry.snapshot.capabilities.includes('input.literal')) return
    entry.wheel?.finish()
    for (const event of shortcutEvents(key))
      send(hostId, literal ? { ...event, literal: true } : event)
  }
}
