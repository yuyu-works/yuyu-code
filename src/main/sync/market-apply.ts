// Applying synced skill ref, and custom skill upserts while reporting name conflicts.

import { isDeepStrictEqual } from 'node:util'
import {
  normalizeLocalCustomSkillId,
  withLocalAgents,
  type HostConfigSyncBridge,
  type HostSyncCustomSkillItem,
} from '@shared/config-sync-bridge'
import type { MarketServer, MarketSkill } from '@shared/marketplace'
import type { SyncApplyItemOutcome } from './manager'
import { keepUrlSecrets } from '@shared/left-out-values'
import { syncErrorKind } from './cloud-backend'
import type { PortableSkillItem } from './provider'

export interface MarketApplyLogger {
  warn(message: string): void
}

export interface PendingSkillRefUpsert {
  itemId: string
  item: Extract<PortableSkillItem, { kind: 'ref' }>
}

export type MarketConflict = 'update' | 'remove' | 'name_conflict'

function sameExceptProjects(a: MarketSkill | MarketServer, b: MarketSkill | MarketServer): boolean {
  return isDeepStrictEqual({ ...a, projects: undefined }, { ...b, projects: undefined })
}

/** Replay only the entries sync changed over edits made while files were being written. */
export function mergeMarketChanges<T extends MarketSkill | MarketServer>(
  before: readonly T[],
  staged: T[],
  latest: readonly T[],
  defer: (entry: T, change: MarketConflict) => void,
): T[] {
  if (before === latest) return staged
  const original = new Map(before.map((item) => [item.id, item]))
  const current = new Map(latest.map((item) => [item.id, item]))
  const pending = new Set(staged.map((item) => item.id))
  const merged = latest.filter((item) => {
    const previous = original.get(item.id)
    if (!previous || pending.has(item.id)) return true
    // Settings keeps the latest local project choice as part of the removal.
    if (sameExceptProjects(previous, item)) return false
    defer(item, 'remove')
    return true
  })
  for (const entry of staged) {
    const previous = original.get(entry.id)
    // Staging replaces whole entries and leaves every untouched object in place.
    if (entry === previous) continue
    const kept = current.get(entry.id)
    let updated = entry
    if (!isDeepStrictEqual(previous, kept)) {
      if (!previous || !kept || !sameExceptProjects(previous, kept)) {
        defer(entry, 'update')
        continue
      }
      // A project choice is local, so it can accompany any incoming version.
      updated = { ...entry }
      if (kept.projects) updated.projects = kept.projects
      else delete updated.projects
    }
    if (!upsertMarketEntryById(merged, updated, 'spec' in entry ? 'mcp' : 'skill')) {
      defer(entry, 'name_conflict')
    }
  }
  return merged
}

/**
 * What a kept skill has on this device alone: the name to show and the projects it goes to, which
 * are folders here. They are not synced, since a version that does not know them would send the
 * skill back without them.
 */
function localParts(
  list: readonly MarketSkill[],
  id: string,
  name: string,
  originals?: readonly MarketSkill[],
): Pick<MarketSkill, 'displayName' | 'projects'> {
  // An existing entry without projects means the user chose every project here.
  const kept = list.find((skill) => skill.id === id) ?? originals?.find((skill) => skill.id === id)
  return {
    ...(kept?.displayName !== undefined && kept.name === name
      ? { displayName: kept.displayName }
      : {}),
    ...(kept?.projects ? { projects: structuredClone(kept.projects) } : {}),
  }
}

/**
 * Updates or appends a market entry by stable id. Returns false without modifying the list when
 * another local entry already uses the same name so settings validation does not fail the batch.
 */
export function upsertMarketEntryById<T extends Pick<MarketServer, 'id' | 'name' | 'agents'>>(
  list: T[],
  entry: T,
  kind: 'mcp' | 'skill',
  log?: MarketApplyLogger,
): boolean {
  const existingIdx = list.findIndex((item) => item.id === entry.id)
  const nameConflict = list.find((item) => item.id !== entry.id && item.name === entry.name)
  if (nameConflict) {
    log?.warn(`Skipped a synced ${kind} item because another local entry has its name`)
    return false
  }
  const existing = list[existingIdx]
  if (existing) {
    list[existingIdx] = { ...entry, agents: withLocalAgents(entry.agents, existing.agents) }
  } else {
    list.push(entry)
  }
  return true
}

/**
 * Applies synced skill ref upserts after deletes and records `name_conflict` failures so
 * skipped items stay `pendingApply` instead of emitting DELETE tombstones on the next scan.
 */
export function applySyncedSkillRefUpserts(params: {
  upserts: readonly PendingSkillRefUpsert[]
  originals?: readonly MarketSkill[]
  accept?: (skills: MarketSkill[]) => boolean
  ensureList: () => MarketSkill[]
  outcomes: SyncApplyItemOutcome[]
  log?: MarketApplyLogger
}): boolean {
  let mutated = false
  for (const { itemId, item: skillItem } of params.upserts) {
    const list = params.ensureList()
    const existing = [...(params.originals ?? []), ...list].find((item) => item.id === skillItem.id)
    const nextEntry: MarketSkill = {
      id: skillItem.id,
      name: skillItem.name,
      ...localParts(list, skillItem.id, skillItem.name, params.originals),
      description: skillItem.description,
      source: skillItem.source,
      origin:
        skillItem.source === 'github'
          ? keepUrlSecrets(skillItem.origin, existing?.origin)
          : skillItem.origin,
      version: skillItem.version,
      agents: withLocalAgents(skillItem.agents, existing?.agents ?? []),
      on: skillItem.on,
    }
    const candidate = [...list]
    if (upsertMarketEntryById(candidate, nextEntry, 'skill', params.log)) {
      if (params.accept && !params.accept(candidate)) {
        params.outcomes.push({
          domain: 'skills',
          itemId,
          status: 'failed',
          reason: 'unsupported_value',
        })
        continue
      }
      list.splice(0, list.length, ...candidate)
      mutated = true
    } else {
      params.outcomes.push({
        domain: 'skills',
        itemId,
        status: 'failed',
        reason: 'name_conflict',
      })
    }
  }
  return mutated
}

