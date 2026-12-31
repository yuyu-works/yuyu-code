// Lightweight Zustand store for Remote Desktop session snapshots so sidebar availability hooks and
// view navigation can observe active sessions without pulling the WebCodecs/transport engine into
// the initial startup bundle.

import { create } from 'zustand'
import type { HostConnection } from '@shared/remote/hosts'
import { useScreenWindowsStore } from './screen-window-list'
import type {
  RemoteDesktopSessionSnapshot,
  RemoteDesktopSessionsState,
  RemoteDesktopSessionPhase,
} from './remote-desktop-sessions'
import {
  isLostRemoteDesktopHost,
  isRemoteDesktopSessionAlive as isAlive,
} from './remote-desktop-session-model'

export const useRemoteDesktopSessionsStore = create<RemoteDesktopSessionsState>()(() => ({
  byKey: {},
  lastActiveKey: null,
  recentActivity: [],
}))

export function isRemoteDesktopSessionAlive(phase: RemoteDesktopSessionPhase): boolean {
  return phase === 'reconnecting' || isAlive(phase)
}

/** Returns the best live/paused session for smart re-entry when clicking the sidebar nav item. */
export function getReenterableRemoteDesktopSession(): RemoteDesktopSessionSnapshot | null {
  const state = useRemoteDesktopSessionsStore.getState()
  if (state.lastActiveKey) {
    const last = state.byKey[state.lastActiveKey]
    if (last && (last.phase === 'live' || last.phase === 'paused')) return last
  }
  for (const session of Object.values(state.byKey)) {
    if (session.phase === 'live' || session.phase === 'paused') return session
  }
  return null
}

// The transport module registers when first loaded. Pairing loss must clear its frames
// synchronously, even when a newer host update follows in the same turn.
type SessionPruner = (kept: ReadonlySet<string>) => void
let pruneSessions: SessionPruner | undefined

export function bindRemoteDesktopPruner(prune: SessionPruner): void {
  pruneSessions = prune
}

/** Purges in-memory sessions and cached last-frame thumbnails for removed or lost paired hosts. */
export function pruneRemoteDesktopSessions(
  hosts: readonly { id: string; connection: HostConnection }[],
): void {
  const kept = new Set(hosts.filter((h) => !isLostRemoteDesktopHost(h.connection)).map((h) => h.id))
  useScreenWindowsStore.getState().pruneWindows?.(kept)
  pruneSessions?.(kept)
}
