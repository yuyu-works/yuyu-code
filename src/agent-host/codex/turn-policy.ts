import type { ApprovalsReviewer, SandboxPolicy } from './protocol'
import type { RpcPeer } from './rpc'

/** Thread settings affect subsequent turns. Keep what this turn actually started with. */
export interface TurnPolicy {
  sandbox: SandboxPolicy | null
  reviewer: ApprovalsReviewer | null
}

/** Only confirmed limits count. In particular, a missing exclusion flag is not a restriction. */
function sandboxWithin(active: SandboxPolicy, wanted: SandboxPolicy): boolean {
  if (active.type === 'externalSandbox' || wanted.type === 'externalSandbox') return false
  if (wanted.type === 'dangerFullAccess') return true
  if (active.type !== 'workspaceWrite' && active.type !== 'readOnly') return false
  if (
    typeof active.networkAccess !== 'boolean' ||
    (active.networkAccess && !wanted.networkAccess)
  ) {
    return false
  }
  if (active.type === 'readOnly') return true
  if (wanted.type !== 'workspaceWrite') return false
  return (
    typeof active.excludeTmpdirEnvVar === 'boolean' &&
    (active.excludeTmpdirEnvVar || !wanted.excludeTmpdirEnvVar) &&
    typeof active.excludeSlashTmp === 'boolean' &&
    (active.excludeSlashTmp || !wanted.excludeSlashTmp) &&
    Array.isArray(active.writableRoots) &&
    active.writableRoots.every((root) => wanted.writableRoots.includes(root))
  )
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
  if (!reviewer || !sandbox || !sandboxWithin(sandbox, wanted.sandbox)) return false
  if (wanted.sandbox.type === 'dangerFullAccess') return true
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
