// Pure sidebar reveal-path derivation for locating and auto-following active sessions.

import {
  isActivelyRunning,
  type NoProject,
  type Project,
  type ProjectGroup,
  type SessionSummary,
} from './agent-host'
import {
  findProjectForPath as findCanonicalProjectForPath,
  findProjectForSession as findCanonicalProjectForSession,
  pathBelongsToProject,
  sessionBelongsToProject as sessionOwnedByProject,
} from './project-ownership'
import { projectGroupCollapseKey } from './project-groups'
import { isGloballyPinned, isSidebarPinned } from './session-pin'
import { limitSidebarRows, rowInSight, SIDEBAR_ROWS_SHOWN } from './sidebar-drafts'
import { hasMultiHostHeadings, pinsUnderHostHeadings } from './sidebar-pins'
import {
  buildSessionTree,
  byLatestSessionNode,
  listedOrigin,
  orderSidebarGroupRows,
  projectListedSession,
  type SidebarRow,
} from './sidebar-rows'
import {
  matchesSidebarStatusFilters,
  shouldBypassSidebarRowLimit,
  type SidebarStatusFilter,
  type SidebarViewSessionNode,
} from './sidebar-view'
import type { TaskSummary } from './workflow'
import { allTaskStepSessionIds, workflowInHistory } from './workflow-step-rows'

export { SIDEBAR_MIN_HIDDEN_ROWS, SIDEBAR_ROWS_SHOWN } from './sidebar-drafts'

export const SIDEBAR_PINNED_GROUP = 'pinned'
export const SIDEBAR_NO_PROJECT_GROUP = 'no-project'
export const SIDEBAR_THIS_COMPUTER = 'this-computer'

const HOST_PATH_PREFIX = 'kettu-host:'
const QUALIFIED_HOST_PATH = /^kettu-host:([0-9a-f]{32}):([\s\S]*)$/

export function defaultHostOfPath(path: string): string | null {
  return path.startsWith(HOST_PATH_PREFIX) ? (QUALIFIED_HOST_PATH.exec(path)?.[1] ?? null) : null
}

export function noProjectGroupKey(hostId: string | null): string {
  return hostId === null ? SIDEBAR_NO_PROJECT_GROUP : `${SIDEBAR_NO_PROJECT_GROUP}:${hostId}`
}

export function hostGroupKey(hostId: string | null): string {
  return `host:${hostId ?? SIDEBAR_THIS_COMPUTER}`
}

export function noProjectStoreKey(hostId: string | null): string {
  return hostId ?? ''
}

export type SidebarRevealUnavailableReason =
  'not-found' | 'archived' | 'archived-project' | 'host-filtered' | 'status-filtered' | 'unlisted'

export type SidebarRevealAvailability = 'ok' | SidebarRevealUnavailableReason

export interface SidebarRevealPlan {
  ok: true
  /** Session ID rendered as `[data-session-id]` in the sidebar (parent row for subagents). */
  targetSessionId: string
  /** True when the requested session is a subagent represented by its nearest parent row. */
  resolvedViaParent: boolean
  /** Host owning the target row (`null` for this computer). */
  hostId: string | null
  /** Keys to remove from `collapsedProjects` so every ancestor section, group, and folder opens. */
  expandCollapsedKeys: string[]
  /** Parent session IDs and/or workflow task IDs to mark `true` in `expandedParents`. */
  expandParentIds: string[]
  /** Group key to mark `true` in `allRowsShown` when the target row falls past `rowsShown`. */
  showAllRowsKey: string | null
}

export interface SidebarRevealUnavailable {
  ok: false
  reason: SidebarRevealUnavailableReason
}

export type SidebarRevealResult = SidebarRevealPlan | SidebarRevealUnavailable

export interface SidebarRevealKeyBuilders {
  pinnedGroup?: string
  noProjectGroup?: (hostId: string | null) => string
  hostGroup?: (hostId: string | null) => string
  noProjectKey?: (hostId: string | null) => string
}

