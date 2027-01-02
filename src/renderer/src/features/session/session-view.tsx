import {
  useCallback,
  useEffect,
  useMemo,
  useRef,
  useState,
  type CSSProperties,
  type ReactNode,
  type RefObject,
} from 'react'
import { useTranslation } from 'react-i18next'
import { useShallow } from 'zustand/react/shallow'
import { isActivelyRunning, type SessionSummary } from '@shared/agent-host'
import { isLeftBotChat } from '@shared/bots'
import { isWorktreeUnreadable } from '@shared/git'
import { explicitHostOfProjectPath, hostOfSessionKey } from '@shared/session-keys'
import type { AgentId } from '@shared/thread'
import { turnEndAnnouncement } from '@shared/turn-phase' // yuyu: include same-frame retries
import { useBotWorkReadOnly } from '@renderer/stores/bots'
import { retrySession } from '@renderer/app/actions'
import { onAppEvent } from '@renderer/app/events'
import { SurfaceLight } from '@renderer/components/control/surface-light'
import { lazyPart, lazySoon } from '@renderer/components/lazy-part'
import { PartBoundary } from '@renderer/components/part-boundary'
import { PausedTitle } from '@renderer/components/paused-title'
import { useToastFloor } from '@renderer/components/ui/toast'
import { ProjectFileRefsProvider, useBotGrantedFileRoots } from '@renderer/features/files/file-refs'
import { sessionWorkspaceRoots } from '@renderer/features/files/multi-root'
import { missingProgram } from '@renderer/features/agents/harness-problem'
import { harnessAtFault } from '@renderer/features/agents/problem-fix'
import { openHostSettings } from '@renderer/features/settings/host-sections'
import { FloatingBoardStage } from '@renderer/features/board/floating-board-stage'
import { ClosePaneButton } from '@renderer/features/shell/header-tools'
import { usePhoneWindow } from '@renderer/features/shell/narrow'
import { SHEET_INSIDE_RADIUS } from '@renderer/features/shell/sheet'
import { BarGroup, BarRoom, TopBar } from '@renderer/features/shell/top-bar'
import { useSideChat } from '@renderer/features/side-window/side-context'
import { useLoadedSides } from '@renderer/features/side-window/use-sides'
import { EachVisit, VisitPresence } from '@renderer/features/split/each-visit'
import { PaneContext, usePane } from '@renderer/features/split/pane-context'
import { StepSentBack } from '@renderer/features/tasks/step-crumb'
import { BotWorkRetryActions } from './bot-work-retry-actions'
import { ProjectConfigSkippedBanner } from './project-config-banner'
import { RestartBanner } from './restart-banner'
import { useScrollbarGutter } from '@renderer/hooks/use-scrollbar-gutter'
import { errorMessage, host, resolveSessionHost } from '@renderer/lib/host'
import { dispatchGoalAction } from '@renderer/lib/remote-session-compat'
import { scheduleAfterPaintIdle } from '@renderer/lib/idle-defer'
import { isMac, isWeb } from '@renderer/lib/platform'
import { usesModelProviders } from '@renderer/features/agents/readiness'
import { useMissingCopy } from '@renderer/features/settings/harness-install'
import { agentName, agentsOn, isAgentRemoved, useAgentsStore } from '@renderer/stores/agents'
import { openBotSwarm } from '@renderer/stores/bot-panel'
import { ensureFiles, ensureFreshFiles, keepFilesFresh, refreshFiles } from '@renderer/stores/files'
import { hostPaired, isAway, useHostsStore, useOtherHost } from '@renderer/stores/hosts'
import {
  findProjectForSession,
  isProjectArchived,
  useProjectsStore,
} from '@renderer/stores/projects'
import { hydrateSessionSummaryResult } from '@renderer/stores/archived-sessions'
import { hostOfSession, sessionArchived, useSessionsStore } from '@renderer/stores/sessions'
import { canAskBotAside, useSidesStore, useSideWindow } from '@renderer/stores/sides'
import { useHostSshState } from '@renderer/stores/ssh-vault'
import { prefersReducedMotion } from '@renderer/stores/settings'
import { focusSession, reloadSession, useThreadsStore } from '@renderer/stores/threads'
import { pageIsKept, useKeptPage } from '@renderer/stores/kept-page'
import {
  isFloatingBoardOpen,
  openAgentSettings,
  openHarnessSettings,
  addSideTab,
  shownPanel,
  toggleSidePane,
  useViewStore,
} from '@renderer/stores/view'
import { resolveSwarmWorkerBarMode } from '@renderer/features/swarm/swarm-model'
import { markSwarmAutoRevealed, useSwarmUiStore } from '@renderer/features/swarm/swarm-store'
import { SwarmWorkerKilledBar } from '@renderer/features/swarm/swarm-worker-bar'
import { DropOverlay } from './attachments/drop-overlay'
import { useFileDrop } from './attachments/use-file-drop'
import { cancelTurnWithRestore, syncSessionStopping } from './composer/cancel-restore'
import { Composer } from './composer/composer'
import { readDraft } from './composer/drafts'
import { ExtensionStatusBar, ExtensionWidgets } from './extension-ui'
import { InterruptedRow } from './interrupted-row'
import { preloadRenderers, useRenderersReady } from './markdown/preload'
import { LinkSessionContext } from './open-link'
import { SessionHeader } from './session-header'
import {
  AccountMovedRow,
  ActionErrorRow,
  AgentGoneRow,
  FailedRow,
  ProgramGoneRow,
  SignInRow,
} from './session-state-row'
import { ComposerTray } from './composer-tray'
import { isSessionOverlayOpen } from './session-overlay'
import {
  ArchivedComposer,
  ArchivedProjectComposer,
  ColumnScroller,
  ComposerPlaceholder,
  FailedState,
  HostAway,
  LeftBotChatComposer,
  StartingAgent,
  ThreadSkeleton,
} from './session-states'
import { SignIn } from './sign-in'
import { StaleRow } from './stale-row'
import { BotWorkBar } from './bot-work-bar'
import { SubagentBar } from './subagent-bar'
import { ThreadWidthGrips } from './thread-width-grips'
import { isPlainEscapeEvent } from '@shared/shortcuts'
import { handleStopSessionKey, resetStopSessionArm } from './stop-session-shortcut'
import { awaitsAnswer } from './turn-phase'
import { useSessionView } from './use-thread'
import { useWaitingPause } from './use-waiting-pause'
import { firstWaiting, pressWaitingCard } from './waiting-card'
import { sessionFolder } from '@renderer/lib/session-folder'
import { WorktreeGoneComposer, WorktreeState } from './worktree/worktree-state'

