// The agent, model and effort a routine's runs start with: its own, and its Bot's where the
// routine leaves them to the Bot.

import { useMemo } from 'react'
import type { AgentOptions } from '@shared/agent-host'
import { decodeProviderModelChoice, providerEffortOptionId } from '@shared/agent-providers'
import { harnessOf } from '@shared/agents'
import type { BotView } from '@shared/bots'
import type { RoutineView } from '@shared/routines'
import type { AgentId } from '@shared/thread'
import { shownLevel } from '@renderer/features/session/composer/levels'
import { useLevelName } from '@renderer/features/session/composer/level-name'
import { isSelect } from '@renderer/features/session/composer/options'
import { resolveButtonSpeed } from '@renderer/features/session/new-session/button-labels'
import { startConfig } from '@renderer/features/session/new-session/start-options'
import { useModelText } from '@renderer/features/tasks/model'
import { optionsOn, useAgentOptionsStore, type OptionValues } from '@renderer/stores/agent-options'
import { agentName } from '@renderer/stores/agents'
import { optionValues } from './model'

export interface RunAgent {
  agentId: AgentId
  /** Its options, as the agent menu shows and changes them. */
  values: OptionValues
  /** "Codex 6.2 Sol Medium", as far as each is known. */
  words: string
  name: string
  labels: ReturnType<typeof useModelText>
  speed: string | null
  /** They are the Bot's, and change with the Bot. */
  follows: boolean
}

/** The ids agents give their effort, for an agent whose options are not read yet. */
const EFFORT_IDS = ['thought_level', 'effort', 'reasoning_effort', 'thinking']

const isText = (value: string | boolean | undefined): value is string =>
  typeof value === 'string' && value !== ''
const isProviderModel = (value: string | boolean | undefined): value is string =>
  isText(value) && decodeProviderModelChoice(value) !== null

const modelIdOf = (entry: AgentOptions | undefined): string =>
  entry?.config.find((option) => option.category === 'model')?.id ?? 'model'

function modelIn(values: OptionValues, entry: AgentOptions | undefined): string | null {
  const value =
    values[modelIdOf(entry)] ?? values.model ?? Object.values(values).find(isProviderModel)
  return isText(value) ? value : null
}

function effortIdOf(agentId: AgentId, model: string | null, entry: AgentOptions | undefined) {
  return (
    (isProviderModel(model ?? undefined) ? providerEffortOptionId(harnessOf(agentId)) : null) ??
    (model === null ? undefined : entry?.levels[model]?.id) ??
    entry?.config.find((option) => option.category === 'thought_level')?.id ??
    'thought_level'
  )
}

/** What the host starts a run with, by the same rule: the Bot fills in what the routine leaves. */
function runValues(
  routine: RoutineView,
  bot: BotView | null,
  agentId: AgentId,
  entry: AgentOptions | undefined,
): OptionValues {
  const values = bot && routine.inheritBotAgent ? {} : optionValues(routine.options)
  if (bot?.agentId !== agentId) return values
  const own = modelIn(values, entry)
  if (own !== null && own !== bot.model) return values
  if (own === null && bot.model) values[modelIdOf(entry)] = bot.model
  const effortId = effortIdOf(agentId, own ?? bot.model, entry)
  const set = [effortId, ...EFFORT_IDS].some((id) => values[id] !== undefined)
  if (!set && bot.effort) values[effortId] = bot.effort
  return values
}

export function useRunAgent(
  routine: RoutineView,
  hostId: string | null,
  bot: BotView | null,
): RunAgent {
  const follows = bot !== null && routine.inheritBotAgent === true
  const agentId = follows ? bot.agentId : routine.agentId
  const entry = useAgentOptionsStore((s) => optionsOn(s, hostId)[agentId])
  const levelName = useLevelName()
  const { values, model, effort, speed } = useMemo(() => {
    const values = runValues(routine, bot, agentId, entry)
    const own = modelIn(values, entry)
    const config = entry ? startConfig(entry, values) : []
    const speed = resolveButtonSpeed(entry ? config : null, values)
    if (isProviderModel(own ?? undefined)) {
      const effort = values[effortIdOf(agentId, own, entry)]
      return { values, speed, model: own, effort: isText(effort) ? effort : null }
    }
    const model = config.find((option) => option.category === 'model')?.value
    const level = config.find((option) => option.category === 'thought_level')
    return {
      values,
      speed,
      model: isText(model) ? model : own,
      effort: isSelect(level) ? (shownLevel(level, String(level.value))?.value ?? null) : null,
    }
  }, [routine, bot, agentId, entry])
  const names = useModelText(hostId, { agentId, model, effort })

  const name = agentName(agentId, hostId)
  const level = effort && levelName(effort, names.effort)
  return {
    agentId,
    values,
    name,
    labels: { ...names, effort: level },
    speed,
    words: [name, names.model, level].filter(Boolean).join(' '),
    follows,
  }
}
