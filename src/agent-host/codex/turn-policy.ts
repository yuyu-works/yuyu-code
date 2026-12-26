import type { ApprovalsReviewer, SandboxPolicy } from './protocol'
import type { RpcPeer } from './rpc'

/** Thread settings affect subsequent turns. Keep what this turn actually started with. */
export interface TurnPolicy {
  sandbox: SandboxPolicy['type']
  reviewer: ApprovalsReviewer | null
}

export async function holdTurnPolicy(
  rpc: RpcPeer,
  threadId: string,
  turnId: string | null,
  active: TurnPolicy,
  wanted: { sandbox: SandboxPolicy; approvalsReviewer: ApprovalsReviewer },
  signal: AbortSignal,
): Promise<boolean> {
  const { sandbox, reviewer } = active
  if (!reviewer || sandbox === 'externalSandbox') return false
  if (wanted.sandbox.type === 'dangerFullAccess') return true
  if (sandbox === 'dangerFullAccess') return false
  if (wanted.sandbox.type === 'readOnly' && sandbox !== 'readOnly') return false
  if (reviewer === 'user' || wanted.approvalsReviewer !== 'user') return true
  if (!turnId) return false
  try {
    const result = await rpc.request<{ status: 'applied' | 'targetUnavailable' }>(
      'turn/settings/update',
      { threadId, turnId, approvalsReviewer: 'user' },
      undefined,
      signal,
    )
    if (result?.status !== 'applied') return false
    active.reviewer = 'user'
    return true
  } catch {
    // Older servers may not support changing the reviewer of a running turn.
    return false
  }
}
