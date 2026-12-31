// Derives the repository-relative file paths edited, created, moved, or deleted by the active
// session's completed tool calls so Changes can group them into "This session" and "Other changes".

import { useRef } from 'react'
import { hostFilePath, isAbsolutePath, relativeToRoot } from '@shared/file-location'
import type { ChangedFile } from '@shared/git'
import type { ThreadState } from '@shared/thread'
import { hostPath } from '@renderer/lib/host-paths'
import { forEachTouchedPath, type EarlierHistory } from '@renderer/stores/thread-earlier'
import { useThreadsStore } from '@renderer/stores/threads'

const EMPTY_SET: ReadonlySet<string> = new Set()
const WINDOWS_DRIVE = /^[a-z]:/i

function isWindowsRoot(root: string): boolean {
  const plain = hostPath(root)
  return plain.includes('\\') || WINDOWS_DRIVE.test(plain)
}

function toRepoRelative(
  rawPath: string,
  repoRoot: string,
  sessionProjectPath: string,
): string | null {
  if (!rawPath) return null
  if (isAbsolutePath(rawPath) || rawPath.startsWith('kettu-host:')) {
    return relativeToRoot(rawPath, repoRoot)
  }
  const resolved = hostFilePath(sessionProjectPath, rawPath)
  return relativeToRoot(resolved, repoRoot)
}

function sameStringSet(a: ReadonlySet<string>, b: ReadonlySet<string>): boolean {
  if (a.size !== b.size) return false
  for (const item of a) {
    if (!b.has(item)) return false
  }
  return true
}

export function collectSessionRepoPaths(
  state: Pick<ThreadState, 'order' | 'byId'> | null | undefined,
  repoRoot: string,
  sessionProjectPath: string,
  earlier?: EarlierHistory,
): ReadonlySet<string> {
  if (!state) return EMPTY_SET
  const windows = isWindowsRoot(repoRoot)
  let paths: Set<string> | null = null
  const add = (rawPath: string): void => {
    const rel = toRepoRelative(rawPath, repoRoot, sessionProjectPath)
    if (rel === null) return
    paths ??= new Set()
    paths.add(windows ? rel.toLowerCase() : rel)
  }

  earlier?.paths.forEach(add)
  for (const id of state.order) {
    const entry = state.byId[id]
    if (entry) forEachTouchedPath(entry, add)
  }
  return paths ?? EMPTY_SET
}

/**
 * Returns the set of repository-relative paths (lowercased on Windows roots) touched by completed
 * write tools in `sessionId`. Memoizes by value so unrelated streaming deltas do not re-render.
 */
export function useSessionTouchedPaths(
  sessionId: string | null,
  repoRoot: string,
  sessionProjectPath: string,
): ReadonlySet<string> {
  const cacheRef = useRef<{
    sessionId: string | null
    repoRoot: string
    sessionProjectPath: string
    result: ReadonlySet<string>
  }>({ sessionId: null, repoRoot: '', sessionProjectPath: '', result: EMPTY_SET })

  return useThreadsStore((s) => {
    const replica = sessionId ? s.replicas[sessionId] : undefined
    const next = collectSessionRepoPaths(
      replica?.state,
      repoRoot,
      sessionProjectPath,
      replica?.earlier,
    )
    const prev = cacheRef.current
    if (
      prev.sessionId === sessionId &&
      prev.repoRoot === repoRoot &&
      prev.sessionProjectPath === sessionProjectPath &&
      sameStringSet(prev.result, next)
    ) {
      return prev.result
    }
    cacheRef.current = { sessionId, repoRoot, sessionProjectPath, result: next }
    return next
  })
}

/** Whether `file` (or its rename source) matches `touched` from `useSessionTouchedPaths`. */
export function isFileTouchedBySession(
  file: Pick<ChangedFile, 'path' | 'oldPath'>,
  touched: ReadonlySet<string>,
  repoRoot: string,
): boolean {
  if (touched.size === 0) return false
  const windows = isWindowsRoot(repoRoot)
  const key = (path: string) => (windows ? path.toLowerCase() : path)
  return touched.has(key(file.path)) || (file.oldPath !== null && touched.has(key(file.oldPath)))
}
