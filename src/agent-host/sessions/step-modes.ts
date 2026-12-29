import { harnessOf, isFullAccessMode, type AgentId } from '@shared/agents'
import { workflowPermissionOfGrantLevel } from '@shared/bot-grants'
import type { BotGrantLevel } from '@shared/bots'
import {
  FULL_ACCESS_RANK,
  isReadOnlyModeValue,
  normalizeStepPermissionPolicy,
  resolveWorkflowStepPermission,
  workflowPermissionRank,
  type TaskPermissionPolicy,
} from '@shared/permission-modes'
import { isConfigValue, type ConfigOption } from '@shared/thread'
import { HostError } from '../errors'
import { t } from '../i18n'
import type { SessionManager } from '../sessions'
import { isRanked, isSafeUnrankedMode, modeRank } from '../started-mode'
import type { Live } from './live'

/** For a native choice with no equivalent here, require an asking mode before the first prompt. */
export function holdNativeStep(live: Live, config: readonly ConfigOption[]): void {
  const { agentId, origin } = live.record
  if (origin !== 'task' || isRanked(harnessOf(agentId))) return
  const policy = normalizeStepPermissionPolicy(live.taskPermission)
  if (!policy?.agentId && !policy?.mode) return
  if (policy.level === 'full-access') return
  const option = config.find((item) => item.category === 'mode' && item.type === 'select')
  if (!option) {
    throw new HostError('restricted', t('session.startedModeFailed', { agent: agentId }))
  }
  if (
    policy.mode &&
    policy.agentId &&
    harnessOf(policy.agentId) === harnessOf(agentId) &&
    policy.level === null &&
    !policy.readOnly &&
    (!policy.ceiling || policy.ceiling === 'full-access') &&
    isConfigValue(option, policy.mode)
  ) {
    return
  }
  live.startedMode = { starter: 1, wanted: null, scope: 'cross-scope', ceiling: 1 }
}

/** Check both the native mode and any wider grant (including a pending switch). */
export function stepSessionFits(
  agentId: AgentId,
  policy: TaskPermissionPolicy,
  mode: string | undefined,
  workLevel: BotGrantLevel | undefined,
  readOnly = false,
): boolean {
  if (policy.readOnly && !readOnly && !isReadOnlyModeValue(mode)) return false
  const level = policy.level ?? (policy.mode ? 'ask' : policy.ceiling)
  if (!level) return false
  if (level === 'full-access')
    return isFullAccessMode(mode, agentId) || (!mode && workLevel === 'full')
  if (!workLevel || !mode || isFullAccessMode(mode, agentId)) return false
  const limit = workflowPermissionRank(level)
  if (workflowPermissionRank(workflowPermissionOfGrantLevel(workLevel)) > limit) return false
  const harness = harnessOf(agentId)
  if (!isRanked(harness)) return isSafeUnrankedMode(mode)
  return (modeRank(harness, mode) ?? FULL_ACCESS_RANK) <= limit
}

/** Narrow a local step before reuse. Check the choice again if the prompt has to queue. */
export async function prepareStepSession(
  sessions: SessionManager,
  id: string,
  agentId: AgentId,
  policy: TaskPermissionPolicy,
): Promise<(() => boolean) | null> {
  const record = sessions.toolRecord(id)
  if (!record || record.origin !== 'task' || record.agentId !== agentId) return null
  const check = async () => {
    const current = await sessions.toolMode(id)
    const level = await sessions.workLevel(id)
    const held = record.permissionPolicy
    if (!stepSessionFits(agentId, policy, current?.id, level, held?.readOnly)) return null
    return () => {
      if (sessions.toolRecord(id) !== record) return false
      const { now, next } = sessions.messageMode(id)
      return (
        record.agentId === agentId &&
        record.permissionPolicy === held &&
        (!record.sessionAlwaysAllow || policy.level === 'full-access') &&
        next.length === 0 &&
        now === current?.id
      )
    }
  }
  const fits = await check()
  if (fits?.()) return fits
  const { mode } = resolveWorkflowStepPermission({ policy, targetAgentId: agentId })
  if (!mode || policy.level === 'full-access' || policy.readOnly) return null
  const status = sessions.summary(id).status
  if (status !== 'ready' && status !== 'closed') return null
  try {
    await sessions.setConfigOption(id, mode.optionId, mode.value, { remember: false })
  } catch {
    return null
  }
  return check()
}