export interface SidebarRevealInput {
  sessionId: string
  sessionsById: Readonly<Record<string, SessionSummary>>
  /**
   * Every direct child of a session, archived or not, in any order. Pass a cached index's lookup
   * to spare status filters a scan of all of `sessionsById`.
   */
  childrenOf?: (parentId: string) => readonly SessionSummary[]
  projects: readonly Project[]
  tasks?: Readonly<Record<string, TaskSummary>>
  noProjects?: Readonly<Record<string, NoProject>>
  projectGroups?: Readonly<Record<string, readonly ProjectGroup[]>>
  /**
   * Hosts currently visible in the sidebar (`null` = this computer), or `null`/`undefined` in
   * single-host mode when no remote hosts exist. Sessions on hosts outside a non-null list are
   * reported as `'host-filtered'` so user-selected host filters are never silently overwritten.
   */
  hosts?: readonly (string | null)[] | null
  /** Flat arrangement: no host headings; every shown host's pins sit together above the projects. */
  flat?: boolean
  /**
   * Session IDs holding unsent composer drafts: drafted rows stay visible past `rowsShown` and
   * sort below project-pinned rows in non-`custom` modes.
   */
  draftedIds?: ReadonlySet<string>
  /** Hosts currently offline (`away`); used for active-first ordering and live status filters. */
  away?: readonly string[]
  /** Whether `"Show active sessions first"` floats active rows ahead of inactive rows in each group. */
  activeSessionsFirst?: boolean
  /** Active sidebar status filters (multi-select OR); sessions not matching report `'status-filtered'`. */
  sessionStatusFilters?: readonly SidebarStatusFilter[]
  /** Bot IDs whose project work sessions default to visible in the project sidebar (`showWorkInProjects === true`). */
  shownBotIds?: ReadonlySet<string>
  rowsShown?: number
  fallbackTitle?: string
  locale?: string
  hostOfPath?: (path: string) => string | null
  keys?: SidebarRevealKeyBuilders
}

export interface SidebarRevealViewState {
  collapsedProjects: Readonly<Record<string, true>>
  expandedParents: Readonly<Record<string, boolean>>
  allRowsShown: Readonly<Record<string, true>>
}

export interface SidebarRevealViewPatch {
  changed: boolean
  collapsedProjects?: Record<string, true>
  expandedParents?: Record<string, boolean>
  allRowsShown?: Record<string, true>
}

function isSessionArchived(
  byId: Readonly<Record<string, SessionSummary>>,
  sessionId: string,
): boolean {
  const seen = new Set<string>()
  let current: SessionSummary | undefined = byId[sessionId]
  while (current && !seen.has(current.id)) {
    if (current.archivedAt != null) return true
    seen.add(current.id)
    current = current.parentId ? byId[current.parentId] : undefined
  }
  return false
}

function findProjectForPath(projects: readonly Project[], folderPath: string): Project | undefined {
  return findCanonicalProjectForPath(projects, folderPath)
}

function findProjectForSession(
  projects: readonly Project[],
  session: Pick<SessionSummary, 'projectPath' | 'projectOwner' | 'scratch'>,
): Project | undefined {
  return findCanonicalProjectForSession(projects, session)
}

function isProjectArchived(project: Pick<Project, 'archivedAt'>): boolean {
  return project.archivedAt != null
}

function isSessionInArchivedProject(
  session: Pick<SessionSummary, 'scratch' | 'projectPath' | 'projectOwner'>,
  projects: readonly Project[],
): boolean {
  if (session.scratch) return false
  const owner = findProjectForSession(projects, session)
  return owner !== undefined && isProjectArchived(owner)
}

function findTaskForStepSession(
  tasks: Readonly<Record<string, TaskSummary>>,
  sessionId: string,
  hintTaskId?: string,
): TaskSummary | undefined {
  if (hintTaskId && tasks[hintTaskId]) return tasks[hintTaskId]
  for (const task of Object.values(tasks)) {
    if (allTaskStepSessionIds(task).includes(sessionId)) return task
  }
  return undefined
}

