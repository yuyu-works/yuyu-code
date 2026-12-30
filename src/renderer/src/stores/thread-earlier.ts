import { diffPathOf, toolContentItems, type ThreadEntry, type ThreadState } from '@shared/thread'
import type { Replica } from './thread-replica'

type HistoryWindow = Pick<Replica, 'earlier' | 'older' | 'gap'>

export interface EarlierArtifact {
  /** Ordering hint only. Rewinds can leave holes, so this is never a paging cursor. */
  position: number
  entryId: string
  artifactId: string
  deleted: boolean
  title: string
  version: number | null
}

/** Only data needed by session-wide lists. Never retain the tool, its output or its diff. */
export interface EarlierHistory {
  paths: ReadonlySet<string>
  artifacts: readonly EarlierArtifact[]
}

/** Reconcile released writes once after joining a snapshot or applying a truncate. */
export function reconcileEarlierArtifacts(
  earlier: EarlierHistory | undefined,
  { state, older, gap }: Pick<Replica, 'older' | 'gap'> & { state: ThreadState },
  before?: ThreadState,
): EarlierHistory | undefined {
  if (!earlier?.artifacts.length) return earlier
  const start = older ?? 0
  const artifacts = earlier.artifacts.filter(({ entryId, position }) => {
    if (entryId in state.byId) return true
    if (before && entryId in before.byId) return false
    // A rewind can take back an entire gap. Check missing writes only in the now
    // continuous range. Holes can underestimate a position and leave a stale row,
    // but cannot move an older surviving write into the range.
    return position < start || (gap !== null && position >= gap.from)
  })
  return artifacts.length === earlier.artifacts.length ? earlier : { ...earlier, artifacts }
}

const WRITE_TOOL_KINDS = new Set(['edit', 'delete', 'move'])

export function forEachTouchedPath(entry: ThreadEntry, add: (path: string) => void): void {
  if (entry.kind !== 'tool' || entry.status !== 'completed') return
  let foundDiff = false
  for (const item of toolContentItems(entry)) {
    const path = diffPathOf(item)
    if (path !== null) {
      add(path)
      foundDiff = true
    }
  }
  if (!foundDiff && !WRITE_TOOL_KINDS.has(entry.toolKind)) return
  for (const location of entry.locations) {
    if (location.path) add(location.path)
  }
}

/** Older pages can predate even the first page we opened. A jump can leave a gap between
 * those pages and the live tail. Start counting afresh at the known start of each span. */
function artifactEntries(
  paging: HistoryWindow | undefined,
  byId: ThreadState['byId'],
  ids: Iterable<string>,
): EarlierArtifact[] {
  const earlier = paging?.earlier
  const entries = new Map(earlier?.artifacts.map((entry) => [entry.entryId, entry]))
  let position = paging?.older ?? 0
  for (const id of ids) {
    if (paging?.gap?.beforeEntryId === id) position = paging.gap.before
    const entry = byId[id]
    if (entry?.kind === 'artifact') {
      const { artifactId, title, version, action } = entry
      entries.set(id, {
        position,
        entryId: id,
        artifactId,
        title,
        version,
        deleted: action === 'delete',
      })
    }
    position++
  }
  const ordered = [...entries.values()]
  if (earlier?.artifacts.length) ordered.sort((a, b) => a.position - b.position)
  return ordered
}

/** The latest action on each artifact, in chronological order, including deletions. */
export function mergeThreadArtifacts(
  paging: HistoryWindow | undefined,
  state: Pick<ThreadState, 'order' | 'byId'>,
): EarlierArtifact[] {
  const last = new Map<string, EarlierArtifact>()
  for (const entry of artifactEntries(paging, state.byId, state.order)) {
    last.delete(entry.artifactId)
    last.set(entry.artifactId, entry)
  }
  return [...last.values()]
}

export function carryEarlierHistory(
  paging: HistoryWindow,
  state: ThreadState,
  dropped: readonly string[] | ReadonlySet<string>,
): EarlierHistory | undefined {
  const paths = new Set(paging.earlier?.paths)
  const add = (path: string): void => {
    paths.add(path)
  }
  for (const id of dropped) {
    const entry = state.byId[id]
    if (entry) forEachTouchedPath(entry, add)
  }
  const artifacts = artifactEntries(paging, state.byId, dropped)
  return paths.size || artifacts.length ? { paths, artifacts } : undefined
}
