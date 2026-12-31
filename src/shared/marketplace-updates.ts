// Pure Marketplace extension update & attention aggregation shared across Sidebar, Marketplace,
// and Settings › Updates. Separates blocking/review items (orange attention count) from routine
// available updates (quiet blue dot / updates count). Every new workflow version waits for the
// user's approval, so it always counts as held.

import { listingIdOf, type CommunityStanding } from './market-community'
import { compareVersions } from './market-publish'
import {
  skillTitle,
  type MarketConnection,
  type MarketServer,
  type MarketSkill,
  type SkillUpdateInfo,
} from './marketplace'
import type { McpCheck } from './mcp-discovery'
import type { McpToolChanges } from './mcp-insight'
import type { McpTerminalRow } from './mcp-terminal'
import { nativePluginLocaleText, type NativePluginRecord } from './native-plugins'
import { isActiveRecall } from './plugin-recalls'
import {
  missingSettings,
  pluginState,
  pluginText,
  type InstalledYuyuPlugin,
  type PluginAvailableUpdate,
} from './plugins'
import type { ThemeMarketplaceInstallResult } from './themes'
import { workflowText, type WireWorkflowEntry } from './workflow'

export type MarketplaceUpdateKind = 'plugins' | 'skills' | 'mcp' | 'workflows' | 'themes'

export type BatchUpdateOutcome = 'updated' | 'deferred' | 'needs-review' | 'failed' | 'skipped'

export interface BatchUpdateCounts {
  updated: number
  deferred: number
  needsReview: number
  failed: number
  skipped: number
}

export type BatchUpdateSummaryToast =
  | { kind: 'updatedAndDeferred'; updated: number; deferred: number; tone: 'success' }
  | { kind: 'updatedAndReview'; updated: number; review: number; tone: 'success' }
  | { kind: 'updatedAll'; count: number; tone: 'success' }
  | { kind: 'deferredOnly'; count: number; tone: 'success' }
  | { kind: 'reviewOnly'; count: number; tone: 'warning' }
  | null

export interface BatchUpdateTask {
  name: string
  run: () => Promise<BatchUpdateOutcome>
}

export interface BatchUpdateRunResult {
  counts: BatchUpdateCounts
  toast: BatchUpdateSummaryToast
}

export type SidebarMarketplaceSignal =
  { kind: 'attention'; count: number } | { kind: 'updates'; count: number } | null

export interface MarketplaceKindCounts {
  attention: number
  updates: number
}

export interface MarketplaceThemeUpdateItem {
  id: string
  name: string
  marketplace?: { listingId: string; version: string } | null
}

export interface MarketplaceUpdateSummaryInput {
  locale?: string
  servers?: readonly MarketServer[]
  keptSkills?: readonly MarketSkill[]
  mcpChecks?: Readonly<Record<string, McpCheck>>
  connections?: Readonly<Record<string, MarketConnection>> | null
  toolChanges?: Readonly<Record<string, McpToolChanges>>
  terminal?: readonly McpTerminalRow[] | null
  skillUpdates?: Readonly<Record<string, SkillUpdateInfo>>
  plugins?: readonly InstalledYuyuPlugin[] | null
  nativePlugins?: readonly NativePluginRecord[]
  includeLocalNative?: boolean
  workflows?: readonly WireWorkflowEntry[]
  standings?: Readonly<Record<string, CommunityStanding>> | null
  installedThemes?: readonly MarketplaceThemeUpdateItem[]
  /** When provided, only themes in this set count toward `themesUpdates` (active theme / mix / packs). */
  activeThemeIds?: ReadonlySet<string> | readonly string[] | null
  themeFailed?: boolean
  includeLocalThemes?: boolean
  /** Map of canonical update keys (`native:<id>`, `skill:<id>`, `mcp:<id>`, `wf:<id>`, `theme:<id>`) to skipped target versions. */
  skippedUpdates?: Readonly<Record<string, string>> | null
}

/** One item a compact summary row names: a routine update, or an item to review. */
export interface MarketplaceSummaryItem {
  /** Its kind and id, as Marketplace > Installed keys it, since two items may share a name. */
  key: string
  name: string
  /** Installed and new version, the new one alone when the installed one is unknown, else null. */
  versions: string | null
}