function listedTasksForProject(
  tasks: Readonly<Record<string, TaskSummary>>,
  project: Project,
  allProjects: readonly Project[],
): TaskSummary[] {
  return Object.values(tasks).filter(
    (task) =>
      task.archivedAt == null &&
      !isGloballyPinned(task) &&
      pathBelongsToProject(task.projectPath, project, allProjects),
  )
}

type ResolvedRevealContext =
  | SidebarRevealUnavailable
  | {
      ok: true
      kind: 'task-step'
      targetSessionId: string
      resolvedViaParent: boolean
      hostId: string | null
      task: TaskSummary
      project: Project | undefined
      ancestorSessionIds: string[]
    }
  | {
      ok: true
      kind: 'pinned-session'
      targetSessionId: string
      resolvedViaParent: boolean
      hostId: string | null
      rootSession: SessionSummary
      ancestorSessionIds: string[]
    }
  | {
      ok: true
      kind: 'scratch-session'
      targetSessionId: string
      resolvedViaParent: boolean
      hostId: string | null
      rootSession: SessionSummary
      ancestorSessionIds: string[]
    }
  | {
      ok: true
      kind: 'project-session'
      targetSessionId: string
      resolvedViaParent: boolean
      hostId: string | null
      rootSession: SessionSummary
      project: Project
      ancestorSessionIds: string[]
    }

function resolveRevealContext(input: SidebarRevealInput): ResolvedRevealContext {
  const { sessionId, sessionsById, projects, hosts } = input
  const tasks = input.tasks ?? {}
  const hostOfPath = input.hostOfPath ?? defaultHostOfPath

  const direct = sessionsById[sessionId]
  if (!direct) {
    const task = findTaskForStepSession(tasks, sessionId)
    if (!task) return { ok: false, reason: 'not-found' }
    if (task.archivedAt != null) return { ok: false, reason: 'archived' }
    const hostId = hostOfPath(task.projectPath)
    if (hosts != null && !hosts.includes(hostId)) return { ok: false, reason: 'host-filtered' }
    const project = findProjectForPath(projects, task.projectPath)
    if (project && isProjectArchived(project)) return { ok: false, reason: 'archived-project' }
    if (!isGloballyPinned(task) && !project) return { ok: false, reason: 'unlisted' }
    return {
      ok: true,
      kind: 'task-step',
      targetSessionId: sessionId,
      resolvedViaParent: false,
      hostId,
      task,
      project,
      ancestorSessionIds: [],
    }
  }

  if (isSessionArchived(sessionsById, sessionId)) {
    return { ok: false, reason: 'archived' }
  }

  let displaySession = direct
  let resolvedViaParent = false
  if (displaySession.origin === 'subagent') {
    const seen = new Set<string>([displaySession.id])
    let cursor: SessionSummary | undefined = displaySession.parentId
      ? sessionsById[displaySession.parentId]
      : undefined
    let parentRow: SessionSummary | undefined
    while (cursor && !seen.has(cursor.id)) {
      if (cursor.archivedAt != null) return { ok: false, reason: 'archived' }
      if (cursor.origin !== 'subagent') {
        parentRow = cursor
        break
      }
      seen.add(cursor.id)
      cursor = cursor.parentId ? sessionsById[cursor.parentId] : undefined
    }
    if (!parentRow) return { ok: false, reason: 'unlisted' }
    displaySession = parentRow
    resolvedViaParent = true
  }

  if (displaySession.origin === 'task') {
    const task = findTaskForStepSession(tasks, displaySession.id, displaySession.task?.taskId)
    if (!task) return { ok: false, reason: 'unlisted' }
    if (task.archivedAt != null) return { ok: false, reason: 'archived' }
    const hostId = hostOfPath(task.projectPath)
    if (hosts != null && !hosts.includes(hostId)) return { ok: false, reason: 'host-filtered' }
    const project = findProjectForPath(projects, task.projectPath)
    if (project && isProjectArchived(project)) return { ok: false, reason: 'archived-project' }
    if (!isGloballyPinned(task) && !project) return { ok: false, reason: 'unlisted' }
    return {
      ok: true,
      kind: 'task-step',
      targetSessionId: displaySession.id,
      resolvedViaParent,
      hostId,
      task,
      project,
      ancestorSessionIds: [],
    }
  }

  // Walk parentId links to collect the full non-subagent ancestor chain and find the tree root.
  const seen = new Set<string>([displaySession.id])
  const bottomUpAncestors: string[] = []
  let rootSession = displaySession
  while (rootSession.parentId && sessionsById[rootSession.parentId]) {
    const parent = sessionsById[rootSession.parentId]!
    if (seen.has(parent.id)) break
    if (parent.archivedAt != null) return { ok: false, reason: 'archived' }
    seen.add(parent.id)
    if (parent.origin !== 'subagent') {
      bottomUpAncestors.push(parent.id)
    }
    rootSession = parent
  }

  if (rootSession.origin === 'subagent') {
    return { ok: false, reason: 'unlisted' }
  }

  const ancestorSessionIds = bottomUpAncestors.reverse()
  const hostId = hostOfPath(rootSession.projectPath)
  if (hosts != null && !hosts.includes(hostId)) {
    return { ok: false, reason: 'host-filtered' }
  }

  if (isGloballyPinned(rootSession)) {
    if (!listedOrigin(rootSession) || !listedOrigin(displaySession)) {
      return { ok: false, reason: 'unlisted' }
    }
    if (isSessionInArchivedProject(rootSession, projects)) {
      return { ok: false, reason: 'archived-project' }
    }
    return {
      ok: true,
      kind: 'pinned-session',
      targetSessionId: displaySession.id,
      resolvedViaParent,
      hostId,
      rootSession,
      ancestorSessionIds,
    }
  }

  if (rootSession.scratch) {
    if (!listedOrigin(rootSession) || !listedOrigin(displaySession)) {
      return { ok: false, reason: 'unlisted' }
    }
    return {
      ok: true,
      kind: 'scratch-session',
      targetSessionId: displaySession.id,
      resolvedViaParent,
      hostId,
      rootSession,
      ancestorSessionIds,
    }
  }

  if (
    !projectListedSession(rootSession, input.shownBotIds) ||
    !projectListedSession(displaySession, input.shownBotIds)
  ) {
    return { ok: false, reason: 'unlisted' }
  }

  const project = findProjectForSession(projects, rootSession)
  if (!project) return { ok: false, reason: 'unlisted' }
  if (isProjectArchived(project)) return { ok: false, reason: 'archived-project' }

  return {
    ok: true,
    kind: 'project-session',
    targetSessionId: displaySession.id,
    resolvedViaParent,
    hostId,
    rootSession,
    project,
    ancestorSessionIds,
  }
}

