// Safe, bounded line counting for untracked working-tree text files so status totals and per-file
// change lists agree on newly created files without stalling large repositories.

import { constants } from 'node:fs'
import { lstat, open, realpath } from 'node:fs/promises'
import { basename, dirname, isAbsolute, join, relative, resolve, sep } from 'node:path'
import { GIT_CHANGES_LIMIT } from '@shared/git'
import type { Platform } from '@shared/platform'
import { pathKey } from '../paths'

/** Do not count untracked file lines once more than this many untracked files exist. */
export const UNTRACKED_LINE_COUNT_LIMIT = GIT_CHANGES_LIMIT

/** Skip individual untracked files larger than 1 MiB (matches DIFF_SIDE_LIMIT). */
export const UNTRACKED_LINE_COUNT_MAX_BYTES = 1024 * 1024

/** Leading bytes inspected for NUL, matching git's binary sniff window. */
const BINARY_SNIFF_BYTES = 8_000

// Leave half the libuv pool for Git and unrelated filesystem work, even with stalled reads.
const POOL_SIZE = Number.parseInt(process.env.UV_THREADPOOL_SIZE ?? '4', 10) || 1
const LINE_COUNT_CONCURRENCY = Math.min(16, Math.max(0, Math.floor(POOL_SIZE / 2)))
const LINE_COUNT_BUDGET_MS = 500
const pendingReads = new Map<string, AbortSignal>()
let waiting: PromiseWithResolvers<void> | undefined

const PLATFORM = process.platform as Platform

export interface UntrackedLineCacheEntry {
  size: number
  mtimeMs: number
  lines: number | null
}

export interface CountUntrackedLinesOptions {
  /** Optional per-repository cache keyed by repo-relative path, updated and pruned in place. */
  cache?: Map<string, UntrackedLineCacheEntry>
  /** Override max untracked file count before skipping all counting (used in tests). */
  limit?: number
  /** Override max single-file byte size before skipping that file (used in tests). */
  maxBytes?: number
}

function within(root: string, candidate: string): boolean {
  const rootKey = pathKey(root, PLATFORM)
  const key = pathKey(candidate, PLATFORM)
  return key === rootKey || key.startsWith(rootKey.endsWith(sep) ? rootKey : rootKey + sep)
}

function insideRepoRoot(repoRoot: string, relPath: string): string | null {
  if (!relPath || isAbsolute(relPath) || relPath.includes('\0') || relPath.endsWith('/')) {
    return null
  }
  const full = resolve(repoRoot, relPath)
  const rel = relative(repoRoot, full)
  if (rel === '' || rel.startsWith('..') || isAbsolute(rel) || rel.split(sep).includes('..')) {
    return null
  }
  return full
}

/**
 * Counts text lines in `bytes`, matching `git diff --numstat` for new files:
 * - Empty buffer -> 0
 * - NUL byte in leading 8,000 bytes -> null (binary)
 * - Otherwise number of `\n` bytes, plus 1 when the last byte is not `\n`.
 */
export function countTextBufferLines(bytes: Uint8Array): number | null {
  if (bytes.length === 0) return 0
  const sniffLen = Math.min(bytes.length, BINARY_SNIFF_BYTES)
  for (let i = 0; i < sniffLen; i++) {
    if (bytes[i] === 0) return null
  }
  let lines = 0
  for (let i = 0; i < bytes.length; i++) {
    if (bytes[i] === 0x0a) lines += 1
  }
  if (bytes[bytes.length - 1] !== 0x0a) lines += 1
  return lines
}

async function readFileLineCount(
  filePath: string,
  expectedSize: number,
  maxBytes: number,
  signal: AbortSignal,
): Promise<number | null> {
  if (expectedSize === 0) return 0
  if (expectedSize > maxBytes) return null
  const handle = await open(filePath, constants.O_RDONLY | (constants.O_NOFOLLOW ?? 0))
  try {
    if (signal.aborted) return null
    // Re-check file type and size on the opened fd so a concurrent swap or growth cannot escape bounds.
    const stat = await handle.stat()
    if (signal.aborted || !stat.isFile() || stat.size > maxBytes) return null
    if (stat.size === 0) return 0
    const cap = maxBytes + 1
    const buf = Buffer.allocUnsafe(Math.min(stat.size + 1, cap))
    let total = 0
    while (total < buf.length) {
      const { bytesRead } = await handle.read(buf, total, buf.length - total, total)
      if (signal.aborted) return null
      if (bytesRead === 0) break
      total += bytesRead
      if (total > maxBytes) return null
    }
    return countTextBufferLines(buf.subarray(0, total))
  } finally {
    await handle.close()
  }
}