export interface MarketplaceUpdateSummary {
  /** Blocking items requiring explicit user review or repair (fox-orange count). */
  attentionCount: number
  /** Routine updates ready to install with one click (quiet blue dot / count). */
  updateCount: number
  /** Total updates ready on the Updates page, including held updates that ask for review. */
  readyUpdateCount: number
  /** Native plugin updates queued to run automatically after active sessions end. */
  deferredUpdateCount: number
  /** Every routine update `updateCount` counts, with its versions (for compact summary rows). */
  updates: MarketplaceSummaryItem[]
  /** Items requiring review or attention, each once. */
  attention: MarketplaceSummaryItem[]
  /** Per-category breakdown for Marketplace › Installed filter chip indicators. */
  byKind: Record<MarketplaceUpdateKind, MarketplaceKindCounts>
  /** Detailed counters kept for existing Marketplace hooks and telemetry. */
  mcpSignIn: number
  mcpError: number
  mcpToolChanges: number
  mcpDrift: number
  mcpUpdates: number
  skillsUpdates: number
  pluginsHeld: number
  pluginsAvailableUpdates: number
  pluginsNeedsSetup: number
  pluginsError: number
  nativePluginsUpdates: number
  nativePluginsError: number
  workflowsAttention: number
  workflowsHeld: number
  themesFailed: number
  themesUpdates: number
}

/**
 * Returns the newer listing version when an installed Marketplace item has an update available,
 * or null if current/taken-down/unknown. Withdrawn installed versions move to current even if lower.
 */
export function communityUpdateVersion(
  standing: CommunityStanding | undefined,
  installed: string | null | undefined,
): string | null {
  if (!standing || (standing.state !== 'listed' && standing.state !== 'unlisted')) return null
  if (!installed || standing.current === installed) return null
  return compareVersions(standing.current, installed) > 0 || !standing.versions.includes(installed)
    ? standing.current
    : null
}

/** A listing's or package's version, as Marketplace > Installed writes it. */
const release = (version: string): string => `v${version}`
/** A commit, shortened as Marketplace shows a skill's. */
const commit = (sha: string): string => sha.slice(0, 7)

/** The installed and the new version, the new one alone when the other is unknown; never guessed. */
function versionsText(
  from: string | null | undefined,
  to: string | null | undefined,
  label: (version: string) => string,
): string | null {
  if (!to) return null
  return from && from !== to ? `${label(from)} → ${label(to)}` : label(to)
}

/** A skill's versions as its source names them: a listing's versions, or else commits. */
function skillVersions(
  skill: MarketSkill,
  listingVersion: string | null,
  check: SkillUpdateInfo | undefined,
): string | null {
  const latest = check?.hasUpdate ? check.latest : null
  return skill.source === 'kettu'
    ? versionsText(skill.version, listingVersion ?? latest, release)
    : versionsText(skill.version, latest, commit)
}

/**
 * A plugin's package versions, as Marketplace > Installed shows them; when they do not tell the two
 * apart, the revisions its source names them by, since an update can keep the package's version.
 */
function pluginVersions(plugin: InstalledYuyuPlugin, next: PluginAvailableUpdate): string | null {
  const from = plugin.contents.version
  if (next.version && next.version !== from) return versionsText(from, next.version, release)
  if (plugin.source.kind === 'github') return versionsText(plugin.revision, next.revision, commit)
  if (plugin.source.kind === 'kettu') return versionsText(plugin.revision, next.revision, release)
  return versionsText(from, next.version, release)
}

/**
 * The items a compact summary row names, each once: the updates first, so that items to review
 * never push one out of the few the row shows, then the items to review that have none.
 */
export function marketplaceSummaryItems(
  summary: Pick<MarketplaceUpdateSummary, 'updates' | 'attention'>,
): MarketplaceSummaryItem[] {
  const listed = new Set(summary.updates.map((item) => item.key))
  return [...summary.updates, ...summary.attention.filter((item) => !listed.has(item.key))]
}

/** How many items a compact summary row names before it offers to show the rest. */
const SUMMARY_NAMES_SHOWN = 3

