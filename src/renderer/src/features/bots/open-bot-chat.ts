import type { SessionSummary } from '@shared/agent-host'
import { botHasMoreChats } from '@shared/bot-paging'
import { botChatOfSession, botChats, type BotView } from '@shared/bots'
import { emitAppEvent } from '@renderer/app/events'
import { backTo } from '@renderer/app/history'
import { withAutomaticNavigation } from '@renderer/app/navigation-context'
import { toast } from '@renderer/components/ui/toast'
import { artifactHost, botHost, botKey, errorMessage, hostOfBotKey } from '@renderer/lib/host'
import { hostOfPath, hostPath } from '@renderer/lib/host-paths'
import { i18n } from '@renderer/lib/i18n'
import { useArtifactsStore } from '@renderer/stores/artifacts'
import { shownBotChat } from '@renderer/stores/bot-chat-views'
import { ensureBotChat } from '@renderer/stores/bot-pages'
import { openBotArtifactPreview } from '@renderer/stores/bot-panel'
import { botMissing, useBotsStore } from '@renderer/stores/bots'
import { revealMessage } from '@renderer/stores/reveal'
import { useSessionsStore } from '@renderer/stores/sessions'
import {
  guardViewChange,
  notifySessionOpenedAgain,
  openArtifactTab,
  openBot,
  openSession,
  shownBotId,
  useViewStore,
} from '@renderer/stores/view'

// Clear failed older-chat loads when leaving a Bot's page or reopening it without a target chat.
// In-flight loads remain active and settle when their request finishes or times out.
useViewStore.subscribe((state, prev) => {
  if (state.main === prev.main) return
  const clearFailed = (botId: string) => {
    const cur = useBotsStore.getState().loadingChat[botId]
    if (cur?.status === 'failed') useBotsStore.getState().clearLoadingChat(botId, cur.seq)
  }
  if (prev.main.kind === 'bot') clearFailed(prev.main.botId)
  if (state.main.kind === 'bot') clearFailed(state.main.botId)
})

function notifyUnavailableBotChat(archived: boolean): void {
  toast(i18n.t(archived ? 'bots:chats.chatArchived' : 'bots:chats.chatMissing'), undefined, {
    tone: 'info',
  })
}

/**
 * Selects the unarchived chat owning `sessionId` inside `botId` when present. A chat the Bot's view
 * leaves out is selected once it is loaded, unless another one was picked meanwhile. If the host
 * answers that the chat is gone or archived, clears the wait, stays on the previous chat (or
 * default if none) without marking it newly opened, and shows a short notice.
 */
export function selectBotChatSession(
  botId: string,
  sessionId: string | null,
  options?: { force?: boolean },
): void {
  const state = useBotsStore.getState()
  const bot = state.byId[botId]
  if (!bot) return
  const chat = botChatOfSession(bot, sessionId)
  if (!chat && sessionId && botHasMoreChats(bot)) {
    const seq = state.beginLoadingChat(botId, sessionId)
    const fail = (error: unknown) => {
      useBotsStore.getState().failLoadingChat(botId, seq, errorMessage(error))
    }
    const run = (attempt: number) => {
      void ensureBotChat(botId, { sessionId }, options).then((outcome) => {
        const now = useBotsStore.getState()
        if (now.loadingChat[botId]?.seq !== seq) return
        const botNow = now.byId[botId]
        if (!botNow) {
          now.clearLoadingChat(botId, seq)
          return
        }
        const found = botChatOfSession(botNow, sessionId)
        if (found && !found.archived) {
          now.showChat(botId, found.id)
          return
        }
        if (outcome === 'stale' && botHasMoreChats(botNow)) {
          if (attempt === 0) {
            run(1)
            return
          }
          now.failLoadingChat(botId, seq)
          return
        }
        withAutomaticNavigation(() => now.clearLoadingChat(botId, seq))
        notifyUnavailableBotChat(Boolean(found?.archived))
      }, fail)
    }
    run(0)
    return
  }
  if (chat && !chat.archived) {
    state.showChat(botId, chat.id)
    return
  }
  if (sessionId) {
    const load = state.loadingChat[botId]
    if (load) withAutomaticNavigation(() => state.clearLoadingChat(botId, load.seq))
    notifyUnavailableBotChat(Boolean(chat?.archived))
    return
  }
  state.showChat(botId, botChats(bot)[0]!.id)
}

/** The Bot whose chat `sessionId` is; a job the assistant handed out asks in the assistant's. */
function botOfChat(sessionId: string | null): BotView | undefined {
  if (!sessionId) return undefined
  return Object.values(useBotsStore.getState().byId).find((bot) => botChatOfSession(bot, sessionId))
}

/**
 * 打开指定 Bot 页面并切换到 `sessionId` 对应的对话（若不存在或已归档则回落到默认对话）；
 * 传入 `entryId` 时同步登记定位目标并在下一帧触发滚动高亮，兼容页面懒加载或刚挂载场景。
 */
