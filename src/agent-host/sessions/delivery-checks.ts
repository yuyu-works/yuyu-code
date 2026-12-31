// A delivery check can only reuse an answer that keeps the worktree untouched.

import type { WorktreeInspection } from '@shared/git'
import { pathKey } from '../paths'
import type { SessionRecord, WorktreeRecord } from '../storage'
import type { DeliveryRefs } from '../worktrees/api'
import { incompleteMergeCheck } from '../worktrees/delivery-refs'
import { worktreeUnsettled } from '../worktrees/held-work'
import type { SessionManagerDeps } from './deps'
import { fetchSessionWorktreeRepositories, isFolder } from './worktree-records'

const FETCH_MS = 60_000
const RECHECK_MS = 6 * 60 * 60_000

type Repository = {
  started: number
  fetched?: boolean
  pending?: Promise<void>
  failed?: number
  refs?: Promise<DeliveryRefs | null>
}
type Inspection = WorktreeInspection & { others: string[] }
type Check = {
  turnEndedAt?: number
  workEndedAt?: number
  deliveredInto?: string
  explain?: boolean
  expected?: WorktreeInspection
}

// A project out of reach, as on a drive that is not connected, may still have the change.
export async function deliveryReachable(project: string, tree: WorktreeRecord): Promise<boolean> {
  const repos = (tree.repositories ?? []).map((entry) => entry.repo)
  const there = await Promise.all([project, ...repos].map((item) => isFolder(item)))
  return there.every(Boolean)
}

export function deliveryGone(state: WorktreeInspection, why: 'merged' | 'discarded'): boolean {
  return (
    !state.exists &&
    !state.branchExists &&
    !(why === 'merged' && (state.unlisted || state.outOfReach || state.unsavedHead))
  )
}

export class DeliveryChecks {
  private readonly repos = new Map<string, Repository>()
  private readonly kept = new Map<string, { stamp: string; checked: number }>()
  private readonly now: () => number
  private pruned = 0

  constructor(private readonly deps: SessionManagerDeps) {
    this.now = deps.now ?? Date.now
  }

  private prune(now: number): void {
    if (now >= this.pruned && now - this.pruned < FETCH_MS) return
    this.pruned = now
    for (const [id, entry] of this.kept) {
      if (now < entry.checked || now - entry.checked >= RECHECK_MS) this.kept.delete(id)
    }
    for (const [key, entry] of this.repos) {
      if (!entry.pending && (now < entry.started || now - entry.started >= FETCH_MS)) {
        this.repos.delete(key)
      }
    }
  }

  async fetch(
    record: Pick<
      SessionRecord,
      'projectPath' | 'worktree' | 'externalWorktree' | 'botDelivery' | 'lastTurn'
    >,
    fresh: boolean,
  ): Promise<void> {
    // A sibling may have checked this repository before the current work was delivered.
    const since = Math.max(record.botDelivery?.reportedAt ?? 0, record.lastTurn?.endedAt ?? 0)
    await fetchSessionWorktreeRepositories(
      { fetch: (repo) => this.fetchProject(repo, fresh, since) },
      record,
      this.deps.platform,
      (level, message) => this.deps.diagnostics.log(level, message),
    )
  }

  /** Local delivery sweeps and incoming merge checks share the same repository window. */
  async fetchProject(repo: string, fresh = false, since = 0): Promise<void> {
    const git = this.deps.git()
    if (!git) return
    const key = pathKey(repo, this.deps.platform)
    const now = this.now()
    this.prune(now)
    const previous = this.repos.get(key)
    if (previous && !fresh && previous.started >= since) {
      if (previous.pending) return previous.pending
      if (previous.failed !== undefined) {
        if (now < previous.failed) return
      } else if (previous.fetched && now >= previous.started && now - previous.started < FETCH_MS) {
        return
      }
    }

    const entry: Repository = { started: now }
    this.repos.set(key, entry)
    entry.pending = git
      .fetch(repo)
      .then(() => {
        entry.fetched = true
      })
      .catch((error: unknown) => {
        // Retry once on the next request, then spare an offline remote the rest of a burst.
        entry.failed = this.now() + (previous?.failed === undefined ? 0 : 5000)
        throw error
      })
      .finally(() => {
        delete entry.pending
      })
    return entry.pending
  }

