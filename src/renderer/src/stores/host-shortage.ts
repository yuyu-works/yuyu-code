// Which hosts' computers are short of memory or disk space, for the notice above the composer. A
// session on screen watches its host; the host sends news only while something is short. What the
// user dismissed stays away until the host says there was room again.

import { useEffect, useId } from 'react'
import { create } from 'zustand'
import type { HostAppIssue } from '@shared/agent-host'
import {
  SHORTAGE_LEASE_MS,
  shortageAnswer,
  stillDismissed,
  undismissed,
  type HostShortage,
  type HostShortageState,
  type ShortageResource,
} from '@shared/yuyu/host-shortage'
import { errorMessage, hostAt } from '@renderer/lib/host'

/** A host's key in the store: its id, or '' for this computer. */
const keyOf = (hostId: string | null): string => hostId ?? ''

/** A watch is renewed this long before its lease would run out. */
const RENEW_MS = SHORTAGE_LEASE_MS - 30_000

interface HostShortageStore {
  app: Record<string, HostAppIssue>
  short: Record<string, HostShortage>
  /** What the user sent away, by host. */
  dismissed: Record<string, readonly ShortageResource[]>
  /** The places that could show a host's notice, the first of which does. */
  seats: Record<string, readonly string[]>
}

export const useHostShortageStore = create<HostShortageStore>()(() => ({
  app: {},
  short: {},
  dismissed: {},
  seats: {},
}))

interface Watch {
  hostId: string | null
  count: number
  pending?: boolean
  timer: ReturnType<typeof setInterval>
  /** Whether the host was last asked to list the processes. */
  list: boolean | null
}

const watches = new Map<string, Watch>()
const warned = new Set<string>()

function without<T>(record: Record<string, T>, key: string): Record<string, T> {
  if (!(key in record)) return record
  const rest = { ...record }
  delete rest[key]
  return rest
}

function ask(key: string): void {
  const watch = watches.get(key)
  // A hidden window shows no notice: its watch runs out, and the host stops reading.
  if (!watch || watch.pending || document.visibilityState === 'hidden') return
  const { short, dismissed } = useHostShortageStore.getState()
  const list = !short[key] || undismissed(short[key], dismissed[key]) !== null
  watch.pending = true
  watch.list = list
  shortageAnswer(hostAt(watch.hostId, 'host.shortage.watch', { list })).then(
    ({ shortage, app }) => {
      watch.pending = false
      warned.delete(key)
      if (watches.get(key) !== watch) return
      if (app !== undefined) receiveAppIssue(watch.hostId, app)
      receive(key, shortage)
    },
    (error: unknown) => {
      watch.pending = false
      if (watches.get(key) !== watch || warned.has(key)) return
      warned.add(key)
      console.warn(`Could not ask a host about its memory and disk: ${errorMessage(error)}`)
    },
  )
}

function receive(key: string, shortage: HostShortage | null): void {
  useHostShortageStore.setState((state) => {
    const kept = stillDismissed(shortage, state.dismissed[key])
    return {
      short: shortage ? { ...state.short, [key]: shortage } : without(state.short, key),
      dismissed: kept.length ? { ...state.dismissed, [key]: kept } : without(state.dismissed, key),
    }
  })
  relist(key)
}

/** Tells the host when its list is wanted again, or no longer. */
function relist(key: string): void {
  const watch = watches.get(key)
  const { short, dismissed } = useHostShortageStore.getState()
  if (!watch || !short[key]) return
  if (watch.list !== (undismissed(short[key], dismissed[key]) !== null)) ask(key)
}

if (typeof document !== 'undefined') {
  document.addEventListener('visibilitychange', () => {
    for (const key of watches.keys()) ask(key)
  })
}

function watchShortage(hostId: string | null): () => void {
  const key = keyOf(hostId)
  let watch = watches.get(key)
  if (!watch) {
    watch = { hostId, count: 0, list: null, timer: setInterval(() => ask(key), RENEW_MS) }
    watches.set(key, watch)
  }
  const mine = watch
  if (++mine.count === 1) ask(key)
  return () => {
    if (--mine.count > 0) return
    clearInterval(mine.timer)
    if (watches.get(key) === mine) watches.delete(key)
    void hostAt(hostId, 'host.shortage.unwatch', undefined).catch(() => {})
  }
}

/** App changes belong to the connection, independent of the resource watch. */
export function receiveAppIssue(hostId: string | null, issue: HostAppIssue | null): void {
  const key = keyOf(hostId)
  useHostShortageStore.setState(({ app }) => ({
    app: issue ? { ...app, [key]: issue } : without(app, key),
  }))
}

/** One of a host's `host.shortage` events. */
export function receiveShortage(hostId: string | null, { shortage }: HostShortageState): void {
  if (watches.has(keyOf(hostId))) receive(keyOf(hostId), shortage)
}

/** A new connection to the host, or this computer's host started again: it is asked again. */
export function hostShortageOpened(hostId: string | null): void {
  if (watches.has(keyOf(hostId))) ask(keyOf(hostId))
}

/** The connection to the host ended, so what it said may no longer hold. */
export function hostShortageClosed(hostId: string): void {
  useHostShortageStore.setState((state) => ({
    short: without(state.short, hostId),
    app: without(state.app, hostId),
  }))
}

/** Sends the notice away until there was room again. */
export function dismissShortage(hostId: string | null): void {
  const key = keyOf(hostId)
  useHostShortageStore.setState((state) => {
    const shortage = state.short[key]
    if (!shortage) return state
    const resources = (['memory', 'disk'] as const).filter((resource) => shortage[resource])
    return { dismissed: { ...state.dismissed, [key]: resources } }
  })
  relist(key)
}

/**
 * The shortage the calling place shows for its host, watching for it meanwhile. Of the panes that
 * show sessions of one host only the first gets it, so one computer's notice never shows twice.
 */
export function useShortage(hostId: string | null): {
  shortage: HostShortage | null
  app?: HostAppIssue
} {
  const key = keyOf(hostId)
  const seat = useId()
  useEffect(() => {
    useHostShortageStore.setState((state) => ({
      seats: { ...state.seats, [key]: [...(state.seats[key] ?? []), seat] },
    }))
    const release = watchShortage(hostId)
    return () => {
      release()
      useHostShortageStore.setState((state) => {
        const seats = (state.seats[key] ?? []).filter((other) => other !== seat)
        return {
          seats: seats.length > 0 ? { ...state.seats, [key]: seats } : without(state.seats, key),
        }
      })
    }
  }, [hostId, key, seat])
  const mine = useHostShortageStore((state) => state.seats[key]?.[0] === seat)
  const app = useHostShortageStore((state) => state.app[key])
  const shortage = useHostShortageStore((state) => state.short[key])
  const dismissed = useHostShortageStore((state) => state.dismissed[key])
  return mine ? { app, shortage: undismissed(shortage, dismissed) } : { shortage: null }
}