function wakeReaders(): void {
  waiting?.resolve()
  waiting = undefined
}

// An OS call can outlive its caller. Keep its slot until it actually finishes, including close.
async function tryRead<T>(
  path: string,
  signal: AbortSignal,
  read: () => Promise<T>,
): Promise<T | null> {
  const key = pathKey(path, PLATFORM)
  while (pendingReads.has(key) || pendingReads.size >= LINE_COUNT_CONCURRENCY) {
    // Wait for ordinary concurrent reads, but never queue behind an expired batch.
    if (pendingReads.get(key)?.aborted || [...pendingReads.values()].every((s) => s.aborted)) {
      return null
    }
    waiting ??= Promise.withResolvers<void>()
    await waiting.promise
    if (signal.aborted) return null
  }
  pendingReads.set(key, signal)
  try {
    return await read()
  } catch {
    return null
  } finally {
    pendingReads.delete(key)
    wakeReaders()
  }
}

/**
 * Counts added lines for each untracked repo-relative path inside `repoRoot`.
 * Never throws; returns an empty map when `paths.length` exceeds `limit`, and `null` for any
 * binary, >1 MiB, non-regular, unreadable, or symlink-escaping path.
 */
export async function countUntrackedFileLines(
  repoRoot: string,
  paths: readonly string[],
  options?: CountUntrackedLinesOptions,
): Promise<Map<string, number | null>> {
  const limit = options?.limit ?? UNTRACKED_LINE_COUNT_LIMIT
  const maxBytes = options?.maxBytes ?? UNTRACKED_LINE_COUNT_MAX_BYTES
  const cache = options?.cache
  const results = new Map<string, number | null>()

  if (paths.length === 0 || paths.length > limit || LINE_COUNT_CONCURRENCY === 0) {
    cache?.clear()
    return results
  }

  if (cache) {
    const seen = new Set(paths)
    for (const key of cache.keys()) {
      if (!seen.has(key)) cache.delete(key)
    }
  }
  for (const path of paths) results.set(path, null)
  const controller = new AbortController()
  const deadline = Promise.withResolvers<void>()
  const timer = setTimeout(() => {
    controller.abort()
    wakeReaders()
    deadline.resolve()
  }, LINE_COUNT_BUDGET_MS)
  try {
    await Promise.race([
      countBatch(repoRoot, paths, maxBytes, results, cache, controller.signal),
      deadline.promise,
    ])
  } finally {
    clearTimeout(timer)
  }
  return results
}

async function countBatch(
  repoRoot: string,
  paths: readonly string[],
  maxBytes: number,
  results: Map<string, number | null>,
  cache: Map<string, UntrackedLineCacheEntry> | undefined,
  signal: AbortSignal,
): Promise<void> {
  const realRoot = await tryRead(repoRoot, signal, () => realpath(repoRoot))
  if (!realRoot || signal.aborted) return

  const dirChecks = new Map<string, Promise<string | null>>()
  const resolveSafeDir = (dir: string): Promise<string | null> => {
    let pending = dirChecks.get(dir)
    if (!pending) {
      pending = realpath(dir).then(
        (resolved) => (within(realRoot, resolved) ? resolved : null),
        () => null,
      )
      dirChecks.set(dir, pending)
    }
    return pending
  }

  let nextIndex = 0
  const workers = Math.min(LINE_COUNT_CONCURRENCY, paths.length)

  await Promise.all(
    Array.from({ length: workers }, async () => {
      while (!signal.aborted && nextIndex < paths.length) {
        const relPath = paths[nextIndex++]!
        const full = insideRepoRoot(repoRoot, relPath)
        if (full === null) continue
        const entry = await tryRead(full, signal, async () => {
          const safeDir = await resolveSafeDir(dirname(full))
          if (safeDir === null || signal.aborted) return null
          const target = join(safeDir, basename(full))
          const info = await lstat(target)
          if (!info.isFile() || signal.aborted) return null
          const { size, mtimeMs } = info
          if (size > maxBytes) return { size, mtimeMs, lines: null }
          const cached = cache?.get(relPath)
          if (cached && cached.size === size && cached.mtimeMs === mtimeMs) return cached
          const lines = await readFileLineCount(target, size, maxBytes, signal)
          return { size, mtimeMs, lines }
        })
        if (entry && !signal.aborted) {
          cache?.set(relPath, entry)
          results.set(relPath, entry.lines)
        }
      }
    }),
  )
}