function sessionBelongsToProject(
  session: SessionSummary,
  project: Project,
  allProjects: readonly Project[],
  shownBotIds?: ReadonlySet<string>,
): boolean {
  if (session.scratch || !projectListedSession(session, shownBotIds)) return false
  return sessionOwnedByProject(session, project, allProjects)
}

/** Whether `topRowId` would be folded behind "Show more" when no session is open. */
function isRowFoldedInGroup(params: {
  rows: readonly SidebarRow[]
  topRowId: string
  draftedIds?: ReadonlySet<string>
  rowsShown: number
}): boolean {
  const { rows, topRowId, draftedIds, rowsShown } = params
  const limited = limitSidebarRows(
    rows,
    false,
    (row) => rowInSight(row, null, draftedIds),
    rowsShown,
  )
  if (limited.hidden === 0) return false
  return rows.some((row) => row.id === topRowId) && !limited.rows.some((row) => row.id === topRowId)
}

/**
 * The ordered rows a project's group lists, using the same session-tree, Bot-work folding,
 * sorting, draft-prioritization, and workflow-placement pipeline as the sidebar list.
 */
function projectOrderedRevealRows(params: {
  project: Project
  allProjects: readonly Project[]
  sessionsById: Readonly<Record<string, SessionSummary>>
  tasks: Readonly<Record<string, TaskSummary>>
  draftedIds?: ReadonlySet<string>
  shownBotIds?: ReadonlySet<string>
  activeSessionsFirst?: boolean
  away?: boolean
  fallbackTitle: string
  locale?: string
}): SidebarRow[] {
  const {
    project,
    allProjects,
    sessionsById,
    tasks,
    draftedIds,
    shownBotIds,
    activeSessionsFirst,
    away,
    fallbackTitle,
    locale,
  } = params
  const nodes = buildSessionTree(
    sessionsById,
    Object.values(sessionsById),
    (summary) => sessionBelongsToProject(summary, project, allProjects, shownBotIds),
    (summary) => !isGloballyPinned(summary) && !summary.archivedAt,
  ).sort(byLatestSessionNode)
  const groupTasks = listedTasksForProject(tasks, project, allProjects).filter(
    (task) => !workflowInHistory(task, task.from ? sessionsById[task.from.sessionId] : undefined),
  )
  return orderSidebarGroupRows({
    nodes,
    tasks: groupTasks,
    mode: project.sessionSort ?? 'activity',
    customOrder: project.sessionOrder,
    unlistedPlacement: 'top',
    locale,
    projectKey: project.path,
    draftedIds,
    activeSessionsFirst,
    away,
    fallbackTitle,
  })
}

