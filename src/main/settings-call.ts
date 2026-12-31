// An agent's settings tools reach the settings through whoever keeps the file, the desktop app's
// main or the daemon: a read, or a change that goes through the same checks as the Settings page.

import { isHarnessId, type AgentId, type HarnessId } from '@shared/agents'
import type { SettingFacts, SettingsCallAnswer } from '@shared/host-control'
import type { Platform } from '@shared/platform'
import { assertRemoteSettingsPatchAllowed } from '@shared/remote/host-admin'
import { MCP_LIST_SAVE_FAILED } from '@shared/mcp-server-edit'
import type { SettingsFile } from '@shared/settings'
import { t } from './i18n'
import type { MarketKeys } from './market-keys'
import type { McpEditWrite, SettingsStore } from './settings'
import { SettingsError, validateSettingsPatch, type MergeOptions } from './settings-schema'

export interface SettingsOwner {
  settings: Pick<SettingsStore, 'get' | 'update'> &
    Partial<Pick<SettingsStore, 'confirmMcpKeys' | 'saveMcpProjects'>> &
    Partial<Pick<SettingsStore, 'flushWritten' | 'cannotSaveReason'>>
  /** Only the daemon accepts plugin confirmations through the host. */
  marketKeys?: Pick<MarketKeys, 'confirm'>
  /** The desktop app, whose window's and computer's rows apply. */
  desktop: boolean
  platform?: Platform
  /** What the owner reads beyond the file; never a secret's value. */
  facts(): SettingFacts
  /** Runs before committing a change patch (e.g. disk checks or OS login-item sync). */
  beforeChange?(patch: unknown, options: { plugins: boolean }): Promise<void> | void
  /** A change was applied, for the action records. */
  changed?(patch: unknown): void
  /** Registers an existing isolated config directory as an independent Kettu Agent without copying credentials. */
  addAgent?(harnessId: HarnessId, name: string, configDir: string): Promise<AgentId>
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
}

/** Keep the device's editor identity scoped to the synchronous publication of a change. */
export function applySettingsChange(
  settings: SettingsOwner['settings'],
  patch: unknown,
  options: MergeOptions = {},
  publish: <T>(apply: () => T) => T = (apply) => apply(),
  beforeWrite?: () => void,
): SettingsFile | Promise<SettingsFile> {
  if (
    isRecord(patch) &&
    isRecord(patch.marketplace) &&
    patch.marketplace.mcpProjects !== undefined
  ) {
    if (!settings.saveMcpProjects) throw new Error('Cannot save MCP project scope')
    return settings.saveMcpProjects(patch, publish, beforeWrite)
  }
  return publish(() => {
    beforeWrite?.()
    if (
      !isRecord(patch) ||
      !isRecord(patch.marketplace) ||
      !patch.marketplace.mcpEdit ||
      patch.marketplace.mcpExpectedRevision !== undefined
    ) {
      return settings.update(patch, options)
    }
    const write: McpEditWrite = {}
    const next = settings.update(patch, options, write)
    if (patch.marketplace.mcpUndo) {
      return Promise.all([write.inputs, settings.flushWritten?.()]).then(([, saved]) => {
        if (!saved || settings.cannotSaveReason) throw new Error(MCP_LIST_SAVE_FAILED)
        return settings.get()
      })
    }
    return write.inputs ? write.inputs.then(() => settings.get()) : next
  })
}

/** Apply the selected switches to the current list immediately before publishing it. */
export function mergeDisabledAgents(
  settings: SettingsOwner['settings'],
  patch: Record<string, unknown>,
  disabledAgentIds: unknown,
): { disabledAgents: AgentId[] } {
  const targets = validateSettingsPatch({ disabledAgents: disabledAgentIds }).disabledAgents
  const desired = validateSettingsPatch(patch).disabledAgents
  if (!targets?.length || !desired || Object.keys(patch).length !== 1) {
    throw new SettingsError('An account switch needs target agents and a disabled list.')
  }
  const ids = new Set(targets)
  const kept = settings.get().disabledAgents.filter((id) => !ids.has(id))
  return { disabledAgents: [...kept, ...desired.filter((id) => ids.has(id))] }
}

