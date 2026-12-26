// Event fan-out for `projectConfig.consentsChanged` across local and paired remote hosts.

import { create } from 'zustand'
import type { HarnessId } from '@shared/agents'
import { clearFolderProjectConfigSkipped } from './threads'

// Remember a dismissal across pane switches and update any open permission cards with it.
const useDismissed = create<ReadonlySet<string>>(() => new Set<string>())

export function useProjectConfigDismissed(sessionId: string): boolean {
  return useDismissed((ids) => ids.has(sessionId))
}

export function setProjectConfigDismissed(sessionId: string, hidden: boolean): void {
  const current = useDismissed.getState()
  if (current.has(sessionId) === hidden) return
  const next = new Set(current)
  if (hidden) {
    if (next.size >= 200) next.delete(next.values().next().value!)
    next.add(sessionId)
  } else {
    next.delete(sessionId)
  }
  useDismissed.setState(next, true)
}

type Listener = (hostId: string | null) => void

const listeners = new Set<Listener>()

export function subscribeProjectConfigConsentsChanged(
  hostId: string | null,
  onChange: () => void,
): () => void {
  const listener: Listener = (changedHostId) => {
    if (changedHostId === hostId) onChange()
  }
  listeners.add(listener)
  return () => {
    listeners.delete(listener)
  }
}

export function notifyProjectConfigConsentsChanged(
  hostId: string | null,
  event?: { folder?: string; action?: 'allow' | 'reset' | 'answer'; harness?: HarnessId },
): void {
  if (event?.folder && (event.action === 'allow' || event.action === 'reset')) {
    clearFolderProjectConfigSkipped(hostId, event.folder, event.harness)
  }
  for (const listener of [...listeners]) listener(hostId)
}