/** What a compact summary row names, folded to its first few items until all are shown. */
export interface MarketplaceSummaryNames {
  /** Each item it shows, in order: its name, with its versions when they are known. */
  shown: string[]
  /** How many of its items it leaves out while folded. */
  hidden: number
  /** Whether it has more items than it shows folded, and so offers to show all or fewer. */
  foldable: boolean
}

/** The names a compact summary row shows: every item once `allShown`, else its first few. */
export function marketplaceSummaryNames(
  summary: Pick<MarketplaceUpdateSummary, 'updates' | 'attention'>,
  allShown: boolean,
): MarketplaceSummaryNames {
  const names = marketplaceSummaryItems(summary).map(({ name, versions }) =>
    versions ? `${name} ${versions}` : name,
  )
  const foldable = names.length > SUMMARY_NAMES_SHOWN
  const shown = foldable && !allShown ? names.slice(0, SUMMARY_NAMES_SHOWN) : names
  return { shown, hidden: names.length - shown.length, foldable }
}

/**
 * The newest version of its listing the user has settled on for a workflow, by taking it or by
 * keeping their own file over it, which is what an update must be newer than. Null for a workflow
 * from elsewhere.
 */
export function settledVersion(entry: Pick<WireWorkflowEntry, 'origin' | 'kept'>): string | null {
  if (entry.origin?.kind !== 'community') return null
  const { version } = entry.origin
  const kept = entry.kept?.version
  return kept && compareVersions(kept, version) > 0 ? kept : version
}

/**
 * Classifies an MCP server's sign-in state consistently across Sidebar, Installed, and Inbox:
 * - `'never'`: OAuth server that was never connected or was explicitly disconnected (not blocking)
 * - `'expired'`: token expired and needs reconnect (attention)
 * - `'asks'`: server refused auth / connection errored while not connected (attention)
 * - `'fine'`: disabled, non-OAuth, or connected
 */
export function mcpSignInAttention(
  server: Pick<MarketServer, 'on' | 'spec'>,
  check: McpCheck | undefined,
  connection: MarketConnection | undefined,
): 'fine' | 'never' | 'expired' | 'asks' {
  if (!server.on) return 'fine'
  const hasOAuth = server.spec.type === 'http' && Boolean(server.spec.oauth)
  const refused = check?.state === 'needs-sign-in' && connection?.state !== 'connected'
  const lost = hasOAuth && connection !== undefined && connection.state !== 'connected'
  if (!refused && !lost) return 'fine'
  if (connection?.state === 'disconnected') return 'never'
  return connection?.state === 'needs-reconnect' ? 'expired' : 'asks'
}

/** Resolves the target version/revision token for an available skill update, or null if up to date. */
export function skillUpdateTargetVersion(
  skill: Pick<MarketSkill, 'id' | 'source' | 'version'>,
  skillUpdate: SkillUpdateInfo | undefined,
  standings: Readonly<Record<string, CommunityStanding>> | undefined,
): string | null {
  const listingId = skill.source === 'kettu' ? listingIdOf(skill.id) : null
  const communityVer = listingId
    ? communityUpdateVersion(standings?.[listingId], skill.version)
    : null
  if (communityVer) return communityVer
  if (skillUpdate?.hasUpdate) return skillUpdate.latest ?? '__update__'
  return null
}

/** Returns true when the user has explicitly skipped this exact target update version. */
export function isSkippedUpdateVersion(
  skippedUpdates: Readonly<Record<string, string>> | null | undefined,
  key: string,
  version: string | null | undefined,
): boolean {
  if (!skippedUpdates || !version) return false
  return skippedUpdates[key] === version
}

