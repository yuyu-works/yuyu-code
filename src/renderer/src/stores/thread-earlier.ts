import { diffPathOf, toolContentItems, type ThreadEntry, type ThreadState } from '@shared/thread'

export interface EarlierArtifact {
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

function artifactOf(entry: Extract<ThreadEntry, { kind: 'artifact' }>): EarlierArtifact {
  const { id, artifactId, title, version, action } = entry
  return { entryId: id, artifactId, title, version, deleted: action === 'delete' }
}

/** Pages may have been read back or jumped to. Refresh a known write in its original place. */
function artifactEntries(
  earlier: EarlierHistory | undefined,
  byId: ThreadState['byId'],
  ids: Iterable<string>,
): Map<string, EarlierArtifact> {
  const entries = new Map(earlier?.artifacts.map((entry) => [entry.entryId, entry]))
  for (const id of ids) {
    const entry = byId[id]
    if (entry?.kind === 'artifact') entries.set(id, artifactOf(entry))
  }
  return entries
}

/** The latest action on each artifact, in chronological order, including deletions. */
export function mergeThreadArtifacts(
  earlier: EarlierHistory | undefined,
  state: Pick<ThreadState, 'order' | 'byId'>,
): EarlierArtifact[] {
  const last = new Map<string, EarlierArtifact>()
  for (const entry of artifactEntries(earlier, state.byId, state.order).values()) {
    last.delete(entry.artifactId)
    last.set(entry.artifactId, entry)
  }
  return [...last.values()]
}

export function carryEarlierHistory(
  earlier: EarlierHistory | undefined,
  state: ThreadState,
  dropped: readonly string[] | ReadonlySet<string>,
): EarlierHistory | undefined {
  const paths = new Set(earlier?.paths)
  const add = (path: string): void => {
    paths.add(path)
  }
  for (const id of dropped) {
    const entry = state.byId[id]
    if (entry) forEachTouchedPath(entry, add)
  }
  const artifacts = [...artifactEntries(earlier, state.byId, dropped).values()]
  return paths.size || artifacts.length ? { paths, artifacts } : undefined
}