function noProjectOrderedRevealRows(params: {
  hostId: string | null
  sessionsById: Readonly<Record<string, SessionSummary>>
  noProject: NoProject | undefined
  draftedIds?: ReadonlySet<string>
  activeSessionsFirst?: boolean
  away?: boolean
  fallbackTitle: string
  locale?: string
  hostOfPath: (path: string) => string | null
}): SidebarRow[] {
  const {
    hostId,
    sessionsById,
    noProject,
    draftedIds,
    activeSessionsFirst,
    away,
    fallbackTitle,
    locale,
    hostOfPath,
  } = params
  const nodes = buildSessionTree(
    sessionsById,
    Object.values(sessionsById),
    (summary) =>
      summary.scratch && listedOrigin(summary) && hostOfPath(summary.projectPath) === hostId,
    (summary) => !isGloballyPinned(summary) && !summary.archivedAt,
  ).sort(byLatestSessionNode)
  return orderSidebarGroupRows({
    nodes,
    tasks: [],
    mode: noProject?.sessionSort ?? 'activity',
    customOrder: noProject?.sessionOrder,
    unlistedPlacement: 'top',
    locale,
    draftedIds,
    activeSessionsFirst,
    away,
    fallbackTitle,
  })
}

function pushUnique(target: string[], key: string): void {
  if (!target.includes(key)) target.push(key)
}

function indexChildren(
  sessions: readonly SessionSummary[],
): (parentId: string) => readonly SessionSummary[] {
  const childrenByParent = new Map<string, SessionSummary[]>()
  for (const summary of sessions) {
    if (!summary.parentId) continue
    let list = childrenByParent.get(summary.parentId)
    if (!list) childrenByParent.set(summary.parentId, (list = []))
    list.push(summary)
  }
  return (parentId) => childrenByParent.get(parentId) ?? []
}

function buildRevealSessionNode(
  sessionsById: Readonly<Record<string, SessionSummary>>,
  rootId: string,
  childrenOf?: (parentId: string) => readonly SessionSummary[],
): SidebarViewSessionNode | null {
  const root = sessionsById[rootId]
  if (!root || root.archivedAt != null) return null
  const allChildrenOf = childrenOf ?? indexChildren(Object.values(sessionsById))
  const liveChildrenOf = (parentId: string) =>
    allChildrenOf(parentId).filter((child) => child.archivedAt == null)
  const seen = new Set<string>()
  const build = (summary: SessionSummary): SidebarViewSessionNode => {
    seen.add(summary.id)
    const direct = liveChildrenOf(summary.id)
    const subagents: SessionSummary[] = []
    const children: SidebarViewSessionNode[] = []
    const walkChildren = (parentId: string) => {
      for (const child of liveChildrenOf(parentId)) {
        if (seen.has(child.id)) continue
        if (child.origin === 'subagent') {
          subagents.push(child)
          seen.add(child.id)
          walkChildren(child.id)
        } else {
          children.push(build(child))
        }
      }
    }
    for (const child of direct) {
      if (seen.has(child.id)) continue
      if (child.origin === 'subagent') {
        subagents.push(child)
        seen.add(child.id)
        walkChildren(child.id)
      } else {
        children.push(build(child))
      }
    }
    const ownPermissionCount =
      summary.permissionCount + subagents.reduce((sum, a) => sum + a.permissionCount, 0)
    const ownRunning = isActivelyRunning(summary)
    return {
      summary,
      children,
      subagents,
      permissionCount: ownPermissionCount + children.reduce((sum, c) => sum + c.permissionCount, 0),
      running: ownRunning || children.some((c) => c.running),
      own: { permissionCount: ownPermissionCount, running: ownRunning },
    }
  }
  return build(root)
}