export function openBotChat(
  ownerId: string,
  sessionId: string | null,
  entryId: string | null = null,
  options?: { replace?: boolean },
): void {
  const resolve = () => {
    const state = useBotsStore.getState()
    const owner = state.byId[ownerId]
    const bot =
      owner && !botChatOfSession(owner, sessionId) ? (botOfChat(sessionId) ?? owner) : owner
    const botId = bot?.id ?? ownerId
    return { state, bot, botId }
  }
  const initial = resolve()
  const before = useViewStore.getState()
  const missing = botMissing(initial.state, initial.botId)
  const leavesMain = missing
    ? Boolean(sessionId && (before.main.kind !== 'session' || before.main.sessionId !== sessionId))
    : before.main.kind !== 'bot' || before.main.botId !== initial.botId || before.botManage !== null

  guardViewChange(
    () => {
      const { state, bot, botId } = resolve()
      const chat = bot ? botChatOfSession(bot, sessionId) : null
      const shown = chat && !chat.archived ? chat : null
      if (botMissing(state, botId)) {
        // Some entry points open a chat directly, including the shell promoting a session to a Bot.
        const main = useViewStore.getState().main
        if (sessionId && (main.kind !== 'session' || main.sessionId !== sessionId)) {
          openSession(sessionId, useSessionsStore.getState().byId[sessionId]?.projectPath ?? '')
        }
      } else {
        const unavailable = Boolean(
          sessionId && bot && (chat?.archived || (!chat && !botHasMoreChats(bot))),
        )
        selectBotChatSession(botId, sessionId)
        if (unavailable) withAutomaticNavigation(() => openBot(botId, options))
        else openBot(botId, options)
      }
      const loading = !chat && bot && botHasMoreChats(bot) ? sessionId : null
      const target = shown?.sessionId ?? loading ?? bot?.mainSessionId ?? sessionId ?? null
      if (target && entryId) {
        revealMessage({ sessionId: target, entryId, pos: null })
        requestAnimationFrame(() =>
          emitAppEvent({ kind: 'reveal-entry', sessionId: target, entryId }),
        )
      }
    },
    { leavesMain },
  )
}

type SessionHome = Pick<SessionSummary, 'id' | 'projectPath' | 'origin' | 'archivedAt' | 'bot'>

/** The Bot whose workbench shows this session: an unarchived chat with the Bot itself. */
export function botOfChatSession(
  session: Pick<SessionHome, 'origin' | 'archivedAt' | 'bot' | 'projectPath'>,
): string | null {
  if (session.origin !== 'bot_main' || session.archivedAt || !session.bot?.botId) return null
  const sessionHostId = hostOfPath(session.projectPath)
  const botId =
    hostOfBotKey(session.bot.botId) === null &&
    sessionHostId !== null &&
    session.bot.homeHostId == null
      ? botKey(sessionHostId, session.bot.botId)
      : session.bot.botId
  return botMissing(useBotsStore.getState(), botId) ? null : botId
}

/** Opens a session where it lives: a Bot's chat in the Bot's workbench, any other as a session. */
export function openSessionHome(session: SessionHome): void {
  const botId = botOfChatSession(session)
  if (botId) openBotChat(botId, session.id)
  else openSession(session.id, session.projectPath)
}

/** Goes back to a session where it lives, as a step back when that is where the step before leads. */
export function backToSession(session: SessionHome): void {
  const botId = botOfChatSession(session)
  if (!botId) {
    backTo({ kind: 'session', sessionId: session.id }, () => openSessionHome(session))
    return
  }
  const before = useViewStore.getState()
  const leavesMain =
    before.main.kind !== 'bot' || before.main.botId !== botId || before.botManage !== null
  guardViewChange(
    () => {
      backTo({ kind: 'bot', botId }, () => openSessionHome(session))
      // The step back shows the Bot on whichever chat it showed last.
      selectBotChatSession(botId, session.id)
    },
    { leavesMain },
  )
}

/** Opens a session where it lives, with the artifact open beside its thread. */
export function openSessionWithArtifact(session: SessionHome, id: string): void {
  const botId = botOfChatSession(session)
  const before = useViewStore.getState()
  const leavesMain = botId
    ? before.main.kind !== 'bot' || before.main.botId !== botId || before.botManage !== null
    : before.main.kind !== 'session' || before.main.sessionId !== session.id
  guardViewChange(
    () => {
      openSessionHome(session)
      openArtifactTab(session.id, id)
      if (botId) {
        const { list, deleted } = useArtifactsStore.getState()
        const art = list?.find((item) => item.id === id) ?? deleted?.find((item) => item.id === id)
        const artHost = artifactHost(id)
        const botHome = useBotsStore.getState().homes[botId] ?? botHost(botId)
        openBotArtifactPreview({
          botId,
          artifactId: id,
          title: art?.title,
          hostId: artHost && artHost === botHome ? null : artHost,
          sessionId: session.id,
          projectPath: art?.project ?? (session.projectPath ? hostPath(session.projectPath) : null),
        })
      }
    },
    { leavesMain },
  )
}

/**
 * User-initiated selection of a Bot chat from a tab, chat menu, or sidebar row. If that chat is
 * already shown in front (for example after an automatic fallback), notifies the open-again
 * listener so a manual unread mark clears just like re-clicking an open session.
 */
export function pickBotChat(botId: string, chatId: string, options?: { open?: boolean }): void {
  const beforeView = useViewStore.getState()
  const beforeBots = useBotsStore.getState()
  const alreadyInFront =
    shownBotId(beforeView) === botId && shownBotChat(beforeBots, botId).chatId === chatId
  const bot = beforeBots.byId[botId]
  const chat = bot ? botChats(bot).find((item) => item.id === chatId) : undefined
  beforeBots.showChat(botId, chatId)
  if (options?.open) openBot(botId)
  if (alreadyInFront && chat?.sessionId) {
    notifySessionOpenedAgain(chat.sessionId)
  }
}