/** Aggregates blocking attention counts and routine update counts across all 6 extension kinds. */
export function deriveMarketplaceUpdateSummary(
  input: MarketplaceUpdateSummaryInput,
): MarketplaceUpdateSummary {
  const locale = input.locale ?? 'en'
  const standings = input.standings ?? undefined
  const servers = input.servers ?? []
  const keptSkills = input.keptSkills ?? []
  const mcpChecks = input.mcpChecks ?? {}
  const connections = input.connections ?? null
  const toolChanges = input.toolChanges ?? {}
  const terminal = input.terminal ?? []
  const skillUpdates = input.skillUpdates ?? {}
  const plugins = input.plugins ?? []
  const nativePlugins = input.includeLocalNative ? (input.nativePlugins ?? []) : []
  const workflows = input.workflows ?? []
  const installedThemes = input.includeLocalThemes ? (input.installedThemes ?? []) : []
  const activeThemeIds = input.activeThemeIds
    ? input.activeThemeIds instanceof Set
      ? input.activeThemeIds
      : new Set(input.activeThemeIds)
    : null
  const skippedUpdates = input.skippedUpdates ?? null

  const updates: MarketplaceSummaryItem[] = []
  // By item, as an item can need review for several reasons at once.
  const attention = new Map<string, MarketplaceSummaryItem>()
  const needsReview = (key: string, name: string): void => {
    if (!attention.has(key)) attention.set(key, { key, name, versions: null })
  }

  const enabledServers = new Map<string, MarketServer>()
  let mcpSignIn = 0
  let mcpError = 0
  let mcpUpdates = 0
  for (const server of servers) {
    const key = `mcp:${server.id}`
    if (!server.on) continue
    enabledServers.set(server.id, server)
    const check = mcpChecks[server.id]
    const conn = connections?.[server.id]
    if (check?.state === 'error') {
      mcpError++
      needsReview(key, server.title)
    } else {
      const signIn = mcpSignInAttention(server, check, conn)
      if (signIn === 'expired' || signIn === 'asks') {
        mcpSignIn++
        needsReview(key, server.title)
      }
    }
    if (server.source === 'kettu') {
      const listingId = listingIdOf(server.id)
      const nextVer = listingId
        ? communityUpdateVersion(standings?.[listingId], server.version)
        : null
      if (nextVer && !isSkippedUpdateVersion(skippedUpdates, `mcp:${server.id}`, nextVer)) {
        mcpUpdates++
        updates.push({
          key,
          name: server.title,
          versions: versionsText(server.version, nextVer, release),
        })
      }
    }
  }
  let mcpToolChanges = 0
  for (const serverId of Object.keys(toolChanges)) {
    const matched = enabledServers.get(serverId)
    if (!matched) continue
    mcpToolChanges++
    needsReview(`mcp:${matched.id}`, matched.title)
  }
  const mcpDrift = (terminal ?? []).filter((row) => row.on && row.changed > 0).length

  let skillsUpdates = 0
  for (const skill of keptSkills) {
    if (!skill.on) continue
    const targetVer = skillUpdateTargetVersion(skill, skillUpdates[skill.id], standings)
    if (targetVer && !isSkippedUpdateVersion(skippedUpdates, `skill:${skill.id}`, targetVer)) {
      skillsUpdates++
      updates.push({
        key: `skill:${skill.id}`,
        name: skillTitle(skill),
        versions: skillVersions(
          skill,
          targetVer === '__update__' ? null : targetVer,
          skillUpdates[skill.id],
        ),
      })
    }
  }

  let pluginsHeld = 0
  let pluginsAvailableUpdates = 0
  let pluginsNeedsSetup = 0
  let pluginsError = 0
  for (const plugin of plugins) {
    const key = `plugin:${plugin.id}`
    const title = pluginText(plugin.contents.titles, plugin.contents.title, locale)
    if (isActiveRecall(plugin.recall)) {
      pluginsError++
      needsReview(key, title)
    }
    if (!plugin.enabled) continue
    const state = pluginState(plugin)
    const programFailed = plugin.program?.state === 'down' || plugin.program?.state === 'failed'
    if (missingSettings(plugin).length > 0) {
      pluginsNeedsSetup++
      needsReview(key, title)
    }
    if (state === 'error' || programFailed) {
      pluginsError++
      needsReview(key, title)
    }
    if (plugin.held !== null) {
      pluginsHeld++
      needsReview(key, title)
    } else if (plugin.availableUpdate) {
      pluginsAvailableUpdates++
      updates.push({
        key,
        name: title,
        versions: pluginVersions(plugin, plugin.availableUpdate),
      })
    }
  }

  let nativePluginsUpdates = 0
  let nativePluginsError = 0
  let deferredUpdateCount = 0
  for (const native of nativePlugins) {
    if (native.installState === 'not-installed') continue
    const key = `native:${native.id}`
    const title = nativePluginLocaleText(native.manifest, locale).title
    if (isActiveRecall(native.recall)) {
      nativePluginsError++
      needsReview(key, title)
    }
    if (!native.enabled) continue
    if (native.runState.state === 'failed') {
      nativePluginsError++
      needsReview(key, title)
    }
    if (native.installState === 'installed' && native.updateAvailable) {
      const targetVer = native.latestVersion ?? native.manifest.version
      if (isSkippedUpdateVersion(skippedUpdates, `native:${native.id}`, targetVer)) {
        continue
      }
      if (native.updateDeferred) {
        deferredUpdateCount++
      } else {
        nativePluginsUpdates++
        updates.push({
          key,
          name: title,
          versions: versionsText(native.installedVersion, native.latestVersion, release),
        })
      }
    }
  }

  let workflowsAttention = 0
  let workflowsHeld = 0
  for (const entry of workflows) {
    const key = `wf:${entry.id}`
    if (entry.enabled === false) continue
    const name = entry.workflow ? workflowText(entry.workflow, locale).name : entry.name
    const needsApprovalOrFix =
      !entry.workflow ||
      entry.approval === 'pending' ||
      entry.approval === 'changed' ||
      entry.problems.length > 0
    if (needsApprovalOrFix) {
      workflowsAttention++
      needsReview(key, name)
      continue
    }
    const nextVer =
      entry.origin?.kind === 'community'
        ? communityUpdateVersion(standings?.[entry.origin.listingId], settledVersion(entry))
        : null
    // A new version, waiting beside the approved one or still on its listing. The approved one goes
    // on working until the user has read the new one, so nothing is broken meanwhile.
    const targetVer = nextVer ?? entry.pending?.version ?? (entry.pending ? '__update__' : null)
    if (targetVer && !isSkippedUpdateVersion(skippedUpdates, `wf:${entry.id}`, targetVer)) {
      workflowsHeld++
      updates.push({
        key,
        name,
        versions: versionsText(settledVersion(entry), entry.pending?.version ?? nextVer, release),
      })
    }
  }

  const themesFailed = input.includeLocalThemes && input.themeFailed ? 1 : 0
  let themesUpdates = 0
  for (const theme of installedThemes) {
    if (activeThemeIds !== null && !activeThemeIds.has(theme.id)) continue
    const listingId = theme.marketplace?.listingId
    if (!listingId) continue
    const nextVer = communityUpdateVersion(standings?.[listingId], theme.marketplace?.version)
    if (nextVer && !isSkippedUpdateVersion(skippedUpdates, `theme:${theme.id}`, nextVer)) {
      themesUpdates++
      updates.push({
        key: `theme:${theme.id}`,
        name: theme.name,
        versions: versionsText(theme.marketplace?.version, nextVer, release),
      })
    }
  }

  const byKind: Record<MarketplaceUpdateKind, MarketplaceKindCounts> = {
    plugins: {
      attention: pluginsNeedsSetup + pluginsError + pluginsHeld + nativePluginsError,
      updates: pluginsAvailableUpdates + nativePluginsUpdates,
    },
    skills: {
      attention: 0,
      updates: skillsUpdates,
    },
    mcp: {
      attention: mcpSignIn + mcpError + mcpToolChanges + mcpDrift,
      updates: mcpUpdates,
    },
    workflows: {
      attention: workflowsAttention,
      updates: workflowsHeld,
    },
    themes: {
      attention: themesFailed,
      updates: themesUpdates,
    },
  }

  const attentionCount =
    byKind.plugins.attention +
    byKind.skills.attention +
    byKind.mcp.attention +
    byKind.workflows.attention +
    byKind.themes.attention

  const updateCount =
    byKind.plugins.updates +
    byKind.skills.updates +
    byKind.mcp.updates +
    byKind.workflows.updates +
    byKind.themes.updates

  const readyUpdateCount = updateCount + pluginsHeld

  return {
    attentionCount,
    updateCount,
    readyUpdateCount,
    deferredUpdateCount,
    updates,
    attention: [...attention.values()],
    byKind,
    mcpSignIn,
    mcpError,
    mcpToolChanges,
    mcpDrift,
    mcpUpdates,
    skillsUpdates,
    pluginsHeld,
    pluginsAvailableUpdates,
    pluginsNeedsSetup,
    pluginsError,
    nativePluginsUpdates,
    nativePluginsError,
    workflowsAttention,
    workflowsHeld,
    themesFailed,
    themesUpdates,
  }
}