  private async refs(repo: string, stale?: DeliveryRefs): Promise<DeliveryRefs | null> {
    const key = pathKey(repo, this.deps.platform)
    const now = this.now()
    let entry = this.repos.get(key)
    if (entry?.failed !== undefined || entry?.pending) return null
    // A checkout can also be inspected before the first scheduled fetch.
    if (!entry || now < entry.started || now - entry.started >= FETCH_MS) {
      entry = { started: now }
      this.repos.set(key, entry)
    }
    // Removing a tracked branch can rewrite config or packed-refs. Replace only the
    // invalid snapshot, keeping the fetch window and sharing any concurrent rebuild.
    const listing = entry.refs
    if (stale && listing && (await listing) === stale && entry.refs === listing) delete entry.refs
    return (entry.refs ??= this.deps.worktrees?.deliveryRefs?.(repo) ?? Promise.resolve(null))
  }

  private async inputs(projectPath: string, tree: WorktreeRecord, into?: string) {
    if (!(await deliveryReachable(projectPath, tree))) return null
    const parts = tree.repositories?.length ? tree.repositories : [{ ...tree, repo: projectPath }]
    const result = []
    for (const part of parts) {
      const refs = await this.refs(part.repo)
      const work = { ...part, branch: tree.branch }
      let input = await refs?.fingerprint(work, into)
      if (!input && refs?.stale) {
        const fresh = await this.refs(part.repo, refs)
        input = await fresh?.fingerprint(work, into)
      }
      if (!input) return null
      result.push(input)
    }
    return result
  }

  forget(id: string): void {
    this.kept.delete(id)
  }

  /** Null means only "still unmerged". A deletion always needs a new inspection. */
  async inspect(
    record: SessionRecord,
    check: Check | null,
    mark: string | number | null,
    available: () => Promise<boolean>,
    inspect: () => Promise<Inspection>,
  ): Promise<Inspection | null> {
    const { id, projectPath, worktree } = record
    const now = this.now()
    this.prune(now)
    const previous = this.kept.get(id)
    this.forget(id)
    if (!worktree || worktree.pending || !check || check.explain || check.expected) return inspect()
    const inputs = await this.inputs(projectPath, worktree, check.deliveredInto).catch(() => null)
    if (!inputs || !(await available())) return inspect()
    const stamp = JSON.stringify([
      projectPath,
      worktree.path,
      worktree.branch,
      worktree.repositories,
      inputs,
      check.deliveredInto,
      mark,
      record.lastTurn?.endedAt,
      record.lastTurn?.workedMs,
      check.turnEndedAt,
      check.workEndedAt,
      record.archivedAt,
      record.unarchivedAt,
      record.pinnedAt,
    ])
    if (
      previous?.stamp === stamp &&
      now >= previous.checked &&
      now - previous.checked < RECHECK_MS
    ) {
      this.kept.set(id, previous)
      return null
    }

    const state = await inspect()
    const parts = state.repositories?.length ? state.repositories : [state]
    if (
      !state.merged &&
      state.exists &&
      !state.others.length &&
      worktreeUnsettled(state) === 'unpushed' &&
      inputs.length === parts.length &&
      parts.every(
        (part, i) =>
          !(incompleteMergeCheck in part) &&
          part.exists &&
          part.branchExists &&
          !part.unsavedHead &&
          part.checkout === part.head &&
          part.head === inputs[i]?.head,
      )
    ) {
      this.kept.set(id, { stamp, checked: now })
    }
    return state
  }
}
