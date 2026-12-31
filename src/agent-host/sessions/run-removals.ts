import { HostError, notFound, SESSION_CLOSING } from '../errors'
import { t } from '../i18n'
import type { SessionRecord } from '../storage'
import type { Live } from './live'
import { managedRun } from './routine-access'
import { removedWhileStarting } from './start-cancelled'

export type RunRemoval = ReturnType<RunRemovals['begin']>

interface PendingRemoval {
  root: string
  retained: boolean
  committed: boolean
  kept: boolean
  finished: Promise<boolean>
  resolve: (kept: boolean) => void
}

export class RunRemovals {
  private failures = 0

  get revision(): number {
    return this.failures
  }

  private readonly pending = new Map<string, PendingRemoval>()
  private readonly watching = new Map<string, Set<PendingRemoval>>()

  constructor(
    private readonly stored: ReadonlyMap<string, SessionRecord>,
    private readonly live: ReadonlyMap<string, Live>,
    private readonly owner: { assertUserWritable(id: string): void },
  ) {}

  /** Protect every known family before even the first page of runs arrives. */
  watch(routineId: string) {
    if (this.watching.has(routineId)) throw new Error('Routine deletion already in progress')
    const families = new Set<PendingRemoval>()
    this.watching.set(routineId, families)
    const finish = (succeeded: boolean) => {
      if (this.watching.get(routineId) !== families) return
      if (!succeeded) this.invalidate(routineId, families)
      this.watching.delete(routineId)
      for (const state of families) this.release(state, succeeded && state.kept)
    }
    return finish
  }

  cancel(): void {
    for (const [id, families] of this.watching) this.invalidate(id, families)
    this.watching.clear()
    for (const state of this.pending.values()) this.release(state, false)
  }

  private release(state: PendingRemoval, kept: boolean): void {
    this.pending.delete(state.root)
    state.resolve(kept)
  }

  /** A failed cleanup can start and finish inside one await, before a send can wait on
   * it. Invalidate only preparations in those live sessions. New sends are unaffected. */
  private invalidate(routineId: string, families: Set<PendingRemoval>): void {
    const failed = ++this.failures
    for (const live of this.live.values()) {
      for (const key of this.ancestors(live.id)) {
        const state = this.pending.get(key)
        const record = this.live.get(key)?.record ?? this.stored.get(key)
        if ((state && families.has(state)) || record?.routine?.routineId === routineId) {
          live.failedRunCleanup = failed
          break
        }
      }
    }
  }

  /** Look up the same ancestry as narrowBelow, including children left by an archive.
   * Only the run owns a wait. Child links can change at any time. */
  private find(id: string): PendingRemoval | undefined {
    if (this.pending.has(id) || !this.watching.size) return this.pending.get(id)
    for (const key of this.ancestors(id)) {
      const active = this.pending.get(key)
      if (active) return active
      const record = this.live.get(key)?.record ?? this.stored.get(key)
      if (!record) continue
      if (record.routine && this.watching.has(record.routine.routineId)) {
        this.begin(key)
        return this.pending.get(key)
      }
    }
  }

  private *ancestors(id: string) {
    const ancestors = new Set([id])
    for (const key of ancestors) {
      yield key
      const record = this.live.get(key)?.record ?? this.stored.get(key)
      if (!record) continue
      for (const parent of [record.parentId, record.formerParentId, record.startedBy]) {
        if (parent) ancestors.add(parent)
      }
      for (const parent of this.records()) {
        if (parent.leftSubSessions?.includes(key)) ancestors.add(parent.id)
      }
    }
  }

  private *records() {
    for (const record of this.stored.values()) if (!this.live.has(record.id)) yield record
    for (const live of this.live.values()) if (!live.prepared) yield live.record
  }

