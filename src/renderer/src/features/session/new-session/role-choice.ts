import { useEffect } from 'react'
import { create } from 'zustand'
import type { AgentStatus, YuyuRole } from '@shared/agent-host'
import {
  providerEffortOptionId,
  resolveProviderEffortOption,
  type ResolveProviderEffortParams,
} from '@shared/agent-providers'
import { harnessOf } from '@shared/agents'
import { isConfigValue, type AgentId, type ConfigOption } from '@shared/thread'
import { loadYuyuRoles, useYuyuRoles } from '@renderer/stores/yuyu-roles'
import { isSelect } from '@renderer/features/session/composer/options'
import { agentKey, type OptionValues } from '@renderer/stores/agent-options'

// The role New session starts the next session as, by its reference. It lasts until that session
// starts or the user picks it again to drop it; the tray resolves suggestions over the current options.

/** A suggestion of the role that the tray could not take, and what it starts with instead. */
export interface RoleNotice {
  kind: 'agent' | 'model' | 'effort'
  wanted: string
  actual: string
}

interface RoleChoiceStore {
  ref: string | null
  overrides: Record<string, { model?: true; effort?: true }>
}

export const useRoleChoice = create<RoleChoiceStore>(() => ({
  ref: null,
  overrides: {},
}))

/** Workflow steps supply their own roles. */
export function useStartRole(
  hostId: string | null,
  workflowMode: boolean,
): {
  roles: YuyuRole[]
  role: YuyuRole | null
} {
  const roles = useYuyuRoles(hostId)
  useEffect(() => {
    void loadYuyuRoles(hostId)
  }, [hostId])
  const roleRef = useRoleChoice((s) => s.ref)
  const role = workflowMode ? null : (roles.find((r) => r.ref === roleRef) ?? null)
  return { roles, role }
}

/** Picks the role, or drops it when it is the one chosen. */
export function toggleRole(ref: string): void {
  useRoleChoice.setState((s) => ({
    ref: s.ref === ref ? null : ref,
    overrides: s.ref === ref ? {} : s.overrides,
  }))
}

/** The session started; the next one starts with no role. */
export function roleStarted(): void {
  useRoleChoice.setState({ ref: null, overrides: {} })
}

/** Record the destination even when its options have not arrived yet. */
export function overrideRole(
  kind: 'model' | 'effort',
  hostId: string | null,
  agentId: AgentId,
): void {
  const key = agentKey(hostId, agentId)
  useRoleChoice.setState(({ overrides }) => ({
    overrides: { ...overrides, [key]: { ...overrides[key], [kind]: true } },
  }))
}

/** The agent a role suggests among the host's: by its id, or the first of the harness named. */
export function suggestedAgent(
  agents: readonly Pick<AgentStatus, 'id'>[],
  suggested: string | undefined,
): AgentId | null {
  if (!suggested) return null
  const exact = agents.find((agent) => agent.id === suggested)
  if (exact) return exact.id
  return agents.find((agent) => harnessOf(agent.id) === suggested)?.id ?? null
}

/** The value of the choice a suggestion names, by its value or its name, ignoring case. */
export function matchChoice(option: ConfigOption | undefined, suggested: string): string | null {
  if (!isSelect(option)) return null
  const wanted = suggested.toLowerCase()
  const found = option.choices.find(
    (choice) => choice.value.toLowerCase() === wanted || choice.name.toLowerCase() === wanted,
  )
  return found?.value ?? null
}

/**
 * Resolves a role's suggested model and effort into concrete config option values for a target
 * agent, silently omitting suggestions the target agent does not offer.
 */
