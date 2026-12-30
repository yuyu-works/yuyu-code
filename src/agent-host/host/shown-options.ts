// The options windows get for an agent whose permission modes are Kettu's own: they are the same in
// every session, so they can be chosen before the agent was used.

import type { AgentOptions } from '@shared/agent-host'
import { harnessOf, type HarnessId } from '@shared/agents'
import type { AgentId, ConfigOption } from '@shared/thread'
import { GROK_DEFAULT_MODE, grokModeOption } from '../acp/grok-access'
import { DEFAULT_OMP_MODE, ompModeOption } from '../acp/omp-access'
import { FULL_ACCESS_ASK_MODE_ID, FULL_ACCESS_MODE_ID } from '../codex/config'

function kettuModeOption(agentId: AgentId): ConfigOption | null {
  switch (harnessOf(agentId)) {
    case 'omp':
      return ompModeOption(DEFAULT_OMP_MODE)
    case 'grok':
      return grokModeOption(GROK_DEFAULT_MODE)
    default:
      return null
  }
}

/**
 * The kept options, with Kettu's own modes for the agent when no session listed its modes yet. Null
 * when nothing is kept and its modes are not Kettu's.
 */
export function shownOptions(agentId: AgentId, kept: AgentOptions | null): AgentOptions | null {
  if (kept?.config.some((option) => option.category === 'mode')) return kept
  const mode = kettuModeOption(agentId)
  if (!mode) return kept
  // Nothing was read from the agent yet, so its options are still asked for.
  const entry = kept ?? { agentId, levels: {}, remembered: {}, observedAt: 0, provisional: true }
  return { ...entry, config: [mode, ...(kept?.config ?? [])] }
}

/**
 * A saved startMode still takes effect even when omitted from cached choices, so list Codex's
 * `danger-full-access-ask` option whenever it is the saved startMode and missing from `choices`.
 * Place the synthesized entry after `agent-full-access` so older mobile clients scanning for the
 * first full/danger choice still pick `agent-full-access` when pinned to Full access.
 */
export function withStartMode(
  harness: HarnessId,
  config: readonly ConfigOption[],
  startMode: string | undefined,
): readonly ConfigOption[] {
  if (harness !== 'codex' || startMode !== FULL_ACCESS_ASK_MODE_ID) return config
  let changed = false
  const next = config.map((option) => {
    if (
      option.category !== 'mode' ||
      !option.choices ||
      option.choices.some((choice) => choice.value === FULL_ACCESS_ASK_MODE_ID)
    ) {
      return option
    }
    changed = true
    const entry = { value: FULL_ACCESS_ASK_MODE_ID, name: FULL_ACCESS_ASK_MODE_ID }
    const fullIndex = option.choices.findIndex((choice) => choice.value === FULL_ACCESS_MODE_ID)
    const choices =
      fullIndex === -1
        ? [...option.choices, entry]
        : [
            ...option.choices.slice(0, fullIndex + 1),
            entry,
            ...option.choices.slice(fullIndex + 1),
          ]
    return { ...option, choices }
  })
  return changed ? next : config
}
