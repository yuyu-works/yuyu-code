// Windows mapped network drive helpers: keep canonical UNC paths for comparison and storage,
// resolve verified drive-letter paths for spawning processes, and translate agent-reported drive
// paths back to canonical UNC paths without weakening permission boundaries.

import { realpath as fsRealpath, stat as fsStat } from 'node:fs/promises'
import path from 'node:path'
import type { MappedDriveRoot } from '@shared/mapped-drive'
import type { Platform } from '@shared/platform'
import type { Patch, ToolContent, ToolEntry } from '@shared/thread'
import { parseWslUncPath } from '@shared/wsl-path'
import {
  canonicalizePath,
  isAbsolutePath,
  isInside,
  normalizeLocalPath,
  pathKey,
  samePath,
} from './paths'
import type { MapperEffect, MapperOutput } from './session-updates'

export type { MappedDriveRoot } from '@shared/mapped-drive'

/** Maximum time to wait when verifying a mapped Windows drive before falling back to UNC. */
export const DEFAULT_MAPPED_DRIVE_VERIFY_TIMEOUT_MS = 1500

const DRIVE_PATH_RE = /^[A-Za-z]:[\\/]/
const UNC_PATH_RE = /^[\\/]{2}([^\\/]+)[\\/]([^\\/]+)(?:[\\/](.*))?$/
const CLAUDE_INSTRUCTION_FILES = [
  ['CLAUDE.md'],
  ['.claude', 'CLAUDE.md'],
  ['CLAUDE.local.md'],
] as const

function stripWindowsPrefix(value: string): string {
  if (/^\\\\\?\\UNC\\/i.test(value)) return `\\\\${value.slice(8)}`
  if (value.startsWith('\\\\?\\')) return value.slice(4)
  return value
}

function trimTrailingWinSeps(value: string): string {
  const root = path.win32.parse(value).root
  let end = value.length
  while (end > root.length && (value[end - 1] === '\\' || value[end - 1] === '/')) end--
  return value.slice(0, end)
}

/** Whether `value` is an absolute Windows drive-letter path (`Z:\...` or `Z:/...`). */
export function isWindowsDrivePath(value: string): boolean {
  return value.length >= 3 && !value.includes('\0') && DRIVE_PATH_RE.test(value)
}

/** Whether `value` is a Windows UNC share path (`\\server\share` or `\\?\UNC\server\share`). */
export function isWindowsUncPath(value: string): boolean {
  if (!value || value.includes('\0')) return false
  const stripped = stripWindowsPrefix(value)
  if (/^[\\/]{2}[?.][\\/]/.test(stripped)) return false
  return UNC_PATH_RE.test(stripped)
}

