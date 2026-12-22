import type { SessionSummary } from '@shared/agent-host'
import { botChats, type BotChat, type BotView } from '@shared/bots'
import { resolveEffectiveProvider } from '@shared/provider-switch-policy'
import type { AgentId, SessionProviderView, SessionView } from '@shared/thread'
import { hostOfPath } from '@renderer/lib/host-paths'
import type { PendingSwitch } from '@renderer/stores/agent-switch'
import type { PendingSession } from '@renderer/stores/pending-sessions'
import type { MainView } from '@renderer/stores/view'

/** Target agent for the sidebar PlanRing and whether the current view targets an agent. */
export interface ShownAgentTarget {
  hasAgent: boolean
  agent: { hostId: string | null; agentId: AgentId } | null
  /**
   * The custom third-party API provider the viewed session or started Bot chat is routed to; null
   * on the agent's own sign-in. A New session or unsent Bot chat leaves it to the caller.
   */
  provider: SessionProviderView | null
}

/** Active Bot chat target and associated session or empty-chat draft identifier. */
export interface BotShownChatTarget {
  /** Currently active non-archived chat, or null when no open chat exists. */
  activeChat: BotChat | null
  /**
   * Session ID to subscribe to:
   * - Uses activeChat.sessionId strictly when activeChat exists (null for an unsent empty chat,
   *   never falling back to bot.mainSessionId).
   * - Falls back to bot.mainSessionId only when no activeChat exists.
   */
  sessionId: string | null
  /** Active chat ID when it is an unsent empty chat (used to read emptyStart draft config). */
  emptyChatId: string | null
}

/** Resolves the active Bot chat and its associated session ID or empty-chat ID. */
export function resolveBotShownChat(
  bot: Pick<BotView, 'chats' | 'mainSessionId' | 'defaultChatId' | 'createdAt'> | undefined,
  shownChatId: string | null,
): BotShownChatTarget {
  if (!bot) return { activeChat: null, sessionId: null, emptyChatId: null }
  const openChats = botChats(bot).filter((chat) => !chat.archived)
  const activeChat = openChats.find((item) => item.id === shownChatId) ?? openChats[0] ?? null
  if (activeChat) {
    return {
      activeChat,
      sessionId: activeChat.sessionId,
      emptyChatId: activeChat.sessionId === null ? activeChat.id : null,
    }
  }
  return {
    activeChat: null,
    sessionId: bot.mainSessionId ?? null,
    emptyChatId: null,
  }
}

/** Resolves the session ID to subscribe to for the current main view. */
export function resolveShownSessionId(
  main: MainView,
  botChat: Pick<BotShownChatTarget, 'sessionId'>,
): string | null {
  if (main.kind === 'session') return main.sessionId
  if (main.kind === 'bot') return botChat.sessionId
  return null
}

export interface ResolveShownAgentInput {
  main: MainView
  /** The host New session in focus starts on, as its screen resolves it. */
  newSessionHostId?: string | null
  /** The session New session in focus is starting with its first message. */
  startingSession?: Pick<PendingSession, 'agentId' | 'hostId'> | null
  bot?: Pick<BotView, 'agentId'>
  /** Resolved home host for the active Bot (combining useBotsStore.homes and botHost fallback). */
  botHostId?: string | null
  /** Active Bot chat resolution. */
  botChat?: Pick<BotShownChatTarget, 'activeChat'>
  /** Draft agent override chosen in useBotsStore.emptyStart for an unsent Bot chat. */
  botEmptyAgentId?: AgentId | null
  /** Summary record for the viewed session or started Bot chat. */
  summary?: Pick<SessionSummary, 'agentId' | 'projectPath' | 'provider'>
  /** Live thread session state for the viewed session or started Bot chat. */
  threadSession?: Pick<SessionView, 'agentId' | 'projectPath' | 'provider' | 'pendingProvider'>
  /** Legacy pending agent ID override. */
  pendingAgentId?: AgentId | null
  /** Pending agent switch staged in the composer for the viewed session. */
  pendingSwitch?: Pick<PendingSwitch, 'agentId' | 'provider'> | null
}

