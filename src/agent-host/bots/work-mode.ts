import { harnessOf, type AgentId } from '@shared/agents'
import { grantLevelRank } from '@shared/bot-grants'
import type { BotGrantLevel, BotSessionRef } from '@shared/bots'
import { botModeAllowedByCeiling, isRankedHarness, type ModeRank } from '@shared/permission-modes'
import type { ConfigOption } from '@shared/thread'
import { HostError } from '../errors'
import { t } from '../i18n'
import type { Live } from '../sessions/live'

/** The grant can narrow while the job waits for confirmation, a slot or another computer. */
export function grantedWorkMode(
  agentId: AgentId,
  source: BotSessionRef['sourceKind'],
  level: BotGrantLevel,
  mode?: string | null,
): string | null {
  if (!mode || (source !== 'main' && source !== 'handoff')) return null
  if (harnessOf(agentId) === 'kimi' && !botModeAllowedByCeiling(agentId, mode, level)) return null
  return mode
}

function nativeMode(config: readonly ConfigOption[]): ConfigOption | undefined {
  const options = config.filter((option) => option.category === 'mode' && option.type === 'select')
  return options.length === 1 ? options[0] : undefined
}

/** Bind both local and remote picks to the actual session/new option, never to a matching value. */
export function bindWorkMode(live: Live, config: readonly ConfigOption[]): string | null {
  const { origin, bot, agentId, botWorkPermission: grant } = live.record
  if (origin !== 'bot_work' || !grant || live.record.pendingFirstStart) return null
  const harness = harnessOf(agentId)
  if (isRankedHarness(harness)) return null
  // The wire key can name an unrelated setting. Only the native mode select is authoritative.
  delete live.startValues.mode
  const option = nativeMode(config)
  if (option) delete live.startValues[option.id]
  if (harness === 'kimi' && grant.level !== 'full' && !live.startedMode) {
    const ceiling = (grantLevelRank(grant.level) + 1) as ModeRank
    live.startedMode = { scope: 'same-scope', starter: ceiling, ceiling, wanted: null }
  }
  if (live.routineMode !== null || (live.routineScope && harness !== 'kimi')) return null
  const mode = grantedWorkMode(agentId, bot?.sourceKind, grant.level, grant.requestedMode)
  if (!mode || !botModeAllowedByCeiling(agentId, mode, grant.level)) return null
  if (option) {
    live.startValues[option.id] = mode
    ;(live.explicitStartCategories ??= new Set()).add('mode')
  }
  return mode
}

/** An acknowledged request can still leave the agent in a different mode. */
export function assertWorkMode(live: Live, wanted: string | null): void {
  if (!wanted) return
  const option = nativeMode(live.thread.session.config)
  if (option?.value === wanted && !option.pending) return
  throw new HostError('restricted', t('session.startedModeFailed', { agent: live.record.agentId }))
}