/** Whether `value` is a Windows WSL UNC path (`\\wsl$\<distro>\...` or `\\wsl.localhost\<distro>\...`). */
export function isWindowsWslUncPath(value: string): boolean {
  if (!value || value.includes('\0')) return false
  const stripped = stripWindowsPrefix(value).replace(/\//g, '\\')
  return parseWslUncPath(stripped, { allowLegacyPrefix: true }) !== null
}

/**
 * Normalizes an absolute Windows drive path (`z:/repo/` -> `Z:\repo`, `z:/` -> `Z:\`), returning
 * null when `value` is not a valid drive-letter path.
 */
export function normalizeWindowsDrivePath(value: string): string | null {
  if (!isWindowsDrivePath(value)) return null
  const resolved = path.win32.resolve(value.replace(/\//g, '\\'))
  if (!DRIVE_PATH_RE.test(resolved)) return null
  const upper = `${resolved[0]!.toUpperCase()}${resolved.slice(1)}`
  return trimTrailingWinSeps(upper)
}

interface ParsedUnc {
  server: string
  share: string
  segments: string[]
  canonical: string
}

function parseCanonicalUnc(value: string): ParsedUnc | null {
  if (!isWindowsUncPath(value)) return null
  const stripped = stripWindowsPrefix(value).replace(/\//g, '\\')
  const match = UNC_PATH_RE.exec(stripped)
  if (!match) return null
  const server = match[1]!
  const share = match[2]!
  if (server === '.' || server === '?') return null
  const rawSegments = (match[3] ?? '').split('\\').filter((seg) => seg !== '' && seg !== '.')
  if (rawSegments.includes('..')) return null
  const canonical =
    rawSegments.length > 0
      ? `\\\\${server}\\${share}\\${rawSegments.join('\\')}`
      : `\\\\${server}\\${share}`
  return { server, share, segments: rawSegments, canonical }
}

/**
 * Derives the `<drive>:\ <-> \\server\share[\prefix]` root pair from a user-supplied Windows drive
 * path and its canonical UNC `realpath`. Returns null for local drives, `subst` drives (whose
 * realpath is a drive path), non-UNC targets, or symlinks that rename path segments.
 */
export function deriveMappedDriveRoot(
  drivePath: string,
  canonicalUncPath: string,
  platform: Platform = 'win32',
): MappedDriveRoot | null {
  if (platform !== 'win32') return null
  const normDrive = normalizeWindowsDrivePath(drivePath)
  if (!normDrive) return null
  const unc = parseCanonicalUnc(canonicalUncPath)
  if (!unc) return null

  const driveRoot = `${normDrive[0]!.toUpperCase()}:\\`
  const driveSegments = normDrive.slice(3).split('\\').filter(Boolean)
  if (driveSegments.length > unc.segments.length) return null

  for (let i = 0; i < driveSegments.length; i++) {
    const driveSeg = driveSegments[driveSegments.length - 1 - i]!
    const uncSeg = unc.segments[unc.segments.length - 1 - i]!
    if (driveSeg.toLowerCase() !== uncSeg.toLowerCase()) return null
  }

  const prefixSegments = unc.segments.slice(0, unc.segments.length - driveSegments.length)
  const shareRoot =
    prefixSegments.length > 0
      ? `\\\\${unc.server}\\${unc.share}\\${prefixSegments.join('\\')}`
      : `\\\\${unc.server}\\${unc.share}`

  return {
    driveRoot,
    shareRoot,
    anchorDrivePath: normDrive,
    anchorUncPath: unc.canonical,
  }
}

/** Parses and validates an optional persisted `ProjectRecord.mappedPath` against `canonicalPath`. */
export function mappedPathField(
  mappedPath: unknown,
  canonicalPath: string,
): { mappedPath?: string } {
  if (typeof mappedPath !== 'string' || mappedPath === '') return {}
  const derived = deriveMappedDriveRoot(mappedPath, canonicalPath)
  return derived ? { mappedPath: derived.anchorDrivePath } : {}
}

/** Parses and validates an optional persisted `SessionRecord.launchCwd` (Windows drive path only). */
export function launchCwdField(launchCwd: unknown): { launchCwd?: string } {
  if (typeof launchCwd !== 'string' || launchCwd === '') return {}
  const normalized = normalizeWindowsDrivePath(launchCwd)
  return normalized ? { launchCwd: normalized } : {}
}

/**
 * Rewrites a canonical UNC path under `mapping.shareRoot` to its mapped drive path (`Z:\...`),
 * or returns null when `canonicalTarget` does not lie under `mapping.shareRoot`.
 */
export function toMappedDrivePath(
  canonicalTarget: string,
  mapping: MappedDriveRoot,
): string | null {
  const unc = parseCanonicalUnc(canonicalTarget)
  if (!unc) return null
  if (samePath(unc.canonical, mapping.shareRoot, 'win32')) return mapping.driveRoot
  if (!isInside(unc.canonical, mapping.shareRoot, 'win32')) return null
  const rel = path.win32.relative(mapping.shareRoot, unc.canonical)
  if (!rel || rel === '..' || rel.startsWith('..\\') || path.win32.isAbsolute(rel)) return null
  return trimTrailingWinSeps(path.win32.join(mapping.driveRoot, rel))
}

// URL parsing and drive normalization both discard parent segments.
export function hasWindowsParentSegment(raw: string): boolean {
  const value = /^(?:file:\/\/|\/[a-z](?::|%3a))/i.test(raw)
    ? raw.replace(/%2e/gi, '.').replace(/%(?:2f|5c)/gi, '/')
    : raw
  return /(?:^|[\\/])\.\.(?:[\\/]|$)/.test(value)
}

export function shareRootHasSubdir(shareRoot: string): boolean {
  const parsed = parseCanonicalUnc(shareRoot)
  return parsed !== null && parsed.segments.length > 0
}

/** A relative path starts on the launch drive. Its root can be below the UNC share root,
 * so traversing the UNC path instead can name a different file. Check before URL decoding. */
export function ambiguousMappedPath(raw: string, mapping?: MappedDriveRoot | null): boolean {
  if (!mapping || !hasWindowsParentSegment(raw) || !shareRootHasSubdir(mapping.shareRoot))
    return false
  const local = normalizeLocalPath(raw, 'win32')
  return !isAbsolutePath(local, 'win32') || targetsMappedDrive(local, mapping)
}

/**
 * Translates an agent-reported Windows drive path matching `mapping.driveRoot` back to a UNC path
 * under `mapping.shareRoot` without collapsing `..` segments.
 *
 * Security invariants:
 * - Unrecognized drive letters, drive-relative paths (`Z:foo`), rootless paths (`\foo`), and NUL
 *   bytes return null so callers keep them untouched and permission checks treat them as outside.
 * - `..` segments are preserved verbatim so downstream `isInside` and symlink-aware `realpath`
 *   checks evaluate traversal safely instead of collapsing `<symlink>/..`.
 * - When `mapping.shareRoot` points to a share subdirectory (`\\server\share\sub`) and the path
 *   contains any `..` segment, returns null (fail-closed) so `Z:\..\sub\repo` can never collapse
 *   above `shareRoot` into the project directory.
 */
export function fromMappedDrivePath(reportedPath: string, mapping: MappedDriveRoot): string | null {
  if (!reportedPath || reportedPath.includes('\0')) return null
  const local =
    /^file:\/\//i.test(reportedPath) || /^\/[A-Za-z](?::|%3[aA])/i.test(reportedPath)
      ? normalizeLocalPath(reportedPath, 'win32')
      : reportedPath
  if (!isWindowsDrivePath(local)) return null
  if (local[0]!.toUpperCase() !== mapping.driveRoot[0]!.toUpperCase()) return null

  const rest = local.slice(3).replace(/\//g, '\\').replace(/^\\+/, '')
  if (hasWindowsParentSegment(reportedPath) && shareRootHasSubdir(mapping.shareRoot)) {
    return null
  }
  if (rest === '') return mapping.shareRoot
  return `${mapping.shareRoot}\\${rest}`
}

/** Whether `reportedPath` is a Windows drive path targeting `mapping.driveRoot`. */
export function targetsMappedDrive(reportedPath: string, mapping: MappedDriveRoot): boolean {
  if (!reportedPath || reportedPath.includes('\0')) return false
  const local =
    /^file:\/\//i.test(reportedPath) || /^\/[A-Za-z](?::|%3[aA])/i.test(reportedPath)
      ? normalizeLocalPath(reportedPath, 'win32')
      : reportedPath
  return (
    isWindowsDrivePath(local) && local[0]!.toUpperCase() === mapping.driveRoot[0]!.toUpperCase()
  )
}

/** Deduplicates and sorts mapped drive roots by most-specific share root first. */
export function sortMappedDriveRoots(roots: readonly MappedDriveRoot[]): MappedDriveRoot[] {
  const seen = new Set<string>()
  const out: MappedDriveRoot[] = []
  const sorted = [...roots].sort((a, b) => b.shareRoot.length - a.shareRoot.length)
  for (const root of sorted) {
    const key = `${root.driveRoot.toUpperCase()}\0${pathKey(root.shareRoot, 'win32')}`
    if (seen.has(key)) continue
    seen.add(key)
    out.push(root)
  }
  return out
}

export interface MappedDriveResolverDeps {
  platform: Platform
  realpath?: (value: string) => Promise<string>
  timeoutMs?: number
  /** Global known mapped drive roots, used when a call has no project-specific preferred list. */
  mappings?: () => readonly MappedDriveRoot[]
}

export interface ResolvedLaunchPath {
  cwd: string
  mapping: MappedDriveRoot | null
}

/**
 * Resolves canonical UNC paths to mapped Windows drive paths after verifying live that the drive
 * letter still points to the same UNC share. Enforces a per-check timeout and tracks stuck drives
 * so a disconnected SMB share cannot stall other sessions or exhaust the libuv thread pool.
 */
type RootProbeOutcome = 'ok' | 'access_denied' | 'failed'

export class MappedDriveResolver {
  private readonly realpath: (value: string) => Promise<string>
  private readonly timeoutMs: number
  /** Coalesced in-flight drive-root probes keyed by `drive\0shareKey` so hung shares use 1 worker. */
  private readonly rootProbes = new Map<string, Promise<RootProbeOutcome>>()
  /** Coalesced in-flight folder probes keyed by `drive\0probePath\0expected`. */
  private readonly inFlight = new Map<string, Promise<boolean>>()
  /** Drives whose previous realpath probe timed out and has still not settled in libuv. */
  private readonly stuckDrives = new Map<string, Promise<unknown>>()

  constructor(private readonly deps: MappedDriveResolverDeps) {
    this.realpath = deps.realpath ?? ((value) => fsRealpath(value))
    this.timeoutMs = deps.timeoutMs ?? DEFAULT_MAPPED_DRIVE_VERIFY_TIMEOUT_MS
  }

  /**
   * Verifies live that `mapping` still points to its expected UNC target:
   * 1. Coalesces a drive-root probe (`Z:\` -> `\server\share`) per drive letter so concurrent
   *    sessions on a hung share occupy at most one libuv worker thread and time out cleanly.
   * 2. When `targetDrivePath` is deeper than the drive root (or the root returned `EACCES`/`EPERM`),
   *    verifies the target folder itself so in-share symlinks or retargeted subfolders fail closed.
   */
  async verifyMapping(
    mapping: MappedDriveRoot,
    targetDrivePath?: string,
    expectedCanonical?: string,
  ): Promise<boolean> {
    if (this.deps.platform !== 'win32') return false
    const driveKey = mapping.driveRoot[0]!.toUpperCase()
    if (this.stuckDrives.has(driveKey)) return false

    const rootOutcome = await this.probeDriveRoot(driveKey, mapping)
    if (rootOutcome === 'failed') return false

    const probeDrive = targetDrivePath ?? mapping.anchorDrivePath
    const expectedUnc = expectedCanonical ?? mapping.anchorUncPath
    if (
      rootOutcome === 'ok' &&
      probeDrive.toLowerCase() === mapping.driveRoot.toLowerCase() &&
      samePath(expectedUnc, mapping.shareRoot, 'win32')
    ) {
      return true
    }

    const allowAnchorMissing =
      rootOutcome === 'ok' && targetDrivePath === undefined && expectedCanonical === undefined
    return this.probeTarget(driveKey, probeDrive, expectedUnc, allowAnchorMissing)
  }

  private probeDriveRoot(driveKey: string, mapping: MappedDriveRoot): Promise<RootProbeOutcome> {
    const key = `${driveKey}\0${pathKey(mapping.shareRoot, 'win32')}`
    const existing = this.rootProbes.get(key)
    if (existing) return existing

    const rawCheck = (async (): Promise<RootProbeOutcome> => {
      try {
        const actual = await canonicalizePath(mapping.driveRoot, 'win32', this.realpath)
        return samePath(actual, mapping.shareRoot, 'win32') ? 'ok' : 'failed'
      } catch (error) {
        const code = (error as NodeJS.ErrnoException)?.code
        return code === 'EACCES' || code === 'EPERM' ? 'access_denied' : 'failed'
      }
    })()

    let timedOut = false
    let timer: ReturnType<typeof setTimeout> | undefined
    const raced = new Promise<RootProbeOutcome>((resolve) => {
      timer = setTimeout(() => {
        timedOut = true
        this.stuckDrives.set(driveKey, rawCheck)
        resolve('failed')
      }, this.timeoutMs)
      timer.unref?.()
      rawCheck.then(
        (outcome) => {
          if (!timedOut) resolve(outcome)
        },
        () => {
          if (!timedOut) resolve('failed')
        },
      )
    }).finally(() => {
      if (timer !== undefined) clearTimeout(timer)
      if (this.rootProbes.get(key) === raced) this.rootProbes.delete(key)
    })

    void rawCheck.finally(() => {
      if (this.stuckDrives.get(driveKey) === rawCheck) {
        this.stuckDrives.delete(driveKey)
      }
    })

    this.rootProbes.set(key, raced)
    return raced
  }

  private probeTarget(
    driveKey: string,
    probeDrive: string,
    expectedUnc: string,
    allowAnchorMissing: boolean,
  ): Promise<boolean> {
    if (this.stuckDrives.has(driveKey)) return Promise.resolve(false)
    const flightKey = `${driveKey}\0${probeDrive.toLowerCase()}\0${pathKey(expectedUnc, 'win32')}\0${allowAnchorMissing ? '1' : '0'}`
    const existing = this.inFlight.get(flightKey)
    if (existing) return existing

    const rawCheck = (async (): Promise<boolean> => {
      try {
        const actual = await canonicalizePath(probeDrive, 'win32', this.realpath)
        return samePath(actual, expectedUnc, 'win32')
      } catch (error) {
        const code = (error as NodeJS.ErrnoException)?.code
        // If only verifying the mapping's recorded anchor after the drive root already matched,
        // a deleted anchor folder does not invalidate the drive root itself.
        return allowAnchorMissing && code === 'ENOENT'
      }
    })()

    let timedOut = false
    let timer: ReturnType<typeof setTimeout> | undefined
    const raced = new Promise<boolean>((resolve) => {
      timer = setTimeout(() => {
        timedOut = true
        this.stuckDrives.set(driveKey, rawCheck)
        resolve(false)
      }, this.timeoutMs)
      timer.unref?.()
      rawCheck.then(
        (ok) => {
          if (!timedOut) resolve(ok)
        },
        () => {
          if (!timedOut) resolve(false)
        },
      )
    }).finally(() => {
      if (timer !== undefined) clearTimeout(timer)
      if (this.inFlight.get(flightKey) === raced) this.inFlight.delete(flightKey)
    })

    void rawCheck.finally(() => {
      if (this.stuckDrives.get(driveKey) === rawCheck) {
        this.stuckDrives.delete(driveKey)
      }
    })

    this.inFlight.set(flightKey, raced)
    return raced
  }

  /**
   * Resolves a canonical folder to a mapped drive path for spawning a new process, falling back to
   * `canonicalTarget` when not on Windows, not a UNC path, unmapped, disconnected, retargeted, or
   * timed out.
   */
  async resolveLaunchPath(
    canonicalTarget: string,
    preferred?: readonly MappedDriveRoot[],
  ): Promise<ResolvedLaunchPath> {
    if (this.deps.platform !== 'win32' || !isWindowsUncPath(canonicalTarget)) {
      return { cwd: canonicalTarget, mapping: null }
    }

    // When a project-specific preferred mapping matches this share, verify only that mapping so a
    // disconnected or retargeted drive falls back to UNC instead of jumping to another drive.
    if (preferred && preferred.length > 0) {
      for (const mapping of sortMappedDriveRoots(preferred)) {
        const candidate = toMappedDrivePath(canonicalTarget, mapping)
        if (!candidate) continue
        const ok = await this.verifyMapping(mapping, candidate, canonicalTarget)
        return ok ? { cwd: candidate, mapping } : { cwd: canonicalTarget, mapping: null }
      }
    }

    const globalRoots = this.deps.mappings?.() ?? []
    for (const mapping of sortMappedDriveRoots(globalRoots)) {
      const candidate = toMappedDrivePath(canonicalTarget, mapping)
      if (!candidate) continue
      const ok = await this.verifyMapping(mapping, candidate, canonicalTarget)
      return ok ? { cwd: candidate, mapping } : { cwd: canonicalTarget, mapping: null }
    }

    return { cwd: canonicalTarget, mapping: null }
  }

  /**
   * Resolves the launch directory for an existing session that recorded a Windows drive-letter
   * `launchCwd` at creation time. Re-verifies the mapping live; falls back to `canonicalTarget` if
   * the drive is disconnected, retargeted, or no longer matches `canonicalTarget`.
   */
  async resolveExistingLaunchCwd(
    recordedLaunchCwd: string,
    canonicalTarget: string,
  ): Promise<ResolvedLaunchPath> {
    if (this.deps.platform !== 'win32' || !isWindowsUncPath(canonicalTarget)) {
      return { cwd: canonicalTarget, mapping: null }
    }
    const mapping = deriveMappedDriveRoot(recordedLaunchCwd, canonicalTarget)
    if (!mapping) return { cwd: canonicalTarget, mapping: null }
    const ok = await this.verifyMapping(mapping, mapping.anchorDrivePath, canonicalTarget)
    return ok ? { cwd: mapping.anchorDrivePath, mapping } : { cwd: canonicalTarget, mapping: null }
  }
}

const launchResolver = new MappedDriveResolver({ platform: 'win32' })

/** Hosted drivers can launch again long after the session manager verified the drive. */
export async function recheckLaunchCwd(cwd: string, canonicalCwd: string): Promise<string> {
  return (await launchResolver.resolveExistingLaunchCwd(cwd, canonicalCwd)).cwd
}

function rewriteLocations(
  locations: ToolEntry['locations'],
  mapping: MappedDriveRoot,
): ToolEntry['locations'] {
  let changed = false
  const next = locations.map((loc) => {
    const translated = fromMappedDrivePath(loc.path, mapping)
    if (translated === null || translated === loc.path) return loc
    changed = true
    return { ...loc, path: translated }
  })
  return changed ? next : locations
}

function rewriteToolContent(
  content: readonly ToolContent[],
  mapping: MappedDriveRoot,
): ToolContent[] | null {
  let changed = false
  const next = content.map((item) => {
    if (item.type !== 'diff') return item
    const translated = fromMappedDrivePath(item.path, mapping)
    if (translated === null || translated === item.path) return item
    changed = true
    return { ...item, path: translated }
  })
  return changed ? next : null
}

/**
 * Rewrites agent-reported mapped drive paths in a `MapperOutput` back to canonical UNC paths
 * using a verified active session mapping, preserving `..` segments and leaving unrecognized
 * drives unchanged.
 */
export function rewriteMapperOutputPaths(
  output: MapperOutput,
  mapping: MappedDriveRoot | null,
  platform: Platform,
): MapperOutput {
  if (platform !== 'win32' || !mapping) return output

  let patchesChanged = false
  const patches = output.patches.map((patch): Patch => {
    if (patch.op === 'entry.add' && patch.entry.kind === 'tool') {
      const nextLocations = rewriteLocations(patch.entry.locations, mapping)
      const nextContent = rewriteToolContent(patch.entry.content, mapping)
      if (nextLocations === patch.entry.locations && nextContent === null) return patch
      patchesChanged = true
      return {
        ...patch,
        entry: {
          ...patch.entry,
          locations: nextLocations,
          ...(nextContent !== null ? { content: nextContent } : {}),
        },
      }
    }
    if (patch.op === 'entry.update') {
      const changes = patch.changes as Partial<Omit<ToolEntry, 'id' | 'kind'>>
      const hasLocations = Array.isArray(changes.locations)
      const hasToolContent =
        Array.isArray(changes.content) &&
        changes.content.some(
          (item) =>
            typeof item === 'object' && item !== null && 'type' in item && item.type === 'diff',
        )
      if (!hasLocations && !hasToolContent) return patch
      const nextLocations = hasLocations ? rewriteLocations(changes.locations!, mapping) : undefined
      const nextContent = hasToolContent ? rewriteToolContent(changes.content!, mapping) : null
      if (
        (nextLocations === undefined || nextLocations === changes.locations) &&
        nextContent === null
      ) {
        return patch
      }
      patchesChanged = true
      return {
        ...patch,
        changes: {
          ...changes,
          ...(nextLocations !== undefined ? { locations: nextLocations } : {}),
          ...(nextContent !== null ? { content: nextContent } : {}),
        },
      }
    }
    return patch
  })

  let effectsChanged = false
  const effects = output.effects.map((effect): MapperEffect => {
    if (effect.kind === 'subagent' && effect.worktree?.path) {
      const translated = fromMappedDrivePath(effect.worktree.path, mapping)
      if (translated !== null && translated !== effect.worktree.path) {
        effectsChanged = true
        return {
          ...effect,
          worktree: { ...effect.worktree, path: translated },
        }
      }
    }
    return effect
  })

  if (!patchesChanged && !effectsChanged) return output
  return { patches, effects }
}

/** Whether any tool patch in `output` names a path targeting `mapping.driveRoot`. */
export function outputTargetsMappedDrive(
  output: MapperOutput,
  mapping: MappedDriveRoot | null,
  platform: Platform,
): boolean {
  if (platform !== 'win32' || !mapping) return false
  for (const patch of output.patches) {
    if (patch.op === 'entry.add' && patch.entry.kind === 'tool') {
      if (patch.entry.locations.some((loc) => targetsMappedDrive(loc.path, mapping))) return true
      if (
        patch.entry.content.some(
          (item) => item.type === 'diff' && targetsMappedDrive(item.path, mapping),
        )
      ) {
        return true
      }
    } else if (patch.op === 'entry.update') {
      const changes = patch.changes as Partial<Omit<ToolEntry, 'id' | 'kind'>>
      if (
        Array.isArray(changes.locations) &&
        changes.locations.some((loc) => targetsMappedDrive(loc.path, mapping))
      ) {
        return true
      }
      if (
        Array.isArray(changes.content) &&
        changes.content.some(
          (item) =>
            typeof item === 'object' &&
            item !== null &&
            'type' in item &&
            item.type === 'diff' &&
            targetsMappedDrive(item.path, mapping),
        )
      ) {
        return true
      }
    }
  }
  return false
}

/**
 * Checks whether `folder` contains a Claude Code project instructions file (`CLAUDE.md`,
 * `.claude/CLAUDE.md`, or `CLAUDE.local.md`), bounded by `timeoutMs` so a slow or unreachable
 * network share never stalls session startup.
 */
export async function hasClaudeInstructionsFile(
  folder: string,
  platform: Platform,
  options?: {
    stat?: (target: string) => Promise<{ isFile(): boolean }>
    timeoutMs?: number
  },
): Promise<boolean> {
  if (!folder) return false
  const p = platform === 'win32' ? path.win32 : path.posix
  const statFn = options?.stat ?? ((target: string) => fsStat(target))
  const timeoutMs = options?.timeoutMs ?? DEFAULT_MAPPED_DRIVE_VERIFY_TIMEOUT_MS
  const check = (async (): Promise<boolean> => {
    for (const parts of CLAUDE_INSTRUCTION_FILES) {
      try {
        const info = await statFn(p.join(folder, ...parts))
        if (info.isFile()) return true
      } catch {
        // Missing or unreadable candidate; continue checking the rest.
      }
    }
    return false
  })()
  let timer: ReturnType<typeof setTimeout> | undefined
  const late = new Promise<boolean>((resolve) => {
    timer = setTimeout(() => resolve(false), timeoutMs)
    timer.unref?.()
  })
  try {
    return await Promise.race([check, late])
  } finally {
    if (timer !== undefined) clearTimeout(timer)
  }
}
