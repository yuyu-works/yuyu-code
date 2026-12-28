import { realpath } from 'node:fs/promises'
import { homedir } from 'node:os'
import { posix, win32 } from 'node:path'
import type { MappedDriveRoot } from '@shared/mapped-drive'
import type { Platform } from '@shared/platform'
import { MappedDriveResolver } from '../agent-host/mapped-paths'

export type Canonicalize = (path: string) => Promise<string>

export const DEFAULT_CANONICALIZE_TIMEOUT_MS = 3_000

const nativeRealpath: Canonicalize = (path) => realpath(path)

/** How two canonical paths compare: case-insensitively on Windows, as they are on its volumes. */
export function pathKey(canonical: string, platform: Platform): string {
  return platform === 'win32' ? canonical.toLowerCase() : canonical
}

export interface ProjectMatch {
  projectPath: string // the path as the agent host knows it
  cwd: string // canonical, for comparison and folder containment
}

interface RegistrySnapshot {
  readonly byCanonical: Map<string, ProjectMatch>
  readonly byCanonicalIndex: Map<string, number>
  pending: number
  readonly waiters: Set<() => void>
}

function emptySnapshot(): RegistrySnapshot {
  return {
    byCanonical: new Map(),
    byCanonicalIndex: new Map(),
    pending: 0,
    waiters: new Set(),
  }
}

/**
 * The project folders a terminal may open in, from the list the agent host keeps. Paths are
 * compared after `path.resolve` and `realpath`, never as raw strings. Each path canonicalization
 * is bounded and isolated so one hung filesystem mount cannot block healthy projects.
 */
export class ProjectRegistry {
  private snapshot: RegistrySnapshot = emptySnapshot()
  private mappedRoots: readonly MappedDriveRoot[] = []
  private readonly mappedResolver: MappedDriveResolver

  constructor(
    private readonly platform: Platform,
    private readonly canonicalize: Canonicalize = nativeRealpath,
    private readonly homeFolder: () => string = homedir,
    private readonly canonicalizeTimeoutMs?: number,
  ) {
    this.mappedResolver = new MappedDriveResolver({
      platform,
      realpath: canonicalize,
      ...(canonicalizeTimeoutMs !== undefined ? { timeoutMs: canonicalizeTimeoutMs } : {}),
      mappings: () => this.mappedRoots,
    })
  }

  private canonicalizeBounded(
    target: string,
    onLate?: (path: string) => void,
    fallbackMs = DEFAULT_CANONICALIZE_TIMEOUT_MS,
  ): Promise<string | null> {
    const timeoutMs =
      this.canonicalizeTimeoutMs !== undefined &&
      Number.isFinite(this.canonicalizeTimeoutMs) &&
      this.canonicalizeTimeoutMs > 0
        ? this.canonicalizeTimeoutMs
        : fallbackMs
    return new Promise<string | null>((resolve) => {
      let settled = false
      const finish = (value: string | null): void => {
        if (settled) {
          if (value !== null) onLate?.(value)
          return
        }
        settled = true
        clearTimeout(timer)
        resolve(value)
      }
      const timer = setTimeout(() => finish(null), timeoutMs)
      timer.unref?.()
      Promise.resolve()
        .then(() => this.canonicalize(target))
        .then(
          (canonical) => finish(canonical),
          () => finish(null),
        )
    })
  }

  /** The user's home folder, where a sign-in runs without a project; null when it is missing. */
  async home(): Promise<ProjectMatch | null> {
    let raw: string
    try {
      raw = this.homeFolder()
    } catch {
      return null
    }
    const cwd = await this.canonicalizeBounded(raw)
    return cwd === null ? null : { projectPath: cwd, cwd }
  }

  set(paths: string[], mappedRoots?: readonly MappedDriveRoot[]): void {
    if (mappedRoots !== undefined) this.mappedRoots = [...mappedRoots]
    const resolve = this.platform === 'win32' ? win32.resolve : posix.resolve
    const snapshot: RegistrySnapshot = {
      byCanonical: new Map(),
      byCanonicalIndex: new Map(),
      pending: paths.length,
      waiters: new Set(),
    }
    const previous = this.snapshot
    this.snapshot = snapshot
    for (const wake of previous.waiters) wake()
    previous.waiters.clear()
    const notify = (): void => {
      const current = [...snapshot.waiters]
      snapshot.waiters.clear()
      for (const wake of current) wake()
    }
    for (const [index, projectPath] of paths.entries()) {
      const register = (cwd: string): void => {
        if (this.snapshot !== snapshot) return
        const key = pathKey(cwd, this.platform)
        const prevIndex = snapshot.byCanonicalIndex.get(key)
        if (prevIndex === undefined || index > prevIndex) {
          snapshot.byCanonicalIndex.set(key, index)
          snapshot.byCanonical.set(key, { projectPath, cwd })
          notify()
        }
      }
      void this.canonicalizeBounded(resolve(projectPath), register).then((cwd) => {
        if (cwd !== null) register(cwd)
        snapshot.pending--
        notify()
      })
    }
  }

  /** Updates the Windows mapped drive roots without changing the allowed project folder list. */
  setMappedRoots(mappedRoots: readonly MappedDriveRoot[]): void {
    this.mappedRoots = [...mappedRoots]
  }

  /**
   * Resolves a verified Windows mapped drive path for spawning a shell in `canonicalCwd`, falling
   * back to `canonicalCwd` when unmapped, disconnected, retargeted, timed out, or off Windows.
   */
  async resolveLaunchCwd(canonicalCwd: string): Promise<string> {
    const { cwd } = await this.mappedResolver.resolveLaunchPath(canonicalCwd)
    return cwd
  }

  /** The known project a path names, or null when it is not one or no longer exists. */
  async match(path: string): Promise<ProjectMatch | null> {
    const isAbsolute = this.platform === 'win32' ? win32.isAbsolute : posix.isAbsolute
    if (!isAbsolute(path)) return null
    const resolve = this.platform === 'win32' ? win32.resolve : posix.resolve
    const canonical = await this.canonicalizeBounded(resolve(path), undefined, 10_000)
    if (canonical === null) return null
    const key = pathKey(canonical, this.platform)
    const snapshot = this.snapshot
    for (;;) {
      if (snapshot !== this.snapshot) return null
      const found = snapshot.byCanonical.get(key)
      if (found) return found
      if (snapshot.pending === 0) return null
      await new Promise<void>((wake) => {
        snapshot.waiters.add(wake)
      })
    }
  }

  /**
   * The canonical path of `folder`, relative to the project, when it is the project's folder or
   * one inside it after links are followed; null otherwise or when it does not exist.
   */
  async folderIn(project: ProjectMatch, folder: string): Promise<string | null> {
    const paths = this.platform === 'win32' ? win32 : posix
    const canonical = await this.canonicalizeBounded(
      paths.resolve(project.cwd, folder),
      undefined,
      10_000,
    )
    if (canonical === null) return null
    const top = pathKey(project.cwd, this.platform)
    const key = pathKey(canonical, this.platform)
    const prefix = top.endsWith(paths.sep) ? top : top + paths.sep
    return key === top || key.startsWith(prefix) ? canonical : null
  }
}
