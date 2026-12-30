import { create } from 'zustand'
import type { AgentId, SlashCommand } from '@shared/thread'
import { hostAt } from '@renderer/lib/host'
import { loadCommandRef } from './command-refs'

export interface BotCommandsEntry {
  commands: SlashCommand[]
  loaded: boolean
  loading: boolean
}

interface BotCommandsStore {
  /** Cached agent commands/skills for blank Bot composers, keyed by host, Bot ID, and agent ID. */
  byKey: Record<string, BotCommandsEntry>
}

const NONE: SlashCommand[] = []
const EMPTY: BotCommandsEntry = { commands: NONE, loaded: false, loading: false }

/** Agent slash commands and skills available to blank Bot chats before their first turn. */
export const useBotCommandsStore = create<BotCommandsStore>()(() => ({ byKey: {} }))

const hostKeyOf = (hostId: string | null): string => hostId ?? ''

/** Stable cache key for a Bot blank-chat composer's agent commands on a host. */
export function botCommandsKey(hostId: string | null, botId: string, agentId: AgentId): string {
  return `${hostKeyOf(hostId)}\0${botId}\0${agentId}`
}

/** Returns the cached command/skill state for `(hostId, botId, agentId)`. */
export function useBotCommands(
  hostId: string | null,
  botId: string,
  agentId: AgentId,
): BotCommandsEntry {
  const key = botCommandsKey(hostId, botId, agentId)
  return useBotCommandsStore((s) => s.byKey[key] ?? EMPTY)
}

interface InFlightBotCommands {
  promise: Promise<void>
  seq: number
}

const inFlight = new Map<string, InFlightBotCommands>()
const requestSeq = new Map<string, number>()
const hostEpoch = new Map<string, number>()
const preparedRefs = new Map<string, { sessionId: string; hash: string }>()

const epochOf = (hostId: string | null): number => hostEpoch.get(hostKeyOf(hostId)) ?? 0

function markLoading(key: string): void {
  useBotCommandsStore.setState((s) => {
    const prev = s.byKey[key]
    if (prev?.loading) return s
    return {
      byKey: {
        ...s.byKey,
        [key]: {
          commands: prev?.commands ?? NONE,
          loaded: prev?.loaded ?? false,
          loading: true,
        },
      },
    }
  })
}

/**
 * Loads agent slash commands and skills for an uncreated Bot chat on `hostId`.
 * Deduplicates concurrent identical calls, ignores stale out-of-order responses, and degrades
 * cleanly when talking to older hosts that do not implement `bots.listCommands`.
 */
export function loadBotCommands(
  hostId: string | null,
  botId: string,
  agentId: AgentId,
  model?: string | null,
): Promise<void> {
  const key = botCommandsKey(hostId, botId, agentId)
  const flightKey = `${key}\0${model ?? ''}`
  const existing = inFlight.get(flightKey)
  if (existing) {
    const seq = (requestSeq.get(key) ?? 0) + 1
    requestSeq.set(key, seq)
    existing.seq = seq
    markLoading(key)
    return existing.promise
  }

  const epoch = epochOf(hostId)
  const seq = (requestSeq.get(key) ?? 0) + 1
  requestSeq.set(key, seq)
  markLoading(key)

  const params = {
    botId,
    agentId,
    ...(model !== undefined ? { model } : {}),
  }

  const entry: InFlightBotCommands = { promise: Promise.resolve(), seq }
  const read = hostAt(hostId, 'bots.listCommands', params)
    .then(
      ({ commands }) => (Array.isArray(commands) ? commands : null),
      () => null,
    )
    .then((commands) => {
      if (epochOf(hostId) !== epoch || requestSeq.get(key) !== entry.seq) return
      useBotCommandsStore.setState((s) => {
        const prev = s.byKey[key]
        return {
          byKey: {
            ...s.byKey,
            [key]: {
              commands: commands ?? prev?.commands ?? NONE,
              loaded: commands !== null || prev?.loaded === true,
              loading: false,
            },
          },
        }
      })
    })
    .finally(() => {
      if (inFlight.get(flightKey) === entry) inFlight.delete(flightKey)
    })

  entry.promise = read
  inFlight.set(flightKey, entry)
  return read
}

/** Drops any prepared hash reference so slash refresh falls back to `bots.listCommands`. */
export function clearBotPreparedCommandsRef(
  hostId: string | null,
  botId: string,
  agentId: AgentId,
): void {
  preparedRefs.delete(botCommandsKey(hostId, botId, agentId))
}