function matchesRevealStatusFilters(
  resolved: Exclude<ResolvedRevealContext, SidebarRevealUnavailable>,
  input: SidebarRevealInput,
): boolean {
  const filters = input.sessionStatusFilters
  if (!filters || filters.length === 0) return true
  const away = resolved.hostId !== null && Boolean(input.away?.includes(resolved.hostId))
  if (resolved.kind === 'task-step') {
    return matchesSidebarStatusFilters(
      { kind: 'task', id: resolved.task.id, task: resolved.task },
      filters,
      { away },
    )
  }
  const rootNode = buildRevealSessionNode(
    input.sessionsById,
    resolved.rootSession.id,
    input.childrenOf,
  )
  if (!rootNode) return false
  return matchesSidebarStatusFilters(
    { kind: 'session', id: rootNode.summary.id, node: rootNode },
    filters,
    { away },
  )
}

/**
 * Lightweight O(depth + projects + tasks) availability check used by UI controls (such as the
 * sidebar "Locate current session" button) so streaming ticks on unrelated sessions never scan
 * sibling rows or cause re-renders. With status filters on, pass `childrenOf` to keep it so.
 */
export function checkSessionRevealAvailability(
  input: SidebarRevealInput,
): SidebarRevealAvailability {
  const resolved = resolveRevealContext(input)
  if (!resolved.ok) return resolved.reason
  if (!matchesRevealStatusFilters(resolved, input)) return 'status-filtered'
  return 'ok'
}

/**
 * Computes the exact sidebar expansion plan required to reveal `sessionId`:
 * - Ancestor container keys to clear from `collapsedProjects` (Pinned, multi-host computer and
 *   Projects headings, named project group, and project/No-project folder)
 * - Ancestor parent session IDs and/or owning workflow task IDs to enable in `expandedParents`
 * - Whether the owning folder's "Show N more" list must be expanded in `allRowsShown`
 */
