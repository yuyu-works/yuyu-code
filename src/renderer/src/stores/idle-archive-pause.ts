// yuyu: Unreadable records or backups pausing auto-archive on each host, read when Settings shows
// the row and kept current by the host's `idleArchive.changed`.

import { useEffect } from 'react'
import { create } from 'zustand'
import type { IdleArchivePause } from '@shared/idle-archive'
import { errorCode, errorMessage, hostAt, type HostRequest } from '@renderer/lib/host'
import { useHostScope } from './host-scope'

const keyOf = (hostId: string | null): string => hostId ?? ''

interface IdleArchivePauseStore {
  /** Null when the host does not report pause state (such as an older host). */
  byHost: Record<string, IdleArchivePause | null>
  load(hostId: string | null, request?: HostRequest): Promise<void>
  receive(hostId: string | null, pause: IdleArchivePause): void
  clearIfPaused(hostId: string | null): void
  reload(hostId: string | null): void
}

const revisions = new Map<string, number>()

function bump(key: string): number {
  const next = (revisions.get(key) ?? 0) + 1
  revisions.set(key, next)
  return next
}

export const useIdleArchivePauseStore = create<IdleArchivePauseStore>()((set, get) => ({
  byHost: {},
  async load(hostId, request) {
    const key = keyOf(hostId)
    const rev = bump(key)
    try {
      const pause = request
        ? await request('sessions.idleArchivePause', undefined)
        : await hostAt(hostId, 'sessions.idleArchivePause', undefined)
      if ((revisions.get(key) ?? 0) !== rev) return
      set((store) => ({ byHost: { ...store.byHost, [key]: pause } }))
    } catch (error) {
      if ((revisions.get(key) ?? 0) !== rev) return
      if (errorCode(error) === 'unknown_method' || get().byHost[key] === undefined) {
        set((store) => ({ byHost: { ...store.byHost, [key]: null } }))
      } else {
        console.warn(`Could not check auto-archive pause state: ${errorMessage(error)}`)
      }
    }
  },
  receive(hostId, pause) {
    const key = keyOf(hostId)
    bump(key)
    set((store) => ({ byHost: { ...store.byHost, [key]: pause } }))
  },
  clearIfPaused(hostId) {
    const key = keyOf(hostId)
    if ((get().byHost[key]?.files.length ?? 0) === 0) return
    bump(key)
    set((store) => ({ byHost: { ...store.byHost, [key]: { files: [] } } }))
  },
  reload(hostId) {
    if (get().byHost[keyOf(hostId)] !== undefined) void get().load(hostId)
  },
}))

/** The host's auto-archive pause state; refreshes on mount and when the window regains focus. */
export function useIdleArchivePause(): IdleArchivePause | null | undefined {
  const { hostId, request } = useHostScope()
  const key = keyOf(hostId)
  const pause = useIdleArchivePauseStore((store) => store.byHost[key])

  useEffect(() => {
    void useIdleArchivePauseStore.getState().load(hostId, request)
  }, [hostId, request])

  const paused = (pause?.files.length ?? 0) > 0
  useEffect(() => {
    if (!paused) return
    const refresh = () => {
      if (document.visibilityState === 'hidden') return
      void useIdleArchivePauseStore.getState().load(hostId, request)
    }
    window.addEventListener('focus', refresh)
    document.addEventListener('visibilitychange', refresh)
    return () => {
      window.removeEventListener('focus', refresh)
      document.removeEventListener('visibilitychange', refresh)
    }
  }, [hostId, request, paused])

  return pause
}
