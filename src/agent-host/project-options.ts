import { HostError, invalidParams } from './errors'
import { t } from './i18n'
import { validateProjectGroupName, MAX_PROJECT_GROUP_NAME } from '@shared/project-groups'
import { stat } from 'node:fs/promises'
import { MAX_SESSION_ORDER, PINNED_NO_PROJECT_KEY, type Project } from '@shared/agent-host'
import type { ProjectIcon } from '@shared/project-icon'
import type { ProjectScript } from '@shared/project-scripts'
import type { Platform } from '@shared/platform'
import type { DamagedRecords } from './damaged-records'
import type { Exec } from './git/exec'
import type { WatchFolder } from './project-repositories'
import type { ProjectFolderMove } from '@shared/project-move'
import { folderName, samePath } from './paths'
import { toMappedDrivePath, type MappedDriveRoot } from './mapped-paths'
import { stripProjectIconDataUrl } from '@shared/project-icon'
import type { CommitWrite, JsonFile, ProjectRecord, ProjectsFile } from './storage'

export type BeforeProjectAdd = (
  project: Pick<Project, 'path' | 'name'>,
  writeRegistration: CommitWrite,
) => Promise<void>

export interface ProjectsDeps {
  file: JsonFile<ProjectsFile>
  damaged?: Pick<DamagedRecords, 'mayUse'>
  /** Directory for cached project icon images; defaults to `<state>/project-icons`. */
  iconsDir?: string
  platform: Platform
  now?: () => number
  realpath?: (value: string) => Promise<string>
  isDirectory?: (value: string) => Promise<boolean>
  /** Per-folder stat timeout (ms) for missing-folder probes; defaults to 2000 ms. */
  missingCheckTimeoutMs?: number
  /** Whether a folder that is not there is gone, not only out of reach. */
  folderGone?: (value: string) => Promise<boolean>
  /** Runs git, to leave out the found repositories a project's own repository ignores. */
  exec?: Exec
  /** Replaces the folder watching that keeps the found repositories current, for tests. */
  watchFolder?: WatchFolder
  rescanDebounceMs?: number
  /** The changes of a project's folder made here, for the clients that keep something by it. */
  moves?: readonly ProjectFolderMove[]
  /** Optional guard run before registering a new project or adding a new project folder. */
  checkFolder?: (canonical: string) => void
}

export interface ProjectUpdate {
  name?: string | null
  folders?: string[]
  icon?: ProjectIcon | null
  ignoreRepositories?: string[]
  scripts?: ProjectScript[]
  groupId?: string | null
  /** Checks the canonical path of each folder `folders` adds, and throws to refuse it. */
  checkNewFolder?: (canonical: string) => Promise<void>
}

/** Most recent real activity timestamp (ms) per normalized project key and for scratch sessions. */
export interface ProjectActivitySnapshot {
  byProject: ReadonlyMap<string, number>
  noProject: number
}

export type OpenOptions = {
  name?: string
  own?: boolean
  asNew?: boolean
  within?: string
  beforeAdd?: BeforeProjectAdd
}

const REMOTE_HOST_PATH_KEY = /^kettu-host:[0-9a-f]{32}:[\s\S]+$/

const REMOTE_NO_PROJECT_KEY = /^no-project:[0-9a-f]{32}$/

const PINNED_PROJECT_GROUP_KEY = /^project-group:(?:[0-9a-f]{32}:)?[^\s\0]{1,128}$/

export function isSpecialPinnedKey(entry: string): boolean {
  return (
    entry === PINNED_NO_PROJECT_KEY ||
    REMOTE_NO_PROJECT_KEY.test(entry) ||
    REMOTE_HOST_PATH_KEY.test(entry) ||
    PINNED_PROJECT_GROUP_KEY.test(entry)
  )
}

export function normalizeBoundedOrder(order: readonly string[], max: number): string[] {
  const seen = new Set<string>()
  const out: string[] = []
  for (const id of order) {
    if (!id || seen.has(id)) continue
    seen.add(id)
    out.push(id)
    if (out.length >= max) break
  }
  return out
}