const RecordNotice = lazySoon(() =>
  import('@renderer/features/tasks/record-notice').then((module) => ({
    default: module.RecordNotice,
  })),
)

// Remember idle preloads too, so a warm session skips the skeleton on its first render.
let threadSettled = false
const Thread = lazySoon(async () => {
  try {
    return { default: (await import('./thread')).Thread }
  } finally {
    threadSettled = true
  }
})

/** A session: its thread, and the composer or the subagent bar under it. */
export function SessionView({
  sessionId,
  header,
  archivedBar,
  awayBar,
  lockedBar,
  composer,
  composerLine,
  embedded = false,
  blank,
}: {
  sessionId: string
  /** A top bar of the page that holds the session, such as a Bot's, in place of its own. */
  header?: ReactNode
  /** Optional custom footer replacing the default ArchivedComposer when viewing archived sessions. */
  archivedBar?: ReactNode
  /** What the composer's place says while the session's host is offline, in place of the default. */
  awayBar?: ReactNode
  /** The composer's place while the page holding the session takes no messages, such as a paused Bot's. */
  lockedBar?: ReactNode
  /** A composer of the page that holds the session, such as an external Bot's, in place of its own. */
  composer?: ReactNode
  /** What the empty composer says there, in place of its own line. */
  composerLine?: string
  /** Compact mode when embedded inside a secondary workbench pane (e.g. TaskInspector). */
  embedded?: boolean
  /** What stands in for the thread before the first message, in a side chat's window. */
  blank?: ReactNode
}) {
  const { t } = useTranslation('session')
  const pane = usePane()
  const summary = useSessionsStore((s) => s.byId[sessionId])
  const embeddedHostId = hostOfSessionKey(sessionId)
  const paneHostId =
    embeddedHostId !== null
      ? embeddedHostId
      : pane?.view.kind === 'session' && pane.view.sessionId === sessionId
        ? explicitHostOfProjectPath(pane.view.projectPath)
        : undefined
  const targetHostId = paneHostId !== undefined ? paneHostId : resolveSessionHost(sessionId)
  const targetRemoteHost = useOtherHost(typeof targetHostId === 'string' ? targetHostId : null)
  const paired = useHostsStore((s) => hostPaired(s, targetHostId ?? null))
  const waitingForHost =
    paired === null || (paired === true && targetRemoteHost?.connection.state === 'connecting')
  const baseHydrationKey = `${paired}\0${targetRemoteHost?.connection.state ?? ''}\0${paneHostId ?? ''}\0${sessionId}`
  const [retry, setRetry] = useState<{ key: string; count: number }>({
    key: baseHydrationKey,
    count: 0,
  })
  const retryCount = retry.key === baseHydrationKey ? retry.count : 0
  const hydrationKey = `${baseHydrationKey}\0${retryCount}`
  const [hydration, setHydration] = useState<
    | { key: string; status: 'not_found' }
    | { key: string; status: 'error'; error: string; code?: 'host_unknown' | 'host_unpaired' }
    | null
  >(null)
  useEffect(() => {
    if (summary || waitingForHost) return
    let active = true
    void hydrateSessionSummaryResult(sessionId, paneHostId, {
      includeFamily: true,
      // Explicitly viewing or retrying a session must never be blocked by a prior negative cache.
      force: true,
    }).then((result) => {
      if (!active) return
      if (result.status === 'error') {
        setHydration({
          key: hydrationKey,
          status: 'error',
          error: result.error,
          ...(result.code ? { code: result.code } : {}),
        })
      } else if (result.status === 'not_found' || !useSessionsStore.getState().byId[sessionId]) {
        setHydration({ key: hydrationKey, status: 'not_found' })
      } else {
        setHydration(null)
      }
    })
    return () => {
      active = false
    }
  }, [summary, waitingForHost, sessionId, paneHostId, retryCount, hydrationKey])
  if (!summary) {
    const settled = hydration?.key === hydrationKey ? hydration : null
    const triggerRetry = () =>
      setRetry((prev) => ({
        key: baseHydrationKey,
        count: prev.key === baseHydrationKey ? prev.count + 1 : 1,
      }))
    const hostLabel = targetRemoteHost?.name ?? null
    const failure =
      settled?.status === 'not_found'
        ? {
            title: t('view.sessionNotFound'),
            message: hostLabel
              ? t('view.sessionNotFoundOnHost', { host: hostLabel })
              : t('view.sessionNotFoundBody'),
          }
        : settled?.status === 'error'
          ? settled.code === 'host_unpaired'
            ? { title: t('view.hostUnpairedTitle'), message: t('view.hostUnpairedBody') }
            : settled.code === 'host_unknown'
              ? {
                  title: t('view.hostUnknownTitle'),
                  message: t('view.hostUnknownBody'),
                }
              : {
                  title: t('view.couldntOpen'),
                  message: settled.error.trim() || t('view.hostSilent'),
                }
          : null
    return (
      <div className="ks-session flex h-full min-h-0 flex-col">
        {header !== undefined ? (
          header
        ) : embedded ? null : (
          <TopBar cornered={pane?.cornered}>
            <BarRoom />
            <BarGroup className="kp-bar-tools">
              <ClosePaneButton />
            </BarGroup>
          </TopBar>
        )}
        <ColumnScroller>
          {failure ? (
            <div
              className={
                embedded ? 'mx-auto w-full px-3 pt-4' : 'ks-thread__column mx-auto w-full px-8 pt-8'
              }
            >
              <FailedState
                title={failure.title}
                message={failure.message}
                onRetry={triggerRetry}
                report={
                  targetHostId !== undefined
                    ? { hostId: targetHostId, sessionId }
                    : { hostId: null }
                }
              />
            </div>
          ) : (
            <ThreadSkeleton />
          )}
        </ColumnScroller>
      </div>
    )
  }
  return (
    <SessionBody
      summary={summary}
      header={header}
      archivedBar={archivedBar}
      awayBar={awayBar}
      lockedBar={lockedBar}
      composer={composer}
      composerLine={composerLine}
      embedded={embedded}
      blank={blank}
    />
  )
}

