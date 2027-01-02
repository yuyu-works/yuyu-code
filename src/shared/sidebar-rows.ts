// Shared sidebar session tree and row assembly used by both the renderer store and reveal logic.

import { isActivelyRunning, type PinnedSessionSortMode, type SessionSummary } from './agent-host'
import { botWorkBotId, botWorkGroupKey, botWorkGroups } from './bot-work-groups'
import {
  compareSortableSidebarRows,
  isProjectPinned,
  isSidebarPinned,
  latestActivityOf,
  type SortableSidebarRow,
} from './session-pin'
import { prioritizeDraftRows } from './sidebar-drafts'
import { orderSidebarRowsActiveFirst } from './sidebar-view'
import type { TaskSummary } from './workflow'
import { placeWorkflows, workflowInHistory } from './workflow-step-rows'

export interface SessionNode {
  summary: SessionSummary
  /**
   * The sub-sessions the user started, one level deep: a sub-session's own sub-sessions list here
   * too, by when they were created.
   */
  children: SessionNode[]
  /** The agent's sub-agents of this session, theirs included, shown as a badge, not as rows. */
  subagents: SessionSummary[]
  /** Unarchived side chats of this session (never shown as rows; used to aggregate row status). */
  sides?: readonly SessionSummary[]
  /** Pending permission requests here, in its sub-agents and in its sub-sessions. */
  permissionCount: number
  /** Whether this session or one of its sub-sessions is running; sub-agents run on its badge. */
  running: boolean
  /** The same two for the row alone, with its sub-agents' requests but not its sub-sessions'. */
  own: { permissionCount: number; running: boolean }
  /** When this session or anything under it was last active, which "Last active" sorts by. */
  latestAt: number
}

/** Sessions and tasks are peers in a group. Only steps nest below a task. */
export type SidebarRow =
  | { kind: 'session'; id: string; node: SessionNode }
  | { kind: 'task'; id: string; task: TaskSummary; origin?: SessionNode }
  | { kind: 'bot-work'; id: string; botId: string; nodes: SessionNode[] }

/** A row that stands for one session or one task. */
export type ListedRow = Extract<SidebarRow, { kind: 'session' | 'task' }>

/** Ordinary session origins listed by default in project and No-project sidebars. */
export function listedOrigin(summary: Pick<SessionSummary, 'origin' | 'side'>): boolean {
  return (
    !summary.side &&
    summary.origin !== 'routine' &&
    summary.origin !== 'task' &&
    summary.origin !== 'bot_main' &&
    summary.origin !== 'bot_work'
  )
}

/**
 * Whether a session belongs in a project's sidebar list: ordinary project sessions plus Bot
 * work sessions (`origin === 'bot_work'`) whose effective visibility is `'project'` (explicit
 * `summary.bot.visibility === 'project'`, or absent `visibility` on a Bot in `shownBotIds`).
 */
export function projectListedSession(
  summary: Pick<SessionSummary, 'origin' | 'bot' | 'side'>,
  shownBotIds?: ReadonlySet<string>,
): boolean {
  if (listedOrigin(summary)) return true
  if (summary.side || summary.origin !== 'bot_work') return false
  if (summary.bot?.visibility === 'project') return true
  if (summary.bot?.visibility === 'bot_private') return false
  const botId = summary.bot?.botId
  return Boolean(botId && shownBotIds?.has(botId))
}

/**
 * Include the owner of every request counted on this row, even below a finished sub-agent.
 * Ordinary sub-sessions have their own rows and collect their own requests.
 */
export function subagentsForRow(
  parentId: string,
  childrenOf: (id: string) => readonly SessionSummary[],
): SessionSummary[] {
  const agents: SessionSummary[] = []
  const seen = new Set([parentId])
  const visit = (id: string): void => {
    for (const child of childrenOf(id)) {
      if (child.origin !== 'subagent' || child.archivedAt != null || seen.has(child.id)) continue
      seen.add(child.id)
      if (id === parentId || child.permissionCount > 0) agents.push(child)
      visit(child.id)
    }
  }
  visit(parentId)
  return agents
}

export function byLatestSessionNode(a: SessionNode, b: SessionNode): number {
  return b.latestAt - a.latestAt
}

/**
 * Builds one-level-deep session trees for a sidebar group: direct and nested sub-sessions flatten
 * under their root in creation order, sub-agents attach as badges, and `permissionCount`,
 * `running`, and `latestAt` aggregate up from descendants.
 */
