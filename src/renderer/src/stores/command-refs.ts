import { create } from 'zustand'
import type { HostResult } from '@shared/agent-host'
import type { SlashCommand } from '@shared/thread'
import { errorMessage, hostAt } from '@renderer/lib/host'

const MAX_REFS_PER_HOST = 32
const HASH = /^[0-9a-f]{64}$/

export interface CommandRefEntry {
  commands: SlashCommand[]
  loaded: boolean
  loading: boolean
  error: string | null
}

export interface CommandRefResult {
  commands: SlashCommand[]
  /** Hash of the list the host returned, which can change while a request is in flight. */
  hash: string
}

interface CommandRefsStore {
  byKey: Record<string, CommandRefEntry>
}

const EMPTY: CommandRefEntry = { commands: [], loaded: false, loading: false, error: null }
export const useCommandRefsStore = create<CommandRefsStore>()(() => ({ byKey: {} }))

const inFlight = new Map<string, Promise<CommandRefResult | null>>()
const hostEpoch = new Map<string, number>()

const hostKeyOf = (hostId: string | null): string => hostId ?? ''
const keyOf = (hostId: string | null, hash: string): string => `${hostKeyOf(hostId)}\0${hash}`
const epochOf = (hostId: string | null): number => hostEpoch.get(hostKeyOf(hostId)) ?? 0

function touchAndTrim(hostId: string | null, key: string): void {
  const prefix = `${hostKeyOf(hostId)}\0`
  useCommandRefsStore.setState((state) => {
    const byKey = { ...state.byKey }
    const current = byKey[key]
    if (current) {
      delete byKey[key]
      byKey[key] = current
    }
    const keys = Object.keys(byKey).filter((item) => item.startsWith(prefix))
    while (keys.length > MAX_REFS_PER_HOST) {
      const oldest = keys.shift()
      if (oldest !== undefined) delete byKey[oldest]
    }
    return { byKey }
  })
}

export function commandRefKey(hostId: string | null, hash: string): string {
  return keyOf(hostId, hash)
}

export function useCommandRef(hostId: string | null, hash: string | undefined): CommandRefEntry {
  return useCommandRefsStore((state) =>
    hash !== undefined ? (state.byKey[keyOf(hostId, hash)] ?? EMPTY) : EMPTY,
  )
}

/** Fetches a prepared command list once, keeping a bounded per-host hash cache in memory. */
export function loadCommandRef(
  hostId: string | null,
  sessionId: string,
  hash: string,
  options?: { retry?: boolean },
): Promise<CommandRefResult | null> {
  if (!HASH.test(hash)) {
    const key = keyOf(hostId, hash)
    useCommandRefsStore.setState((state) => ({
      byKey: {
        ...state.byKey,
        [key]: {
          commands: state.byKey[key]?.commands ?? [],
          loaded: false,
          loading: false,
          error: 'Invalid prepared command hash',
        },
      },
    }))
    touchAndTrim(hostId, key)
    return Promise.resolve(null)
  }
  const key = keyOf(hostId, hash)
  const current = useCommandRefsStore.getState().byKey[key]
  if (current?.loaded && !options?.retry)
    return Promise.resolve({ commands: current.commands, hash })
  // The prepared session is part of the request identity. Two drafts can start with the same
  // content hash and then change to different lists before their reads reach the host.
  const flightKey = `${key}\0${sessionId}`
  const existing = inFlight.get(flightKey)
  if (existing) return existing
  if (current?.error && !options?.retry) return Promise.resolve(null)
  const epoch = epochOf(hostId)
  useCommandRefsStore.setState((state) => ({
    byKey: {
      ...state.byKey,
      [key]: {
        commands: state.byKey[key]?.commands ?? [],
        loaded: false,
        loading: true,
        error: null,
      },
    },
  }))
  touchAndTrim(hostId, key)
  const request = hostAt(hostId, 'sessions.preparedCommands', { sessionId, hash })
    .then((result: HostResult<'sessions.preparedCommands'>) => {
      if (!Array.isArray(result.commands)) throw new Error('Invalid prepared command list')
      if (typeof result.hash !== 'string' || !HASH.test(result.hash)) {
        throw new Error('Invalid prepared command hash')
      }
      const commands = result.commands
      const returnedHash = result.hash
      if (epochOf(hostId) !== epoch) return null
      const entry = { commands: [...commands], loaded: true, loading: false, error: null }
      const returnedKey = keyOf(hostId, returnedHash)
      useCommandRefsStore.setState((state) => {
        const byKey = { ...state.byKey }
        if (returnedHash === hash) {
          byKey[key] = entry
        } else {
          // Keep only content under its actual hash. Preserve an independently completed read
          // for the requested hash, if another prepared session finished at that content.
          if (!byKey[key]?.loaded) delete byKey[key]
          byKey[returnedKey] = entry
        }
        return { byKey }
      })
      touchAndTrim(hostId, returnedKey)
      return { commands: entry.commands, hash: returnedHash }
    })
    .catch((error: unknown) => {
      if (epochOf(hostId) === epoch) {
        useCommandRefsStore.setState((state) => ({
          byKey: {
            ...state.byKey,
            [key]: {
              commands: state.byKey[key]?.commands ?? [],
              loaded: false,
              loading: false,
              error: errorMessage(error),
            },
          },
        }))
        touchAndTrim(hostId, key)
      }
      return null
    })
    .finally(() => {
      if (inFlight.get(flightKey) === request) inFlight.delete(flightKey)
    })
  inFlight.set(flightKey, request)
  return request
}

export function forgetHostCommandRefs(hostId: string | null): void {
  const hostKey = hostKeyOf(hostId)
  hostEpoch.set(hostKey, (hostEpoch.get(hostKey) ?? 0) + 1)
  for (const key of inFlight.keys()) {
    if (key.startsWith(`${hostKey}\0`)) inFlight.delete(key)
  }
  const prefix = `${hostKey}\0`
  useCommandRefsStore.setState((state) => {
    const byKey = Object.fromEntries(
      Object.entries(state.byKey).filter(([key]) => !key.startsWith(prefix)),
    )
    return Object.keys(byKey).length === Object.keys(state.byKey).length ? state : { byKey }
  })
}