function SessionBody({
  summary,
  header,
  archivedBar,
  awayBar,
  lockedBar,
  composer,
  composerLine,
  embedded,
  blank,
}: {
  summary: SessionSummary
  header?: ReactNode
  archivedBar?: ReactNode
  awayBar?: ReactNode
  lockedBar?: ReactNode
  composer?: ReactNode
  composerLine?: string
  embedded: boolean
  blank?: ReactNode
}) {
  const { t } = useTranslation(['session', 'common', 'control'])
  const sessionId = summary.id
  const replicaStatus = useThreadsStore((s) => s.replicas[sessionId]?.status ?? 'loading')
  const replicaError = useThreadsStore((s) => s.replicas[sessionId]?.error ?? null)
  const keptPage = useKeptPage(sessionId)
  // What this computer kept shows until the host answers, and only a failure to is told.
  const showsKept = useThreadsStore(
    (s) => pageIsKept(sessionId, s) && s.replicas[sessionId]?.status === 'loading',
  )
  const empty = useThreadsStore((s) => (s.replicas[sessionId]?.state?.order.length ?? 0) === 0)
  const session = useSessionView(sessionId)
  const [threadReady, setThreadReady] = useState(() => threadSettled)
  const renderersReady = useRenderersReady() && threadReady
  const hostId = hostOfSession(summary)
  const name = agentName(summary.agentId, hostId)
  const agentRemoved = useAgentsStore((s) => isAgentRemoved(s, summary.agentId, hostId))
  const agentStatus = useAgentsStore((s) => agentsOn(s, hostId).byId[summary.agentId])
  const missingCopy = useMissingCopy(summary.agentId, hostId)
  const movedTo = agentStatus?.movedAccounts?.to
  const movedToName = useAgentsStore(
    (s) => (movedTo && agentsOn(s, hostId).byId[movedTo]?.harnessName) || movedTo,
  )
  const agentOff = useAgentsStore(
    (s) => agentsOn(s, hostId).byId[summary.agentId]?.disabled === true,
  )
  const sessionIsArchived = useSessionsStore((s) => sessionArchived(s.byId, sessionId))
  const archivedProject = useProjectsStore((s) => {
    if (summary.scratch) return null
    const owner = findProjectForSession(s.projects, summary)
    return owner && isProjectArchived(owner) ? owner : null
  })
  const archived = sessionIsArchived || archivedProject !== null
  const otherHost = useOtherHost(hostId)
  // Its host is offline: what the thread showed stays, and nothing goes to it.
  const away = otherHost && isAway(otherHost.connection) ? otherHost : null
  // It holds the computer: the composer carries the label, and while the agent has the app and
  // the Computer pane is closed, the light runs along the column's edges.
  const computer = !!session?.computer && !archived && !away
  const paneShown = useViewStore(
    (s) => shownPanel(s) === sessionId && s.sidePane[sessionId] === 'computer',
  )
  const lit =
    computer && session?.computer?.control !== 'you' && !session?.computer?.ask && !paneShown
  // The Computer tab joins the side panel's row by itself once the session uses this computer.
  const isBotMain = summary.origin === 'bot_main'
  const computerTab = computer && !isWeb && hostId === null && !isBotMain
  useEffect(() => {
    if (computerTab) addSideTab(sessionId, 'computer')
  }, [computerTab, sessionId])

  useEffect(() => {
    preloadRenderers()
    // On failure let the lazy part retry and surface any error.
    const ready = (): void => setThreadReady(true)
    void Thread.preload().then(ready, ready)
    void focusSession(sessionId)
  }, [sessionId])

  const folder = sessionFolder(summary)
  const workspaceFolders = useProjectsStore(
    useShallow((s) => sessionWorkspaceRoots(folder, summary, s.projects)),
  )
  const botGrantedFolders = useBotGrantedFileRoots(summary, hostId)
  const workspaceRootsKey = workspaceFolders.join('\0')

  const [actionError, setActionError] = useState<string | null>(null)
  const gutter = useScrollbarGutter()
  const status = session?.status ?? summary.status
  // Idle-waiting on background tasks keeps the underlying prompt open, but the thread and
  // composer present as stopped (matching Claude Code between turns with background work).
  const waitingBackground =
    status === 'running' &&
    (session ? session.waitingBackground === true : summary.phase === 'waiting_background')
  const running = (status === 'running' && !waitingBackground) || status === 'awaiting_permission'
  // Keep every active workspace root's file index fresh while this session is shown, even when
  // the Files pane is closed, so newly generated reply file links resolve and expose context menus.
  // Register live tracking immediately, but defer initial `files.list` / freshness hydration until
  // after first paint + idle so switching sessions never fights the opening frame for IPC or CPU.
  useEffect(() => {
    const roots = workspaceRootsKey.split('\0').filter(Boolean)
    const stops = roots.map((root) => keepFilesFresh(root, { deferInitial: true }))
    return () => {
      for (const stop of stops) stop()
    }
  }, [workspaceRootsKey])

  const wasRunningRef = useRef(false)
  useEffect(() => {
    const roots = workspaceRootsKey.split('\0').filter(Boolean)
    const turnEnded = wasRunningRef.current && !running
    wasRunningRef.current = running
    if (roots.length === 0) return
    if (turnEnded) {
      for (const root of roots) refreshFiles(root)
      return
    }
    return scheduleAfterPaintIdle(() => {
      for (const root of roots) {
        if (running) ensureFiles(root)
        else ensureFreshFiles(root)
      }
    })
  }, [workspaceRootsKey, running])
  const fail = useCallback((e: unknown) => setActionError(errorMessage(e)), [])
  // Settings › Agents of the host the agent is on.
  const openAgents = (agentId: AgentId | null) => {
    openHostSettings(hostId)
    openAgentSettings(agentId)
  }
  const isSubagent = summary.origin === 'subagent'
  const isBotWork = useBotWorkReadOnly(summary)
  const swarmMember = session?.subagent?.swarmMember ?? null
  const swarmWorkerMode =
    isSubagent && swarmMember
      ? resolveSwarmWorkerBarMode({ swarmMember, archived, away: Boolean(away) })
      : null
  const swarmDirect = swarmWorkerMode === 'direct'
  const hasOwnSwarm = !isSubagent && Boolean(session?.swarm || summary.swarm)
  const swarmActive = session?.swarm
    ? session.swarm.status === 'active'
    : (summary.swarm?.activeCount ?? 0) > 0
  const botId = summary.bot?.botId ?? null
  const phone = usePhoneWindow()
  // Reveal Swarm on first activation. For Bot chats, only auto-open while Swarm is active so
  // historical completed Swarms do not cover the Bot profile column on visit.
  useEffect(() => {
    if (!hasOwnSwarm) return
    if (isBotMain && !swarmActive) return
    const ui = useSwarmUiStore.getState()
    if (ui.autoRevealed[sessionId] || ui.dismissedAutoOpen[sessionId]) return
    markSwarmAutoRevealed(sessionId)
    addSideTab(sessionId, 'swarm')
    if (!phone && !useViewStore.getState().sidePane[sessionId]) {
      if (isBotMain) openBotSwarm(sessionId, botId)
      else toggleSidePane(sessionId, 'swarm', true)
    }
  }, [hasOwnSwarm, isBotMain, swarmActive, botId, sessionId, phone])
  const interrupted = session
    ? (session.interrupted ?? null)
    : showsKept
      ? null
      : (summary.interrupted ?? null)
  const retry = () => {
    if (pageIsKept(sessionId)) return
    setActionError(null)
    retrySession(sessionId).catch(fail)
  }
  const startOver = () => {
    if (pageIsKept(sessionId)) return
    setActionError(null)
    host('sessions.retry', { sessionId, startOver: true }).catch(fail)
  }

  const pane = usePane()
  const inSide = useSideChat() !== null
  // While the keyboard is in its side chat's window, the keys are for the side chat.
  const besideIt = useSidesStore((s) => s.active !== null) && !inSide
  const focused = (embedded && !inSide) || besideIt ? false : (pane?.focused ?? true)
  const threadPane = useMemo(
    () => (pane && besideIt ? { ...pane, focused: false } : pane),
    [pane, besideIt],
  )
  const sessionRootRef = useRef<HTMLDivElement>(null)
  const composerGutterRef = useRef<HTMLDivElement>(null)
  useToastFloor('composer', composerGutterRef, focused && !inSide)
  usePermissionKeys(sessionId, focused, sessionRootRef)
  const waitingPause = useWaitingPause(sessionId, sessionRootRef)
  useEffect(
    () =>
      onAppEvent((event) => {
        if (event.kind !== 'reveal-entry' || event.sessionId !== sessionId) return
        const root = sessionRootRef.current
        if (!root || root.closest('[inert]')) return
        const selector = `[data-entry-id="${CSS.escape(event.entryId)}"]`
        const scroll = () => {
          const el = root.querySelector<HTMLElement>(selector)
          if (!el) return false
          el.scrollIntoView({
            behavior: prefersReducedMotion() ? 'auto' : 'smooth',
            block: 'center',
          })
          return true
        }
        if (!scroll()) requestAnimationFrame(() => void scroll())
      }),
    [sessionId],
  )
  const drop = useFileDrop(
    session && !archived && (!isSubagent || swarmDirect) && !isBotWork ? sessionId : null,
    status === 'starting',
  )

  // 仅当工作树元数据本身损坏不可读时保持只读；正常已删工作树与分支允许用户发下一条消息自动新建续聊。
  const unreadableWorktree =
    summary.worktree?.state === 'gone' && isWorktreeUnreadable(summary.worktree)

  const { forwards: hostSshForwards } = useHostSshState(hostId)
  const hasSessionSshForwards = hostSshForwards.some((item) => item.sessionId === sessionId)
  const hasPendingInterSession =
    !archived && !away && (session?.pendingInterSession?.length ?? 0) > 0

  // Where the session takes a message, its state is the composer tray's top row.
  const takesMessages =
    !away &&
    (!isSubagent || swarmDirect) &&
    !isBotWork &&
    !sessionIsArchived &&
    !archivedProject &&
    !unreadableWorktree &&
    !!session

  const canCancelTurn =
    !isSubagent || Boolean(session?.subagent?.canCancel || session?.turnStartedAt !== null)
  const turnStartedAt = session?.turnStartedAt ?? null

  useEffect(() => {
    syncSessionStopping(sessionId, running, turnStartedAt)
  }, [sessionId, running, turnStartedAt])

  const activeGoal = summary.goal?.status === 'active' && !away && !sessionIsArchived && !isBotWork

  useEscapeToCancel({
    sessionId,
    running: !!session && running && canCancelTurn,
    activeGoal: !!session && activeGoal && canCancelTurn,
    focused,
    hostId,
    projectPath: folder,
    allowRestore: takesMessages && !lockedBar,
    onError: fail,
    containerRef: sessionRootRef,
  })
  const [switchingWork, setSwitchingWork] = useState(false)
  const switchAction =
    (summary.origin === 'bot_work' || (isBotMain && !away && !archived)) &&
    !lockedBar &&
    !keptPage ? (
      <BotWorkRetryActions
        sessionId={sessionId}
        tray
        retrying={switchingWork}
        onChoose={(switchAgent) => {
          setActionError(null)
          setSwitchingWork(true)
          retrySession(sessionId, { switchAgent })
            .catch(fail)
            .finally(() => setSwitchingWork(false))
        }}
      />
    ) : null
  const programGone = missingProgram(agentStatus)
  // One state at a time, the one that most stands in the way first.
  const stateRow =
    session && replicaStatus !== 'ready' && !showsKept && !away ? (
      <StaleRow
        reason={replicaError}
        error={actionError}
        onRetry={() => {
          setActionError(null)
          void focusSession(sessionId)
        }}
      />
    ) : session && status === 'failed' && movedTo && agentStatus?.movedAccounts?.refused ? (
      <AccountMovedRow
        agent={name}
        to={movedToName ?? movedTo}
        message={session.error?.message ?? t('view.couldNotContinue', { agent: name })}
        error={actionError}
        switchAction={switchAction}
        onRetry={isSubagent || isBotWork || agentRemoved || keptPage ? undefined : retry}
        onOpen={() => {
          openHostSettings(hostId)
          openHarnessSettings(movedTo)
        }}
      />
    ) : session && status === 'failed' && !agentRemoved && agentStatus && programGone ? (
      <ProgramGoneRow
        switchAction={isBotMain ? switchAction : null}
        status={agentStatus}
        hostId={hostId}
        missing={programGone}
        error={actionError}
        onRetry={isSubagent || isBotWork ? undefined : retry}
      />
    ) : session && status === 'failed' ? (
      <FailedRow
        title={t('view.stopped', { agent: name })}
        message={session.error?.message ?? t('view.couldNotContinue', { agent: name })}
        detail={session.error?.detail}
        error={actionError}
        switchAction={switchAction}
        onRetry={isSubagent || isBotWork || agentRemoved || keptPage ? undefined : retry}
        onStartOver={
          session.error?.canStartOver && !isSubagent && !isBotWork && !agentRemoved && !keptPage
            ? startOver
            : undefined
        }
        missingCopy={missingCopy}
        harness={harnessAtFault(agentStatus) ? { status: agentStatus, hostId } : null}
        report={{ hostId: otherHost?.id ?? null, sessionId, agentId: summary.agentId }}
      />
    ) : session &&
      status === 'auth_required' &&
      ((!empty && !agentRemoved) || summary.origin === 'bot_work') ? (
      <SignInRow
        agent={name}
        providerManaged={usesModelProviders(agentStatus)}
        credentialExpired={agentStatus?.credentialExpired === true}
        waits={agentStatus?.signInWaits === true}
        error={actionError}
        switchAction={switchAction}
        onRetry={isSubagent || isBotWork || keptPage ? undefined : retry}
        onSignIn={() => openAgents(summary.agentId)}
      />
    ) : agentRemoved || agentOff ? (
      <AgentGoneRow
        switchAction={isBotMain ? switchAction : null}
        agent={name}
        removed={agentRemoved}
        onOpen={() => openAgents(agentRemoved ? null : summary.agentId)}
      />
    ) : interrupted &&
      !archived &&
      !away &&
      !isSubagent &&
      !isBotWork &&
      !running &&
      status !== 'starting' ? (
      // The rows above win over this one, so only a gone worktree keeps it from continuing.
      <InterruptedRow
        sessionId={sessionId}
        interrupted={interrupted}
        canResume={summary.worktree?.state !== 'gone'}
      />
    ) : summary.worktree &&
      !archived &&
      !isSubagent &&
      !isBotWork &&
      !unreadableWorktree &&
      summary.worktree.state !== 'ready' ? (
      <WorktreeState sessionId={sessionId} worktree={summary.worktree} />
    ) : actionError ? (
      <ActionErrorRow error={actionError} onDismiss={() => setActionError(null)} />
    ) : null

  // Treat null and undefined identically as the default composer so selection actions match it.
  const hasCustomComposer = composer !== null && composer !== undefined
  // Manual restore needs only the summary and can restore the owning project in one step.
  const archivedFooter =
    archivedBar !== undefined ||
    isLeftBotChat(summary) ||
    isSubagent ||
    hasCustomComposer ||
    (summary.autoArchived == null && (!session || archivedProject !== null || unreadableWorktree))

  let body
  if (!session && away) {
    body = (
      <ColumnScroller className="flex items-center justify-center px-6 pb-16">
        <HostAway host={away} />
      </ColumnScroller>
    )
  } else if (!session) {
    body =
      replicaStatus === 'error' ? (
        <ColumnScroller>
          <div className="ks-thread__column mx-auto w-full px-8 pt-8">
            <FailedState
              title={t('view.couldntOpen')}
              message={replicaError ?? t('view.hostSilent')}
              onRetry={() => void reloadSession(sessionId)}
              report={{ hostId: otherHost?.id ?? null, sessionId, agentId: summary.agentId }}
            />
          </div>
        </ColumnScroller>
      ) : (
        // A session that is not live waits for its agent and the whole `session/load` replay; the
        // composer's placeholder says which.
        <ColumnScroller>
          <ThreadSkeleton />
        </ColumnScroller>
      )
  } else if (status === 'auth_required' && empty && !isSubagent && !agentRemoved) {
    body = (
      <ColumnScroller className="flex items-center justify-center">
        <SignIn agentId={summary.agentId} hostId={hostId} panel={summary.id} onRetry={retry} />
      </ColumnScroller>
    )
  } else if (blank && empty && status !== 'failed') {
    body = blank
  } else if (status === 'starting' && empty) {
    body = (
      <ColumnScroller className="flex flex-col">
        <StartingAgent agentId={summary.agentId} hostId={hostId} />
        <ThreadSkeleton className="opacity-70" />
      </ColumnScroller>
    )
  } else if (empty && (status === 'ready' || status === 'closed')) {
    body = (
      <ColumnScroller className="flex items-center justify-center px-6 pb-16">
        {!agentRemoved && (
          <p className="animate-in text-ui text-muted-foreground fade-in animation-duration-(--duration-slow)">
            {t('newSession.whatToWorkOn', { agent: name })}
          </p>
        )}
      </ColumnScroller>
    )
  } else if (!renderersReady) {
    body = (
      <ColumnScroller>
        <ThreadSkeleton />
      </ColumnScroller>
    )
  } else {
    body = (
      <PartBoundary
        fallback={
          <ColumnScroller>
            <ThreadSkeleton />
          </ColumnScroller>
        }
      >
        <Thread
          sessionId={sessionId}
          projectPath={folder}
          agentName={name}
          working={running}
          commenting={
            !!session &&
            !away &&
            !archived &&
            (!isSubagent || swarmDirect) &&
            !unreadableWorktree &&
            !hasCustomComposer
          }
          locked={Boolean(lockedBar)}
        />
        {!embedded && <ThreadWidthGrips gutter={gutter} />}
      </PartBoundary>
    )
  }

  // Sub-agents have no independent board; Bot main chats dock their board in the right side panel.
  const boardHost = !embedded && summary.origin !== 'subagent' && summary.origin !== 'bot_main'
  const floatingBoardOpen = useViewStore((s) => isFloatingBoardOpen(s, sessionId, phone))
  const showFloatingBoard = boardHost && floatingBoardOpen
  const sides =
    !embedded &&
    !isSubagent &&
    !isBotWork &&
    !archived &&
    (isBotMain ? canAskBotAside(session) : header === undefined)

  return (
    <LinkSessionContext value={sessionId}>
      {/* Its size never comes from what it holds, so a change in the thread is laid out from here and
          not from the window down. Once the board's width had been read in container units, that
          restyled the whole thread for every word that changed. */}
      <div
        ref={sessionRootRef}
        data-card-session={sessionId}
        className="ks-session relative flex h-full min-h-0 flex-col [contain:size_layout]"
        data-embedded={embedded || undefined}
        style={embedded ? ({ '--pane-gutter': `${gutter}px` } as CSSProperties) : undefined}
        {...drop.handlers}
        {...waitingPause.handlers}
      >
        {header !== undefined ? (
          header
        ) : embedded ? null : (
          <SessionHeader summary={summary} session={session} />
        )}
        <PaneContext value={threadPane}>
          <FloatingBoardStage
            panel={sessionId}
            enabled={boardHost}
            gutter={gutter}
            composerGutterRef={composerGutterRef}
          >
            <div className="ks-session-stage__main flex min-h-0 min-w-0 flex-1 flex-col">
              <ProjectFileRefsProvider
                projectPath={folder}
                workspaceFolders={workspaceFolders}
                botGrantedFolders={botGrantedFolders.length > 0 ? botGrantedFolders : null}
              >
                {/* The drop zone covers the thread and leaves the composer in view. */}
                <div
                  className="ks-session-stage__body relative flex min-h-0 flex-1 flex-col"
                  data-thread-body={sessionId}
                >
                  {!embedded && (
                    <PartBoundary>
                      <RecordNotice sessionId={sessionId} />
                    </PartBoundary>
                  )}
                  {summary.task && <StepSentBack summary={summary} />}
                  {!archived && !away && !sessionIsArchived && !archivedProject && (
                    <ProjectConfigSkippedBanner
                      sessionId={sessionId}
                      skipped={session?.projectConfigSkipped}
                    />
                  )}
                  {!archived && !away && !sessionIsArchived && !archivedProject && (
                    <RestartBanner summary={summary} session={session} />
                  )}
                  {body}
                  <DropOverlay
                    hostId={hostId}
                    shown={drop.over}
                    starting={status === 'starting'}
                    agentName={name}
                  />
                </div>
              </ProjectFileRefsProvider>
              {/* Leaves the width the column's scrollbar and floating rail take, so the composer centres on the thread. */}
              <div
                ref={composerGutterRef}
                className="ks-composer-gutter flex max-h-full min-h-0 shrink flex-col"
                style={{ '--kb-gutter': `${embedded ? 0 : gutter}px` } as CSSProperties}
              >
                <div
                  className={
                    embedded
                      ? 'ks-composer-gutter__inner flex min-h-0 flex-col px-3 pb-3'
                      : 'ks-composer-gutter__inner flex min-h-0 flex-col px-8 pb-6'
                  }
                >
                  <div
                    data-thread-column=""
                    className="ks-composer-column mx-auto flex min-h-0 w-full max-w-(--thread-column) flex-col gap-2"
                  >
                    {!takesMessages &&
                      (stateRow || hasSessionSshForwards || hasPendingInterSession) && (
                        <ComposerTray
                          key={sessionId}
                          alone
                          state={stateRow}
                          session={hasPendingInterSession ? session : undefined}
                          sessionId={sessionId}
                          hostId={hostId}
                        />
                      )}
                    <ExtensionWidgets
                      sessionId={sessionId}
                      placement="aboveEditor"
                      enabled={!!session && !archived && !away}
                    />
                    <div className="flex min-h-0 flex-col">
                      {away ? (
                        (awayBar ?? (session && <HostAway host={away} inline />))
                      ) : lockedBar ? (
                        lockedBar
                      ) : isSubagent && !swarmDirect ? (
                        swarmWorkerMode === 'killed' && swarmMember ? (
                          <SwarmWorkerKilledBar
                            summary={summary}
                            session={session}
                            swarmMember={swarmMember}
                          />
                        ) : (
                          <SubagentBar summary={summary} session={session} />
                        )
                      ) : isBotWork ? (
                        <BotWorkBar summary={summary} />
                      ) : sessionIsArchived && archivedFooter ? (
                        archivedBar !== undefined ? (
                          archivedBar
                        ) : isLeftBotChat(summary) ? (
                          <LeftBotChatComposer bot={summary.bot} />
                        ) : (
                          <ArchivedComposer sessionId={sessionId} />
                        )
                      ) : archivedProject ? (
                        <ArchivedProjectComposer project={archivedProject} />
                      ) : unreadableWorktree ? (
                        // 工作树元数据损坏不可读时保持只读，避免误落回项目主目录。
                        <WorktreeGoneComposer />
                      ) : session ? (
                        // Its menus and its tray, grown upward, open over the thread above it.
                        // Keeping <Composer key={sessionId}> mounted across auto-archive and manual
                        // archive preserves half-typed drafts and prevents scroll/focus jumps.
                        <div className="relative z-10 flex min-h-0 flex-col gap-2 has-aria-expanded:z-20">
                          {sessionIsArchived && summary.autoArchived == null && (
                            <ArchivedComposer key="archived-bar" sessionId={sessionId} />
                          )}
                          {/* An agent removed or turned off: the session goes on with another one. */}
                          {hasCustomComposer ? (
                            composer
                          ) : (
                            <Composer
                              key={sessionId}
                              sessionId={sessionId}
                              agentName={name}
                              mustSwitch={agentRemoved || agentOff}
                              line={composerLine}
                              archivedRestore={sessionIsArchived}
                              swarmWorker={swarmDirect && swarmMember ? swarmMember : undefined}
                              trayState={sessionIsArchived ? null : stateRow}
                              trayAgentId={summary.agentId}
                              trayHostId={hostId}
                              trayShowComputer={computer}
                              trayShowBackground={!showFloatingBoard && !swarmDirect}
                            />
                          )}
                        </div>
                      ) : (
                        <ComposerPlaceholder agentId={summary.agentId} hostId={hostId} />
                      )}
                    </div>
                    <ExtensionWidgets
                      sessionId={sessionId}
                      placement="belowEditor"
                      enabled={!!session && !archived && !away}
                    />
                    <ExtensionStatusBar
                      sessionId={sessionId}
                      enabled={!!session && !archived && !away}
                    />
                  </div>
                </div>
              </div>
            </div>
          </FloatingBoardStage>
        </PaneContext>
        <VisitPresence>
          {lit && (
            <SurfaceLight
              key="computer"
              placement="inside"
              act={session?.computer?.act?.seq ?? 0}
              radius={SHEET_INSIDE_RADIUS}
            />
          )}
        </VisitPresence>
        <EachVisit>
          <Announcer summary={summary} name={name} />
        </EachVisit>
        <PausedTitle pause={waitingPause.keys} />
        {sides && <SideChats sessionId={sessionId} connected={!away} />}
      </div>
    </LinkSessionContext>
  )
}

