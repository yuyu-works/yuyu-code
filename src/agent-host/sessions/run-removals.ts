import { HostError, notFound, SESSION_CLOSING } from '../errors'
import { t } from '../i18n'
import type { SessionRecord } from '../storage'
import type { Live } from './live'
import { managedRun } from './routine-access'

export type RunRemoval = ReturnType<RunRemovals['begin']>

interface PendingRemoval {
  root: string
  keeping: boolean
  members: Set<string>
  retained: boolean
  committed: boolean
  finished: Promise<boolean>
}

export class RunRemovals {
  private readonly pending = new Map<string, PendingRemoval>()

  /** A newly started or moved session is still part of the same permission change. */
  includeChild(record: SessionRecord): void {
    if (!this.pending.size || this.pending.has(record.id)) return
    for (const id of [record.parentId, record.startedBy, record.formerParentId]) {
      const state = id && this.pending.get(id)
      if (!state) continue
      state.members.add(record.id)
      this.pending.set(record.id, state)
      return
    }
  }

  canReconnect(id: string): boolean {
    const state = this.pending.get(id)
    return !!state?.keeping && state.root !== id
  }

  /** An open can arrive before the device reports which session it is showing. */
  retain(id: string): PendingRemoval | undefined {
    const removal = this.pending.get(id)
    if (!removal) return
    if (removal.committed) throw notFound(t('session.notFound'))
    removal.retained = true
    return removal
  }

  /** A closed session may not have told us which option sets its mode yet. */
  beforeMode(id: string, optionId: string, live?: Live): Promise<void> | undefined {
    if (!this.pending.has(id)) return
    const option = live?.thread.session.config.find((item) => item.id === optionId)
    if (!option || option.category === 'mode') return this.beforeWrite(id)
  }

  /** Never act for the user with the permissions of a departing routine. */
  beforeWrite(id: string): Promise<void> | undefined {
    return this.retain(id)?.finished.then((kept) => {
      if (!kept) throw new HostError('busy', t('session.closing'), { reason: SESSION_CLOSING })
    })
  }

  begin(id: string, children: readonly { id: string }[] = []) {
    const { promise: finished, resolve } = Promise.withResolvers<boolean>()
    const state: PendingRemoval = {
      root: id,
      members: new Set(),
      retained: false,
      committed: false,
      keeping: false,
      finished,
    }
    const include = (records: readonly { id: string }[]) => {
      for (const { id } of records) {
        const other = this.pending.get(id)
        if (other && other !== state) throw new Error('Run removal already in progress')
      }
      for (const { id } of records) {
        state.members.add(id)
        this.pending.set(id, state)
      }
    }
    include([{ id }, ...children])
    return {
      include,
      // A refused deletion goes through the routine's normal keep path.
      commit: (inUse: boolean) => {
        if (state.retained || inUse) throw new Error('Run is now in use')
        state.committed = true
      },
      // Reconnecting for a mode check does not release any user writes.
      keeping: () => {
        state.keeping = true
      },
      end: (kept = false) => {
        for (const key of state.members) {
          if (this.pending.get(key) === state) this.pending.delete(key)
        }
        resolve(kept)
      },
    }
  }
}

// A mode change can take over a run without adding anything to its message history.
export function takenOver(
  record: SessionRecord,
  live: Live | undefined,
  changing: boolean,
): boolean {
  return (
    record.origin === 'routine' &&
    (!managedRun(record) || live?.routineUserTakenOver === true || changing)
  )
}

/** The user's sessions below a run, each after the one it is from, even if moved out of there. */
export function startedBelow(
  runId: string,
  stored: ReadonlyMap<string, SessionRecord>,
  liveSessions: Iterable<Live>,
): string[] {
  const records = new Map(stored)
  for (const live of liveSessions) if (!live.prepared) records.set(live.id, live.record)
  const found = new Set([runId])
  for (const id of found) {
    const left = records.get(id)?.leftSubSessions
    for (const record of records.values()) {
      const from = [record.parentId, record.formerParentId, record.startedBy]
      if (record.origin !== 'user' || !(from.includes(id) || left?.includes(record.id))) continue
      found.add(record.id)
    }
  }
  return [...found].slice(1)
}
