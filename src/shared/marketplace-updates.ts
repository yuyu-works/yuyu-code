// Pure Marketplace extension update & attention aggregation shared across Sidebar, Marketplace,
// and Settings › Updates. Separates blocking/review items (orange attention count) from routine
// available updates (quiet blue dot / updates count) and classifies workflow update risk.

import { listingIdOf, type CommunityStanding } from './market-community'
import { compareVersions } from './market-publish'
import {
  displayTitle,
  type MarketConnection,
  type MarketServer,
  type MarketSkill,
  type SkillUpdateInfo,
} from './marketplace'
import type { McpCheck } from './mcp-discovery'
import type { McpToolChanges } from './mcp-insight'
import type { McpTerminalRow } from './mcp-terminal'
import { nativePluginLocaleText, type NativePluginRecord } from './native-plugins'
import {
  missingSettings,
  pluginState,
  pluginText,
  type InstalledYuyuPlugin,
  type PluginAvailableUpdate,
} from './plugins'
import type { ThemeMarketplaceInstallResult } from './themes'
import { workflowText, type WireWorkflowEntry } from './workflow'
import type { WorkflowSecurityDiff } from './workflow-diff'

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

export type WorkflowUpdateRisk = 'low' | 'review'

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
  /** Optional pre-classified workflow update risk by workflow entry ID. */
  workflowUpdateRisks?: Readonly<Record<string, WorkflowUpdateRisk>>
  standings?: Readonly<Record<string, CommunityStanding>> | null
  installedThemes?: readonly MarketplaceThemeUpdateItem[]
  themeFailed?: boolean
  includeLocalThemes?: boolean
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
  workflowsUpdates: number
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
 * Classifies a workflow security diff as `'review'` (high-risk: requires explicit pre-update
 * review dialog and holds the current version) vs `'low'` (safe 1-step update & approve).
 */
export function classifyWorkflowUpdateRisk(diff: WorkflowSecurityDiff): WorkflowUpdateRisk {
  if (!diff.hasBaseline) return 'review'
  if (diff.toolsAdded.mcp.length > 0 || diff.toolsAdded.skills.length > 0) return 'review'
  if (
    diff.riskFlags.includes('new_tools') ||
    diff.riskFlags.includes('review_gate_removed') ||
    diff.riskFlags.includes('remote_host_changed')
  ) {
    return 'review'
  }
  return 'low'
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
  const workflowUpdateRisks = input.workflowUpdateRisks ?? {}
  const installedThemes = input.includeLocalThemes ? (input.installedThemes ?? []) : []

  const updates: MarketplaceSummaryItem[] = []
  // By item, as an item can need review for several reasons at once.
  const attention = new Map<string, MarketplaceSummaryItem>()
  const needsReview = (key: string, name: string): void => {
    if (!attention.has(key)) attention.set(key, { key, name, versions: null })
  }

  let mcpSignIn = 0
  let mcpError = 0
  let mcpUpdates = 0
  for (const server of servers) {
    const key = `mcp:${server.id}`
    if (server.on) {
      const check = mcpChecks[server.id]
      const conn = connections?.[server.id]
      const hasOAuth = server.spec.type === 'http' && Boolean(server.spec.oauth)
      if (check?.state === 'error') {
        mcpError++
        needsReview(key, server.title)
      } else if (
        check?.state === 'needs-sign-in' ||
        (hasOAuth && conn && conn.state !== 'connected')
      ) {
        mcpSignIn++
        needsReview(key, server.title)
      }
    }
    if (server.source === 'kettu') {
      const listingId = listingIdOf(server.id)
      const nextVer = listingId
        ? communityUpdateVersion(standings?.[listingId], server.version)
        : null
      if (nextVer) {
        mcpUpdates++
        updates.push({
          key,
          name: server.title,
          versions: versionsText(server.version, nextVer, release),
        })
      }
    }
  }
  const mcpToolChanges = Object.keys(toolChanges).length
  for (const serverId of Object.keys(toolChanges)) {
    const matched = servers.find((s) => s.id === serverId)
    if (matched) needsReview(`mcp:${matched.id}`, matched.title)
  }
  const mcpDrift = (terminal ?? []).filter((row) => row.on && row.changed > 0).length

  let skillsUpdates = 0
  for (const skill of keptSkills) {
    const check = skillUpdates[skill.id]
    const listingId = skill.source === 'kettu' ? listingIdOf(skill.id) : null
    const communityVer = listingId
      ? communityUpdateVersion(standings?.[listingId], skill.version)
      : null
    if (check?.hasUpdate || communityVer) {
      skillsUpdates++
      updates.push({
        key: `skill:${skill.id}`,
        name: displayTitle(skill.name),
        versions: skillVersions(skill, communityVer, check),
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
    const state = pluginState(plugin)
    if (plugin.enabled && missingSettings(plugin).length > 0) {
      pluginsNeedsSetup++
      needsReview(key, title)
    }
    if (state === 'error') {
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
    if (native.runState.state === 'failed') {
      nativePluginsError++
      needsReview(key, title)
    }
    if (native.installState === 'installed' && native.updateAvailable) {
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
  let workflowsUpdates = 0
  for (const entry of workflows) {
    const key = `wf:${entry.id}`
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
    if (entry.origin?.kind === 'community') {
      const nextVer = communityUpdateVersion(
        standings?.[entry.origin.listingId],
        entry.origin.version,
      )
      if (nextVer) {
        if (workflowUpdateRisks[entry.id] === 'review') {
          workflowsAttention++
          workflowsHeld++
          needsReview(key, name)
        } else {
          workflowsUpdates++
          updates.push({
            key,
            name,
            versions: versionsText(entry.origin.version, nextVer, release),
          })
        }
      }
    }
  }

  const themesFailed = input.includeLocalThemes && input.themeFailed ? 1 : 0
  let themesUpdates = 0
  for (const theme of installedThemes) {
    const listingId = theme.marketplace?.listingId
    if (!listingId) continue
    const nextVer = communityUpdateVersion(standings?.[listingId], theme.marketplace?.version)
    if (nextVer) {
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
      updates: workflowsUpdates,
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

  const readyUpdateCount = updateCount + pluginsHeld + workflowsHeld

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
    workflowsUpdates,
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