const SideWindow = lazyPart(() => import('@renderer/features/side-window/side-window'))

/** The side chats of the session on screen, and their window while it is open. */
function SideChats({ sessionId, connected }: { sessionId: string; connected: boolean }) {
  useLoadedSides(sessionId, connected)
  const open = useSideWindow(sessionId, (window) => window.open)
  if (!open) return null
  return (
    <div className="ks-side-area">
      <PartBoundary>
        <SideWindow sessionId={sessionId} />
      </PartBoundary>
    </div>
  )
}

/** An aria-live region for permission requests, questions and turn ends, which happen out of view. */
function Announcer({ summary, name }: { summary: SessionSummary; name: string }) {
  const { t } = useTranslation('session')
  // yuyu: change the live region's key together with its text, even for identical outcomes.
  const [event, setEvent] = useState<{
    kind: 'approval' | 'question' | 'finished' | 'failed'
    endedAt?: number
  } | null>(null)
  const asked = useThreadsStore((s) => awaitsAnswer(s.replicas[summary.id]?.state))
  const previous = useRef(summary)
  useEffect(() => {
    const before = previous.current
    previous.current = summary
    if (summary.permissionCount > before.permissionCount) {
      setEvent({ kind: asked ? 'question' : 'approval' })
    } else if (!isActivelyRunning(before) && isActivelyRunning(summary)) {
      setEvent(null)
    } else {
      const ended = turnEndAnnouncement(before, summary)
      if (ended) setEvent({ kind: ended, endedAt: summary.lastTurn?.endedAt })
    }
  }, [summary, asked])
  // The thread can arrive after the summary that counted the request.
  if (event?.kind === 'approval' && asked && summary.permissionCount > 0)
    setEvent({ kind: 'question' })
  return (
    <div aria-live="polite" className="sr-only">
      {event ? (
        <span key={event.endedAt}>
          {event.kind === 'approval'
            ? t('view.announceApproval', { agent: name })
            : event.kind === 'question'
              ? t('view.announceQuestion', { agent: name })
              : event.kind === 'finished'
                ? t('view.announceFinished', { agent: name })
                : t('sessionReport.failed', { agent: name })}
        </span>
      ) : null}
    </div>
  )
}

