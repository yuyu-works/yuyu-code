// Project paths belong to this computer. Keep the choice with the same atomic settings write
// that removes an item, outside SettingsFile so neither clients nor sync snapshots receive it.
import { isDeepStrictEqual } from 'node:util'
import type { MarketServer, MarketSkill } from '@shared/marketplace'
import type { McpProjects } from '@shared/mcp-insight'
import type { SettingsFile } from '@shared/settings'
import { parseProjects } from './settings-projects-schema'

type Market = SettingsFile['marketplace']
type Item = MarketSkill | MarketServer

// null means all projects, which also takes precedence over an older snapshot.
export type RemovedProjects = Map<string, McpProjects | null>
const LIMIT = 200

function entries(market: Market): Map<string, Item> {
  const byKey = new Map<string, Item>()
  for (const kind of ['skills', 'mcp'] as const) {
    for (const item of market[kind]) {
      if (item.source !== 'plugin') byKey.set(`${kind}:${item.source}:${item.id}`, item)
    }
  }
  return byKey
}

function bounded(choices: RemovedProjects): RemovedProjects {
  // Prefer keeping restrictions when a large batch includes unrestricted entries.
  for (const [key, scope] of choices) {
    if (choices.size <= LIMIT) break
    if (scope === null) choices.delete(key)
  }
  while (choices.size > LIMIT) choices.delete(choices.keys().next().value!)
  return choices
}

export function readRemovedProjects(raw: unknown): RemovedProjects {
  const choices: RemovedProjects = new Map()
  const saved = (raw as { removedMarketProjects?: unknown } | null)?.removedMarketProjects
  if (!Array.isArray(saved)) return choices
  for (const pair of saved.slice(-LIMIT)) {
    if (!Array.isArray(pair) || pair.length !== 2) continue
    const [key, value] = pair
    if (typeof key !== 'string' || key.length > 1024) continue
    const scope = value === null ? null : parseProjects(value, 'removedMarketProjects', true)
    if (typeof scope !== 'string') choices.set(key, scope)
  }
  return choices
}

export function withRemovedProjects(
  file: Record<string, unknown>,
  choices: RemovedProjects,
): Record<string, unknown> {
  return choices.size ? { ...file, removedMarketProjects: [...choices] } : file
}

/** Called after validation, on the final lists just before they replace the live settings. */
export function updateRemovedProjects(
  saved: RemovedProjects,
  before: Market,
  next: Market,
  synced: boolean,
): RemovedProjects {
  const choices = new Map(saved)
  const previous = entries(before)
  const installed = entries(next)
  for (const [key, item] of previous) {
    if (installed.has(key)) continue
    choices.delete(key)
    if (synced) choices.set(key, structuredClone(item.projects ?? null))
  }
  for (const [key, item] of installed) {
    const choice = choices.get(key)
    if (choice === undefined) continue
    choices.delete(key)
    if (previous.has(key) || (!synced && item.projects)) continue
    if (choice === null) delete item.projects
    else item.projects = structuredClone(choice)
  }
  return bounded(choices)
}

/** Replay changes over another settings writer's choices under the settings file lock. */
export function mergeRemovedProjects(
  base: RemovedProjects,
  local: RemovedProjects,
  disk: RemovedProjects,
  previous: Market,
  external: Market,
  merged: Market,
): RemovedProjects {
  const choices = new Map(disk)
  const before = entries(previous)
  const latest = entries(external)
  for (const key of base.keys()) {
    if (!local.has(key)) choices.delete(key)
  }
  for (const [key, scope] of local) {
    if (isDeepStrictEqual(scope, base.get(key))) continue
    const was = before.get(key)
    const now = latest.get(key)
    // The other writer already removed it, possibly by hand.
    if (was && !now) continue
    choices.delete(key)
    if (was && now && !isDeepStrictEqual(was.projects, now.projects)) {
      choices.set(key, now.projects ?? null)
    } else choices.set(key, scope)
  }
  for (const key of entries(merged).keys()) choices.delete(key)
  return bounded(choices)
}