export function buildSessionTree(
  byId: Readonly<Record<string, SessionSummary>> | ReadonlySet<string>,
  candidates: readonly SessionSummary[],
  within: (s: SessionSummary) => boolean,
  rootKept: (s: SessionSummary) => boolean,
  sidesFor?: (summaryId: string) => readonly SessionSummary[],
): SessionNode[] {
  const listed =
    byId instanceof Set
      ? (id: string) => byId.has(id)
      : (id: string) => Boolean((byId as Readonly<Record<string, SessionSummary>>)[id])
  const children = new Map<string, SessionSummary[]>()
  const roots: SessionSummary[] = []
  for (const s of candidates) {
    if (!within(s) || s.archivedAt) continue
    if (s.parentId && listed(s.parentId)) {
      const list = children.get(s.parentId) ?? []
      list.push(s)
      children.set(s.parentId, list)
    } else if (rootKept(s) && s.origin !== 'subagent') {
      roots.push(s)
    }
  }
  const kids = (id: string) =>
    (children.get(id) ?? []).slice().sort((a, b) => a.createdAt - b.createdAt)
  // Sub-sessions at any depth, sub-agents' included, as one level (guarded against parent cycles).
  const subSessions = (rootId: string): SessionSummary[] => {
    const out: SessionSummary[] = []
    const seen = new Set<string>([rootId])
    const visit = (id: string): void => {
      for (const child of kids(id)) {
        if (seen.has(child.id)) continue
        seen.add(child.id)
        if (child.origin !== 'subagent') out.push(child)
        visit(child.id)
      }
    }
    visit(rootId)
    return out
  }
  const latestAt = latestActivityOf<SessionSummary>((id) => children.get(id))
  const row = (summary: SessionSummary, nested: SessionNode[]): SessionNode => {
    const subagents = subagentsForRow(summary.id, kids)
    const own = {
      permissionCount: subagents.reduce(
        (n, child) => n + child.permissionCount,
        summary.permissionCount,
      ),
      running: isActivelyRunning(summary),
    }
    const sides = sidesFor?.(summary.id)
    return {
      summary,
      children: nested,
      subagents,
      ...(sides && sides.length > 0 ? { sides } : {}),
      permissionCount: own.permissionCount + nested.reduce((n, k) => n + k.permissionCount, 0),
      running: own.running || nested.some((k) => k.running),
      own,
      latestAt: latestAt(summary),
    }
  }
  return roots.map((root) =>
    row(
      root,
      subSessions(root.id)
        .sort((a, b) => a.createdAt - b.createdAt)
        .map((child) => row(child, [])),
    ),
  )
}

export function buildSidebarRows(
  nodes: readonly SessionNode[],
  tasks: readonly TaskSummary[],
): ListedRow[] {
  const byId = new Map(nodes.map((node) => [node.summary.id, node.summary]))
  return [
    ...nodes.map((node): ListedRow => ({ kind: 'session', id: node.summary.id, node })),
    ...tasks
      .filter(
        (task) => !workflowInHistory(task, task.from ? byId.get(task.from.sessionId) : undefined),
      )
      .map((task): ListedRow => ({ kind: 'task', id: task.id, task })),
  ]
}

const newestOf = (nodes: readonly SessionNode[], at: (node: SessionNode) => number): number =>
  nodes.reduce((latest, node) => Math.max(latest, at(node)), 0)

/** A Bot's row sorts by the newest of its sessions, whatever the sort. */
export function sidebarRowUpdatedAt(row: SidebarRow): number {
  if (row.kind === 'session') return row.node.latestAt
  if (row.kind === 'bot-work') return newestOf(row.nodes, (node) => node.latestAt)
  return Math.max(row.task.updatedAt, row.origin?.latestAt ?? 0)
}

export function sidebarRowCreatedAt(row: SidebarRow): number {
  if (row.kind === 'session') return row.node.summary.createdAt
  if (row.kind === 'bot-work') return newestOf(row.nodes, (node) => node.summary.createdAt)
  return row.task.createdAt
}

export function sidebarRowPinnedAt(row: SidebarRow): number {
  if (row.kind === 'bot-work') return 0
  return (row.kind === 'session' ? row.node.summary.pinnedAt : row.task.pinnedAt) ?? 0
}

function sidebarRowTitle(
  row: SidebarRow,
  sessionTitle?: (summary: SessionSummary) => string,
  fallbackTitle = 'New session',
): string {
  if (row.kind === 'session') {
    return sessionTitle
      ? sessionTitle(row.node.summary)
      : row.node.summary.title?.trim() || fallbackTitle
  }
  if (row.kind === 'bot-work') return row.nodes[0]?.summary.bot?.botName?.trim() || row.botId
  return row.task.title?.trim() || row.task.id
}