export function normalizeOrder(order: readonly string[]): string[] {
  return normalizeBoundedOrder(order, MAX_SESSION_ORDER)
}

export function sameOrder(
  a: readonly string[] | undefined,
  b: readonly string[] | undefined,
): boolean {
  const listA = a ?? []
  const listB = b ?? []
  if (listA.length !== listB.length) return false
  for (let i = 0; i < listA.length; i++) {
    if (listA[i] !== listB[i]) return false
  }
  return true
}

export function projectOpener(
  canonical: string,
  mappedRoot: MappedDriveRoot | null,
  trimmedName: string | undefined,
  platform: Platform,
  openedAt: number,
) {
  return (existing: ProjectRecord) => {
    const wasArchived = existing.archivedAt !== undefined
    existing.lastOpenedAt = openedAt
    // Re-opening an archived project restores it to the sidebar while keeping its settings.
    delete existing.archivedAt
    if (mappedRoot) {
      if (samePath(existing.path, canonical, 'win32')) {
        existing.mappedPath = mappedRoot.anchorDrivePath
      } else if (existing.mappedPath === undefined) {
        const derived = toMappedDrivePath(existing.path, mappedRoot)
        if (derived) existing.mappedPath = derived
      }
    }
    if (wasArchived && trimmedName !== undefined && trimmedName !== '') {
      const fallback = folderName(existing.path, platform)
      if (trimmedName === fallback) {
        existing.name = fallback
        delete existing.customName
      } else {
        existing.name = trimmedName
        existing.customName = true
      }
    }
  }
}

export function newProjectRecord(
  records: ProjectRecord[],
  canonical: string,
  mappedRoot: MappedDriveRoot | null,
  trimmedName: string | undefined,
  platform: Platform,
  now: number,
): ProjectRecord {
  const places = records.flatMap((record) => record.order ?? [])
  const fallback = folderName(canonical, platform)
  const useCustom = trimmedName !== undefined && trimmedName !== '' && trimmedName !== fallback
  return {
    path: canonical,
    ...(mappedRoot ? { mappedPath: mappedRoot.anchorDrivePath } : {}),
    name: useCustom ? trimmedName! : fallback,
    ...(useCustom ? { customName: true } : {}),
    addedAt: now,
    lastOpenedAt: now,
    // Once the user has an order, a new project goes to its end.
    ...(places.length > 0 ? { order: Math.max(...places) + 1 } : {}),
  }
}

export function storedProject(record: ProjectRecord): ProjectRecord {
  return {
    ...record,
    ...(record.icon ? { icon: stripProjectIconDataUrl(record.icon) } : {}),
    ...(record.folders ? { folders: [...record.folders] } : {}),
    ...(record.ignoreRepositories ? { ignoreRepositories: [...record.ignoreRepositories] } : {}),
    ...(record.rememberedRepositories
      ? { rememberedRepositories: [...record.rememberedRepositories] }
      : {}),
    ...(record.sessionOrder ? { sessionOrder: [...record.sessionOrder] } : {}),
    ...(record.scripts && record.scripts.length > 0
      ? { scripts: record.scripts.map((script) => ({ ...script })) }
      : {}),
  }
}

export async function isDirectory(value: string): Promise<boolean> {
  try {
    return (await stat(value)).isDirectory()
  } catch {
    return false
  }
}

export function missingProject(path: string): HostError {
  const reason = 'project.noProject'
  return new HostError('not_found', t(reason, { path }), { reason, params: { path } })
}

export function validateGroupNameOrThrow(raw: string): string {
  const checked = validateProjectGroupName(raw)
  if (!checked.ok) {
    if (checked.reason === 'too_long') {
      throw invalidParams(t('project.groupNameTooLong', { max: MAX_PROJECT_GROUP_NAME }))
    }
    throw invalidParams(t('project.groupNameEmpty'))
  }
  return checked.name
}
