import { create } from 'zustand'
import type { AgentId, SessionProviderView } from '@shared/thread'
import type { OptionValues } from '@renderer/stores/agent-options'

/** Target role selected for the next turn during a session switch. */
export interface PendingRoleChange {
  ref: string
  title: string
}

/** Another agent (or role) picked to take a session over from its next message, until that message goes. */
export interface PendingSwitch {
  agentId: AgentId
  /** The values chosen for it in the menu; the rest come from its remembered values. */
  values: OptionValues
  /** It reads the earlier conversation and summarizes it before carrying on. */
  summarize: boolean
  /** Target model provider across incompatible handoffs (null switches back to official sign-in). */
  provider?: SessionProviderView | null
  /** Target role for the next turn: omitted keeps the session role, object enters/switches, null exits. */
  role?: PendingRoleChange | null
  /** Title of the role being exited when `role === null`, shown in the pending switch strip. */
  prevRoleTitle?: string
}

/** A message on its way to whoever takes the session over, until the session has it. */
export interface Handover {
  /** The agent, role or provider taking over, as the composer names it. */
  to: string
  /** When the message went. */
  at: number
}

interface AgentSwitchStore {
  /** By session id. */
  pending: Record<string, PendingSwitch>
  /** By session id. */
  handovers: Record<string, Handover>
}

export const useAgentSwitchStore = create<AgentSwitchStore>(() => ({ pending: {}, handovers: {} }))

export function setPendingSwitch(sessionId: string, next: PendingSwitch | null): void {
  useAgentSwitchStore.setState((s) => {
    const pending = { ...s.pending }
    if (next) pending[sessionId] = next
    else delete pending[sessionId]
    return { pending }
  })
}

export function updatePendingSwitch(sessionId: string, changes: Partial<PendingSwitch>): void {
  const current = useAgentSwitchStore.getState().pending[sessionId]
  if (current) setPendingSwitch(sessionId, { ...current, ...changes })
}

export function startHandover(sessionId: string, to: string): void {
  useAgentSwitchStore.setState((s) => ({
    handovers: { ...s.handovers, [sessionId]: { to, at: Date.now() } },
  }))
}

export function endHandover(sessionId: string): void {
  useAgentSwitchStore.setState((s) => {
    if (!(sessionId in s.handovers)) return s
    const handovers = { ...s.handovers }
    delete handovers[sessionId]
    return { handovers }
  })
}
