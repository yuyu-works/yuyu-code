// Pure Marketplace Installed and Built-in state helpers:
// - "Needs you" deduplication and lift-out / return partitioning (each item appears once).
// - Consistent installed counts across the summary line, kind groups, and empty state.
// - Built-in tools group display ordering and up-front vs on-demand context bar summary.

export type InstalledItemKind = 'plugins' | 'skills' | 'mcp' | 'workflows' | 'themes'

export type InstalledKindFilter = 'all' | InstalledItemKind

export interface NeedsYouCandidate<TMeta = unknown> {
  /** Stable key per item so an item with multiple issues appears only once in Needs you. */
  itemKey: string
  kind: InstalledItemKind
  /** Entity id lifted out of its kind group until resolved (undefined for cross-cutting alerts). */
  entityId?: string
  /** Distinguishes script/agent plugins from desktop native plugins within the plugins kind. */
  entitySubkind?: 'plugin' | 'native'
  /** Lower values take precedence when the same item has more than one active issue. */
  priority: number
  meta: TMeta
}

export interface PartitionedNeedsYou<TMeta = unknown> {
  /** Deduplicated Needs you items visible for the current kind filter. */
  visible: NeedsYouCandidate<TMeta>[]
  /** Deduplicated Needs you items across all kinds (for consistent lifting). */
  all: NeedsYouCandidate<TMeta>[]
  liftedPlugins: Set<string>
  liftedNativePlugins: Set<string>
  liftedMcp: Set<string>
  liftedWorkflows: Set<string>
  liftedThemes: Set<string>
}

/**
 * Deduplicates Needs you candidates so each installed item appears at most once (keeping its
 * highest-priority issue), builds the per-kind lifted id sets so lifted items leave their kind
 * section until fixed, and filters visible Needs you cards by the active kind filter.
 */
export function partitionNeedsYou<TMeta>(
  candidates: readonly NeedsYouCandidate<TMeta>[],
  filter: InstalledKindFilter = 'all',
): PartitionedNeedsYou<TMeta> {
  const byKey = new Map<string, { item: NeedsYouCandidate<TMeta>; order: number }>()

  for (let i = 0; i < candidates.length; i++) {
    const candidate = candidates[i]!
    const prev = byKey.get(candidate.itemKey)
    if (!prev) {
      byKey.set(candidate.itemKey, { item: candidate, order: i })
    } else if (candidate.priority < prev.item.priority) {
      byKey.set(candidate.itemKey, { item: candidate, order: prev.order })
    }
  }

  const all = [...byKey.values()].sort((a, b) => a.order - b.order).map((entry) => entry.item)

  const liftedPlugins = new Set<string>()
  const liftedNativePlugins = new Set<string>()
  const liftedMcp = new Set<string>()
  const liftedWorkflows = new Set<string>()
  const liftedThemes = new Set<string>()

  for (const item of all) {
    if (!item.entityId) continue
    switch (item.kind) {
      case 'plugins':
        if (item.entitySubkind === 'native') liftedNativePlugins.add(item.entityId)
        else liftedPlugins.add(item.entityId)
        break
      case 'mcp':
        liftedMcp.add(item.entityId)
        break
      case 'workflows':
        liftedWorkflows.add(item.entityId)
        break
      case 'themes':
        liftedThemes.add(item.entityId)
        break
      case 'skills':
        break
    }
  }

  const visible = filter === 'all' ? all : all.filter((item) => item.kind === filter)

  return {
    visible,
    all,
    liftedPlugins,
    liftedNativePlugins,
    liftedMcp,
    liftedWorkflows,
    liftedThemes,
  }
}

/**
 * Removes items currently lifted into Needs you from a kind's list, preserving original order.
 * Once an item is fixed and drops out of `liftedIds`, it returns to its original position.
 */
export function excludeLiftedItems<T>(
  items: readonly T[],
  getId: (item: T) => string,
  liftedIds: ReadonlySet<string>,
): T[] {
  if (liftedIds.size === 0) return [...items]
  return items.filter((item) => !liftedIds.has(getId(item)))
}

export interface InstalledCountInput {
  plugins: number
  nativePlugins: number
  skills: number
  mcp: number
  workflows: number
  userThemes: number
  hasBuiltInTheme: boolean
}

export interface InstalledCountResult {
  /** User-installed extensions and custom themes (0 triggers the empty state). */
  userInstalled: number
  /** Count shown in the top summary line, matching all visible items above Built into Kettu. */
  summaryTotal: number
  /** Whether the Themes section is included in Installed > All. */
  showThemesInAll: boolean
}

/**
 * Computes consistent Installed totals: user-installed items control the empty state, while the
 * summary total matches the exact sum of items displayed across Needs you and every kind section
 * (including the built-in Kettu theme whenever the Themes section is visible).
 */
export function countInstalledOnComputer(input: InstalledCountInput): InstalledCountResult {
  const extensions =
    input.plugins + input.nativePlugins + input.skills + input.mcp + input.workflows
  const userInstalled = extensions + input.userThemes
  const showThemesInAll = input.userThemes > 0
  const themesShown = showThemesInAll ? input.userThemes + (input.hasBuiltInTheme ? 1 : 0) : 0
  return {
    userInstalled,
    summaryTotal: extensions + themesShown,
    showThemesInAll,
  }
}