  /** Even a detached or cross-project child is enough to keep the run. */
  hasChildren(id: string): boolean {
    const root = this.live.get(id)?.record ?? this.stored.get(id)
    if (root?.leftSubSessions?.length) return true
    for (const record of this.records()) {
      if (record.parentId === id || record.formerParentId === id || record.startedBy === id)
        return true
    }
    return false
  }

  /** An open can arrive before the device reports which session it is showing. */
  retain(id: string): PendingRemoval | undefined {
    const removal = this.find(id)
    if (!removal) return
    if (removal.committed) throw notFound(t('session.notFound'))
    removal.retained = true
    return removal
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

  /** A prepared agent keeps its opening promise even after it is ready. */
  async quiet(id: string, configQueues: ReadonlyMap<string, Promise<void>>): Promise<void> {
    await this.live.get(id)?.prepared?.opening.catch(() => {})
    // Another change may have joined while we waited for a connection or config write.
    for (;;) {
      const live = this.live.get(id)
      const coming = configQueues.get(id) ?? live?.opening ?? live?.attaching
      if (!coming) return
      await coming.catch(() => {})
    }
  }

  beforeChild(parentId?: string, starter?: string): Promise<void> | undefined {
    // A tool carries a captured permission scope. Only manual starts can wait and inherit anew.
    if (starter && this.find(starter)) throw removedWhileStarting()
    if (parentId) return this.beforeWrite(parentId)
  }

  /** A closed session may not have told us which option sets its mode yet. */
  beforeMode(id: string, optionId: string, live?: Live): Promise<void> | undefined {
    if (!this.find(id)) return
    const option = live?.thread.session.config.find((item) => item.id === optionId)
    if (!option || option.category === 'mode') return this.beforeWrite(id)
  }

  /** The turn in front can end long after the user pressed Resume. */
  beforeDequeue(live: Live): Promise<void> | undefined {
    if (!this.watching.size && !this.pending.size) return
    if (
      live.thread.session.queue.some((item) => item.source === 'user' || live.sentOn.has(item.id))
    )
      return this.beforeWrite(live.id, live)
  }

  /** Never act for the user with the permissions of a departing routine. */
  beforeWrite(id: string, live?: Live, since = this.failures): Promise<void> | undefined {
    if ((live?.failedRunCleanup ?? 0) > since)
      throw new HostError('busy', t('session.closing'), { reason: SESSION_CLOSING })
    return this.retain(id)?.finished.then((kept) => {
      if (
        !kept ||
        this.find(id) ||
        (live && (live !== this.live.get(id) || live.closing || live.removing))
      )
        throw new HostError('busy', t('session.closing'), { reason: SESSION_CLOSING })
      this.owner.assertUserWritable(id)
    })
  }

  begin(id: string) {
    const record = this.live.get(id)?.record ?? this.stored.get(id)
    const families = record?.routine && this.watching.get(record.routine.routineId)
    const existing = this.pending.get(id)
    if (existing && !families?.has(existing)) throw new Error('Run removal already in progress')
    const state = existing ?? newRemoval(id)
    this.pending.set(id, state)
    families?.add(state)
    return {
      // A refused deletion goes through the routine's normal keep path.
      commit: (inUse: boolean) => {
        if (this.pending.get(id) !== state || state.retained || inUse || this.hasChildren(id))
          throw new Error('Run is now in use')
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
    retained: false,
    committed: false,
    kept: false,
    finished,
    resolve,
  }
}

// Opening a run or choosing its mode need not leave anything in its message history.
export function takenOver(
  record: SessionRecord,
  live: Live | undefined,
  changing: boolean,
): boolean {
  return (
    record.routineOpened === true ||
    !managedRun(record) ||
    live?.routineUserTakenOver === true ||
    changing
  )
}

/** The user's sessions below a run, each after the one it is from, even if moved out of there. */
export function startedBelow(
  runId: string,
  stored: ReadonlyMap<string, SessionRecord>,
  liveSessions: Iterable<Live>,
): string[] {
  const records = new Map(stored)
  // Adoption reuses the prepared agent, including its inherited mode.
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