/**
 * Dual-tier sidebar Marketplace signal:
 * - Fox-orange count badge ONLY when blocking/review items exist (`attentionCount > 0`)
 * - Single quiet 7px blue dot when only routine updates are available (`updateCount > 0`)
 * - Null (blank) when everything is up to date.
 */
export function deriveSidebarMarketplaceSignal(
  summary: Pick<MarketplaceUpdateSummary, 'attentionCount' | 'updateCount'>,
): SidebarMarketplaceSignal {
  if (summary.attentionCount > 0) {
    return { kind: 'attention', count: summary.attentionCount }
  }
  if (summary.updateCount > 0) {
    return { kind: 'updates', count: summary.updateCount }
  }
  return null
}

/** Maps a Marketplace theme install/update result status to a batch update outcome. */
export function mapThemeMarketplaceUpdateOutcome(
  status: ThemeMarketplaceInstallResult['status'],
): 'updated' | 'needs-review' | 'failed' {
  switch (status) {
    case 'installed':
      return 'updated'
    case 'conflict':
      return 'needs-review'
    case 'failed':
      return 'failed'
  }
}

/** Aggregates per-item batch update outcomes into category counts. */
export function summarizeBatchUpdateOutcomes(
  outcomes: readonly BatchUpdateOutcome[],
): BatchUpdateCounts {
  const counts: BatchUpdateCounts = {
    updated: 0,
    deferred: 0,
    needsReview: 0,
    failed: 0,
    skipped: 0,
  }
  for (const outcome of outcomes) {
    switch (outcome) {
      case 'updated':
        counts.updated++
        break
      case 'deferred':
        counts.deferred++
        break
      case 'needs-review':
        counts.needsReview++
        break
      case 'failed':
        counts.failed++
        break
      case 'skipped':
        counts.skipped++
        break
    }
  }
  return counts
}

