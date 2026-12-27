import type { PromptOptions } from '../connection'
import {
  clampCodexMode,
  modeOf,
  sandboxPolicyWithAdditionalDirs,
  type ModeId,
  type Settings,
} from './config'
import type { ApprovalsReviewer, SandboxPolicy } from './protocol'
import type { RpcPeer } from './rpc'

/** Thread settings affect subsequent turns. Keep what this turn actually started with. */
export interface TurnPolicy {
  sandbox: SandboxPolicy | null
  reviewer: ApprovalsReviewer | null
}

/** Keep the native policy unless the session added directories to its sandbox. */
export function nativeOverrides(
  sandbox: SandboxPolicy | undefined,
  directories: readonly string[],
) {
  const extra = sandbox && sandboxPolicyWithAdditionalDirs(sandbox, directories)
  return extra ? { sandboxPolicy: extra } : {}
}

/** Called inside the skills queue for both the first input and input-free continuations. */
export function botModeAtStart(settings: Settings, bot: PromptOptions['botTurn']): ModeId | null {
  if (!bot) return null
  const current = settings.collaboration === 'plan' ? 'read-only' : settings.mode
  const mode =
    bot.mode === null ? current : clampCodexMode(current, modeOf(bot.mode)?.id ?? 'read-only')
  bot.mode = mode
  if (mode === 'read-only') bot.onReadOnly()
  // Send an explicit read-only sandbox even when the thread follows the local configuration.
  return mode === 'read-only' || mode !== settings.mode ? mode : null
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
