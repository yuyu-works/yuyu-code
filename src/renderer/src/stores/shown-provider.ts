import { create } from 'zustand'
import type { AgentId } from '@shared/thread'

/** The custom provider a composer shows; null on the agent's own sign-in. */
export interface ShownProvider {
  providerId: string | null
}

/** The agent a New session would start and the custom provider it would start on. */
export interface DraftProvider extends ShownProvider {
  hostId: string | null
  agentId: AgentId
}

/**
 * The provider each composer shows, so the sidebar ring follows the same one: a session's with a
 * switch still on its way, and a New session's pick before it is sent. Absent while no composer
 * shows it.
 */
interface ShownProviderStore {
  /** By session id. */
  sessions: Record<string, ShownProvider>
  /** By the id of the pane New session is in. */
  drafts: Record<string, DraftProvider>
}

export const useShownProviderStore = create<ShownProviderStore>(() => ({
  sessions: {},
  drafts: {},
}))

/** Shows a session's provider until the returned function takes it back. */
export function showSessionProvider(sessionId: string, providerId: string | null): () => void {
  const shown: ShownProvider = { providerId }
  useShownProviderStore.setState((s) => ({ sessions: { ...s.sessions, [sessionId]: shown } }))
  return () =>
    useShownProviderStore.setState((s) => {
      // Another composer may show the session since.
      if (s.sessions[sessionId] !== shown) return s
      const sessions = { ...s.sessions }
      delete sessions[sessionId]
      return { sessions }
    })
}

/** Shows what a New session in a pane would start on until the returned function takes it back. */
export function showDraftProvider(paneId: string, draft: DraftProvider): () => void {
  useShownProviderStore.setState((s) => ({ drafts: { ...s.drafts, [paneId]: draft } }))
  return () =>
    useShownProviderStore.setState((s) => {
      if (s.drafts[paneId] !== draft) return s
      const drafts = { ...s.drafts }
      delete drafts[paneId]
      return { drafts }
    })
}
