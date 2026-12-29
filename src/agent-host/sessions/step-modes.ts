import { harnessOf } from '@shared/agents'
import { normalizeStepPermissionPolicy } from '@shared/permission-modes'
import { isConfigValue, type ConfigOption } from '@shared/thread'
import { HostError } from '../errors'
import { t } from '../i18n'
import { isRanked } from '../started-mode'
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