export function computeSessionRevealPlan(input: SidebarRevealInput): SidebarRevealResult {
  const resolved = resolveRevealContext(input)
  if (!resolved.ok) return resolved
  if (!matchesRevealStatusFilters(resolved, input)) {
    return { ok: false, reason: 'status-filtered' }
  }

  const bypassLimit = shouldBypassSidebarRowLimit(input.sessionStatusFilters ?? [])
  const resolvedAway = resolved.hostId !== null && Boolean(input.away?.includes(resolved.hostId))

  const tasks = input.tasks ?? {}
  const noProjects = input.noProjects ?? {}
  const projectGroups = input.projectGroups ?? {}
  const hostOfPath = input.hostOfPath ?? defaultHostOfPath
  const rowsShown = input.rowsShown ?? SIDEBAR_ROWS_SHOWN
  const fallbackTitle = input.fallbackTitle ?? 'New session'
  const pinnedGroup = input.keys?.pinnedGroup ?? SIDEBAR_PINNED_GROUP
  const getNoProjectGroup = input.keys?.noProjectGroup ?? noProjectGroupKey
  const getHostGroup = input.keys?.hostGroup ?? hostGroupKey
  const getNoProjectKey = input.keys?.noProjectKey ?? noProjectStoreKey
  const hasHostHeadings = hasMultiHostHeadings(input.hosts, input.flat)
  const pinsUnderHost = pinsUnderHostHeadings(input.hosts, input.flat)

  const expandCollapsedKeys: string[] = []
  const expandParentIds: string[] = []
  let showAllRowsKey: string | null = null

  const openHost = (hostId: string | null) => {
    if (hasHostHeadings) pushUnique(expandCollapsedKeys, getHostGroup(hostId))
  }
  // Sidebar-wide pins (and every pin without a computer layer) live under Pinned; on-computer pins
  // in By computer live under their host heading.
  const openPins = (hostId: string | null, sidebarPin: boolean) => {
    pushUnique(
      expandCollapsedKeys,
      sidebarPin || !pinsUnderHost ? pinnedGroup : getHostGroup(hostId),
    )
  }

  const expandProjectFolder = (project: Project, hostId: string | null) => {
    if (project.pinnedAt != null) {
      openPins(hostId, project.pinScope === 'sidebar')
    } else {
      const group = project.groupId
        ? (projectGroups[getNoProjectKey(hostId)] ?? []).find((g) => g.id === project.groupId)
        : undefined
      if (group?.pinnedAt != null) {
        pushUnique(expandCollapsedKeys, pinnedGroup)
        pushUnique(expandCollapsedKeys, projectGroupCollapseKey(hostId, group.id))
      } else {
        openHost(hostId)
        if (group) {
          pushUnique(expandCollapsedKeys, projectGroupCollapseKey(hostId, group.id))
        }
      }
    }
    pushUnique(expandCollapsedKeys, project.path)
  }

  switch (resolved.kind) {
    case 'task-step': {
      pushUnique(expandParentIds, resolved.task.id)
      if (isGloballyPinned(resolved.task)) {
        openPins(resolved.hostId, isSidebarPinned(resolved.task))
      } else if (resolved.project) {
        expandProjectFolder(resolved.project, resolved.hostId)
        if (!bypassLimit) {
          const rows = projectOrderedRevealRows({
            project: resolved.project,
            allProjects: input.projects,
            sessionsById: input.sessionsById,
            tasks,
            draftedIds: input.draftedIds,
            shownBotIds: input.shownBotIds,
            activeSessionsFirst: input.activeSessionsFirst,
            away: resolvedAway,
            fallbackTitle,
            locale: input.locale,
          })
          if (
            isRowFoldedInGroup({
              rows,
              topRowId: resolved.task.id,
              draftedIds: input.draftedIds,
              rowsShown,
            })
          ) {
            showAllRowsKey = resolved.project.path
          }
        }
      }
      break
    }
    case 'pinned-session': {
      openPins(resolved.hostId, isSidebarPinned(resolved.rootSession))
      for (const parentId of resolved.ancestorSessionIds) pushUnique(expandParentIds, parentId)
      break
    }
    case 'scratch-session': {
      const noProject = noProjects[getNoProjectKey(resolved.hostId)]
      const groupKey = getNoProjectGroup(resolved.hostId)
      if (noProject?.pinnedAt != null) openPins(resolved.hostId, noProject.pinScope === 'sidebar')
      else openHost(resolved.hostId)
      pushUnique(expandCollapsedKeys, groupKey)
      for (const parentId of resolved.ancestorSessionIds) pushUnique(expandParentIds, parentId)
      if (!bypassLimit) {
        const rows = noProjectOrderedRevealRows({
          hostId: resolved.hostId,
          sessionsById: input.sessionsById,
          noProject,
          draftedIds: input.draftedIds,
          activeSessionsFirst: input.activeSessionsFirst,
          away: resolvedAway,
          fallbackTitle,
          locale: input.locale,
          hostOfPath,
        })
        if (
          isRowFoldedInGroup({
            rows,
            topRowId: resolved.rootSession.id,
            draftedIds: input.draftedIds,
            rowsShown,
          })
        ) {
          showAllRowsKey = groupKey
        }
      }
      break
    }
    case 'project-session': {
      expandProjectFolder(resolved.project, resolved.hostId)
      for (const parentId of resolved.ancestorSessionIds) pushUnique(expandParentIds, parentId)
      if (!bypassLimit || resolved.rootSession.origin === 'bot_work') {
        const rows = projectOrderedRevealRows({
          project: resolved.project,
          allProjects: input.projects,
          sessionsById: input.sessionsById,
          tasks,
          draftedIds: input.draftedIds,
          shownBotIds: input.shownBotIds,
          activeSessionsFirst: input.activeSessionsFirst,
          away: resolvedAway,
          fallbackTitle,
          locale: input.locale,
        })
        // A Bot's work folded into its row shows once that row opens, and the row stands for it.
        const botWorkRow = rows.find(
          (row): row is Extract<SidebarRow, { kind: 'bot-work' }> =>
            row.kind === 'bot-work' &&
            row.nodes.some((node) => node.summary.id === resolved.rootSession.id),
        )
        if (botWorkRow !== undefined) pushUnique(expandParentIds, botWorkRow.id)
        const topRowId = botWorkRow?.id ?? resolved.rootSession.id
        if (
          !bypassLimit &&
          isRowFoldedInGroup({
            rows,
            topRowId,
            draftedIds: input.draftedIds,
            rowsShown,
          })
        ) {
          showAllRowsKey = resolved.project.path
        }
      }
      break
    }
  }

  return {
    ok: true,
    targetSessionId: resolved.targetSessionId,
    resolvedViaParent: resolved.resolvedViaParent,
    hostId: resolved.hostId,
    expandCollapsedKeys,
    expandParentIds,
    showAllRowsKey,
  }
}

