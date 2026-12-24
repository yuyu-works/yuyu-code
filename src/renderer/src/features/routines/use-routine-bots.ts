// Reads the Bots of the computers whose routines a page lists, so that a routine's row can name
// the Bot it is assigned to, and call it removed only once that computer's Bots are known.

import { useEffect, useMemo } from 'react'
import { routineBotHostsToLoad } from '@shared/routine-bot'
import type { RoutineView } from '@shared/routines'
import { routineHost } from '@renderer/lib/host'
import { useBotsStore } from '@renderer/stores/bots'
import { isAway, useOtherHosts } from '@renderer/stores/hosts'

/** `hostId` is the computer the window shows, undefined while it shows them all. */
export function useRoutineBots(
  hostId: string | null | undefined,
  away: boolean,
  routines: readonly RoutineView[],
): void {
  const others = useOtherHosts()
  const wanted = useMemo(() => {
    const offline = new Set(others.filter((o) => isAway(o.connection)).map((o) => o.id))
    const hosts = routineBotHostsToLoad({
      windowHostId: hostId,
      windowHostAway: away,
      routines,
      hostOfRoutine: routineHost,
      isHostOffline: (id) => offline.has(id),
    })
    // As one string, so that a change in the routines alone reads nothing again.
    return hosts.length === 0 ? null : hosts.map((id) => id ?? '').join('\0')
  }, [hostId, away, routines, others])

  useEffect(() => {
    if (wanted === null) return
    const bots = useBotsStore.getState()
    for (const key of wanted.split('\0')) {
      if (key in bots.loadedHosts || key in bots.loadingHosts) continue
      void bots.load(key === '' ? null : key)
    }
  }, [wanted])
}