function resolveSessionActiveProvider(
  pendingSwitch: Pick<PendingSwitch, 'agentId' | 'provider'> | null | undefined,
  sessionAgentId: AgentId | undefined,
  threadSession: Pick<SessionView, 'provider' | 'pendingProvider'> | undefined,
  summary: Pick<SessionSummary, 'provider'> | undefined,
): SessionProviderView | null {
  const effective = resolveEffectiveProvider({
    optimistic: undefined,
    pendingProvider: threadSession?.pendingProvider,
    localSwitch: null,
    // A live session back on the agent's own sign-in says null, which an older summary must not
    // undo.
    sessionProvider:
      threadSession?.provider === undefined ? summary?.provider : threadSession.provider,
  })
  if (pendingSwitch) {
    if (pendingSwitch.provider !== undefined) return pendingSwitch.provider
    return sessionAgentId && pendingSwitch.agentId === sessionAgentId ? effective : null
  }
  return effective
}

/**
 * Resolves the target agent for the sidebar PlanRing from the current main view:
 * 1. Session: prioritizes pending agent switch, then live thread session, then session summary.
 * 2. Bot: uses empty-chat draft agent for unsent chats, else pending switch / live session / bot.
 * 3. New session: uses the session it is starting, else the selected agent and target host.
 * 4. Other pages: returns hasAgent = false so PlanRing falls back to its kept global card.
 */
export function resolveShownAgent(input: ResolveShownAgentInput): ShownAgentTarget {
  const {
    main,
    newSessionHostId = null,
    startingSession = null,
    bot,
    botHostId = null,
    botChat,
    botEmptyAgentId = null,
    summary,
    threadSession,
    pendingAgentId = null,
    pendingSwitch = null,
  } = input

  const resolvedPendingAgentId = pendingSwitch?.agentId ?? pendingAgentId

  if (main.kind === 'session') {
    const project = threadSession?.projectPath ?? summary?.projectPath
    const sessionAgentId = threadSession?.agentId ?? summary?.agentId
    const agentId = resolvedPendingAgentId ?? sessionAgentId
    if (!agentId || project === undefined) {
      return { hasAgent: true, agent: null, provider: null }
    }
    const provider = resolveSessionActiveProvider(
      pendingSwitch,
      sessionAgentId,
      threadSession,
      summary,
    )
    return {
      hasAgent: true,
      agent: {
        hostId: hostOfPath(project),
        agentId,
      },
      provider,
    }
  }

  if (main.kind === 'bot') {
    if (!bot) return { hasAgent: true, agent: null, provider: null }
    if (botChat?.activeChat && botChat.activeChat.sessionId === null) {
      return {
        hasAgent: true,
        agent: {
          hostId: botHostId,
          agentId: botEmptyAgentId ?? bot.agentId,
        },
        provider: null,
      }
    }
    const project = threadSession?.projectPath ?? summary?.projectPath
    const sessionAgentId = threadSession?.agentId ?? summary?.agentId
    const provider = resolveSessionActiveProvider(
      pendingSwitch,
      sessionAgentId,
      threadSession,
      summary,
    )
    if (project !== undefined && sessionAgentId) {
      return {
        hasAgent: true,
        agent: {
          hostId: hostOfPath(project),
          agentId: resolvedPendingAgentId ?? sessionAgentId,
        },
        provider,
      }
    }
    return {
      hasAgent: true,
      agent: {
        hostId: botHostId,
        agentId: resolvedPendingAgentId ?? bot.agentId,
      },
      provider,
    }
  }

  if (main.kind === 'new') {
    if (startingSession) {
      const { hostId = null, agentId } = startingSession
      return { hasAgent: true, agent: { hostId, agentId }, provider: null }
    }
    if (!main.agentId) return { hasAgent: true, agent: null, provider: null }
    return {
      hasAgent: true,
      agent: { hostId: newSessionHostId, agentId: main.agentId },
      provider: null,
    }
  }

  return { hasAgent: false, agent: null, provider: null }
}