/** Selects the summary toast for a completed batch update run, or null when nothing succeeded/queued/needs review. */
export function selectBatchUpdateSummaryToast(counts: BatchUpdateCounts): BatchUpdateSummaryToast {
  if (counts.updated > 0 && counts.deferred > 0) {
    return {
      kind: 'updatedAndDeferred',
      updated: counts.updated,
      deferred: counts.deferred,
      tone: 'success',
    }
  }
  if (counts.updated > 0 && counts.needsReview > 0) {
    return {
      kind: 'updatedAndReview',
      updated: counts.updated,
      review: counts.needsReview,
      tone: 'success',
    }
  }
  if (counts.updated > 0) {
    return { kind: 'updatedAll', count: counts.updated, tone: 'success' }
  }
  if (counts.deferred > 0) {
    return { kind: 'deferredOnly', count: counts.deferred, tone: 'success' }
  }
  if (counts.needsReview > 0) {
    return { kind: 'reviewOnly', count: counts.needsReview, tone: 'warning' }
  }
  return null
}

/** Runs batch update tasks sequentially, counting thrown errors as failed and computing the summary toast. */
export async function executeBatchUpdates(
  items: readonly BatchUpdateTask[],
  onError?: (item: BatchUpdateTask, error: unknown) => void,
): Promise<BatchUpdateRunResult> {
  const outcomes: BatchUpdateOutcome[] = []
  for (const item of items) {
    try {
      outcomes.push(await item.run())
    } catch (error) {
      outcomes.push('failed')
      onError?.(item, error)
    }
  }
  const counts = summarizeBatchUpdateOutcomes(outcomes)
  return {
    counts,
    toast: selectBatchUpdateSummaryToast(counts),
  }
}
