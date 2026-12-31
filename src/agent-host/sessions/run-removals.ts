import { HostError, notFound, SESSION_CLOSING } from '../errors'
import { t } from '../i18n'
import type { SessionRecord } from '../storage'
import type { Live } from './live'
import { managedRun } from './routine-access'
import { removedWhileStarting } from './start-cancelled'

export type RunRemoval = ReturnType<RunRemovals['begin']>

interface PendingRemoval {
  root: string
  keeping: boolean
  members: Set<string>
  retained: boolean
  committed: boolean
  finished: Promise<boolean>
  resolve(kept: boolean): void
}

export class RunRemovals {
  private readonly pending = new Map<string, PendingRemoval>()

  private readonly removingRoutines = new Map<string, Map<string, RunRemoval | null>>()

  constructor(
    private readonly records: ReadonlyMap<string, SessionRecord>,
    private readonly live: ReadonlyMap<string, Live>,
    private readonly family: (id: string) => SessionRecord[],
  ) {}

  shutdown(): void {
    for (const state of new Set(this.pending.values())) state.resolve(false)
    this.pending.clear()
    this.removingRoutines.clear()
  }

  // A connection in flight takes on the mode it started with. Wait for it and
  // any subsequent settings writes, never for a turn waiting to dispatch.
  async quiet(id: string, configQueues: ReadonlyMap<string, Promise<void>>): Promise<void> {
    // A prepared child keeps its opening promise even after the agent is ready.
    const opening = this.live.get(id)?.prepared?.opening
    if (opening) await opening.catch(() => {})
    for (;;) {
      const live = this.live.get(id)
      const coming = configQueues.get(id) ?? live?.opening ?? live?.attaching
      if (!coming) return
      await coming.catch(() => {})
    }
  }

  /** Reserve each family before the first await, including the time spent reading history. */
  beginRoutineRemoval(routineId: string): () => void {
    if (this.removingRoutines.has(routineId)) throw new Error('Routine removal already in progress')
    const guards = new Map<string, RunRemoval | null>()
    this.removingRoutines.set(routineId, guards)
    const finish = () => {
      this.removingRoutines.delete(routineId)
      for (const guard of guards.values()) guard?.end()
    }
    try {
      for (const record of this.records.values()) this.reserveRunRemoval(record)
      for (const live of this.live.values()) this.reserveRunRemoval(live.record)
      return finish
    } catch (error) {
      finish()
      throw error
    }
  }

  private reserveRunRemoval(record: SessionRecord): void {
    if (record.origin !== 'routine' || !record.routine) return
    const guards = this.removingRoutines.get(record.routine.routineId)
    if (!guards || guards.has(record.id)) return
    const family = this.family(record.id)
    guards.set(record.id, this.begin(record.id, family))
  }

  beginRunRemoval({ id: sessionId, routine }: SessionRecord): RunRemoval {
    const family = this.family(sessionId)
    const guards = routine && this.removingRoutines.get(routine.routineId)
    const guard = guards?.get(sessionId)
    if (!guards || !guard) return this.begin(sessionId, family)
    guard.include(family)
    // The individual cleanup now owns the guard, even if the batch fails.
    guards.set(sessionId, null)
    return guard
  }

  /** Drops what a run or a session it started was allowed to do unasked, besides its mode. */
  dropGivenAccess(record: SessionRecord): void {
    delete record.permissionPolicy
    delete record.sessionAlwaysAllow
    delete record.modeChosen
    const live = this.live.get(record.id)
    if (!live) return
    live.routineScope = null
    live.routineMode = null
    live.routineReadRoots = []
    live.startedMode = null
    live.taskPermission = null
    live.sessionAlwaysAllow = false
  }

  /**
   * Leaves the sessions started below a run, at any depth, only the permissions of those the user
   * starts themselves, except for the ones in `going`, which are deleted with it.
   */
  async forEachBelow(
    runId: string,
    going: readonly SessionRecord[],
    narrow: (id: string) => Promise<void>,
  ): Promise<void> {
    const done = new Set(going.map((record) => record.id))
    for (;;) {
      // A session can start another until it has lost the inherited permissions.
      const below = startedBelow(runId, this.records, this.live.values())
      const state = this.pending.get(runId)
      if (state)
        this.include(
          state,
          below.map((id) => ({ id })),
        )
      const id = below.find((id) => !done.has(id))
      if (id === undefined) return
      done.add(id)
      await narrow(id)
    }
  }

  /** A newly started or moved session is still part of the same permission change. */
  includeChild(record: SessionRecord): void {
    if (this.removingRoutines.size) this.reserveRunRemoval(record)
    if (!this.pending.size || this.pending.has(record.id)) return
    for (const id of [record.parentId, record.startedBy, record.formerParentId]) {
      const state = id && this.pending.get(id)
      if (!state) continue
      state.members.add(record.id)
      this.pending.set(record.id, state)
      return
    }
  }

  beforeChild(parentId?: string, startedBy?: string): Promise<void> | undefined {
    // A tool start already carries its caller's old scope. It cannot be resumed as
    // a manual start, which reads the parent's mode only after this wait.
    if (startedBy && this.pending.has(startedBy)) throw removedWhileStarting()
    if (parentId) return this.beforeWrite(parentId)
  }

  /** Allow a kept child to reconnect while its stored mode is inspected, without sending. */
  beforeUserSend(id: string, reconnect: () => Promise<void>): Promise<void> | undefined {
    const pending = this.beforeWrite(id)
    if (!pending) return
    const state = this.pending.get(id)
    if (!state?.keeping || state.root === id) return pending
    return Promise.all([pending, reconnect()]).then(() => {})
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

  private include(state: PendingRemoval, records: readonly { id: string }[]): void {
    for (const { id } of records) {
      const other = this.pending.get(id)
      if (other && other !== state) throw new Error('Run removal already in progress')
    }
    for (const { id } of records) {
      state.members.add(id)
      this.pending.set(id, state)
    }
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
      resolve,
    }
    const include = (records: readonly { id: string }[]) => {
      const below = startedBelow(id, this.records, this.live.values())
      this.include(state, [...records, ...below.map((id) => ({ id }))])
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
  // Adoption reuses a prepared child's agent and its already inherited mode.
  for (const live of liveSessions) records.set(live.id, live.record)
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
