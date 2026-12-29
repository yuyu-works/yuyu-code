import {
  isPinnedProjectSortMode,
  isPinnedSessionSortMode,
  isSessionSortMode,
  MAX_PINNED_BOT_ORDER,
  MAX_PINNED_PROJECT_ORDER,
  MAX_SESSION_ORDER,
} from '@shared/agent-host'
import { isSetupMinutes, type ProjectWorktreeSettings } from '@shared/git'
import { parseProjectGroups, sanitizeProjectGroupId } from '@shared/project-groups'
import { parseProjectIcon } from '@shared/project-icon'
import { parseProjectScripts } from '@shared/project-scripts'
import type * as lists from '../damaged-lists'
import { mappedPathField } from '../mapped-paths'
import type { ProjectRecord, ProjectsFile } from '../storage'

export const MAX_WORKTREE_COPY_PATHS = 100
export const MAX_WORKTREE_REPOSITORIES = 128
const MAX_BRANCH_TEMPLATE = 200
const MAX_SETUP_COMMAND = 8192
const MAX_WORKTREE_REPO_PATH_CHARS = 32_767

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
}

const isString = (value: unknown): value is string => typeof value === 'string'
const isTime = (value: unknown): value is number =>
  typeof value === 'number' && Number.isFinite(value) && value >= 0

export const parseProjectsFile: lists.SyncParser<ProjectsFile> = (data, damaged) => {
  if (!Array.isArray(data.projects)) return 'projects is not a list'
  const projectGroups = parseProjectGroups(data.projectGroups)
  const validGroupIds = new Set(projectGroups.map((group) => group.id))
  const projects: ProjectRecord[] = []
  for (const [index, item] of data.projects.entries()) {
    if (
      !isRecord(item) ||
      !isString(item.path) ||
      !isString(item.name) ||
      !isTime(item.addedAt) ||
      !isTime(item.lastOpenedAt)
    ) {
      if (!damaged) return `project ${index} is malformed`
      damaged(item)
      continue
    }
    const uniqueStrings = (raw: unknown, exclude?: string): string[] =>
      Array.isArray(raw)
        ? [...new Set(raw.filter((v): v is string => isString(v) && v !== '' && v !== exclude))]
        : []
    const folders = uniqueStrings(item.folders, item.path)
    const ignoreRepositories = uniqueStrings(item.ignoreRepositories)
    const rememberedRepositories = uniqueStrings(item.rememberedRepositories)
    const icon = parseProjectIcon(item.icon)
    const scripts = parseProjectScripts(item.scripts)
    const sessionOrder = parseSessionOrder(item.sessionOrder)
    const groupId = sanitizeProjectGroupId(item.groupId, validGroupIds)
    projects.push({
      path: item.path,
      ...mappedPathField(item.mappedPath, item.path),
      name: item.name,
      ...(item.customName === true ? { customName: true as const } : {}),
      ...(icon ? { icon } : {}),
      ...(scripts.length > 0 ? { scripts } : {}),
      ...(folders.length > 0 ? { folders } : {}),
      ...(ignoreRepositories.length > 0 ? { ignoreRepositories } : {}),
      ...(rememberedRepositories.length > 0 ? { rememberedRepositories } : {}),
      addedAt: item.addedAt,
      lastOpenedAt: item.lastOpenedAt,
      ...(isTime(item.pinnedAt) ? { pinnedAt: item.pinnedAt } : {}),
      ...(isTime(item.pinnedAt) && item.pinScope === 'sidebar'
        ? { pinScope: 'sidebar' as const }
        : {}),
      ...(isTime(item.archivedAt) ? { archivedAt: item.archivedAt } : {}),
      ...(Number.isSafeInteger(item.order) && (item.order as number) >= 0
        ? { order: item.order as number }
        : {}),
      ...(groupId ? { groupId } : {}),
      ...(isSessionSortMode(item.sessionSort) && item.sessionSort !== 'activity'
        ? { sessionSort: item.sessionSort }
        : {}),
      ...(sessionOrder.length > 0 ? { sessionOrder } : {}),
      ...projectWorktreeOf(item.worktree),
    })
  }
  const noProjectSessionOrder = parseSessionOrder(data.noProjectSessionOrder)
  const pinnedSessionOrder = parseSessionOrder(data.pinnedSessionOrder)
  const pinnedProjectOrder = parsePinnedProjectOrder(data.pinnedProjectOrder)
  const pinnedBotOrder = parsePinnedBotOrder(data.pinnedBotOrder)
  const followedMoves = Array.isArray(data.followedMoves) ? data.followedMoves.filter(isString) : []
  return {
    version: 1,
    projects,
    ...(projectGroups.length > 0 ? { projectGroups } : {}),
    ...(isTime(data.noProjectPinnedAt) ? { noProjectPinnedAt: data.noProjectPinnedAt } : {}),
    ...(isTime(data.noProjectPinnedAt) && data.noProjectPinScope === 'sidebar'
      ? { noProjectPinScope: 'sidebar' as const }
      : {}),
    ...(isSessionSortMode(data.noProjectSessionSort) && data.noProjectSessionSort !== 'activity'
      ? { noProjectSessionSort: data.noProjectSessionSort }
      : {}),
    ...(noProjectSessionOrder.length > 0 ? { noProjectSessionOrder } : {}),
    ...(isPinnedSessionSortMode(data.pinnedSessionSort) && data.pinnedSessionSort !== 'pin'
      ? { pinnedSessionSort: data.pinnedSessionSort }
      : {}),
    ...(pinnedSessionOrder.length > 0 ? { pinnedSessionOrder } : {}),
    ...(isPinnedProjectSortMode(data.pinnedProjectSort) && data.pinnedProjectSort !== 'custom'
      ? { pinnedProjectSort: data.pinnedProjectSort }
      : {}),
    ...(pinnedProjectOrder.length > 0 ? { pinnedProjectOrder } : {}),
    ...(pinnedBotOrder.length > 0 ? { pinnedBotOrder } : {}),
    ...(followedMoves.length > 0 ? { followedMoves } : {}),
    ...(data.botWorkspacesSorted === true ? { botWorkspacesSorted: true } : {}),
  }
}

