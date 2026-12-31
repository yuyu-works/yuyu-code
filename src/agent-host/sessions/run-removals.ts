import { HostError, notFound, SESSION_CLOSING } from '../errors'
import { t } from '../i18n'
import type { SessionRecord } from '../storage'
import type { Live } from './live'
import { managedRun } from './routine-access'

export type RunRemoval = ReturnType<RunRemovals['begin']>

interface PendingRemoval {
  root: string
  members: Set<string>
  retained: boolean
  committed: boolean
  kept: boolean
  finished: Promise<boolean>
  resolve: (kept: boolean) => void
}

export class RunRemovals {
  private readonly pending = new Map<string, PendingRemoval>()
  private readonly watching = new Map<string, Set<PendingRemoval>>()

  constructor(
    private readonly stored: ReadonlyMap<string, SessionRecord>,
    private readonly live: ReadonlyMap<string, Live>,
    private readonly descendants: (id: string) => readonly SessionRecord[],
  ) {}

  /** Protect every known family before even the first page of runs arrives. */
  watch(routineId: string) {
    if (this.watching.has(routineId)) throw new Error('Routine deletion already in progress')
    const families = new Set<PendingRemoval>()
    this.watching.set(routineId, families)
    const finish = (succeeded: boolean) => {
      if (this.watching.get(routineId) !== families) return
      this.watching.delete(routineId)
      for (const state of families) this.release(state, succeeded && state.kept)
    }
    const register = (record: SessionRecord) => {
      if (record.origin === 'routine' && record.routine?.routineId === routineId)
        this.begin(record.id)
    }
    try {
      for (const record of this.stored.values()) if (!this.live.has(record.id)) register(record)
      for (const live of this.live.values()) if (!live.prepared) register(live.record)
      return finish
    } catch (error) {
      finish(false)
      throw error
    }
  }

  cancel(): void {
    this.watching.clear()
    for (const state of this.pending.values()) this.release(state, false)
  }

  private release(state: PendingRemoval, kept: boolean): void {
    for (const id of state.members) if (this.pending.get(id) === state) this.pending.delete(id)
    state.resolve(kept)
  }

  /** A run or a child can appear after the first scan, even in a different project. */
  private find(id: string): PendingRemoval | undefined {
    if (this.pending.has(id) || !this.watching.size) return this.pending.get(id)
    const ancestors = new Set([id])
    for (const key of ancestors) {
      const record = this.live.get(key)?.record ?? this.stored.get(key)
      if (!record) continue
      if (
        record.origin === 'routine' &&
        record.routine &&
        this.watching.has(record.routine.routineId)
      )
        this.begin(key)
      const state = this.pending.get(key)
      if (state) {
        state.members.add(id)
        this.pending.set(id, state)
        return state
      }
      for (const parent of [record.parentId, record.formerParentId, record.startedBy]) {
        if (parent) ancestors.add(parent)
      }
    }
  }

  /** An open can arrive before the device reports which session it is showing. */
  retain(id: string): PendingRemoval | undefined {
    const removal = this.find(id)
    if (!removal) return
    if (removal.committed) throw notFound(t('session.notFound'))
    removal.retained = true
    return removal
  }

  /** A closed session may not have told us which option sets its mode yet. */
  beforeMode(id: string, optionId: string, live?: Live): Promise<string> | undefined {
    if (!this.find(id)) return
    const option = live?.thread.session.config.find((item) => item.id === optionId)
    if (!option || option.category === 'mode') return this.beforeWrite(id)
  }

  /** Never act for the user with the permissions of a departing routine. */
  beforeWrite(id: string, live?: Live): Promise<string> | undefined {
    return this.retain(id)?.finished.then((kept) => {
      if (
        !kept ||
        this.find(id) ||
        (live && (live !== this.live.get(id) || live.closing || live.removing))
      )
        throw new HostError('busy', t('session.closing'), { reason: SESSION_CLOSING })
      return id
    })
  }

  begin(id: string) {
    const record = this.live.get(id)?.record ?? this.stored.get(id)
    const families = record?.routine && this.watching.get(record.routine.routineId)
    const existing = this.pending.get(id)
    if (existing && (existing.root !== id || !families?.has(existing)))
      throw new Error('Run removal already in progress')
    const state = existing ?? newRemoval(id)
    const active = () => !state.members.size || this.pending.get(id) === state
    const include = (records: readonly { id: string }[]) => {
      if (!active()) throw new Error('Run removal cancelled')
      for (const { id } of records) {
        const other = this.pending.get(id)
        if (other && other !== state) throw new Error('Run removal already in progress')
      }
      for (const { id } of records) {
        state.members.add(id)
        this.pending.set(id, state)
      }
    }
    include([{ id }, ...this.descendants(id)])
    families?.add(state)
    return {
      include,
      // A refused deletion goes through the routine's normal keep path.
      commit: (inUse: boolean) => {
        if (!active() || state.retained || inUse) throw new Error('Run is now in use')
        state.committed = true
      },
      // Reopening is safe during narrowing. User writes still wait for the whole family.
      keeping: () => {
        state.committed = false
      },
      end: (kept = false) => {
        if (families) state.kept = kept
        else this.release(state, kept)
      },
    }
  }
}

function newRemoval(root: string): PendingRemoval {
  const { promise: finished, resolve } = Promise.withResolvers<boolean>()
  return {
    root,
    members: new Set(),
    retained: false,
    committed: false,
    kept: false,
    finished,
    resolve,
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
