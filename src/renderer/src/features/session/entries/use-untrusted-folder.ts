import { harnessOf, type AgentId } from '@shared/thread'
import { useThreadsStore } from '@renderer/stores/threads'

/**
 * Why Kiro CLI offers no lasting allow in this session: `asked` is the card that waits for the
 * folder's answer, null when the user said no to trusting it. Null where neither is so, as after a
 * no to one of its servers alone.
 */
export function useUntrustedFolder(
  sessionId: string,
  agentId: AgentId | null,
): { asked: string | null } | null {
  const kiro = agentId !== null && harnessOf(agentId) === 'kiro'
  const asked = useThreadsStore((s) => {
    const state = kiro ? s.replicas[sessionId]?.state : null
    return (
      state?.order.findLast((id) => {
        const entry = state.byId[id]
        return entry?.kind === 'project_mcp' && !entry.notice && entry.decision === null
      }) ?? null
    )
  })
  const declined = useThreadsStore(
    (s) => kiro && s.replicas[sessionId]?.state?.session.projectConfigSkipped?.folderTrust === true,
  )
  return asked || declined ? { asked } : null
}
