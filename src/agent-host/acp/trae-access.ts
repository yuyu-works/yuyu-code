import { harnessOf, isFullAccessMode, type AgentId } from '@shared/agents'
import { effectiveModeOf } from '@shared/permission-modes'
import type { SessionTarget } from '../connection'

/** TRAE can still ask about Edit and Write in Allow all. Neither a saved preference
 * nor the starter's permission ceiling establishes the current mode of this target. */
export function isDelegatedTraeEdit(
  agentId: AgentId | undefined,
  target: SessionTarget,
  kind: string | null | undefined,
): boolean {
  if (kind !== 'edit' || !agentId || harnessOf(agentId) !== 'trae') return false
  if (!target.isOwnerDelegatedFullAccess?.()) return false
  const { config } = target.context().thread.session
  const permissions = config.find((option) => option.id === '_permissions')
  return (
    isFullAccessMode(effectiveModeOf(agentId, config)?.value) &&
    (!permissions || permissions.value === 'always_allow')
  )
}
