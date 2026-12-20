import { create } from 'zustand'

/** How long an answer may take before the connection is looked at. */
const LOOK_MS = 2_500

/** What a computer has at hand takes longer than this only over a slow connection. */
const PING_MS = 1_500

interface SlowLine {
  /** Computers behind a slow connection by id, '' being the one a web client opened. */
  slow: string[]
  /** Where a wait that no view speaks of has gone on for a while, oldest first. */
  waiting: string[]
}

/** The computers the user waits for, and which of them are behind a slow connection. */
export const useSlowLineStore = create<SlowLine>(() => ({ slow: [], waiting: [] }))

export const lineKey = (hostId: string | null): string => hostId ?? ''

const pings = new Map<string, Promise<boolean>>()
const looking = new Map<string, number>()
const unsaid = new Map<string, number>()

const after = (ms: number): Promise<void> => new Promise((resolve) => setTimeout(resolve, ms))

/** Whether the computer answered a ping in time. A refusal is an answer too. */
function isQuick(key: string, ping: () => Promise<unknown>): Promise<boolean> {
  const under = pings.get(key)
  if (under) return under
  const answered = ping().then(
    () => true,
    () => true,
  )
  const quick = Promise.race([answered, after(PING_MS).then(() => false)])
  pings.set(key, quick)
  void quick.then(() => pings.delete(key))
  return quick
}

function count(counts: Map<string, number>, key: string, by: 1 | -1): number {
  const now = (counts.get(key) ?? 0) + by
  if (now > 0) counts.set(key, now)
  else counts.delete(key)
  return now
}

/** Puts `key` in one of the lists or takes it out. */
function mark(list: keyof SlowLine, key: string, on: boolean): void {
  useSlowLineStore.setState((s) => {
    if (s[list].includes(key) === on) return s
    return { [list]: on ? [...s[list], key] : s[list].filter((k) => k !== key) }
  })
}

/**
 * Looks at the connection to a host while `request` waits for its answer. `said` is true where a
 * view says itself what it waits for.
 */
export function watchLine(
  hostId: string | null,
  request: Promise<unknown>,
  ping: () => Promise<unknown>,
  said: boolean,
): void {
  const key = lineKey(hostId)
  let over = false
  let seen = false
  const look = async () => {
    seen = true
    count(looking, key, 1)
    if (!said && count(unsaid, key, 1) === 1) mark('waiting', key, true)
    while (!over) {
      const quick = await isQuick(key, ping)
      if (over) return
      mark('slow', key, !quick)
      await after(LOOK_MS)
    }
  }
  const timer = setTimeout(() => void look(), LOOK_MS)
  const answered = () => {
    over = true
    clearTimeout(timer)
    if (!seen) return
    if (count(looking, key, -1) === 0) mark('slow', key, false)
    if (!said && count(unsaid, key, -1) === 0) mark('waiting', key, false)
  }
  void request.then(answered, answered)
}