function parsePinnedBotOrder(value: unknown): string[] {
  if (!Array.isArray(value)) return []
  const seen = new Set<string>()
  const out: string[] = []
  for (const entry of value) {
    if (
      !isString(entry) ||
      entry === '' ||
      entry.length > 256 ||
      entry.includes('\0') ||
      seen.has(entry)
    ) {
      continue
    }
    seen.add(entry)
    out.push(entry)
    if (out.length >= MAX_PINNED_BOT_ORDER) break
  }
  return out
}

function parsePinnedProjectOrder(value: unknown): string[] {
  if (!Array.isArray(value)) return []
  const seen = new Set<string>()
  const out: string[] = []
  for (const entry of value) {
    if (
      !isString(entry) ||
      entry === '' ||
      entry.length > MAX_WORKTREE_REPO_PATH_CHARS ||
      entry.includes('\0') ||
      seen.has(entry)
    ) {
      continue
    }
    seen.add(entry)
    out.push(entry)
    if (out.length >= MAX_PINNED_PROJECT_ORDER) break
  }
  return out
}

function parseSessionOrder(value: unknown): string[] {
  if (!Array.isArray(value)) return []
  const seen = new Set<string>()
  const out: string[] = []
  for (const entry of value) {
    if (!isString(entry) || entry === '' || seen.has(entry)) continue
    seen.add(entry)
    out.push(entry)
    if (out.length >= MAX_SESSION_ORDER) break
  }
  return out
}

/** A project's worktree settings, key by key; one that does not read is dropped alone. */
function projectWorktreeOf(value: unknown): { worktree?: Partial<ProjectWorktreeSettings> } {
  if (!isRecord(value)) return {}
  const worktree: Partial<ProjectWorktreeSettings> = {}
  const { branchTemplate, copy, setup, waitForSetup, repositories, defaultWorkspace } = value
  if (isString(branchTemplate) && branchTemplate.length <= MAX_BRANCH_TEMPLATE) {
    worktree.branchTemplate = branchTemplate
  }
  if (Array.isArray(copy)) {
    worktree.copy = copy
      .filter((item): item is string => isString(item) && item !== '' && item.length <= 1024)
      .slice(0, MAX_WORKTREE_COPY_PATHS)
  }
  if (setup === null || (isString(setup) && setup.length <= MAX_SETUP_COMMAND)) {
    worktree.setup = setup
  }
  if (typeof waitForSetup === 'boolean') worktree.waitForSetup = waitForSetup
  if (repositories === 'all') {
    worktree.repositories = 'all'
  } else if (Array.isArray(repositories)) {
    worktree.repositories = [
      ...new Set(
        repositories.filter(
          (item): item is string =>
            isString(item) && item !== '' && item.length <= MAX_WORKTREE_REPO_PATH_CHARS,
        ),
      ),
    ].slice(0, MAX_WORKTREE_REPOSITORIES)
  }
  if (defaultWorkspace === 'local' || defaultWorkspace === 'worktree') {
    worktree.defaultWorkspace = defaultWorkspace
  }
  if (value.botsOnCurrentBranch === true) worktree.botsOnCurrentBranch = true
  if (isSetupMinutes(value.setupMinutes)) worktree.setupMinutes = value.setupMinutes
  return Object.keys(worktree).length > 0 ? { worktree } : {}
}
