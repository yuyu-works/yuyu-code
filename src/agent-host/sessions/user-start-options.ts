import type { RoleSuggests } from '@shared/agent-host'
import { harnessOf, type AgentId, type ConfigOption } from '@shared/thread'
import { mergeStartValues } from '../agent-options'
import type { AgentManager } from '../agents'
import type { Live } from './live'

type Values = Record<string, string | boolean>

export function roleFitsAgent(
  { agent }: RoleSuggests,
  agentId: AgentId,
  agents: Pick<AgentManager, 'ids'>,
): boolean {
  if (!agent || agent === agentId) return true
  if (agent !== harnessOf(agentId)) return false
  const ids = agents.ids()
  return !ids.some((id) => id === agent) && ids.find((id) => harnessOf(id) === agent) === agentId
}

// Compare against the live choices after setting the model. A cached effort menu can be stale.
export function isRoleSuggestion(
  suggests: RoleSuggests | undefined,
  option: ConfigOption,
  value: string | boolean | undefined,
): boolean {
  if (!suggests || option.type !== 'select' || typeof value !== 'string') return false
  const wanted = (
    option.category === 'model'
      ? suggests.model
      : option.category === 'thought_level'
        ? suggests.effort
        : undefined
  )?.toLowerCase()
  if (!wanted) return false
  return (
    option.choices?.find(
      (choice) => choice.value.toLowerCase() === wanted || choice.name.toLowerCase() === wanted,
    )?.value === value
  )
}

interface UserStartOptions {
  knownOptions: ConfigOption[]
  remembered: Values
  startMode: Values
  inherited: Values
  prepared: Live | null
  hasPreparedId: boolean
  options: Values
  modeIds: ReadonlySet<string>
  providerModelIds: Iterable<string>
}

/** A role or worktree can borrow a prepared session's values without adopting the session. */
export function setUserStartOptions(live: Live, input: UserStartOptions): void {
  const {
    knownOptions,
    remembered,
    startMode,
    inherited,
    prepared,
    hasPreparedId,
    options,
    modeIds,
    providerModelIds,
  } = input
  const skipRemember = new Set(providerModelIds)
  const preparedOptions: Values = {}
  const effectiveOptions = { ...options }
  if (prepared?.prepared) {
    const config = prepared.thread.session.config
    const model = config.find((o) => o.category === 'model' && o.type === 'select')
    const switchedModel =
      model !== undefined && model.id in options && options[model.id] !== model.value
    for (const option of config) {
      if (switchedModel && option.category === 'thought_level') continue
      if (option.category === 'mode' && prepared.prepared.followNativeMode) {
        // Echoing an untouched native mode does not make it a user choice.
        if (options[option.id] === option.value) {
          delete effectiveOptions[option.id]
          live.explicitStartKeys?.delete(option.id)
        }
        continue
      }
      if (!skipRemember.has(option.id)) preparedOptions[option.id] = option.value
    }
  }
  live.startValues = mergeStartValues(
    knownOptions,
    remembered,
    startMode,
    inherited,
    preparedOptions,
    effectiveOptions,
  )
  const hasAnyModeKey = (layer: Readonly<Record<string, string | boolean>>): boolean =>
    Object.keys(layer).some((k) => modeIds.has(k) || k === 'mode')
  const rememberedModes = new Set<string>()
  const inheritedModes = new Set<string>()
  const startHasMode = hasAnyModeKey(startMode)
  const inheritedHasMode = hasAnyModeKey(inherited)
  const preparedHasMode = hasAnyModeKey(preparedOptions)
  const optionsHasMode = hasAnyModeKey(effectiveOptions)
  for (const id of Object.keys(remembered)) {
    if (
      modeIds.has(id) &&
      !startHasMode &&
      !inheritedHasMode &&
      !preparedHasMode &&
      !optionsHasMode
    ) {
      rememberedModes.add(id)
      skipRemember.add(id)
    }
  }
  for (const id of Object.keys(startMode)) {
    if (!inheritedHasMode && !preparedHasMode && !optionsHasMode) {
      skipRemember.add(id)
    }
  }
  for (const id of Object.keys(inherited)) {
    if (!preparedHasMode && !optionsHasMode) {
      inheritedModes.add(id)
      skipRemember.add(id)
    } else if (!optionsHasMode || (hasPreparedId && options[id] === inherited[id])) {
      skipRemember.add(id)
    }
  }
  if (rememberedModes.size > 0) live.rememberedModeKeys = rememberedModes
  if (inheritedModes.size > 0) live.inheritedModeKeys = inheritedModes
  if (skipRemember.size > 0) live.skipRememberKeys = skipRemember
}