const newestFirst = (a: SessionNode, b: SessionNode): number =>
  byLatestSessionNode(a, b) ||
  (a.summary.id < b.summary.id ? -1 : a.summary.id > b.summary.id ? 1 : 0)

/**
 * `rows` with the work sessions of each Bot that has two or more among them folded into one row,
 * in the place of the first of them, newest first inside. `projectKey` is the project's, which
 * with the Bot's id makes the row's own.
 */
export function foldBotWorkRows(rows: SidebarRow[], projectKey: string): SidebarRow[] {
  const sessionRows = rows.filter(
    (row): row is Extract<SidebarRow, { kind: 'session' }> => row.kind === 'session',
  )
  const groups = botWorkGroups(sessionRows, (row) => botWorkBotId(row.node.summary))
  if (groups.size === 0) return rows
  const folded: SidebarRow[] = []
  for (const row of rows) {
    const botId = row.kind === 'session' ? botWorkBotId(row.node.summary) : null
    const group = botId ? groups.get(botId) : undefined
    if (!botId || !group) {
      folded.push(row)
    } else if (group[0] === row) {
      folded.push({
        kind: 'bot-work',
        id: botWorkGroupKey(botId, projectKey),
        botId,
        nodes: group.map((member) => member.node).sort(newestFirst),
      })
    }
  }
  return folded
}

export function toSortableSidebarRow(
  row: SidebarRow,
  options?: {
    needTitle?: boolean
    sessionTitle?: (summary: SessionSummary) => string
    fallbackTitle?: string
  },
): SortableSidebarRow {
  const needTitle = options?.needTitle ?? true
  return {
    id: row.id,
    projectPinned:
      (row.kind === 'session' && isProjectPinned(row.node.summary)) ||
      (row.kind === 'task' && isProjectPinned(row.task)),
    sidebarPinned:
      (row.kind === 'session' && isSidebarPinned(row.node.summary)) ||
      (row.kind === 'task' && isSidebarPinned(row.task)),
    pinnedAt: sidebarRowPinnedAt(row),
    updatedAt: sidebarRowUpdatedAt(row),
    createdAt: sidebarRowCreatedAt(row),
    title: needTitle ? sidebarRowTitle(row, options?.sessionTitle, options?.fallbackTitle) : '',
  }
}

export interface OrderSidebarRowsParams {
  nodes: readonly SessionNode[]
  tasks: readonly TaskSummary[]
  mode: PinnedSessionSortMode
  customOrder?: readonly string[]
  unlistedPlacement?: 'top' | 'bottom'
  locale?: string
  projectKey?: string
  sessionTitle?: (summary: SessionSummary) => string
  fallbackTitle?: string
}

/**
 * Builds a sidebar group's combined session and task rows sorted by `mode` and optional
 * `customOrder`. With a project's key, the Bot work sessions of each Bot with two or more fold
 * into one row.
 */
export function orderSidebarRows(params: OrderSidebarRowsParams): SidebarRow[] {
  const {
    nodes,
    tasks,
    mode,
    customOrder,
    unlistedPlacement = 'top',
    locale,
    projectKey,
    sessionTitle,
    fallbackTitle,
  } = params
  const built = buildSidebarRows(nodes, tasks)
  const rows: SidebarRow[] = projectKey === undefined ? built : foldBotWorkRows(built, projectKey)
  if (rows.length <= 1) return rows
  const compare = compareSortableSidebarRows(mode, customOrder, unlistedPlacement, locale)
  const needTitle = mode === 'name'
  const decorated = rows.map((row) => ({
    row,
    key: toSortableSidebarRow(row, { needTitle, sessionTitle, fallbackTitle }),
  }))
  decorated.sort((a, b) => compare(a.key, b.key))
  const sorted = decorated.map((entry) => entry.row)
  return mode === 'custom' ? sorted : placeWorkflows(sorted, tasks)
}

/**
 * Builds the final ordered rows of a project or No-project group: base sort, Bot work folding,
 * draft prioritization below project pins, optional active-first ordering, and workflow placement.
 */
export function orderSidebarGroupRows(
  params: OrderSidebarRowsParams & {
    draftedIds?: ReadonlySet<string>
    activeSessionsFirst?: boolean
    away?: boolean
  },
): SidebarRow[] {
  const base = orderSidebarRows(params)
  const prioritized = prioritizeDraftRows(base, params.draftedIds, { sortMode: params.mode })
  const ordered = orderSidebarRowsActiveFirst(prioritized, {
    enabled: params.activeSessionsFirst === true,
    away: params.away ?? false,
  }).rows
  return params.mode === 'custom' ? ordered : placeWorkflows(ordered, params.tasks)
}
