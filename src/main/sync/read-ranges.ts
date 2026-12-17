// Tells where this computer keeps what a synced item holds, and whether that place was read. Only
// what is missing from a place that was read is a deletion: a project that was archived or removed,
// or a Bot that moved away, takes nothing with it.

import type { ConfigSyncDomain } from '@shared/config-sync'
import type { HostSyncProjectRange, HostSyncReadRanges } from '@shared/config-sync-bridge'
import { matchPortableProject, type PortableProjectMatch } from '@shared/portable-project-match'

type CollectionDomain = Exclude<ConfigSyncDomain, 'settings'>

/** A place by the name synced IDs give it, such as `project:app`, as the last round saw it. */
export interface KnownPlace {
  place: string
  folder: string | null
}

/** Where an item's content is on this computer. */
export interface LocalHome extends KnownPlace {
  /** The ID this computer exports that content under, which another computer may not use. */
  itemId: string
}

type ProjectRange = PortableProjectMatch & Pick<HostSyncProjectRange, 'place' | 'memoryFolder'>

/** `project:app` of `project:app:note`; null for an ID that names no place. */
export function placeNameOf(itemId: string): string | null {
  if (itemId.startsWith('global:')) return 'global'
  return /^(?:project|bot):[^:]+/.exec(itemId)?.[0] ?? null
}

/** Domains whose items live in a project, a Bot or the global memory instead of one known file. */
export function hasPlaces(domain: CollectionDomain): domain is 'memory' | 'tasks-board' {
  return domain === 'memory' || domain === 'tasks-board'
}

export class SyncRanges {
  private readonly projects: ProjectRange[]

  constructor(private readonly source: HostSyncReadRanges | undefined) {
    this.projects = (source?.projects ?? []).map((project) => ({
      ...project,
      disambiguatedKeys: new Set(project.disambiguatedKeys),
    }))
  }

  /**
   * Where an item's content is here, or null when its project or Bot is not. `known` holds the
   * places under names they had before, so a project is found again after its key changed.
   */
  homeOf(
    itemId: string,
    value: unknown,
    known: Readonly<Record<string, KnownPlace>>,
  ): LocalHome | null {
    const name = placeNameOf(itemId)
    if (name === null) return null
    if (!name.startsWith('project:')) {
      const folder = this.folderOf(name)
      return folder === null ? null : { itemId, place: '', folder }
    }
    const key = name.slice('project:'.length)
    const before = known[name]?.place
    const project =
      this.projects.find((item) => item.activeKey === key) ??
      this.projects.find((item) => item.place === before) ??
      matchPortableProject({ ...projectRefOf(value), projectKey: key }, this.projects)
    if (!project) return null
    return {
      itemId: `project:${project.activeKey}${itemId.slice(name.length)}`,
      place: project.place,
      folder: project.memoryFolder,
    }
  }

  /** The folder read under this name, or null when none was. */
  folderOf(name: string): string | null {
    if (name === 'global') return this.source?.globalMemory ?? null
    if (name.startsWith('bot:')) return this.source?.botMemory[name.slice('bot:'.length)] ?? null
    const key = name.slice('project:'.length)
    return this.projects.find((item) => item.activeKey === key)?.memoryFolder ?? null
  }

  /** Records the places this read went through in `known`. */
  remember(known: Record<string, KnownPlace>): void {
    const note = (name: string, place: string, folder: string | null): void => {
      const before = known[name]
      // A folder that is gone for now keeps its token, so another one in its place is noticed.
      const kept = before?.place === place ? before.folder : null
      known[name] = { place, folder: folder ?? kept }
    }
    if (!this.source) return
    note('global', '', this.source.globalMemory)
    for (const [botId, folder] of Object.entries(this.source.botMemory)) {
      note(`bot:${botId}`, '', folder)
    }
    for (const project of this.projects) {
      note(`project:${project.activeKey}`, project.place, project.memoryFolder)
    }
  }
}

function projectRefOf(value: unknown): {
  folderName?: string | null
  projectName?: string | null
  repoId?: string | null
} {
  if (!value || typeof value !== 'object') return {}
  const item = value as {
    kind?: string
    name?: string
    folderName?: string | null
    projectName?: string | null
    repoId?: string | null
  }
  return {
    folderName: item.folderName,
    projectName: item.kind === 'project_meta' ? item.name : item.projectName,
    repoId: item.repoId,
  }
}

const PROJECT_REF_FIELDS: ReadonlySet<string> = new Set(['projectName', 'folderName', 'repoId'])
const EXPORT_FIELDS: ReadonlySet<string> = new Set([
  ...PROJECT_REF_FIELDS,
  'key',
  'projectKey',
  'updatedAt',
])

/** What an item says, leaving out which project key it was exported under and when. */
export function contentOf(value: unknown): unknown {
  if (!value || typeof value !== 'object') return value
  return Object.fromEntries(Object.entries(value).filter(([field]) => !EXPORT_FIELDS.has(field)))
}

/** The item as this computer's project `itemId` names would export it. */
export function valueAt(itemId: string, value: unknown): unknown {
  const name = placeNameOf(itemId)
  if (!name?.startsWith('project:') || !value || typeof value !== 'object') return value
  const key = name.slice('project:'.length)
  const rest = Object.fromEntries(
    Object.entries(value).filter(([field]) => !PROJECT_REF_FIELDS.has(field)),
  )
  return 'key' in rest ? { ...rest, key } : { ...rest, projectKey: key }
}

export function updatedAtOf(value: unknown): number {
  const at = (value as { updatedAt?: unknown } | null | undefined)?.updatedAt
  return typeof at === 'number' ? at : 0
}