/** Updates cached draft commands from a ready or updated Bot prepared session. */
export function receiveBotPreparedCommands(
  hostId: string | null,
  botId: string,
  agentId: AgentId,
  commands: readonly SlashCommand[],
): void {
  const key = botCommandsKey(hostId, botId, agentId)
  clearBotPreparedCommandsRef(hostId, botId, agentId)
  requestSeq.set(key, (requestSeq.get(key) ?? 0) + 1)
  useBotCommandsStore.setState((s) => ({
    byKey: {
      ...s.byKey,
      [key]: {
        commands: [...commands],
        loaded: true,
        loading: false,
      },
    },
  }))
}

/** Reads a prepared Bot command list by hash; resolves true only when the hash read succeeded. */
export function loadBotPreparedCommands(
  hostId: string | null,
  botId: string,
  agentId: AgentId,
  sessionId: string,
  hash: string,
  retry = false,
): Promise<boolean> {
  const key = botCommandsKey(hostId, botId, agentId)
  const epoch = epochOf(hostId)
  const previousRef = preparedRefs.get(key)
  const sameRef = previousRef?.sessionId === sessionId && previousRef.hash === hash
  preparedRefs.set(key, { sessionId, hash })
  const seq = (requestSeq.get(key) ?? 0) + 1
  requestSeq.set(key, seq)
  useBotCommandsStore.setState((s) => {
    const previous = s.byKey[key]
    return {
      byKey: {
        ...s.byKey,
        [key]: {
          commands: sameRef ? (previous?.commands ?? NONE) : NONE,
          loaded: sameRef && previous?.loaded === true,
          loading: true,
        },
      },
    }
  })
  return loadCommandRef(hostId, sessionId, hash, { retry }).then((commands) => {
    if (epochOf(hostId) !== epoch || requestSeq.get(key) !== seq) return false
    if (
      commands &&
      preparedRefs.get(key)?.sessionId === sessionId &&
      preparedRefs.get(key)?.hash === hash
    ) {
      preparedRefs.set(key, { sessionId, hash: commands.hash })
    }
    useBotCommandsStore.setState((s) => {
      const previous = s.byKey[key]
      return {
        byKey: {
          ...s.byKey,
          [key]: {
            commands: commands?.commands ?? previous?.commands ?? NONE,
            loaded: commands !== null || previous?.loaded === true,
            loading: false,
          },
        },
      }
    })
    return commands !== null
  })
}

/** Retries the prepared hash request for a Bot composer after the user opens its slash menu. */
export function retryBotPreparedCommands(
  hostId: string | null,
  botId: string,
  agentId: AgentId,
): Promise<boolean> {
  const key = botCommandsKey(hostId, botId, agentId)
  const ref = preparedRefs.get(key)
  if (!ref) return Promise.resolve(false)
  if (useBotCommandsStore.getState().byKey[key]?.loaded) return Promise.resolve(true)
  return loadBotPreparedCommands(hostId, botId, agentId, ref.sessionId, ref.hash, true)
}

/** Refreshes legacy Bot commands on slash input, or retries the prepared hash if present. */
export function refreshBotCommandsForSlash(
  hostId: string | null,
  botId: string,
  agentId: AgentId,
  model?: string | null,
): Promise<void> {
  const key = botCommandsKey(hostId, botId, agentId)
  const epoch = epochOf(hostId)
  const retry = retryBotPreparedCommands(hostId, botId, agentId)
  const seqAfterStart = requestSeq.get(key) ?? 0
  return retry.then((loadedPrepared) => {
    if (loadedPrepared || epochOf(hostId) !== epoch) return
    if ((requestSeq.get(key) ?? 0) !== seqAfterStart) return
    clearBotPreparedCommandsRef(hostId, botId, agentId)
    return loadBotCommands(hostId, botId, agentId, model)
  })
}

/** Clears cached Bot draft commands for a disconnected or reset remote host. */
export function forgetHostBotCommands(hostId: string): void {
  const prefix = `${hostId}\0`
  hostEpoch.set(hostId, (hostEpoch.get(hostId) ?? 0) + 1)
  for (const flightKey of inFlight.keys()) {
    if (flightKey.startsWith(prefix)) inFlight.delete(flightKey)
  }
  for (const key of requestSeq.keys()) {
    if (key.startsWith(prefix)) requestSeq.delete(key)
  }
  for (const key of preparedRefs.keys()) {
    if (key.startsWith(prefix)) preparedRefs.delete(key)
  }
  useBotCommandsStore.setState((s) => {
    let changed = false
    const byKey: Record<string, BotCommandsEntry> = {}
    for (const [key, entry] of Object.entries(s.byKey)) {
      if (key.startsWith(prefix)) {
        changed = true
      } else {
        byKey[key] = entry
      }
    }
    return changed ? { byKey } : s
  })
}