export interface InstalledTabsCountInput {
  plugins: number | null
  nativePlugins: number
  mcp: number
  skills: number
  workflows: number
  userThemes: number
  avatarPacks: number
}

export interface InstalledTabsCount {
  plugins: number | undefined
  mcp: number
  skills: number
  workflows: number
  themes: number
  avatars: number
  total: number | undefined
}

/**
 * Computes Installed header and tab counts strictly from user-installed items so built-in items
 * (such as the default theme and built-in tools) never inflate the installed total.
 */
export function countInstalledTabs(input: InstalledTabsCountInput): InstalledTabsCount {
  const plugins = input.plugins === null ? undefined : input.plugins + input.nativePlugins
  const mcp = input.mcp
  const skills = input.skills
  const workflows = input.workflows
  const themes = input.userThemes
  const avatars = input.avatarPacks
  return {
    plugins,
    mcp,
    skills,
    workflows,
    themes,
    avatars,
    total:
      plugins === undefined ? undefined : plugins + mcp + skills + workflows + themes + avatars,
  }
}

export type InstalledCountTabId = 'plugins' | 'mcp' | 'skills' | 'workflows' | 'themes' | 'avatars'

export interface OtherInstalledTabEntry {
  id: InstalledCountTabId
  count: number
}

const INSTALLED_COUNT_TAB_ORDER: readonly InstalledCountTabId[] = [
  'plugins',
  'mcp',
  'skills',
  'workflows',
  'themes',
  'avatars',
]

/**
 * When the active Installed tab has zero user-installed items, lists the other tabs that hold
 * installed items (in tab order) so the empty state can explain where they live and jump to them.
 */
export function otherInstalledTabs(
  currentTab: string,
  counts: InstalledTabsCount,
): OtherInstalledTabEntry[] {
  const currentCount =
    currentTab === 'plugins' ||
    currentTab === 'mcp' ||
    currentTab === 'skills' ||
    currentTab === 'workflows' ||
    currentTab === 'themes' ||
    currentTab === 'avatars'
      ? counts[currentTab]
      : null
  if (currentCount !== 0 || counts.total === 0) return []
  const result: OtherInstalledTabEntry[] = []
  for (const id of INSTALLED_COUNT_TAB_ORDER) {
    if (id === currentTab) continue
    const count = counts[id]
    if (count !== undefined && count > 0) result.push({ id, count })
  }
  return result
}

/** Display order for Built into Kettu tool groups, putting everyday tools first. */
export const BUILTIN_GROUP_DISPLAY_ORDER = [
  'artifacts',
  'sessions',
  'browser',
  'terminal',
  'devices',
  'computer',
  'routines',
  'bots',
  'workflows',
  'memory',
  'marketplace',
  'genui',
  'plan',
  'mcp',
  'settings',
  'ssh',
  'reports',
  'plugins',
] as const

/** How many of them stand on Installed while it shows everything; the filter has them all. */
export const BUILTIN_GROUPS_FIRST = 7

export interface BuiltinContextInput {
  groupsOn: number
  groupsTotal: number
  onTokens: number
  upfrontTokens: number
}

export interface BuiltinContextSummary {
  groupsOn: number
  groupsTotal: number
  upfrontTokens: number
  whenUsedTokens: number
  totalOnTokens: number
  upfrontPercent: number
  whenUsedPercent: number
}

/**
 * Splits active built-in tool context into what loads up front with every session vs what loads
 * on demand when used, and computes bar segment percentages that sum cleanly to 100%.
 */
export function summarizeBuiltinContext(input: BuiltinContextInput): BuiltinContextSummary {
  const upfrontTokens = Math.max(0, Math.round(input.upfrontTokens))
  const totalOnTokens = Math.max(upfrontTokens, Math.max(0, Math.round(input.onTokens)))
  const whenUsedTokens = Math.max(0, totalOnTokens - upfrontTokens)

  if (totalOnTokens === 0) {
    return {
      groupsOn: input.groupsOn,
      groupsTotal: input.groupsTotal,
      upfrontTokens: 0,
      whenUsedTokens: 0,
      totalOnTokens: 0,
      upfrontPercent: 0,
      whenUsedPercent: 0,
    }
  }

  let upfrontPercent = Math.round((upfrontTokens / totalOnTokens) * 100)
  if (upfrontTokens > 0 && upfrontPercent < 4) upfrontPercent = 4
  if (whenUsedTokens > 0 && upfrontPercent > 96) upfrontPercent = 96
  const whenUsedPercent = whenUsedTokens > 0 ? 100 - upfrontPercent : 0

  return {
    groupsOn: input.groupsOn,
    groupsTotal: input.groupsTotal,
    upfrontTokens,
    whenUsedTokens,
    totalOnTokens,
    upfrontPercent,
    whenUsedPercent,
  }
}