/**
 * Stage 1 custom skill apply: filters out name-conflicting custom skills before writing files on
 * agent-host, writes remaining custom skills atomically, and merges metadata into settings.
 */
export async function applySyncedCustomSkillUpserts(params: {
  upserts: readonly HostSyncCustomSkillItem[]
  originals?: readonly MarketSkill[]
  itemIds: readonly string[]
  currentSkills: readonly MarketSkill[]
  ensureList: () => MarketSkill[]
  agentHost?: HostConfigSyncBridge
  logWarnings: (warnings: readonly string[]) => void
  outcomes: SyncApplyItemOutcome[]
  log?: MarketApplyLogger
}): Promise<{ mutated: boolean; touched: boolean }> {
  if (params.upserts.length === 0) return { mutated: false, touched: false }

  if (!params.agentHost) {
    params.log?.warn(
      `Skipped ${params.upserts.length} synced custom skill(s) because agent-host bridge is unavailable`,
    )
    for (const itemId of params.itemIds) {
      params.outcomes.push({
        domain: 'skills',
        itemId,
        status: 'failed',
        reason: 'agent_host_unavailable',
      })
    }
    return { mutated: false, touched: false }
  }

  const pendingUpserts: HostSyncCustomSkillItem[] = []
  const pendingIds: string[] = []
  const pendingNames = new Map<string, string>()
  for (let i = 0; i < params.upserts.length; i++) {
    const skill = params.upserts[i]!
    const itemId = params.itemIds[i]!
    const localId = normalizeLocalCustomSkillId(skill.id)
    const existingConflict = params.currentSkills.find(
      (item) => item.id !== localId && item.id !== skill.id && item.name === skill.name,
    )
    const batchConflictId = pendingNames.get(skill.name)
    const conflictId =
      existingConflict?.id ??
      (batchConflictId && batchConflictId !== localId ? batchConflictId : null)
    if (conflictId) {
      params.log?.warn('Skipped a synced item because another local entry has its name')
      params.outcomes.push({
        domain: 'skills',
        itemId,
        status: 'failed',
        reason: 'name_conflict',
      })
      continue
    }
    pendingNames.set(skill.name, localId)
    pendingUpserts.push(skill)
    pendingIds.push(itemId)
  }

  if (pendingUpserts.length === 0) return { mutated: false, touched: false }

  const stage1 = await params.agentHost
    .applyChanges({ customSkillUpserts: pendingUpserts })
    .catch((error: unknown) => {
      params.log?.warn(`Failed to write synced custom skills: ${syncErrorKind(error)}`)
      return null
    })
  if (!stage1) {
    params.log?.warn('agent-host unavailable while writing custom skills; skipped metadata update')
    for (const itemId of pendingIds) {
      params.outcomes.push({
        domain: 'skills',
        itemId,
        status: 'failed',
        reason: 'agent_host_unavailable',
      })
    }
    return { mutated: false, touched: false }
  }

  params.logWarnings(stage1.warnings)
  const stage1Outcomes = stage1.outcomes?.customSkillUpserts
  const outcomeByOriginalId = new Map<string, SyncApplyItemOutcome>()
  const outcomeByLocalId = new Map<string, SyncApplyItemOutcome>()
  for (let i = 0; i < pendingIds.length; i++) {
    const skill = pendingUpserts[i]!
    const outcome = stage1Outcomes?.[i]
    const recorded: SyncApplyItemOutcome = {
      domain: 'skills',
      itemId: pendingIds[i]!,
      status: outcome?.status ?? 'applied',
      ...(outcome?.reason ? { reason: outcome.reason } : {}),
    }
    params.outcomes.push(recorded)
    outcomeByOriginalId.set(skill.id, recorded)
    outcomeByLocalId.set(normalizeLocalCustomSkillId(skill.id), recorded)
  }

  let mutated = false
  let touched = false
  if (stage1.appliedCustomSkills.length > 0) {
    const list = params.ensureList()
    for (const applied of stage1.appliedCustomSkills) {
      // Keep a local source available for future refreshes. A new copy has no source here.
      const kept = list.find((item) => item.id === applied.id && item.source === 'local')
      const entry: MarketSkill = {
        id: applied.id,
        name: applied.name,
        ...localParts(list, applied.id, applied.name, params.originals),
        description: applied.description,
        source: 'local',
        origin: kept?.name === applied.name ? kept.origin : applied.managedDir,
        ...(kept?.name === applied.name && kept.originKind ? { originKind: kept.originKind } : {}),
        version: null,
        agents: applied.agents === 'all' ? 'all' : [...applied.agents],
        on: applied.on,
      }
      if (upsertMarketEntryById(list, entry, 'skill', params.log)) {
        mutated = true
        touched = true
      } else {
        const recorded =
          (applied.originalId ? outcomeByOriginalId.get(applied.originalId) : undefined) ??
          outcomeByLocalId.get(applied.id)
        if (recorded) {
          recorded.status = 'failed'
          recorded.reason = 'name_conflict'
        }
      }
    }
  }
  return { mutated, touched }
}