export interface SidebarRevealRowCandidate {
  /** True when the row sits inside the Pinned rows list (`[data-pinned-rows]`). */
  inPinnedRows: boolean
  /** True when the row sits inside Needs you (`[data-needs-you-group]`). */
  inNeedsYou: boolean
}

/**
 * Picks the canonical sidebar row index to scroll to and pulse when multiple `[data-session-id]`
 * elements exist for the same session (Needs you shortcut, Pinned row, and project duplicate):
 * 1. Prefer the row inside Pinned rows, even if a pinned project folder above it holds a duplicate.
 * 2. Otherwise prefer a row outside Needs you.
 * 3. Fall back to the first matching row.
 */
export function pickPreferredRevealRowIndex(
  candidates: readonly SidebarRevealRowCandidate[],
): number {
  if (candidates.length === 0) return -1
  const pinnedIndex = candidates.findIndex((candidate) => candidate.inPinnedRows)
  if (pinnedIndex >= 0) return pinnedIndex
  const canonicalIndex = candidates.findIndex((candidate) => !candidate.inNeedsYou)
  return canonicalIndex >= 0 ? canonicalIndex : 0
}

/**
 * Computes a minimal view-store patch for applying `plan` without rewriting untouched maps or
 * triggering redundant renders when every required container is already open.
 */
export function applyRevealPlanToViewState(
  state: SidebarRevealViewState,
  plan: SidebarRevealPlan,
): SidebarRevealViewPatch {
  let collapsedProjects: Record<string, true> | undefined
  for (const key of plan.expandCollapsedKeys) {
    if (!state.collapsedProjects[key]) continue
    collapsedProjects ??= { ...state.collapsedProjects }
    delete collapsedProjects[key]
  }

  let expandedParents: Record<string, boolean> | undefined
  for (const parentId of plan.expandParentIds) {
    if (state.expandedParents[parentId] === true) continue
    expandedParents ??= { ...state.expandedParents }
    expandedParents[parentId] = true
  }

  let allRowsShown: Record<string, true> | undefined
  if (plan.showAllRowsKey && !state.allRowsShown[plan.showAllRowsKey]) {
    allRowsShown = { ...state.allRowsShown, [plan.showAllRowsKey]: true }
  }

  const changed =
    collapsedProjects !== undefined || expandedParents !== undefined || allRowsShown !== undefined

  return {
    changed,
    ...(collapsedProjects !== undefined ? { collapsedProjects } : {}),
    ...(expandedParents !== undefined ? { expandedParents } : {}),
    ...(allRowsShown !== undefined ? { allRowsShown } : {}),
  }
}