/** Directory checks and queued project edits may outlive a newer local settings change. */
export function applyRemoteSettingsChange(
  settings: SettingsOwner['settings'],
  patch: Record<string, unknown>,
  keys: Pick<MarketKeys, 'editedBy' | 'restoreTargets' | 'versions' | 'queueRestore'>,
  deviceId: string,
  platform: Platform,
  disabledAgentIds?: unknown,
): SettingsFile | Promise<SettingsFile> {
  if (disabledAgentIds !== undefined) {
    patch = mergeDisabledAgents(settings, patch, disabledAgentIds)
  }
  const update = () =>
    applySettingsChange(
      settings,
      patch,
      {
        versions: keys.versions,
        restoreTargets: (servers, id) => keys.restoreTargets?.(servers, id),
      },
      (apply) => keys.editedBy(deviceId, apply),
      () => assertRemoteSettingsPatchAllowed(settings.get(), patch, platform),
    )
  // A key write may already be saving to disk. Publish only once its result is known.
  if (isRecord(patch.marketplace) && patch.marketplace.mcpExpectedRevision !== undefined) {
    return keys.queueRestore(async () => update())
  }
  return update()
}

export async function answerSettingsCall(
  call: unknown,
  owner: SettingsOwner,
): Promise<SettingsCallAnswer> {
  if (
    !isRecord(call) ||
    (call.kind !== 'read' &&
      call.kind !== 'change' &&
      call.kind !== 'addAgent' &&
      call.kind !== 'confirmPluginKeys')
  ) {
    return { error: 'Not a settings call.' }
  }
  let addedAgentId: AgentId | undefined
  if (call.kind === 'confirmPluginKeys') {
    const { serverId, now } = call
    const confirm = owner.settings.confirmMcpKeys?.bind(owner.settings)
    if (
      owner.desktop ||
      !owner.marketKeys ||
      !confirm ||
      typeof serverId !== 'string' ||
      !Array.isArray(now) ||
      !now.every((line) => typeof line === 'string') ||
      !owner.settings
        .get()
        .marketplace.mcp.some((server) => server.id === serverId && server.source === 'plugin')
    ) {
      return { error: 'Expected a plugin server on a host without a window.' }
    }
    try {
      await owner.marketKeys.confirm(serverId, now, (target) => confirm(serverId, target))
    } catch (error) {
      return { error: (error as Error).message }
    }
  } else if (call.kind === 'addAgent') {
    if (!owner.addAgent) return { error: 'This host cannot register isolated agent folders.' }
    if (
      !isHarnessId(call.harnessId) ||
      typeof call.name !== 'string' ||
      typeof call.configDir !== 'string'
    ) {
      return { error: 'Invalid addAgent parameters.' }
    }
    try {
      addedAgentId = await owner.addAgent(call.harnessId, call.name, call.configDir)
    } catch (error) {
      return { error: (error as Error).message }
    }
  } else if (call.kind === 'change') {
    const plugins = call.plugins === true
    try {
      const { patch } = call
      const check = () => {
        if (call.remote === true && isRecord(patch)) {
          const platform = owner.desktop ? (owner.platform ?? process.platform) : undefined
          assertRemoteSettingsPatchAllowed(owner.settings.get(), patch, platform, t)
        }
      }
      check()
      await owner.beforeChange?.(patch, { plugins })
      await applySettingsChange(
        owner.settings,
        patch,
        {
          plugins,
          copies: call.copies === true,
        },
        undefined,
        check,
      )
    } catch (error) {
      return { error: (error as Error).message }
    }
    owner.changed?.(call.patch)
  }
  let facts: SettingFacts = {}
  try {
    facts = owner.facts()
  } catch {
    // The rows the facts name read as not read here.
  }
  return {
    result: { file: owner.settings.get(), desktop: owner.desktop, facts },
    ...(addedAgentId !== undefined ? { addedAgentId } : {}),
  }
}

export function writesHostSettings(method: string): boolean {
  return (
    (method.startsWith('settings.') && method !== 'settings.get') ||
    method === 'remote.useOwnRelay' ||
    method === 'remote.addOwnRelay' ||
    method === 'remote.updateOwnRelay' ||
    method === 'remote.removeOwnRelay' ||
    method === 'remote.reorderRelays' ||
    method === 'remote.setRelayMode'
  )
}