export function suggestedRoleValues(
  role: YuyuRole,
  config: readonly ConfigOption[],
  levels?: Readonly<Record<string, ConfigOption>>,
): Record<string, string | boolean> {
  const values: Record<string, string | boolean> = {}
  const modelOpt = config.find((o) => o.category === 'model' && isSelect(o))
  let effectiveModel = modelOpt ? String(modelOpt.value) : null
  if (role.suggests.model && modelOpt) {
    const matched = matchChoice(modelOpt, role.suggests.model)
    if (matched !== null) {
      values[modelOpt.id] = matched
      effectiveModel = matched
    }
  }
  if (role.suggests.effort) {
    const effortOpt = config.find((o) => o.category === 'thought_level' && isSelect(o))
    const modelLevelOpt = effectiveModel ? levels?.[effectiveModel] : undefined
    if (isSelect(modelLevelOpt)) {
      const matched = matchChoice(modelLevelOpt, role.suggests.effort)
      if (matched !== null) values[modelLevelOpt.id] = matched
    } else if (effortOpt) {
      const matched = matchChoice(effortOpt, role.suggests.effort)
      if (matched !== null) values[effortOpt.id] = matched
    }
  }
  return values
}

const shown = (option: ConfigOption | undefined): string =>
  isSelect(option) ? (option.choices.find((c) => c.value === option.value)?.name ?? '') : ''

/** Recompute from manual picks each time. A role's old level must never be rounded to a
 * different level when the model changes or its own choices arrive. */
export function resolveRoleDraft(
  role: YuyuRole | null,
  agentId: AgentId | null,
  agents: readonly Pick<AgentStatus, 'id'>[],
  hostId: string | null,
  overrides: RoleChoiceStore['overrides'],
  manual: OptionValues | undefined,
  nativeConfig: (picks: OptionValues | undefined) => ConfigOption[] | null,
  provider?: Pick<
    ResolveProviderEffortParams,
    'harnessId' | 'providerView' | 'providerRecord' | 'knownLevels' | 'rememberedEfforts'
  > | null,
): {
  config: ConfigOption[] | null
  picks: OptionValues | undefined
  notices: RoleNotice[]
  localModel: boolean
} {
  const picks = { ...manual }
  const providerId = provider?.harnessId && providerEffortOptionId(provider.harnessId)
  const resolve = (values: OptionValues): ConfigOption[] | null => {
    const config = nativeConfig(values)
    if (!provider?.providerView) return config
    const fallback = config?.find((o) => o.category === 'thought_level')
    const picked = providerId ? values[providerId] : undefined
    const effort = resolveProviderEffortOption({
      ...provider,
      fallbackOption: isSelect(fallback) ? fallback : undefined,
      pickedValue: typeof picked === 'string' ? picked : undefined,
    })
    const rest = config?.filter((o) => o.category !== 'thought_level') ?? []
    return effort ? [...rest, effort] : rest
  }
  let config = resolve(picks)
  const notices: RoleNotice[] = []
  const wanted = role?.suggests.agent
  const applies = role && agentId && (!wanted || suggestedAgent(agents, wanted) === agentId)
  const overridden = agentId ? overrides[agentKey(hostId, agentId)] : undefined
  const suggest = (kind: 'model' | 'effort', option: ConfigOption | undefined): boolean => {
    const hint = applies && role?.suggests[kind]
    if (!hint || overridden?.[kind]) return false
    const value = matchChoice(option, hint)
    if (!option || value === null) {
      notices.push({ kind, wanted: hint, actual: shown(option) })
      return false
    }
    picks[option.id] = value
    return true
  }
  const model = config?.find((o) => o.category === 'model' && isSelect(o))
  const localModel = !provider?.providerView && suggest('model', model)
  if (localModel) config = resolve(picks)
  const level = config?.find((o) => o.category === 'thought_level' && isSelect(o))
  const id = level?.id ?? providerId
  if (id && picks[id] !== undefined && (!level || !isConfigValue(level, picks[id]))) {
    delete picks[id]
    config = resolve(picks)
  }
  if (suggest('effort', level)) {
    config = resolve(picks)
  } else if (localModel && level && picks[level.id] === undefined) {
    const base = { ...manual }
    delete base[level.id]
    const original = resolve(base)?.find((o) => o.category === 'thought_level')
    if (original && isConfigValue(level, original.value)) {
      picks[level.id] = original.value
      config = resolve(picks)
    }
  }
  return { config, picks, notices, localModel }
}
