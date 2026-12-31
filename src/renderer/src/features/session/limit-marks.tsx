import { Clock01Icon, PauseCircleIcon } from '@hugeicons/core-free-icons'
import type { AgentId } from '@shared/agents'
import { AgentMark } from '@renderer/components/agents/agent-mark'
import { Glyph } from '@renderer/features/shell/glyph'

/** The agent a held session waits for, or stopped with, and which of the two it is. */
export function HoldMark({
  agentId,
  hostId,
  waiting,
}: {
  agentId: AgentId
  hostId: string | null
  waiting: boolean
}) {
  return (
    <span className="ks-limit-hold__mark" aria-hidden="true">
      {/* The badge takes the corner of an added agent's dot; the card names the agent. */}
      <AgentMark agent={agentId} size={24} hostId={hostId} dot={null} />
      <span className="ks-limit-hold__badge">
        <Glyph icon={waiting ? Clock01Icon : PauseCircleIcon} size={12} strokeWidth={2.5} />
      </span>
    </span>
  )
}

/** The account suggested for an explicit retry. */
export function ButtonAgentMark({ agentId, hostId }: { agentId: AgentId; hostId: string | null }) {
  return (
    <span className="ks-limit-faces" aria-hidden="true" data-icon="inline-start">
      <AgentMark agent={agentId} size={15} hostId={hostId} />
    </span>
  )
}
