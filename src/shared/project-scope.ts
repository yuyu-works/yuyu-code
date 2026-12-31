// Which projects an item of the library goes to: the one rule for MCP servers and skills, how one
// project sees an item, and the order a project lists its items in.

import type { MarketSkill } from './marketplace'
import { servedInProject, type McpProjects } from './mcp-insight'

/** The parts of a server or skill the rule reads. */
export interface ProjectScoped {
  on: boolean
  projects?: McpProjects
}

/**
 * Effective scope of a library item when viewed from one project:
 * - `global`: active via all-projects (or `except` other projects) scope
 * - `only-this`: active and scoped solely to this project
 * - `only-selected`: active and scoped to a specific project list that includes this project
 * - `disabled-project`: enabled globally, but excluded or not selected for this project
 * - `disabled-global`: disabled globally or by its parent plugin
 */
export type ProjectItemScope =
  'global' | 'only-this' | 'only-selected' | 'disabled-project' | 'disabled-global'

export interface ProjectItemState {
  /** Whether sessions in this project get the item. */
  active: boolean
  scope: ProjectItemScope
  /** Whether the project's switch can be used without turning the item on for everyone. */
  canToggle: boolean
  /** True when the item comes from a plugin that is currently turned off. */
  pluginDisabled: boolean
}

export function projectItemState(
  item: ProjectScoped,
  projectPath: string,
  options?: { pluginDisabled?: boolean },
): ProjectItemState {
  const pluginDisabled = options?.pluginDisabled === true
  if (!item.on || pluginDisabled) {
    return { active: false, scope: 'disabled-global', canToggle: false, pluginDisabled }
  }
  const active = servedInProject(item.projects, projectPath)
  const only = item.projects?.mode === 'only' ? new Set(item.projects.paths).size : 0
  const scope = !active
    ? 'disabled-project'
    : only === 0
      ? 'global'
      : only === 1
        ? 'only-this'
        : 'only-selected'
  return { active, scope, canToggle: true, pluginDisabled }
}

/** The item going to the projects of `projects`, null for every project. */
export function withProjects<T extends { projects?: McpProjects }>(
  item: T,
  projects: McpProjects | null,
): T {
  const next = { ...item }
  if (projects) next.projects = projects
  else delete next.projects
  return next
}

/**
 * Older mobile clients write the whole `marketplace.skills` list with only the fields they know.
 * Keep fields omitted from an incoming entry (such as `projects` and `displayName`) from the
 * existing entry of the same id, while taking every field the incoming entry sends. `copy` stays
 * under the skill service's own guard (`settledCopies`). When `replace` is true (plugin-owned or
 * synced writes), return a copy of the incoming list as-is.
 */
export function retainSkillFields(
  current: readonly MarketSkill[],
  incoming: readonly MarketSkill[],
  replace = false,
): MarketSkill[] {
  const next = structuredClone([...incoming])
  if (replace) return next
  const keptById = new Map(current.map((skill) => [skill.id, skill]))
  return next.map((skill) => {
    const kept = keptById.get(skill.id)
    if (!kept) return skill
    const defined = Object.fromEntries(
      Object.entries(skill).filter(([, value]) => value !== undefined),
    ) as Partial<MarketSkill>
    const merged: MarketSkill = { ...structuredClone(kept), ...defined }
    if (skill.copy === undefined) delete merged.copy
    return merged
  })
}

/** A client can send an older copy or omit the import kind it never knew. */
export function settledCopies(
  list: readonly MarketSkill[],
  next: readonly MarketSkill[],
): MarketSkill[] {
  const before = new Map(list.map((skill) => [skill.id, skill]))
  return next.map((skill) => {
    const kept = before.get(skill.id)
    if (!kept) return skill
    const settled = { ...skill }
    if (kept.copy === undefined) delete settled.copy
    else settled.copy = kept.copy
    if (skill.origin === kept.origin && skill.source === kept.source) {
      if (kept.originKind === undefined) delete settled.originKind
      else settled.originKind = kept.originKind
    }
    return settled
  })
}

/**
 * The choice of projects once `path` is turned on or off, null for every project:
 * - every project -> off: `except` this one
 * - `except` -> on: takes it off the list, and drops the list once it is empty
 * - `except` -> off, `only` -> on: adds it
 * - `only` -> off: takes it off the list
 */
export function projectsSwitched(
  projects: McpProjects | undefined,
  path: string,
  on: boolean,
): McpProjects | null {
  if (servedInProject(projects, path) === on) return projects ?? null
  if (!projects) return { mode: 'except', paths: [path] }
  const adds = (projects.mode === 'only') === on
  const paths = adds ? [...projects.paths, path] : projects.paths.filter((item) => item !== path)
  return projects.mode === 'except' && paths.length === 0 ? null : { mode: projects.mode, paths }
}

/**
 * The item turned on or off for one project. One that is off for everyone is returned as it is, so
 * a project's switch never turns it on for the others.
 */
export function toggledForProject<T extends ProjectScoped>(
  item: T,
  projectPath: string,
  enabled: boolean,
): T {
  if (!item.on || servedInProject(item.projects, projectPath) === enabled) return item
  return withProjects(item, projectsSwitched(item.projects, projectPath, enabled))
}

const SCOPE_SORT_RANK: Readonly<Record<ProjectItemScope, number>> = {
  global: 0,
  'only-this': 0,
  'only-selected': 0,
  'disabled-project': 1,
  'disabled-global': 2,
}

/**
 * A project's items, the ones it gets first and then by title. Items in `pinnedOrder` (ids, taken
 * when a dialog opens) keep that order, so no row jumps from under the pointer as it is switched.
 */
export function sortedForProject<T extends ProjectItemState>(
  items: readonly T[],
  of: (item: T) => { id: string; title: string },
  pinnedOrder: readonly string[] = [],
): T[] {
  const pinned = new Map(pinnedOrder.map((id, index) => [id, index]))
  return items
    .map((item) => ({ item, ...of(item) }))
    .sort((a, b) => {
      const byPin = (pinned.get(a.id) ?? Infinity) - (pinned.get(b.id) ?? Infinity)
      if (pinned.has(a.id) || pinned.has(b.id)) return byPin
      return (
        SCOPE_SORT_RANK[a.item.scope] - SCOPE_SORT_RANK[b.item.scope] ||
        a.title.toLocaleLowerCase().localeCompare(b.title.toLocaleLowerCase()) ||
        a.id.localeCompare(b.id)
      )
    })
    .map(({ item }) => item)
}