/** The most rows a number key picks: 1 to 9. */
const NUMBERED = 9

const isEditable = (target: EventTarget | null) =>
  target instanceof HTMLElement &&
  (target.isContentEditable ||
    target.closest(
      'input:not([type="checkbox"]):not([type="radio"]), textarea, select, [role="textbox"], .xterm',
    ))

// What answers Enter itself, so it never also answers a request.
const handlesEnter = (target: EventTarget | null) =>
  target instanceof HTMLElement &&
  !!target.closest(
    'button, a[href], summary, [role="button"], [role="link"], [role="menuitem"], [role="option"], [role="tab"], [role="checkbox"], [role="switch"]',
  )

/**
 * Number keys 1 to 9 pick a row of the first card waiting for the user (a question or a new site)
 * while the composer is empty, Enter allows a request or takes a card's highlighted option, and
 * Mod+Enter confirms any card, unless the focus is on a control of its own.
 */
function usePermissionKeys(
  sessionId: string,
  focused: boolean,
  containerRef: RefObject<HTMLElement | null>,
): void {
  const kept = useKeptPage(sessionId)
  useEffect(() => {
    if (!focused || kept) return
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.altKey || event.shiftKey || event.repeat) return
      const confirm = event.key === 'Enter' && (isMac ? event.metaKey : event.ctrlKey)
      if (!confirm && (event.metaKey || event.ctrlKey)) return
      const enter = event.key === 'Enter' && !confirm
      const n = Number(event.key)
      if (!enter && !confirm && (!Number.isInteger(n) || n < 1 || n > NUMBERED)) return
      if (event.defaultPrevented || event.isComposing) return
      const target = event.composedPath?.()[0] ?? event.target
      if (enter && handlesEnter(target)) return
      if (
        isEditable(target) ||
        isSessionOverlayOpen(containerRef.current) ||
        readDraft(sessionId).trim()
      ) {
        return
      }
      if (
        !pageIsKept(sessionId) &&
        pressWaitingCard(sessionId, confirm ? 'confirm' : enter ? 'enter' : n, false)
      ) {
        event.preventDefault()
      }
    }
    window.addEventListener('keydown', onKeyDown)
    return () => window.removeEventListener('keydown', onKeyDown)
  }, [sessionId, focused, containerRef, kept])
}

/**
 * Esc cancels the running turn from anywhere in the session, unless something else takes it; while
 * a card waits for the user it takes Esc as its Deny, as its button shows, and the turn goes on.
 */
function useEscapeToCancel({
  sessionId,
  running,
  activeGoal,
  focused,
  hostId,
  projectPath,
  allowRestore,
  onError,
  containerRef,
}: {
  sessionId: string
  running: boolean
  activeGoal: boolean
  focused: boolean
  hostId: string | null
  projectPath: string | null
  allowRestore: boolean
  onError: (error: unknown) => void
  containerRef: RefObject<HTMLElement | null>
}): void {
  const kept = useKeptPage(sessionId)
  useEffect(() => {
    if ((!running && !activeGoal) || !focused || kept) return
    const onKeyDown = (event: KeyboardEvent) => {
      if (pageIsKept(sessionId)) return
      if (event.defaultPrevented) return
      // 处于视频等 HTML 全屏态时，首次按 Esc 仅用于退出全屏，不取消会话或拒绝审批卡。
      if (document.fullscreenElement) return
      if (isSessionOverlayOpen(containerRef.current)) return
      const target = event.composedPath?.()[0] ?? event.target
      // The composer handles its own Esc and Stop shortcut; other fields keep theirs.
      if (isEditable(target)) return
      if (
        target instanceof Element &&
        target.closest('[data-terminal], [data-bottom-terminal], [data-code-editor]') !== null
      ) {
        return
      }
      const hasWaitingCard = Boolean(firstWaiting(sessionId))
      if (isPlainEscapeEvent(event) && hasWaitingCard) {
        event.preventDefault()
        pressWaitingCard(sessionId, 'escape', event.repeat)
        return
      }
      const outcome = handleStopSessionKey(event, sessionId, { hasWaitingCard })
      if (outcome === 'arm') {
        event.preventDefault()
        return
      }
      if (outcome !== 'stop') return
      // One Stop key does one thing: this one is not also taken as leaving the sidebar's Activity.
      event.preventDefault()
      if (activeGoal && useSessionsStore.getState().byId[sessionId]?.goal?.status === 'active') {
        void dispatchGoalAction(sessionId, 'pause').catch(onError)
        return
      }
      if (!running) return
      cancelTurnWithRestore({
        sessionId,
        hostId,
        projectPath,
        sessionActive: running,
        allowRestore,
        onError,
      })
    }
    window.addEventListener('keydown', onKeyDown)
    return () => {
      window.removeEventListener('keydown', onKeyDown)
      resetStopSessionArm()
    }
  }, [
    sessionId,
    running,
    activeGoal,
    kept,
    focused,
    hostId,
    projectPath,
    allowRestore,
    onError,
    containerRef,
  ])
}
