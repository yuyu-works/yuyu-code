<<<<<<< dbf21d0609b40b7fdc377518cc3e7867d69340f4
// Overview v2 · Adaptive Decision Desk & Panorama Workbench:
// - Unified 44px 3-column native TopBar (Title + multi-host scope | SegmentedControl | Context/Archive/Refresh)
// - Smart default landing via `resolveDefaultOverviewTab`: `review` when pending > 0, `panorama` when clear
// - On-demand 36px System Alert Strip (0px when healthy)
// - View 1 (`review`): 288px 3-tier queue + 680px single-layer reading stage & sticky action dock + 380px on-demand context drawer
// - View 2 (`panorama`): 1040px pulse cards, live work, 24h read-only delivery wall, Bots & upcoming routines
// - View 3 (`done`): 820px natural-day grouped audit trail with one-click Reopen

import { Badge } from '@renderer/components/ui/badge'
import {
  useCallback,
  useEffect,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
  type ReactNode,
} from 'react'
import {
  Archive03Icon,
  ArrowDown01Icon,
  ArrowLeft01Icon,
  ArrowRight01Icon,
  ArrowUpRight01Icon,
  CheckmarkCircle02Icon,
  Clock01Icon,
  ComputerIcon,
  GitBranchIcon,
  SidebarRightIcon,
} from '@hugeicons/core-free-icons'
import { useTranslation } from 'react-i18next'
import {
  defaultAgentInboxAnswerLabel,
  isArchivableInboxReport,
  type AgentInboxAnswer,
  type AgentInboxItem,
} from '@shared/agent-inbox'
import type { BotDeliveryAction } from '@shared/bot-delivery'
import { markHidden } from '@shared/hidden-text'
import type { BotRequest } from '@shared/bots'
import { decisionOptionHeading } from '@shared/decision'
import {
  applyOverviewUndoResult,
  blockingTagToneOf,
  classifyOverviewDecisionGroup,
  formatOverviewUndoFailures,
  groupOverviewDecisions,
  homeMessageViewModeOf,
  messageTagToneOf,
  orderBlockingItems,
  OverviewRefreshError,
  overviewHostFilterTarget,
  refreshOverviewHosts,
  resolveDefaultOverviewTab,
  resolveHomeKeyAction,
  resolveHomeMessagePrimary,
  resolveHomeMessageSentFeedback,
  resolveOverviewRefreshHosts,
  selectDoneAgentInboxItems,
  selectOpenAgentInboxItems,
  selectPendingBotWorktreeDeliveries,
  undoOverviewSessions,
  type HomeMessageSentFeedback,
  type HomeTagTone,
  type OverviewDecisionGroup,
  type OverviewTab,
  type OverviewUndoFailure,
  type OverviewUndoTarget,
} from '@shared/home-inbox'
import {
  createImeCompositionGuard,
  isImeComposingKeyEvent,
  isRepeatedApprovalEnter,
  resolveOverviewBlockingCardCaptureKey,
} from '@shared/ime-guard'
import {
  beginTrackedOverviewAnswer,
  createOverviewAnswerTracker,
  OVERVIEW_ACTION_WINDOW_MS,
  reconcileTrackedOverviewAnswers,
  reconcileTrackedOverviewAnswerTimeout,
  resolveOverviewSettledOutcome,
  resolveTrackedOverviewAnswer,
  type OverviewAnswerHint,
  type OverviewAnswerTracker,
  type OverviewAnswerTrackerUpdate,
} from '@shared/overview-own-answer'
import { Dropdown, Icon, type MenuItem } from '@renderer/components/affect/app-shell'
import { useRefresh } from '@renderer/components/refresh'
import { RefreshIcon as RefreshMark } from '@renderer/components/refresh-icon'
import { SegmentedControl } from '@renderer/components/segmented-control'
import { Button } from '@renderer/components/ui/button'
import { Skeleton } from '@renderer/components/ui/skeleton'
import { toast } from '@renderer/components/ui/toast'
import { deliveryBaseName } from '@renderer/features/bots/bot-tasks'
import { openBotChat } from '@renderer/features/bots/open-bot-chat'
import { DecisionFullCard } from '@renderer/features/session/decision/decision-card'
import { PausedTitle } from '@renderer/components/paused-title'
import {
  OverviewAnswerObserverContext,
  type OverviewAnswerFinalResolution,
  type OverviewAnswerObserver,
} from '@renderer/features/session/entries/answer-observer'
import { answeredBy, respondToPermission } from '@renderer/features/session/entries/helpers'
import {
  openReminded,
  openTimeMenu,
  sessionTimeAsk,
  type TimeAsk,
} from '@renderer/features/reminders/model'
import { reminderTimeShort } from '@renderer/features/reminders/times'
import { useCaptioned, useCornered } from '@renderer/features/shell/corner'
import { SHEET_HEAD } from '@renderer/features/shell/sheet'
import { CaptionSpace, CornerControlsSpace } from '@renderer/features/shell/top-bar'
import { eventOriginTarget } from '@renderer/lib/affect-popover'
import { basename, longAgo } from '@renderer/lib/format'
import { ANSWER_PAUSE_MS } from '@renderer/lib/answer-pause'
import { errorMessage, host, resolveRecordTargetHost, sessionKeyForHost } from '@renderer/lib/host'
import { sendErrorMessage } from '@renderer/lib/send-once'
import { hostPath } from '@renderer/lib/host-paths'
import { pageGlide } from '@renderer/lib/row-glide'
import { isMod } from '@renderer/lib/platform'
import { queryProtectedControlInContainer } from '@renderer/lib/protected-surface'
import { localizeAutoFailedInboxItem } from '@renderer/lib/turn-failure'
import { useNow } from '@renderer/lib/use-now'
import { pageIcon } from '@renderer/features/sidebar/sidebar-pages'
import { cn } from '@renderer/lib/utils'
import { useAgentInboxStore } from '@renderer/stores/agent-inbox'
import { agentName } from '@renderer/stores/agents'
import { refreshHostArtifacts } from '@renderer/stores/artifacts'
import { useBotsStore } from '@renderer/stores/bots'
import { isAway, isHostOnline, otherHosts, useHostsStore } from '@renderer/stores/hosts'
import { useRoutinesStore } from '@renderer/stores/routines'
import { useSessionsStore } from '@renderer/stores/sessions'
import { useTasksStore } from '@renderer/stores/tasks'
import { useThreadsStore } from '@renderer/stores/threads'
import { refreshOpenCodeLimits } from '@renderer/stores/usage'
import { openSession, openTask, THIS_COMPUTER, useViewStore } from '@renderer/stores/view'
import { useHostName, useNamesHosts } from '@renderer/stores/window-host'
import { useSuggestionsStore } from '@renderer/stores/workflow-suggestions'
import { ContextDrawer, ReviewContextChips } from './context-drawer'
import { HomeAgentMessageBody, HomeEnlargedPick, HomeSentView } from './home-agent-message'
import { createOverviewNoteSender } from './session-note-delivery'
import {
  HomeBatchDetail,
  HomeBlockingEntryBody,
  HomeBlockingSuggestionBody,
  HomeBlockingTaskBody,
  NativeBotDeliveryDetail,
  type AnsweredHold,
} from './home-blocking-detail'
import { blockingFactsOf, initialDraftForMessage, type MessageDraft } from './home-helpers'
import {
  isBatchEligible,
  liveActivityOf,
  settledOutcomeOf,
  type InboxEntryItem,
  type InboxRequestItem,
  type InboxSuggestionItem,
  type SettledOutcome,
} from './inbox-model'
import { runningJobs } from './model'
import { OverviewAlertStrip } from './overview-alerts'
import { PanoramaView } from './panorama-view'
import { QueueChunks } from './queue-chunks'
import { QueueReminderRow, ReminderDetail } from './reminders'
import { useHandledReminders, useReminders, type RemindedSession } from './use-reminders'
import { HomeMark, QueueBlockingRow, QueueBotDeliveryRow, QueueMessageRow } from './queue-rows'
import { ResolvedView, type ResolvedHistoryEntry } from './resolved-view'
import { useTopbarFit } from './topbar-fit'
import { useReviewContextChips, type ContextDrawerSubject } from './use-context-drawer'
import {
  isCurrentBatchRequest,
  openRequestSession,
  refreshSessionRequests,
  useInboxRequests,
} from './use-inbox-requests'
import { blockingAnswerKey, stageItem, useStagePause } from './use-stage-pause'
import {
  matchesOverviewHostFilter,
  useOverviewTaskRows,
  useOverviewUiStore,
  usePanoramaLiveJobs,
  useTaskViews,
  type ContextDrawerTab,
  type ReviewFilterKind,
} from './use-overview'
import './overview.css'
import {
  botDeliveryKey,
  categoryOfBlocking,
  categoryOfMessage,
  hasBlockingPopup,
  isTypingTarget,
  messageKey,
  showNoteDeliveryFailure,
} from './overview-page-helpers'
import './overview-approvals.css'

const glideQueue = pageGlide('.k-ov-q-row', '[data-selected], [data-checked]')

const ANSWERED_HOLD_MS = 1200
const MESSAGE_SENT_MS = 1100
const ACTION_WINDOW_MS = OVERVIEW_ACTION_WINDOW_MS
const NARROW_WIDTH_PX = 760
const ALL_HOSTS_MENU = '\nall'

type ReviewCategory = Exclude<ReviewFilterKind, 'all'>

type UnifiedReviewItem =
  | {
      kind: 'blocking'
      key: string
      group: OverviewDecisionGroup
      category: ReviewCategory
      item: InboxRequestItem
      hostId: string | null
      askedAt: number
    }
  | {
      kind: 'bot_delivery'
      key: string
      group: OverviewDecisionGroup
      category: ReviewCategory
      request: BotRequest
      hostId: string | null
      askedAt: number
    }
  | {
      kind: 'reminder'
      key: string
      group: OverviewDecisionGroup
      category: ReviewCategory
      item: RemindedSession
      hostId: string | null
      askedAt: number
    }
  | {
      kind: 'message'
      key: string
      group: OverviewDecisionGroup
      category: ReviewCategory
      item: AgentInboxItem
      hostId: string | null
      askedAt: number
    }

interface MessageSentHold {
  key: string
  item: AgentInboxItem
  updated: AgentInboxItem
  answer: AgentInboxAnswer
  feedback: HomeMessageSentFeedback
  nextKey: string | null
}

interface ActedBlockingItem {
  item: InboxEntryItem | InboxSuggestionItem
  index: number
  hint?: OverviewAnswerHint
  note?: string
}

function OverviewAnswerScope({
  item,
  onBegin,
  children,
}: {
  item: InboxEntryItem | InboxSuggestionItem
  onBegin: (
    item: InboxEntryItem | InboxSuggestionItem,
    hint?: OverviewAnswerHint,
    note?: string,
  ) => (resolution: OverviewAnswerFinalResolution) => void
  children: ReactNode
}) {
  const itemRef = useRef(item)
  useLayoutEffect(() => {
    itemRef.current = item
  }, [item])
  const observer = useMemo<OverviewAnswerObserver>(
    () => ({
      begin: (hint, note) => onBegin(itemRef.current, hint, note),
    }),
    [onBegin],
  )
  return (
    <OverviewAnswerObserverContext.Provider value={observer}>
      {children}
    </OverviewAnswerObserverContext.Provider>
  )
}

export default function OverviewPage() {
  const { t, i18n } = useTranslation(['overview', 'yuyu'])
  const { t: ts } = useTranslation('sidebar')
  const now = useNow()
  const namesHosts = useNamesHosts()
  const hostName = useHostName()
  const cornered = useCornered()
  const captioned = useCaptioned()
  const remotes = useHostsStore(otherHosts)

  const sessionsLoaded = useSessionsStore((s) => s.loaded)
  const sessionsById = useSessionsStore((s) => s.byId)
  const tasksById = useTasksStore((s) => s.summaries)
  const botsById = useBotsStore((s) => s.byId)
  const botRequestsById = useBotsStore((s) => s.requestsById)

  const agentInboxById = useAgentInboxStore((s) => s.byId)
  const agentInboxHosts = useAgentInboxStore((s) => s.hosts)
  const agentInboxLoaded = useAgentInboxStore((s) => s.loaded)

  const tab = useOverviewUiStore((s) => s.tab)
  const tabLocked = useOverviewUiStore((s) => s.tabLocked)
  const setTab = useOverviewUiStore((s) => s.setTab)
  const rawHostFilter = useOverviewUiStore((s) => s.hostFilter)
  const setHostFilter = useOverviewUiStore((s) => s.setHostFilter)
  const pickedOpen = useOverviewUiStore((s) => s.pickedOpen)
  const setPicked = useOverviewUiStore((s) => s.setPicked)
  const enlargedKey = useOverviewUiStore((s) => s.enlargedKey)
  const setEnlargedKey = useOverviewUiStore((s) => s.setEnlargedKey)
  const queueFilter = useOverviewUiStore((s) => s.queueFilter)
  const setQueueFilter = useOverviewUiStore((s) => s.setQueueFilter)
  const drawerOpen = useOverviewUiStore((s) => s.drawerOpen)
  const drawerTab = useOverviewUiStore((s) => s.drawerTab)
  const drawerArtifactId = useOverviewUiStore((s) => s.drawerArtifactId)
  const setDrawerOpen = useOverviewUiStore((s) => s.setDrawerOpen)
  const setDrawerTab = useOverviewUiStore((s) => s.setDrawerTab)
  const openDrawer = useOverviewUiStore((s) => s.openDrawer)
  const toggleDrawer = useOverviewUiStore((s) => s.toggleDrawer)
  const deferredUntil = useOverviewUiStore((s) => s.deferredBlocking)
  const deferBlocking = useOverviewUiStore((s) => s.deferBlocking)
  const recentDoneBlocking = useOverviewUiStore((s) => s.recentDoneBlocking)
  const recordDoneBlocking = useOverviewUiStore((s) => s.recordDoneBlocking)
  const resetSeq = useViewStore((s) => s.sidebarResetSeq.overview)

  // Effective host filter drops stale remote IDs and ignores filtering with one host.
  const effectiveHostFilter = useMemo(() => {
    if (!namesHosts || rawHostFilter === null) return null
    if (rawHostFilter === THIS_COMPUTER) return THIS_COMPUTER
    return remotes.some((h) => h.id === rawHostFilter) ? rawHostFilter : null
  }, [namesHosts, rawHostFilter, remotes])

  const activeTaskRows = useOverviewTaskRows()
  useTaskViews(activeTaskRows)
  const liveBlocking = useInboxRequests(activeTaskRows, i18n.language)
  const listedJobs = usePanoramaLiveJobs(effectiveHostFilter)
  const liveJobs = runningJobs(listedJobs)

  // Local transient UI state.
  const [drafts, setDrafts] = useState<Record<string, MessageDraft>>({})
  const [msgBusyId, setMsgBusyId] = useState<string | null>(null)
  const [archivingReports, setArchivingReports] = useState(false)
  const [batchKeys, setBatchKeys] = useState<[key: string, requestId: string][]>([])
  const [batchBusy, setBatchBusy] = useState(false)
  const [batchError, setBatchError] = useState<string | null>(null)
  const [answeredHold, setAnsweredHold] = useState<AnsweredHold | null>(null)
  const [messageSentHold, setMessageSentHold] = useState<MessageSentHold | null>(null)
  const [undoing, setUndoing] = useState(false)
  const [narrow, setNarrow] = useState(false)
  const [narrowView, setNarrowView] = useState<'list' | 'detail'>('list')
  const [enlargedDecisionIme] = useState(createImeCompositionGuard)

  const batchReviewPauseUntilRef = useRef(0)
  const rootRef = useRef<HTMLDivElement>(null)
  const listRef = useRef<HTMLDivElement>(null)
  // A ref rather than an effect: the list mounts only once the items load and the tab shows.
  const attachList = useCallback((list: HTMLDivElement) => {
    listRef.current = list
    const detach = glideQueue(list)
    return () => {
      listRef.current = null
      detach?.()
    }
  }, [])
  const detailRef = useRef<HTMLElement>(null)
  const replyRef = useRef<HTMLInputElement | HTMLTextAreaElement | null>(null)
  const headRef = useRef<HTMLHeadingElement>(null)
  const holdTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null)
  const holdEpochRef = useRef(0)
  const undoInFlightEpochRef = useRef<number | null>(null)
  const undoNoteSendersRef = useRef(new Map<string, () => Promise<void>>())
  const archivingReportsRef = useRef(false)
  const mountedRef = useRef(true)
  const msgSentTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null)
  const prevResetSeqRef = useRef(resetSeq)
  const smartAppliedRef = useRef(false)
  const pendingAnswersRef = useRef<OverviewAnswerTracker<ActedBlockingItem>>(
    createOverviewAnswerTracker(),
  )
  const pendingAnswerTimersRef = useRef(new Map<string, ReturnType<typeof setTimeout>>())
  const recentAnswerHintRef = useRef<{
    key: string
    hint?: OverviewAnswerHint
    note?: string
    at: number
  } | null>(null)

  const refresh = useRefresh()

  // Reset smart landing lock when sidebar Overview row is re-clicked.
  useEffect(() => {
    if (resetSeq === prevResetSeqRef.current) return
    prevResetSeqRef.current = resetSeq
    smartAppliedRef.current = false
    useOverviewUiStore.getState().resetSessionView()
    setNarrowView('list')
  }, [resetSeq])

  // Track narrow workbench width for compact phone/split layout.
  useLayoutEffect(() => {
    const el = rootRef.current
    if (!el) return
    const measure = () => {
      const isNarrow = el.offsetWidth < NARROW_WIDTH_PX
      setNarrow((prev) => {
        if (prev !== isNarrow) setNarrowView('list')
        return isNarrow
      })
    }
    measure()
    const ro = new ResizeObserver(measure)
    ro.observe(el)
    return () => ro.disconnect()
  }, [])

  const clearBlockingHold = useCallback(() => {
    holdEpochRef.current += 1
    undoInFlightEpochRef.current = null
    if (holdTimerRef.current !== null) {
      clearTimeout(holdTimerRef.current)
      holdTimerRef.current = null
    }
    setUndoing(false)
    setAnsweredHold(null)
  }, [])

  const clearMessageSentHold = useCallback(() => {
    if (msgSentTimerRef.current !== null) {
      clearTimeout(msgSentTimerRef.current)
      msgSentTimerRef.current = null
    }
    setMessageSentHold(null)
  }, [])

  useEffect(() => {
    mountedRef.current = true
    const pendingAnswerTimers = pendingAnswerTimersRef.current
    return () => {
      mountedRef.current = false
      if (holdTimerRef.current !== null) clearTimeout(holdTimerRef.current)
      if (msgSentTimerRef.current !== null) clearTimeout(msgSentTimerRef.current)
      for (const timer of pendingAnswerTimers.values()) {
        clearTimeout(timer)
      }
      pendingAnswerTimers.clear()
      pendingAnswersRef.current = createOverviewAnswerTracker()
    }
  }, [])

  // ---- Review queue items across blocking requests, pending Bot worktree deliveries, and agentInbox ----
  const hostFilteredBlocking = useMemo(
    () =>
      liveBlocking.filter((item) => matchesOverviewHostFilter(item.hostId, effectiveHostFilter)),
    [liveBlocking, effectiveHostFilter],
  )

  const dueReminders = useReminders('due', effectiveHostFilter)
  const handledReminders = useHandledReminders(effectiveHostFilter)

  // What was put off stays at the end of the queue until its time.
  const deferredBlocking = useMemo(
    () => Object.fromEntries(Object.entries(deferredUntil).filter(([, until]) => until > now)),
    [deferredUntil, now],
  )

  const orderedLiveBlocking = useMemo(
    () => orderBlockingItems(hostFilteredBlocking, deferredBlocking),
    [hostFilteredBlocking, deferredBlocking],
  )

  const blockingList = useMemo(() => {
    if (!answeredHold?.item) return orderedLiveBlocking
    if (orderedLiveBlocking.some((item) => item.key === answeredHold.item!.key)) {
      return orderedLiveBlocking
    }
    const next = [...orderedLiveBlocking]
    const at = Math.max(0, Math.min(answeredHold.index, next.length))
    next.splice(at, 0, answeredHold.item)
    return next
  }, [orderedLiveBlocking, answeredHold])

  const pendingBotDeliveries = useMemo(() => {
    const all = selectPendingBotWorktreeDeliveries(Object.values(botRequestsById))
    const filtered = all.filter((req) =>
      matchesOverviewHostFilter(req.targetHostId ?? null, effectiveHostFilter),
    )
    return orderBlockingItems(
      filtered.map((req) => ({
        key: botDeliveryKey(req.id),
        askedAt: req.delivery?.reportedAt ?? req.endedAt ?? req.updatedAt,
        request: req,
      })),
      deferredBlocking,
    )
  }, [botRequestsById, effectiveHostFilter, deferredBlocking])

  const openMessagesRaw = useMemo(
    () =>
      selectOpenAgentInboxItems(agentInboxById, now, { tasksById, sessionsById })
        .filter((item) =>
          matchesOverviewHostFilter(agentInboxHosts[item.id] ?? null, effectiveHostFilter),
        )
        .map((item) => localizeAutoFailedInboxItem(item, i18n.language)),
    [
      agentInboxById,
      agentInboxHosts,
      effectiveHostFilter,
      i18n.language,
      now,
      tasksById,
      sessionsById,
    ],
  )

  const openMessages = useMemo(() => {
    if (!messageSentHold) return openMessagesRaw
    if (openMessagesRaw.some((m) => m.id === messageSentHold.item.id)) return openMessagesRaw
    return [localizeAutoFailedInboxItem(messageSentHold.item, i18n.language), ...openMessagesRaw]
  }, [openMessagesRaw, messageSentHold, i18n.language])

  const messageSentDisplay = useMemo(() => {
    if (!messageSentHold) return null
    const item = localizeAutoFailedInboxItem(messageSentHold.updated, i18n.language)
    const title =
      messageSentHold.feedback === 'archived'
        ? t('home.sentArchived')
        : messageSentHold.feedback === 'declined'
          ? t('home.sentDeclined')
          : messageSentHold.feedback === 'kept_default'
            ? t('home.sentKeptDefault')
            : t('home.sentTitle')
    const detail = item.done?.label || defaultAgentInboxAnswerLabel(item, messageSentHold.answer)
    return { item, title, detail }
  }, [messageSentHold, i18n.language, t])

  const archivableReportsCount = useMemo(
    () => openMessagesRaw.filter((item) => isArchivableInboxReport(item, false)).length,
    [openMessagesRaw],
  )

  const allReviewItems = useMemo<UnifiedReviewItem[]>(() => {
    const out: UnifiedReviewItem[] = []
    for (const item of blockingList) {
      out.push({
        kind: 'blocking',
        key: item.key,
        group: classifyOverviewDecisionGroup({ source: 'blocking' }),
        category: categoryOfBlocking(item),
        item,
        hostId: item.hostId,
        askedAt: item.askedAt,
      })
    }
    for (const entry of pendingBotDeliveries) {
      out.push({
        kind: 'bot_delivery',
        key: entry.key,
        group: classifyOverviewDecisionGroup({ source: 'bot_delivery' }),
        category: 'delivery',
        request: entry.request,
        hostId: entry.request.targetHostId ?? null,
        askedAt: entry.askedAt,
      })
    }
    for (const item of dueReminders) {
      out.push({
        kind: 'reminder',
        key: item.key,
        group: 'delivery',
        category: 'delivery',
        item,
        hostId: item.hostId,
        askedAt: item.askedAt,
      })
    }
    for (const item of openMessages) {
      out.push({
        kind: 'message',
        key: messageKey(item.id),
        group: classifyOverviewDecisionGroup({ source: 'inbox', kind: item.kind }),
        category: categoryOfMessage(item),
        item,
        hostId: agentInboxHosts[item.id] ?? null,
        askedAt: item.createdAt,
      })
    }
    return out
  }, [blockingList, pendingBotDeliveries, dueReminders, openMessages, agentInboxHosts])

  const allGrouped = useMemo(
    () => groupOverviewDecisions(allReviewItems, (entry) => entry.group),
    [allReviewItems],
  )

  // Reset category filter back to 'all' once total items drop to <= 3 (filter bar hides).
  useEffect(() => {
    if (allReviewItems.length <= 3 && queueFilter !== 'all') {
      setQueueFilter('all')
    }
  }, [allReviewItems.length, queueFilter, setQueueFilter])

  const visibleReviewItems = useMemo(() => {
    if (queueFilter === 'all' || allReviewItems.length <= 3) return allReviewItems
    return allReviewItems.filter((item) => item.category === queueFilter)
  }, [allReviewItems, queueFilter])

  const visibleGrouped = useMemo(
    () => groupOverviewDecisions(visibleReviewItems, (entry) => entry.group),
    [visibleReviewItems],
  )

  const flatVisibleQueue = useMemo(
    () => [...visibleGrouped.blocking, ...visibleGrouped.delivery, ...visibleGrouped.failure],
    [visibleGrouped],
  )

  // ---- Smart default landing (Stage 1 resolveDefaultOverviewTab) ----
  const loading = !sessionsLoaded && !agentInboxLoaded
  useEffect(() => {
    if (loading || tabLocked || smartAppliedRef.current) return
    smartAppliedRef.current = true
    const target = resolveDefaultOverviewTab(allReviewItems.length)
    if (tab !== target) setTab(target, false)
  }, [loading, tabLocked, allReviewItems.length, tab, setTab])

  // ---- Resolved history items (View 3) ----
  const doneMessages = useMemo(
    () =>
      selectDoneAgentInboxItems(agentInboxById)
        .filter((item) =>
          matchesOverviewHostFilter(agentInboxHosts[item.id] ?? null, effectiveHostFilter),
        )
        .map((item) => localizeAutoFailedInboxItem(item, i18n.language)),
    [agentInboxById, agentInboxHosts, effectiveHostFilter, i18n.language],
  )

  const doneItems = useMemo<ResolvedHistoryEntry[]>(() => {
    const out: ResolvedHistoryEntry[] = []
    for (const item of doneMessages) {
      out.push({
        kind: 'message',
        key: messageKey(item.id),
        item,
        hostId: agentInboxHosts[item.id] ?? null,
        at: item.done?.at ?? item.updatedAt,
      })
    }
    for (const item of recentDoneBlocking) {
      if (!matchesOverviewHostFilter(item.hostId, effectiveHostFilter)) continue
      out.push({
        kind: 'blocking-done',
        key: item.key,
        item,
        at: item.answeredAt,
      })
    }
    for (const item of handledReminders) {
      out.push({ kind: 'blocking-done', key: item.key, item, at: item.answeredAt })
    }
    return out.sort((a, b) => b.at - a.at || a.key.localeCompare(b.key))
  }, [doneMessages, agentInboxHosts, recentDoneBlocking, handledReminders, effectiveHostFilter])

  // ---- Batch safe permission selection ----
  const safePermissions = useMemo(
    () =>
      blockingList.filter(
        (item): item is InboxEntryItem => item.source === 'entry' && isBatchEligible(item),
      ),
    [blockingList],
  )
  const safeByKey = useMemo(
    () => new Map(safePermissions.map((item) => [item.key, item])),
    [safePermissions],
  )
  const pickedBatchItems = useMemo(
    () =>
      batchKeys.flatMap(([key, requestId]) => {
        const item = safeByKey.get(key)
        return item?.batchOptions?.requestId === requestId ? [item] : []
      }),
    [batchKeys, safeByKey],
  )
  const batchSet = useMemo(
    () => new Set(pickedBatchItems.map((item) => item.key)),
    [pickedBatchItems],
  )
  const picking = pickedBatchItems.length > 0

  // ---- Active review selection ----
  const visibleKeys = useMemo(() => flatVisibleQueue.map((i) => i.key), [flatVisibleQueue])

  const activeKey = useMemo(() => {
    if (answeredHold) return answeredHold.key
    if (messageSentHold) return messageSentHold.key
    if (pickedOpen && visibleKeys.includes(pickedOpen)) return pickedOpen
    return visibleKeys[0] ?? null
  }, [answeredHold, messageSentHold, pickedOpen, visibleKeys])

  const selectedReview = useMemo(
    () => (activeKey ? (flatVisibleQueue.find((i) => i.key === activeKey) ?? null) : null),
    [flatVisibleQueue, activeKey],
  )

  // Auto-collapse drawer when nothing is selected or entering batch mode.
  useEffect(() => {
    if (drawerOpen && (!selectedReview || picking)) {
      setDrawerOpen(false)
    }
  }, [drawerOpen, selectedReview, picking, setDrawerOpen])

  // Auto-mark a viewed non-blocking unread message as read after 600ms.
  const viewedUnreadMessageId =
    tab === 'review' &&
    selectedReview?.kind === 'message' &&
    selectedReview.item.unread &&
    !messageSentHold
      ? selectedReview.item.id
      : null
  useEffect(() => {
    if (!viewedUnreadMessageId) return
    const timer = window.setTimeout(() => {
      void useAgentInboxStore.getState().markRead(viewedUnreadMessageId, false)
    }, 600)
    return () => window.clearTimeout(timer)
  }, [viewedUnreadMessageId])

  // ---- Enlarged visual comparison (F) ----
  const enlargedBlockingMatch = useMemo(() => {
    if (!enlargedKey) return null
    return (
      liveBlocking.find(
        (item): item is InboxEntryItem =>
          item.source === 'entry' && item.key === enlargedKey && item.entry.kind === 'decision',
      ) ?? null
    )
  }, [enlargedKey, liveBlocking])

  const enlargedLiveEntry = useThreadsStore((s) =>
    enlargedBlockingMatch
      ? s.replicas[enlargedBlockingMatch.sessionId]?.state?.byId[enlargedBlockingMatch.entryId]
      : undefined,
  )

  const enlargedBlockingDecision = useMemo(() => {
    if (!enlargedBlockingMatch) return null
    const entry =
      enlargedLiveEntry?.kind === 'decision'
        ? enlargedLiveEntry
        : enlargedBlockingMatch.entry.kind === 'decision'
          ? enlargedBlockingMatch.entry
          : null
    if (!entry || entry.status !== 'waiting') return null
    return {
      item: enlargedBlockingMatch,
      entry,
      agentDisplay: agentName(enlargedBlockingMatch.agentId, enlargedBlockingMatch.agentHostId),
    }
  }, [enlargedBlockingMatch, enlargedLiveEntry])

  const enlargedMessagePick = useMemo(() => {
    if (!enlargedKey || enlargedBlockingDecision) return null
    const match = allReviewItems.find(
      (entry): entry is Extract<UnifiedReviewItem, { kind: 'message' }> =>
        entry.kind === 'message' &&
        entry.key === enlargedKey &&
        Boolean(entry.item.options?.some((o) => Boolean(o.preview))),
    )
    return match?.item ?? null
  }, [enlargedKey, enlargedBlockingDecision, allReviewItems])

  const batchKept = batchKeys.length > 0
  const stageShown = () => {
    if (tab !== 'review') return null
    if (enlargedBlockingDecision) {
      const { item } = enlargedBlockingDecision
      return stageItem({ kind: 'blocking', key: item.key, item })
    }
    if (enlargedMessagePick) {
      const key = messageKey(enlargedMessagePick.id)
      return stageItem({ kind: 'message', key, item: enlargedMessagePick })
    }
    if (picking) return { kind: 'batch' as const }
    const hold = answeredHold ?? messageSentHold
    if (!hold) return selectedReview ? stageItem(selectedReview) : null
    const answerKey = answeredHold?.item ? blockingAnswerKey(answeredHold.item) : null
    return { kind: 'hold' as const, key: hold.key, answerKey, nextKey: hold.nextKey }
  }
  const stagePause = useStagePause({
    stage: detailRef,
    shown: stageShown(),
    picked: pickedOpen,
    view: [tab, queueFilter, rawHostFilter, resetSeq, enlargedKey, batchKept].join(),
    busy: batchBusy || archivingReports,
  })
  useLayoutEffect(() => {
    if (batchKeys.length === batchSet.size) return
    const live = new Map(liveBlocking.map((item) => [item.key, item.batchOptions?.requestId]))
    const kept = batchKeys.filter(([key, id]) => live.get(key) === id)
    if (kept.length === batchKeys.length) return
    setBatchKeys(kept)
    // The stage stays in batch mode when only some requests changed.
    if (picking && !batchBusy) stagePause.pause.start(detailRef.current)
  }, [batchKeys, batchSet, liveBlocking, picking, batchBusy, stagePause])

  // ---- Tag label & tone helpers ----
  const blockingTagOf = useCallback(
    (item: InboxRequestItem): { label: string; tone: HomeTagTone } => {
      const tone = blockingTagToneOf(item.requestKind, item.risk)
      const label =
        item.requestKind === 'permission' && item.risk === 'destructive'
          ? t('inbox.rowKind.permissionDestructive')
          : item.requestKind === 'permission' && item.risk === 'risky'
            ? t('inbox.rowKind.permissionRisky')
            : item.requestKind === 'plan'
              ? t('home.tags.confirmPlan')
              : t(`inbox.rowKind.${item.requestKind}`)
      return { label, tone }
    },
    [t],
  )

  const messageTagOf = useCallback(
    (item: AgentInboxItem): { label: string; tone: HomeTagTone } => ({
      label: t(`home.tags.${item.kind}`),
      tone: messageTagToneOf(item),
    }),
    [t],
  )

  // ---- Blocking settle hold & Undo ----
  const startBlockingHold = useCallback(
    (hold: AnsweredHold) => {
      const epoch = ++holdEpochRef.current
      undoInFlightEpochRef.current = null
      if (holdTimerRef.current !== null) clearTimeout(holdTimerRef.current)
      setUndoing(false)
      setAnsweredHold(hold)
      holdTimerRef.current = setTimeout(() => {
        holdTimerRef.current = null
        if (holdEpochRef.current !== epoch) return
        holdEpochRef.current += 1
        setAnsweredHold(null)
        if (hold.nextKey) setPicked('review', hold.nextKey)
      }, ANSWERED_HOLD_MS)
    },
    [setPicked],
  )

  const settleDepsRef = useRef({
    liveBlocking,
    orderedLiveBlocking,
    pendingBotDeliveries,
    openMessagesRaw,
    enlargedKey,
    setEnlargedKey,
    startBlockingHold,
    blockingTagOf,
    hostName,
    recordDoneBlocking,
    t,
  })
  useLayoutEffect(() => {
    settleDepsRef.current = {
      liveBlocking,
      orderedLiveBlocking,
      pendingBotDeliveries,
      openMessagesRaw,
      enlargedKey,
      setEnlargedKey,
      startBlockingHold,
      blockingTagOf,
      hostName,
      recordDoneBlocking,
      t,
    }
  }, [
    liveBlocking,
    orderedLiveBlocking,
    pendingBotDeliveries,
    openMessagesRaw,
    enlargedKey,
    setEnlargedKey,
    startBlockingHold,
    blockingTagOf,
    hostName,
    recordDoneBlocking,
    t,
  ])

  const clearPendingAnswerTimer = useCallback((key: string) => {
    const timer = pendingAnswerTimersRef.current.get(key)
    if (timer !== undefined) {
      clearTimeout(timer)
      pendingAnswerTimersRef.current.delete(key)
    }
  }, [])

  const finalizeActedBlocking = useCallback(
    (acted: ActedBlockingItem, options: { showUndo: boolean }) => {
      const deps = settleDepsRef.current
      if (deps.enlargedKey === acted.item.key) deps.setEnlargedKey(null)
      refreshSessionRequests(acted.item.sessionId)

      let outcome: SettledOutcome | null = null
      let decisionAnswerText: string | null = null
      if (acted.item.source === 'entry') {
        const liveEntry =
          useThreadsStore.getState().replicas[acted.item.sessionId]?.state?.byId[acted.item.entryId]
        outcome = liveEntry ? settledOutcomeOf(liveEntry) : null
        if (liveEntry?.kind === 'decision' && liveEntry.answer) {
          if (liveEntry.answer.kind === 'pick') {
            const picked = liveEntry.options.find((o) => o.id === liveEntry.answer?.optionId)
            decisionAnswerText = picked
              ? decisionOptionHeading(picked, liveEntry.options)
              : (liveEntry.answer.optionLabel ?? liveEntry.answer.optionId ?? null)
          } else if (liveEntry.answer.kind === 'revise') {
            decisionAnswerText = liveEntry.answer.note || deps.t('inbox.answered.answered')
          }
        }
      } else {
        const liveSuggestion = useSuggestionsStore.getState().byId[acted.item.suggestion.id]
        if (liveSuggestion && liveSuggestion.answer.kind !== 'waiting') {
          const kind =
            liveSuggestion.answer.kind === 'declined' || liveSuggestion.answer.kind === 'not_saved'
              ? 'denied'
              : 'allowed'
          outcome = { kind, deviceName: null }
        }
      }

      const resolved: SettledOutcome = resolveOverviewSettledOutcome(outcome, acted.hint)

      const answerLabel =
        decisionAnswerText ??
        (resolved.kind === 'denied'
          ? deps.t('inbox.answered.denied')
          : resolved.kind === 'allowed'
            ? deps.t('inbox.answered.allowed')
            : deps.t('inbox.answered.answered'))

      const tag = deps.blockingTagOf(acted.item)
      const remoteHost = acted.item.hostId !== null ? deps.hostName(acted.item.hostId) : null
      const facts =
        acted.item.source === 'entry' && acted.item.requestKind === 'permission'
          ? blockingFactsOf(acted.item, remoteHost, {
              command: deps.t('home.facts.command'),
              directory: deps.t('home.facts.directory'),
              target: deps.t('home.facts.target'),
              host: deps.t('home.facts.host'),
            })
          : undefined
      const botId = acted.item.summary.bot?.botId ?? null
      deps.recordDoneBlocking({
        key: `done-blocking:${acted.item.key}:${Date.now()}`,
        sessionId: acted.item.sessionId,
        taskId: acted.item.summary.task?.taskId ?? null,
        projectPath: acted.item.projectPath,
        hostId: acted.item.hostId,
        agentId: acted.item.agentId,
        agentHostId: acted.item.agentHostId,
        botId,
        title: acted.item.title,
        taskTitle: acted.item.subtitleSession,
        note: acted.note,
        tagLabel: tag.label,
        tagTone: tag.tone,
        askedAt: acted.item.askedAt,
        answeredAt: Date.now(),
        answerLabel,
        declined: resolved.kind === 'denied',
        facts: facts && facts.length > 0 ? facts : undefined,
      })

      if (!options.showUndo) return

      const nextBlocking =
        deps.orderedLiveBlocking[acted.index]?.key ?? deps.orderedLiveBlocking[0]?.key
      const nextBot = deps.pendingBotDeliveries[0]?.key ?? null
      const nextMessage = deps.openMessagesRaw[0] ? messageKey(deps.openMessagesRaw[0].id) : null
      const nextKey = nextBlocking ?? nextBot ?? nextMessage ?? null

      const undoTarget: OverviewUndoTarget = {
        sessionId: acted.item.sessionId,
        sessionTitle: acted.item.subtitleSession,
        hostId: acted.item.hostId,
      }
      deps.startBlockingHold({
        key: acted.item.key,
        item: acted.item,
        index: acted.index,
        targets: [undoTarget],
        initialTargetCount: 1,
        notifiedSessionIds: [],
        undoFailure: null,
        outcome: resolved,
        nextKey,
        startedAt: Date.now(),
      })
    },
    [],
  )

  const applyPendingAnswerUpdate = useCallback(
    function applyUpdate(update: OverviewAnswerTrackerUpdate<ActedBlockingItem>) {
      pendingAnswersRef.current = update.state
      for (const key of update.clearedKeys) {
        clearPendingAnswerTimer(key)
      }
      for (const waitTimer of update.timers) {
        clearPendingAnswerTimer(waitTimer.key)
        const { key, attemptId, timeoutMs } = waitTimer
        const timer = setTimeout(() => {
          pendingAnswerTimersRef.current.delete(key)
          if (!mountedRef.current) return
          const inList = settleDepsRef.current.liveBlocking.some(
            (candidate) => candidate.key === key,
          )
          const nextUpdate = reconcileTrackedOverviewAnswerTimeout(pendingAnswersRef.current, {
            key,
            attemptId,
            inList,
            now: Date.now(),
            windowMs: ACTION_WINDOW_MS,
          })
          applyUpdate(nextUpdate)
        }, timeoutMs)
        pendingAnswerTimersRef.current.set(key, timer)
      }
      for (const settled of update.settled) {
        finalizeActedBlocking(settled.item, { showUndo: settled.showUndo })
      }
      for (const discarded of update.discarded) {
        if (discarded.reason === 'answered_elsewhere') {
          if (settleDepsRef.current.enlargedKey === discarded.key) {
            settleDepsRef.current.setEnlargedKey(null)
          }
          refreshSessionRequests(discarded.item.item.sessionId)
        }
      }
    },
    [clearPendingAnswerTimer, finalizeActedBlocking],
  )

  const markActed = useCallback(
    (item: InboxEntryItem | InboxSuggestionItem, hint?: 'allowed' | 'denied', note?: string) => {
      recentAnswerHintRef.current = { key: item.key, hint, note, at: Date.now() }
    },
    [],
  )

  const beginBlockingAnswer = useCallback(
    (item: InboxEntryItem | InboxSuggestionItem, hint?: OverviewAnswerHint, note?: string) => {
      const now = Date.now()
      const recent = recentAnswerHintRef.current
      const recentMatches = recent !== null && recent.key === item.key && now - recent.at < 1_000
      const effectiveHint = hint ?? (recentMatches ? recent.hint : undefined)
      const effectiveNote = note ?? (recentMatches ? recent.note : undefined)
      recentAnswerHintRef.current = null
      const index = Math.max(
        0,
        settleDepsRef.current.orderedLiveBlocking.findIndex(
          (candidate) => candidate.key === item.key,
        ),
      )
      const started = beginTrackedOverviewAnswer(pendingAnswersRef.current, {
        key: item.key,
        item: { item, index, hint: effectiveHint, note: effectiveNote },
        now,
      })
      pendingAnswersRef.current = started.state
      for (const key of started.clearedKeys) {
        clearPendingAnswerTimer(key)
      }
      const { attemptId } = started
      let finished = false
      return (resolution: OverviewAnswerFinalResolution) => {
        if (finished || !mountedRef.current) return
        finished = true
        const update = resolveTrackedOverviewAnswer(pendingAnswersRef.current, {
          key: item.key,
          attemptId,
          resolution,
          now: Date.now(),
          windowMs: ACTION_WINDOW_MS,
        })
        applyPendingAnswerUpdate(update)
      }
    },
    [applyPendingAnswerUpdate, clearPendingAnswerTimer],
  )

  useEffect(() => {
    if (Object.keys(pendingAnswersRef.current.pendingByKey).length === 0) return
    const liveKeys = new Set(liveBlocking.map((candidate) => candidate.key))
    const update = reconcileTrackedOverviewAnswers(pendingAnswersRef.current, {
      liveKeys,
      now: Date.now(),
      windowMs: ACTION_WINDOW_MS,
    })
    applyPendingAnswerUpdate(update)
  }, [liveBlocking, applyPendingAnswerUpdate])

  const selectRow = useCallback(
    (key: string) => {
      clearBlockingHold()
      clearMessageSentHold()
      setBatchKeys([])
      setBatchError(null)
      setPicked('review', key)
      if (narrow) {
        if (narrowView === 'list') {
          batchReviewPauseUntilRef.current = performance.now() + ANSWER_PAUSE_MS
        }
        setNarrowView('detail')
      }
    },
    [clearBlockingHold, clearMessageSentHold, setPicked, narrow, narrowView],
  )

  const scrollRowIntoView = useCallback((key: string) => {
    const container = listRef.current
    if (!container) return
    const rowsEls = container.querySelectorAll<HTMLElement>('[data-home-row-key]')
    for (const el of rowsEls) {
      if (el.dataset.homeRowKey === key) {
        el.scrollIntoView({ block: 'nearest' })
        break
      }
    }
  }, [])

  const openMessageSession = useCallback(
    (item: Pick<AgentInboxItem, 'sessionId' | 'taskId' | 'projectPath' | 'botId'>) => {
      const summary = useSessionsStore.getState().byId[item.sessionId]
      if (summary?.origin === 'bot_main' && !summary.archivedAt && summary.bot?.botId) {
        openBotChat(summary.bot.botId, summary.id, null)
        return
      }
      if (item.botId && summary && !summary.archivedAt) {
        openBotChat(item.botId, item.sessionId, null)
        return
      }
      if (item.sessionId) {
        openSession(item.sessionId, summary?.projectPath ?? item.projectPath ?? '')
        return
      }
      if (item.taskId) openTask(item.taskId)
    },
    [],
  )

  const openSelectedOrigin = useCallback(() => {
    if (!selectedReview) return
    if (selectedReview.kind === 'blocking') {
      if (selectedReview.item.source === 'task') openTask(selectedReview.item.task.id)
      else openRequestSession(selectedReview.item)
      return
    }
    if (selectedReview.kind === 'bot_delivery') {
      const req = selectedReview.request
      if (req.sessionId) openSession(req.sessionId, req.projectPath)
      else openBotChat(req.botId, botsById[req.botId]?.mainSessionId ?? null, null)
      return
    }
    if (selectedReview.kind === 'reminder') {
      const { reminder } = selectedReview.item
      openReminded(reminder.sessionId, reminder.id)
      return
    }
    openMessageSession(selectedReview.item)
  }, [selectedReview, openMessageSession, botsById])

  const openHistoryEntrySession = useCallback(
    (entry: ResolvedHistoryEntry) => {
      if (entry.kind === 'message') {
        openMessageSession(entry.item)
        return
      }
      if (entry.item.botId && !entry.item.sessionId) {
        openBotChat(entry.item.botId, botsById[entry.item.botId]?.mainSessionId ?? null, null)
        return
      }
      if (entry.item.sessionId) {
        openSession(entry.item.sessionId, entry.item.projectPath)
        return
      }
      if (entry.item.taskId) openTask(entry.item.taskId)
    },
    [openMessageSession, botsById],
  )

  // ---- Draft management for non-blocking messages ----
  const draftFor = useCallback(
    (item: AgentInboxItem): MessageDraft => drafts[item.id] ?? initialDraftForMessage(item),
    [drafts],
  )
  const updateDraft = useCallback((item: AgentInboxItem, patch: Partial<MessageDraft>) => {
    setDrafts((prev) => {
      const base = prev[item.id] ?? initialDraftForMessage(item)
      return { ...prev, [item.id]: { ...base, ...patch } }
    })
  }, [])

  const nextReviewKeyAfter = useCallback(
    (excludeKey: string): string | null => {
      const idx = flatVisibleQueue.findIndex((i) => i.key === excludeKey)
      const after = flatVisibleQueue[idx + 1]
      if (after && after.key !== excludeKey) return after.key
      const before = flatVisibleQueue[idx - 1]
      if (before && before.key !== excludeKey) return before.key
      return flatVisibleQueue.find((i) => i.key !== excludeKey)?.key ?? null
    },
    [flatVisibleQueue],
  )

  const finishMessageAction = useCallback(
    async (item: AgentInboxItem, answer: AgentInboxAnswer) => {
      if (msgBusyId) return
      const key = messageKey(item.id)
      const nextKey = nextReviewKeyAfter(key)
      setMsgBusyId(item.id)
      try {
        const updated =
          answer === 'archive'
            ? await useAgentInboxStore.getState().archive(item.id)
            : await useAgentInboxStore.getState().answer(item.id, answer)
        const feedback = resolveHomeMessageSentFeedback(item, answer)
        setMessageSentHold({
          key,
          item,
          updated,
          answer,
          feedback,
          nextKey,
        })
        if (msgSentTimerRef.current !== null) clearTimeout(msgSentTimerRef.current)
        msgSentTimerRef.current = setTimeout(() => {
          msgSentTimerRef.current = null
          setMessageSentHold(null)
          setPicked('review', nextKey)
        }, MESSAGE_SENT_MS)
      } catch (caught) {
        toast(errorMessage(caught))
      } finally {
        setMsgBusyId(null)
      }
    },
    [msgBusyId, nextReviewKeyAfter, setPicked],
  )

  const sendMessageAnswer = useCallback(
    (item: AgentInboxItem, overrideOption?: string) => {
      const d = draftFor(item)
      const resolved = resolveHomeMessagePrimary(item, {
        option: overrideOption ?? d.option,
        text: d.text,
      })
      if (!resolved.answer) {
        if (resolved.nudge === 'write_answer') {
          toast(t('home.nudgeWriteAnswer'))
          replyRef.current?.focus()
        } else {
          toast(t('home.nudgePickOption'))
        }
        return
      }
      void finishMessageAction(item, resolved.answer)
    },
    [draftFor, finishMessageAction, t],
  )

  const handleBotDeliveryActed = useCallback(
    (req: BotRequest, action: BotDeliveryAction, note?: string) => {
      const key = botDeliveryKey(req.id)
      const nextKey = nextReviewKeyAfter(key)
      const answerLabel =
        action === 'merge'
          ? req.delivery?.base
            ? t('workbench.stage.botDeliveryMerge', { base: deliveryBaseName(req.delivery.base) })
            : t('workbench.stage.botDeliveryMergeAny')
          : action === 'push_pr'
            ? t('workbench.stage.botDeliveryPushPr')
            : action === 'discard'
              ? t('workbench.stage.botDeliveryDiscard')
              : action === 'continue'
                ? t('workbench.stage.botDeliveryContinue')
                : t('workbench.stage.botDeliveryDone')
      recordDoneBlocking({
        key: `done-bot-delivery:${req.id}:${Date.now()}`,
        sessionId: req.sessionId,
        taskId: null,
        projectPath: req.projectPath,
        hostId: req.targetHostId ?? null,
        agentId: req.agentId,
        agentHostId: req.targetHostId ?? null,
        botId: req.botId,
        title: req.delivery?.summary || req.title,
        taskTitle: req.projectName,
        note,
        tagLabel: t('workbench.stage.botDeliveryTag'),
        tagTone: 'info',
        askedAt: req.delivery?.reportedAt ?? req.endedAt ?? req.updatedAt,
        answeredAt: Date.now(),
        answerLabel,
        declined: action === 'discard',
      })
      toast(answerLabel)
      if (nextKey) setPicked('review', nextKey)
    },
    [nextReviewKeyAfter, recordDoneBlocking, setPicked, t],
  )

  const handleLaterSelected = useCallback(() => {
    if (!selectedReview || answeredHold || messageSentHold) return
    const { key } = selectedReview
    const goOn = () => setPicked('review', nextReviewKeyAfter(key))
    const anchor = detailRef.current?.querySelector('[aria-keyshortcuts="L"]') ?? null
    if (selectedReview.kind === 'reminder') {
      const { reminder, title } = selectedReview.item
      const thenGoOn = (ask: TimeAsk): TimeAsk => ({
        ...ask,
        pick: async (choice) => {
          const next = await ask.pick(choice)
          if (next) return thenGoOn(next)
          goOn()
          return null
        },
      })
      openTimeMenu(thenGoOn(sessionTimeAsk(reminder.sessionId, title)), anchor)
      return
    }
    const message = selectedReview.kind === 'message' ? selectedReview.item : null
    const until = message ? message.laterAt : deferredBlocking[key]
    openTimeMenu(
      {
        subject:
          selectedReview.kind === 'bot_delivery'
            ? selectedReview.request.delivery?.summary || selectedReview.request.title
            : selectedReview.item.title,
        note: false,
        ...(until !== undefined ? { current: { at: until } } : {}),
        pick: ({ at }) => {
          const put = async () => {
            if (message) await useAgentInboxStore.getState().later(message.id, at)
            else deferBlocking(key, at)
          }
          void put().then(
            () => {
              goOn()
              toast(t('home.movedToEnd', { time: reminderTimeShort(at) }))
            },
            (caught: unknown) => toast(errorMessage(caught)),
          )
        },
      },
      anchor,
    )
  }, [
    selectedReview,
    answeredHold,
    messageSentHold,
    nextReviewKeyAfter,
    deferredBlocking,
    deferBlocking,
    setPicked,
    t,
  ])

  const handleReopenMessage = useCallback(
    async (item: AgentInboxItem) => {
      if (msgBusyId) return
      setMsgBusyId(item.id)
      try {
        await useAgentInboxStore.getState().reopen(item.id)
        setDrafts((prev) => ({ ...prev, [item.id]: initialDraftForMessage(item) }))
        setQueueFilter('all')
        setTab('review', true)
        setPicked('review', messageKey(item.id))
        toast(t('workbench.history.reopenedToast'))
      } catch (caught) {
        toast(errorMessage(caught))
      } finally {
        setMsgBusyId(null)
      }
    },
    [msgBusyId, setQueueFilter, setTab, setPicked, t],
  )

  const runArchiveReports = useCallback(
    async function execute(target?: {
      hostId?: string | null
      hostIds?: ReadonlyArray<string | null>
    }) {
      if (archivingReportsRef.current) return
      archivingReportsRef.current = true
      if (mountedRef.current) setArchivingReports(true)
      try {
        const options =
          target !== undefined
            ? target
            : (() => {
                const targetHostId = overviewHostFilterTarget(effectiveHostFilter)
                return targetHostId === undefined ? {} : { hostId: targetHostId }
              })()
        const result = await useAgentInboxStore.getState().archiveReports(options)
        if (result.failedHosts.length === 0) {
          if (result.archived > 0) {
            toast(t('workbench.topbar.archivedReportsToast', { count: result.archived }))
          }
          return
        }
        const failed = result.failedHosts
        const failedHostIds = failed.map((entry) => entry.hostId)
        const retryAction = {
          label: t('inbox.retry'),
          onClick: () => void execute({ hostIds: failedHostIds }),
        }
        if (result.archived > 0) {
          if (failed.length === 1) {
            const only = failed[0]!
            const detail = only.error.trim()
            toast(
              t('workbench.topbar.archiveReportsPartialHostToast', {
                count: result.archived,
                host: hostName(only.hostId),
              }),
              retryAction,
              {
                tone: 'warning',
                ...(detail ? { description: detail } : {}),
              },
            )
          } else {
            toast(
              t('workbench.topbar.archiveReportsPartialHostsToast', {
                archived: result.archived,
                count: failed.length,
              }),
              retryAction,
              {
                tone: 'warning',
                description: failed.map((entry) => hostName(entry.hostId)).join(t('separator')),
              },
            )
          }
          return
        }
        if (failed.length === 1) {
          const only = failed[0]!
          const detail = only.error.trim()
          const title =
            namesHosts || only.hostId !== null
              ? t('workbench.topbar.archiveReportsFailedHostToast', {
                  host: hostName(only.hostId),
                })
              : t('workbench.topbar.archiveReportsFailedToast')
          toast(title, retryAction, {
            tone: 'warning',
            ...(detail ? { description: detail } : {}),
          })
        } else {
          toast(
            t('workbench.topbar.archiveReportsFailedHostsToast', { count: failed.length }),
            retryAction,
            {
              tone: 'warning',
              description: failed.map((entry) => hostName(entry.hostId)).join(t('separator')),
            },
          )
        }
      } catch (caught) {
        toast(errorMessage(caught), undefined, { tone: 'warning' })
      } finally {
        archivingReportsRef.current = false
        if (mountedRef.current) setArchivingReports(false)
      }
    },
    [effectiveHostFilter, hostName, namesHosts, t],
  )

  const handleArchiveReports = useCallback(async () => {
    if (archivingReportsRef.current || archivableReportsCount === 0) return
    await runArchiveReports()
  }, [archivableReportsCount, runArchiveReports])

  const handleRefreshPanorama = useCallback(() => {
    const targetHosts = resolveOverviewRefreshHosts(
      effectiveHostFilter,
      remotes.map((remote) => ({ id: remote.id, online: isHostOnline(remote.connection) })),
    )
    if (targetHosts.length === 0) {
      if (effectiveHostFilter && effectiveHostFilter !== THIS_COMPUTER) {
        toast(
          t('workbench.topbar.refreshFailedHostToast', { host: hostName(effectiveHostFilter) }),
          undefined,
          {
            tone: 'warning',
            description: t('workbench.topbar.refreshHostOfflineDetail'),
          },
        )
      } else {
        toast(t('workbench.topbar.refreshFailedToast'), undefined, { tone: 'warning' })
      }
      return
    }
    void refresh
      .run(async () => {
        for (const hostId of targetHosts) {
          refreshHostArtifacts(hostId)
        }
        refreshOpenCodeLimits({ force: true, hostIds: targetHosts })
        const summary = await refreshOverviewHosts(
          targetHosts,
          {
            loadAgentInbox: (hostId) => useAgentInboxStore.getState().load(hostId),
            loadRoutines: (hostId) => useRoutinesStore.getState().load(hostId),
            loadBots: (hostId) => useBotsStore.getState().load(hostId),
          },
          errorMessage,
        )
        if (summary.status !== 'ok') {
          throw new OverviewRefreshError(summary)
        }
        return summary
      })
      .then(() => {
        toast(t('workbench.topbar.refreshedToast'))
      })
      .catch((caught: unknown) => {
        if (caught instanceof OverviewRefreshError) {
          const { summary } = caught
          const failed = summary.failedHosts
          if (summary.status === 'partial') {
            if (failed.length === 1) {
              const only = failed[0]!
              const title =
                namesHosts || only.hostId !== null
                  ? t('workbench.topbar.refreshPartialHostToast', { host: hostName(only.hostId) })
                  : t('workbench.topbar.refreshPartialToast')
              toast(title, undefined, {
                tone: 'warning',
                ...(only.errors[0] ? { description: only.errors[0] } : {}),
              })
            } else {
              toast(
                t('workbench.topbar.refreshPartialHostsToast', { count: failed.length }),
                undefined,
                {
                  tone: 'warning',
                  description: failed.map((item) => hostName(item.hostId)).join(t('separator')),
                },
              )
            }
            return
          }
          if (failed.length === 1) {
            const only = failed[0]!
            const title =
              namesHosts || only.hostId !== null
                ? t('workbench.topbar.refreshFailedHostToast', { host: hostName(only.hostId) })
                : t('workbench.topbar.refreshFailedToast')
            toast(title, undefined, {
              tone: 'warning',
              ...(only.errors[0] ? { description: only.errors[0] } : {}),
            })
          } else {
            toast(t('workbench.topbar.refreshFailedToast'), undefined, {
              tone: 'warning',
              ...(failed.length > 0
                ? { description: failed.map((item) => hostName(item.hostId)).join(t('separator')) }
                : {}),
            })
          }
          return
        }
        toast(t('workbench.topbar.refreshFailedToast'), undefined, {
          tone: 'warning',
          description: errorMessage(caught),
        })
      })
  }, [effectiveHostFilter, hostName, namesHosts, remotes, refresh, t])

  // ---- Batch safe permissions handlers ----
  const toggleBatchKey = useCallback(
    (key: string) => {
      const options = safeByKey.get(key)?.batchOptions
      if (!options) return
      clearBlockingHold()
      setBatchError(null)
      setBatchKeys((prev) =>
        prev.some(([id]) => id === key)
          ? prev.filter(([id]) => id !== key)
          : [...prev, [key, options.requestId]],
      )
    },
    [safeByKey, clearBlockingHold],
  )

  const selectAllSafe = useCallback(() => {
    clearBlockingHold()
    setBatchError(null)
    if (pickedBatchItems.length === safePermissions.length && safePermissions.length > 0) {
      setBatchKeys([])
      return
    }
    setBatchKeys(safePermissions.map((item) => [item.key, item.batchOptions!.requestId]))
  }, [clearBlockingHold, pickedBatchItems.length, safePermissions])

  const clearBatch = useCallback(() => {
    batchReviewPauseUntilRef.current = 0
    setBatchKeys([])
    setBatchError(null)
    setNarrowView('list')
  }, [])

  const openNarrowBatchReview = useCallback(() => {
    batchReviewPauseUntilRef.current = performance.now() + ANSWER_PAUSE_MS
    setNarrowView('detail')
  }, [])

  const handleBatchRespond = useCallback(
    async (decision: 'allow' | 'deny') => {
      if (batchBusy || pickedBatchItems.length === 0) return
      if (decision === 'allow' && performance.now() < batchReviewPauseUntilRef.current) return
      if (!pickedBatchItems.every(isCurrentBatchRequest)) return
      setBatchBusy(true)
      setBatchError(null)
      const targets = [...pickedBatchItems]
      const results = await Promise.allSettled(
        targets.map((item) => {
          const opt = item.batchOptions!
          const optionId = decision === 'allow' ? opt.allowOnceId : opt.denyId
          return respondToPermission(item.sessionId, opt.requestId, optionId)
        }),
      )
      let failed = 0
      const answeredSessions = new Map<string, OverviewUndoTarget>()
      const answeredKeys = new Set<string>()
      results.forEach((res, i) => {
        const item = targets[i]!
        if (res.status === 'fulfilled' || answeredBy(res.reason) !== undefined) {
          if (!answeredSessions.has(item.sessionId)) {
            answeredSessions.set(item.sessionId, {
              sessionId: item.sessionId,
              sessionTitle: item.subtitleSession,
              hostId: item.hostId,
            })
          }
          answeredKeys.add(item.key)
        } else {
          failed++
        }
      })
      for (const sessionId of answeredSessions.keys()) refreshSessionRequests(sessionId)
      setBatchBusy(false)
      if (failed > 0) {
        setBatchError(t('inbox.batch.partialError', { count: failed }))
        setBatchKeys((prev) => prev.filter(([key]) => !answeredKeys.has(key)))
        return
      }
      setBatchKeys([])
      const nextKey = flatVisibleQueue.find((i) => !answeredKeys.has(i.key))?.key ?? null
      const undoTargets = [...answeredSessions.values()]
      startBlockingHold({
        key: 'batch',
        item: null,
        index: 0,
        targets: undoTargets,
        initialTargetCount: undoTargets.length,
        notifiedSessionIds: [],
        undoFailure: null,
        outcome: { kind: decision === 'allow' ? 'allowed' : 'denied', deviceName: null },
        batchCount: targets.length,
        nextKey,
        startedAt: Date.now(),
      })
    },
    [batchBusy, pickedBatchItems, flatVisibleQueue, startBlockingHold, t],
  )

  const formatUndoTarget = useCallback(
    (target: OverviewUndoTarget): string => {
      const session =
        target.sessionTitle.trim() ||
        sessionsById[target.sessionId]?.title?.trim() ||
        target.sessionId
      if (namesHosts || target.hostId !== null) {
        return t('inbox.answered.undoSessionOnHost', {
          session,
          host: hostName(target.hostId),
        })
      }
      return session
    },
    [hostName, namesHosts, sessionsById, t],
  )

  const formatUndoFailureDetail = useCallback(
    (failed: readonly OverviewUndoFailure[]): string => {
      const sessions = formatOverviewUndoFailures(failed, formatUndoTarget, t('separator'))
      return sessions ? t('inbox.answered.undoFailedDetail', { sessions }) : ''
    },
    [formatUndoTarget, t],
  )

  const handleUndo = useCallback(async () => {
    if (!answeredHold || undoing) return
    const epoch = holdEpochRef.current
    if (undoInFlightEpochRef.current === epoch) return
    undoInFlightEpochRef.current = epoch
    setUndoing(true)
    const hold = answeredHold
    if (holdTimerRef.current !== null) {
      clearTimeout(holdTimerRef.current)
      holdTimerRef.current = null
    }
    try {
      if (hold.item?.source === 'entry' && hold.item.entry.kind === 'decision') {
        try {
          await host('decisions.undo', {
            sessionId: hold.item.sessionId,
            entryId: hold.item.entryId,
          })
          refreshSessionRequests(hold.item.sessionId)
          if (mountedRef.current && holdEpochRef.current === epoch) {
            clearBlockingHold()
            setPicked('review', hold.item.key)
          }
        } catch (caught) {
          const target: OverviewUndoTarget = hold.targets[0] ?? {
            sessionId: hold.item.sessionId,
            sessionTitle: hold.item.subtitleSession,
            hostId: hold.item.hostId,
          }
          const failure: OverviewUndoFailure = { target, error: errorMessage(caught).trim() }
          const description = formatUndoFailureDetail([failure])
          toast(t('inbox.answered.undoFailed'), undefined, {
            tone: 'warning',
            ...(description ? { description } : {}),
          })
          if (mountedRef.current && holdEpochRef.current === epoch) {
            setAnsweredHold({
              ...hold,
              targets: [target],
              initialTargetCount: 1,
              notifiedSessionIds: [],
              undoFailure: {
                status: 'failed',
                failed: [failure],
                notifiedCount: 0,
                totalCount: 1,
              },
            })
          }
        }
        return
      }

      const prompt = t('inbox.answered.undoPrompt')
      const summary = await undoOverviewSessions(
        hold.targets,
        (sessionId) => {
          const senderKey = `${epoch}:${sessionId}`
          let sendUndoNote = undoNoteSendersRef.current.get(senderKey)
          if (!sendUndoNote) {
            sendUndoNote = createOverviewNoteSender(sessionId, prompt, 'denied')
            undoNoteSendersRef.current.set(senderKey, sendUndoNote)
          }
          return sendUndoNote().then(() => {
            undoNoteSendersRef.current.delete(senderKey)
          })
        },
        sendErrorMessage,
      )
      const nextHold = applyOverviewUndoResult(hold, summary)
      if (summary.status === 'ok') {
        toast(t('inbox.answered.undoneToast'))
        if (mountedRef.current && holdEpochRef.current === epoch) {
          clearBlockingHold()
          if (hold.nextKey) setPicked('review', hold.nextKey)
        }
        return
      }

      const description = formatUndoFailureDetail(summary.failed)
      const failureTitle =
        summary.status === 'partial' && nextHold?.undoFailure
          ? t('inbox.answered.undoPartialToast', {
              succeeded: nextHold.undoFailure.notifiedCount,
              total: nextHold.undoFailure.totalCount,
              count: summary.failed.length,
            })
          : summary.failed.length > 1
            ? t('inbox.answered.undoFailedSessions', { count: summary.failed.length })
            : t('inbox.answered.undoFailed')
      toast(failureTitle, undefined, {
        tone: 'warning',
        ...(description ? { description } : {}),
      })
      if (mountedRef.current && holdEpochRef.current === epoch) {
        if (nextHold) {
          setAnsweredHold(nextHold)
        } else {
          clearBlockingHold()
        }
      }
    } finally {
      if (undoInFlightEpochRef.current === epoch) {
        undoInFlightEpochRef.current = null
        if (mountedRef.current) setUndoing(false)
      }
    }
  }, [answeredHold, undoing, clearBlockingHold, formatUndoFailureDetail, setPicked, t])

  // ---- Full keyboard pipeline (J/K, 1-4, Mod+Enter, L, R, F, I, E, Mod+Z, layered Esc) ----
  const canEnlargeSelected = Boolean(
    (selectedReview?.kind === 'blocking' &&
      selectedReview.item.source === 'entry' &&
      selectedReview.item.entry.kind === 'decision') ||
    (selectedReview?.kind === 'message' &&
      Boolean(selectedReview.item.options?.some((o) => Boolean(o.preview)))),
  )

  const selectedHasOptions = Boolean(
    (selectedReview?.kind === 'message' && (selectedReview.item.options?.length ?? 0) > 0) ||
    (selectedReview?.kind === 'blocking' &&
      selectedReview.item.source === 'entry' &&
      (selectedReview.item.requestKind === 'question' ||
        selectedReview.item.requestKind === 'decision')),
  )

  useEffect(() => {
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.defaultPrevented || isImeComposingKeyEvent(event)) return
      const view = useViewStore.getState()
      if (
        view.main.kind !== 'overview' ||
        view.settings.open ||
        view.searchOpen ||
        view.shortcutsOpen
      ) {
        return
      }
      if (hasBlockingPopup()) return
      if (event.repeat && tab === 'review' && isRepeatedApprovalEnter(event)) {
        event.preventDefault()
        return
      }

      const target = eventOriginTarget(event) as HTMLElement | null
      const typing = isTypingTarget(target)
      const inReplyInput = Boolean(replyRef.current && target === replyRef.current)
      const onInteractiveControl = Boolean(
        target && target !== document.body && target.closest('button, a, [role="tab"]'),
      )

      const action = resolveHomeKeyAction({
        key: event.key,
        mod: isMod(event),
        shift: event.shiftKey,
        alt: event.altKey,
        meta: event.metaKey,
        ctrl: event.ctrlKey,
        isComposing: event.isComposing,
        typing,
        inReplyInput,
        onInteractiveControl,
        tab,
        hasSelected: Boolean(selectedReview),
        hasUndoHold: answeredHold !== null,
        isEnlarged: Boolean(enlargedBlockingDecision || enlargedMessagePick),
        canEnlarge: canEnlargeSelected,
        drawerOpen,
        isBatching: picking,
        hasOptions: selectedHasOptions,
        isSentAnimation: messageSentHold !== null,
      })
      if (!action) return
      if (event.repeat && action.type !== 'move') {
        event.preventDefault()
        return
      }
      if (stagePause.dropsKey(action, event)) {
        event.preventDefault()
        return
      }

      switch (action.type) {
        case 'undo':
          event.preventDefault()
          void handleUndo()
          return
        case 'blur-reply':
          event.preventDefault()
          ;(target as HTMLElement | null)?.blur()
          headRef.current?.focus({ preventScroll: true })
          return
        case 'toggle-enlarge':
          event.preventDefault()
          if (enlargedBlockingDecision || enlargedMessagePick) {
            setEnlargedKey(null)
          } else if (selectedReview) {
            setEnlargedKey(selectedReview.key)
          }
          return
        case 'close-enlarge':
          event.preventDefault()
          setEnlargedKey(null)
          return
        case 'toggle-drawer':
          event.preventDefault()
          toggleDrawer()
          return
        case 'close-drawer':
          event.preventDefault()
          setDrawerOpen(false)
          return
        case 'move': {
          if (visibleKeys.length === 0) return
          event.preventDefault()
          const idx = activeKey ? visibleKeys.indexOf(activeKey) : -1
          const nextIdx =
            idx < 0 ? 0 : Math.max(0, Math.min(visibleKeys.length - 1, idx + action.delta))
          const nextKey = visibleKeys[nextIdx]!
          selectRow(nextKey)
          // Once it is drawn: the part of the queue it is in may not have been.
          requestAnimationFrame(() => scrollRowIntoView(nextKey))
          return
        }
        case 'clear-batch':
          event.preventDefault()
          clearBatch()
          return
        case 'open-session':
          event.preventDefault()
          openSelectedOrigin()
          return
        case 'focus-reply':
          event.preventDefault()
          if (narrow && narrowView === 'list') setNarrowView('detail')
          requestAnimationFrame(() => replyRef.current?.focus())
          return
        case 'later':
          event.preventDefault()
          handleLaterSelected()
          return
        case 'pick-option': {
          if (selectedReview?.kind === 'message' && selectedReview.item.options) {
            const opt = selectedReview.item.options[action.index]
            if (opt) {
              event.preventDefault()
              updateDraft(selectedReview.item, { option: opt.id })
            }
            return
          }
          const optionBtns = detailRef.current?.querySelectorAll<HTMLButtonElement>(
            'button.ui-xcc__row:not(:disabled), button.ks-dec__opt:not(:disabled)',
          )
          const btn = optionBtns?.[action.index]
          if (btn) {
            event.preventDefault()
            btn.click()
          }
          return
        }
        case 'decline': {
          if (selectedReview?.kind === 'message') {
            if (homeMessageViewModeOf(selectedReview.item) === 'approval') {
              event.preventDefault()
              void finishMessageAction(selectedReview.item, 'decline')
            }
            return
          }
          const denySel =
            '[data-ov-secondary]:not(:disabled), .ui-prc__btn--deny:not(:disabled), .ui-apc__btn--deny:not(:disabled), .ui-apc__deny:not(:disabled)'
          const deny =
            detailRef.current?.querySelector<HTMLButtonElement>(denySel) ??
            (queryProtectedControlInContainer(
              detailRef.current,
              denySel,
            ) as HTMLButtonElement | null)
          if (deny) {
            event.preventDefault()
            if (
              selectedReview?.kind === 'blocking' &&
              (selectedReview.item.source === 'entry' ||
                selectedReview.item.source === 'suggestion')
            ) {
              markActed(selectedReview.item, 'denied')
            }
            deny.click()
          }
          return
        }
        case 'primary': {
          if (picking) {
            event.preventDefault()
            if (narrow && narrowView === 'list') {
              openNarrowBatchReview()
              return
            }
            if (performance.now() < batchReviewPauseUntilRef.current) return
            void handleBatchRespond('allow')
            return
          }
          if (narrow && narrowView === 'list') {
            event.preventDefault()
            if (selectedReview) {
              batchReviewPauseUntilRef.current = performance.now() + ANSWER_PAUSE_MS
              setNarrowView('detail')
            }
            return
          }
          if (performance.now() < batchReviewPauseUntilRef.current) {
            event.preventDefault()
            return
          }
          if (selectedReview?.kind === 'message') {
            event.preventDefault()
            sendMessageAnswer(selectedReview.item)
            return
          }
          const primarySel =
            '[data-ov-primary]:not(:disabled), .ui-prc__btn--primary:not(:disabled), .ui-apc__btn--primary:not(:disabled), .ui-xcc__action:not(:disabled), .ks-dec__btn--primary:not(:disabled), [data-answer-enter]:not(:disabled)'
          const primary =
            detailRef.current?.querySelector<HTMLButtonElement>(primarySel) ??
            (queryProtectedControlInContainer(
              detailRef.current,
              primarySel,
            ) as HTMLButtonElement | null)
          if (primary) {
            if (!isMod(event) && primary.getAttribute('data-confirm-key') === 'mod-enter') {
              return
            }
            event.preventDefault()
            if (
              !primary.matches('[data-ov-primary]') &&
              selectedReview?.kind === 'blocking' &&
              (selectedReview.item.source === 'entry' ||
                selectedReview.item.source === 'suggestion')
            ) {
              markActed(
                selectedReview.item,
                primary.matches('.ui-prc__btn--deny, .ui-apc__btn--deny, .ui-apc__deny')
                  ? 'denied'
                  : 'allowed',
              )
            }
            primary.click()
          }
        }
      }
    }
    window.addEventListener('keydown', onKeyDown)
    return () => window.removeEventListener('keydown', onKeyDown)
  }, [
    tab,
    selectedReview,
    answeredHold,
    enlargedBlockingDecision,
    enlargedMessagePick,
    canEnlargeSelected,
    drawerOpen,
    picking,
    selectedHasOptions,
    messageSentHold,
    handleUndo,
    setEnlargedKey,
    toggleDrawer,
    setDrawerOpen,
    visibleKeys,
    activeKey,
    selectRow,
    scrollRowIntoView,
    clearBatch,
    openSelectedOrigin,
    narrow,
    narrowView,
    handleLaterSelected,
    updateDraft,
    finishMessageAction,
    markActed,
    openNarrowBatchReview,
    handleBatchRespond,
    sendMessageAnswer,
    stagePause,
  ])

  // ---- Context Drawer subject & clickable body chips ----
  const drawerSubject = useMemo<ContextDrawerSubject | null>(() => {
    if (tab !== 'review' || picking || !selectedReview) return null
    if (selectedReview.kind === 'blocking') {
      const req = selectedReview.item
      if (req.source === 'task') {
        return {
          sessionId: null,
          taskId: req.task.id,
          projectPath: req.task.projectPath,
          hostId: req.hostId,
        }
      }
      return {
        sessionId: req.sessionId,
        workSessionId:
          req.source === 'entry' && req.entry.kind === 'bot_work_request'
            ? sessionKeyForHost(
                req.entry.workSessionId,
                resolveRecordTargetHost(req.hostId, req.entry.workHostId),
              )
            : null,
        taskId: req.summary.task?.taskId ?? null,
        projectPath: req.projectPath,
        hostId: req.hostId,
        entryId: req.source === 'entry' ? req.entryId : null,
      }
    }
    if (selectedReview.kind === 'bot_delivery') {
      const req = selectedReview.request
      return {
        sessionId: req.sessionId,
        taskId: null,
        projectPath: req.projectPath,
        hostId: req.targetHostId ?? null,
        delivery: req.delivery ?? null,
      }
    }
    if (selectedReview.kind === 'reminder') {
      const { summary } = selectedReview.item
      return {
        sessionId: summary.id,
        taskId: summary.task?.taskId ?? null,
        projectPath: summary.projectPath,
        hostId: selectedReview.hostId,
      }
    }
    const msg = selectedReview.item
    return {
      sessionId: msg.sessionId,
      taskId: msg.taskId ?? null,
      projectPath: msg.projectPath ?? '',
      hostId: selectedReview.hostId,
      extraArtifacts: msg.artifacts,
    }
  }, [tab, picking, selectedReview])

  const contextChipsData = useReviewContextChips(drawerSubject)

  const handleOpenDrawerTab = useCallback(
    (nextTab: ContextDrawerTab, artifactId?: string) => {
      openDrawer(nextTab, artifactId ?? null)
    },
    [openDrawer],
  )

  const contextChipsNode = drawerSubject ? (
    <ReviewContextChips
      chips={contextChipsData}
      onOpenDiff={() => handleOpenDrawerTab('diff')}
      onOpenArtifact={(id) => handleOpenDrawerTab('artifact', id)}
      onOpenThread={() => handleOpenDrawerTab('thread')}
    />
  ) : null

  // ---- Live session activity for blocking 1.2s Undo hold ----
  const holdFirstSessionId = answeredHold?.targets[0]?.sessionId ?? null
  const holdReplica = useThreadsStore((s) =>
    holdFirstSessionId ? s.replicas[holdFirstSessionId] : undefined,
  )
  const holdSummary = useSessionsStore((s) =>
    holdFirstSessionId ? s.byId[holdFirstSessionId] : undefined,
  )
  const holdActivity =
    answeredHold?.item && holdReplica?.state
      ? liveActivityOf(holdReplica.state, answeredHold.item.projectPath)
      : holdSummary?.status === 'running'
        ? t('now.working')
        : null
  const holdNextItem = useMemo(() => {
    if (!answeredHold?.nextKey) return null
    const found = flatVisibleQueue.find((i) => i.key === answeredHold.nextKey)
    if (!found) return null
    return {
      title:
        found.kind === 'bot_delivery'
          ? found.request.delivery?.summary || found.request.title
          : found.item.title,
    }
  }, [answeredHold, flatVisibleQueue])

  // ---- Host filter dropdown choices (with several hosts) ----
  const hostMenuItems = useMemo<MenuItem[]>(() => {
    if (!namesHosts) return []
    const current = effectiveHostFilter ?? ALL_HOSTS_MENU
    return [
      {
        label: t('workbench.topbar.allComputers'),
        checked: current === ALL_HOSTS_MENU,
        onSelect: () => setHostFilter(null),
      },
      {
        label: hostName(null),
        checked: current === THIS_COMPUTER,
        divider: true,
        onSelect: () => setHostFilter(THIS_COMPUTER),
      },
      ...remotes.map((remote) => ({
        label: remote.name,
        checked: current === remote.id,
        description: isAway(remote.connection) ? t('idle') : undefined,
        onSelect: () => setHostFilter(remote.id),
      })),
    ]
  }, [namesHosts, effectiveHostFilter, remotes, hostName, setHostFilter, t])

  const hostFilterLabel =
    effectiveHostFilter === null
      ? t('workbench.topbar.allComputers')
      : effectiveHostFilter === THIS_COMPUTER
        ? hostName(null)
        : hostName(effectiveHostFilter)

  // ---- TopBar SegmentedControl options ----
  const topSegments = useMemo(
    () => [
      {
        value: 'review' as const,
        label: (
          <span className="k-ov-seg-label">
            <span>{t('workbench.tabs.review')}</span>
            {allGrouped.counts.blocking > 0 ? (
              <span className="k-ov-seg-count k-ov-seg-count--blocking k-ov-num">
                {allGrouped.counts.blocking}
              </span>
            ) : allGrouped.counts.total > 0 ? (
              <span className="k-ov-seg-count k-ov-seg-count--muted k-ov-num">
                {allGrouped.counts.total}
              </span>
            ) : null}
          </span>
        ),
      },
      {
        value: 'panorama' as const,
        label: (
          <span className="k-ov-seg-label">
            <span>{t('workbench.tabs.panorama')}</span>
            {liveJobs.length > 0 && (
              <span className="k-ov-seg-count k-ov-seg-count--muted k-ov-num">
                {t('workbench.tabs.runningCount', { count: liveJobs.length })}
              </span>
            )}
          </span>
        ),
      },
      {
        value: 'done' as const,
        label: (
          <span className="k-ov-seg-label">
            <span>{t('workbench.tabs.done')}</span>
            {doneItems.length > 0 && (
              <span className="k-ov-seg-count k-ov-seg-count--muted k-ov-num">
                {doneItems.length}
              </span>
            )}
          </span>
        ),
      },
    ],
    [allGrouped.counts.blocking, allGrouped.counts.total, liveJobs.length, doneItems.length, t],
  )

  const showList = !narrow || narrowView === 'list'
  const showDetail = !narrow || narrowView === 'detail'
  const canToggleContext =
    tab === 'review' && !picking && Boolean(selectedReview) && !answeredHold && !messageSentHold
  const canArchiveReports = tab === 'review' && archivableReportsCount > 0
  const topbarRef = useTopbarFit(`${tab} ${canArchiveReports} ${canToggleContext}`)

  // Build selected review item's top source header + semantic title block.
  const renderSelectedHeader = (entry: UnifiedReviewItem): ReactNode => {
    if (entry.kind === 'blocking') {
      const req = entry.item
      const tag = blockingTagOf(req)
      const isTask = req.source === 'task'
      const summary = isTask ? null : req.summary
      const branch = summary?.branch ?? null
      const remoteHost =
        (namesHosts && effectiveHostFilter === null) || req.hostId !== null
          ? hostName(req.hostId)
          : null
      const botId = summary?.bot?.botId ?? null
      const bot = botId ? botsById[botId] : undefined
      return (
        <>
          <SourceBar
            mark={
              isTask ? (
                <HomeMark size={16} task={req.task} />
              ) : (
                <HomeMark
                  size={14}
                  agentId={req.agentId}
                  agentHostId={req.agentHostId}
                  botId={botId}
                />
              )
            }
            agentLabel={
              isTask
                ? req.task.workflowName
                : bot
                  ? bot.name
                  : agentName(req.agentId, req.agentHostId)
            }
            sessionTitle={markHidden(req.subtitleSession)}
            branch={branch ? markHidden(branch) : null}
            hostLabel={remoteHost ? markHidden(remoteHost) : null}
            timeText={longAgo(req.askedAt, now)}
            openLabel={isTask ? t('workbench.stage.openTask') : t('workbench.stage.openSession')}
            onOpen={openSelectedOrigin}
          />
          <div className="k-ov-detail-kicker">
            <span className="k-ov-pill" data-tone={tag.tone}>
              {tag.label}
            </span>
          </div>
          <h2
            ref={headRef}
            className="k-ov-detail-title"
            data-mono={req.monoTitle || undefined}
            tabIndex={-1}
            dir="auto"
          >
            {markHidden(req.title)}
          </h2>
        </>
      )
    }

    if (entry.kind === 'bot_delivery') {
      const req = entry.request
      const bot = botsById[req.botId]
      const remoteHost =
        (namesHosts && effectiveHostFilter === null) || req.targetHostId !== null
          ? hostName(req.targetHostId ?? null)
          : null
      return (
        <>
          <SourceBar
            mark={
              <HomeMark
                size={16}
                agentId={req.agentId}
                agentHostId={req.targetHostId ?? null}
                botId={req.botId}
              />
            }
            agentLabel={bot?.name ?? t('source.bot')}
            sessionTitle={markHidden(req.projectName)}
            branch={req.branch ? markHidden(req.branch) : null}
            hostLabel={remoteHost ? markHidden(remoteHost) : null}
            timeText={longAgo(entry.askedAt, now)}
            openLabel={
              req.sessionId ? t('workbench.stage.openSession') : t('workbench.stage.openBot')
            }
            onOpen={openSelectedOrigin}
          />
          <div className="k-ov-detail-kicker">
            <span className="k-ov-pill" data-tone="primary">
              {t('workbench.stage.botDeliveryTag')}
            </span>
          </div>
          <h2 ref={headRef} className="k-ov-detail-title" tabIndex={-1} dir="auto">
            {req.title}
          </h2>
        </>
      )
    }

    if (entry.kind === 'reminder') {
      const { summary, title } = entry.item
      const bot = summary.bot ? botsById[summary.bot.botId] : undefined
      return (
        <>
          <SourceBar
            mark={
              <HomeMark
                size={14}
                agentId={summary.agentId}
                agentHostId={entry.hostId}
                botId={bot?.id ?? null}
              />
            }
            agentLabel={bot?.name ?? agentName(summary.agentId, entry.hostId)}
            sessionTitle={
              summary.scratch ? ts('project.noProject') : basename(hostPath(summary.projectPath))
            }
            branch={summary.branch ?? null}
            hostLabel={
              (namesHosts && effectiveHostFilter === null) || entry.hostId !== null
                ? hostName(entry.hostId)
                : null
            }
            timeText={t('reminder.cameDue', { ago: longAgo(entry.askedAt, now) })}
            openLabel={t('workbench.stage.openSession')}
            onOpen={openSelectedOrigin}
          />
          <div className="k-ov-detail-kicker">
            <span className="k-ov-pill">
              <Icon icon={Clock01Icon} size={12} />
              {t('reminder.tag')}
            </span>
          </div>
          <h2 ref={headRef} className="k-ov-detail-title" tabIndex={-1} dir="auto">
            {title}
          </h2>
        </>
      )
    }

    const msg = entry.item
    const tag = messageTagOf(msg)
    const summary = sessionsById[msg.sessionId]
    const botId = msg.botId ?? summary?.bot?.botId ?? null
    const bot = botId ? botsById[botId] : undefined
    const resolvedAgentId = msg.agentId ?? summary?.agentId ?? null
    const remoteHost =
      (namesHosts && effectiveHostFilter === null) || entry.hostId !== null
        ? hostName(entry.hostId)
        : null
    return (
      <>
        <SourceBar
          mark={
            <HomeMark
              size={14}
              agentId={resolvedAgentId}
              agentHostId={entry.hostId}
              botId={botId}
              sessionId={msg.sessionId}
            />
          }
          agentLabel={
            bot
              ? bot.name
              : msg.agentName || (resolvedAgentId ? agentName(resolvedAgentId, entry.hostId) : '')
          }
          sessionTitle={msg.taskTitle}
          branch={summary?.branch ?? null}
          hostLabel={remoteHost}
          timeText={longAgo(msg.createdAt, now)}
          openLabel={t('workbench.stage.openSession')}
          onOpen={openSelectedOrigin}
        />
        <div className="k-ov-detail-kicker">
          <span className="k-ov-pill" data-tone={tag.tone}>
            {tag.label}
          </span>
        </div>
        <h2 ref={headRef} className="k-ov-detail-title" tabIndex={-1} dir="auto">
          {msg.title}
        </h2>
      </>
    )
  }

  return (
    <div
      ref={rootRef}
      data-kettu-region="overview"
      className="k-ov"
      data-narrow={narrow || undefined}
    >
      {/* ---------- 1. 3-Column Head in the Title Row ---------- */}
      <header
        ref={topbarRef}
        data-kettu-region="topbar"
        data-corner-head=""
        className={cn('k-ov-topbar app-region-drag', SHEET_HEAD)}
        data-cornered={cornered || undefined}
      >
        <div className="k-ov-topbar__left">
          {cornered && <CornerControlsSpace />}
          <span className="k-ov-topbar__icon">
            <Icon icon={pageIcon('overview')} size={16} />
          </span>
          <h1 className="k-ov-topbar__title">{t('title')}</h1>
          {namesHosts && hostMenuItems.length > 0 && (
            <div>
              <Dropdown
                align="start"
                items={hostMenuItems}
                trigger={({ open, toggle }) => (
                  <button
                    type="button"
                    className="k-ov-host-btn"
                    aria-label={`${t('workbench.topbar.computerFilter')}: ${hostFilterLabel}`}
                    aria-expanded={open}
                    aria-haspopup="menu"
                    onClick={toggle}
                  >
                    <Icon icon={ComputerIcon} size={13} />
                    <span className="truncate">{hostFilterLabel}</span>
                    <Icon icon={ArrowDown01Icon} size={12} />
                  </button>
                )}
              />
            </div>
          )}
        </div>

        <div className="k-ov-topbar__center">
          <SegmentedControl<OverviewTab>
            aria-label={t('workbench.tabsLabel')}
            value={tab}
            segments={topSegments}
            onChange={(next) => {
              clearBlockingHold()
              clearMessageSentHold()
              setTab(next, true)
            }}
          />
        </div>

        <div className="k-ov-topbar__right">
          {canArchiveReports && (
            <Button
              variant="ghost"
              size="sm"
              disabled={archivingReports}
              aria-label={t('workbench.topbar.archiveReports')}
              title={t('workbench.topbar.archiveReportsHint')}
              onClick={() => void handleArchiveReports()}
            >
              <Icon icon={Archive03Icon} size={14} />
              <span className="k-ov-archive__label">{t('workbench.topbar.archiveReports')}</span>
            </Button>
          )}
          {canToggleContext && (
            <Button
              variant="quiet"
              size="sm"
              aria-pressed={drawerOpen}
              aria-label={t('workbench.topbar.context')}
              aria-keyshortcuts="I"
              title={`${t('workbench.topbar.contextHint')} (I)`}
              onClick={toggleDrawer}
            >
              <Icon icon={SidebarRightIcon} size={14} />
              <span className="k-ov-context__label">{t('workbench.topbar.context')}</span>
            </Button>
          )}
          {tab === 'panorama' && (
            <Button
              variant="ghost"
              size="icon-sm"
              aria-label={t('workbench.topbar.refresh')}
              title={t('workbench.topbar.refresh')}
              onClick={handleRefreshPanorama}
            >
              <RefreshMark phase={refresh.phase} className="size-[15px]" />
            </Button>
          )}
          {captioned && <CaptionSpace />}
        </div>
      </header>

      {/* ---------- 2. On-Demand System Alert Strip (0px when healthy) ---------- */}
      <OverviewAlertStrip hostFilter={effectiveHostFilter} />

      {/* ---------- 3. Main View Stage ---------- */}
      <div className="k-ov-body">
        {tab === 'review' ? (
          <div className="k-ov-desk">
            {/* Left Review Queue (288px) */}
            {showList && (
              <aside
                className="k-ov-queue"
                data-has-batch={picking || undefined}
                aria-label={t('workbench.tabs.review')}
              >
                {allReviewItems.length > 3 && (
                  <div className="k-ov-queue-filters" role="tablist">
                    {(['all', 'permission', 'plan', 'delivery', 'failure'] as const).map((key) => (
                      <button
                        key={key}
                        type="button"
                        role="tab"
                        aria-selected={queueFilter === key}
                        className="k-ov-filter-pill"
                        data-active={queueFilter === key || undefined}
                        onClick={() => setQueueFilter(key)}
                      >
                        {t(`workbench.filters.${key}`)}
                      </button>
                    ))}
                  </div>
                )}

                {loading ? (
                  <div className="k-ov-queue-scroll" aria-busy="true">
                    {Array.from({ length: 5 }).map((_, i) => (
                      <div key={i} className="k-ov-q-row k-ov-q-row--skel">
                        <Skeleton className="size-4 rounded-full" />
                        <div className="flex flex-1 flex-col gap-1.5">
                          <Skeleton className="h-3.5 w-4/5" />
                          <Skeleton className="h-3 w-3/5" />
                        </div>
                      </div>
                    ))}
                  </div>
                ) : (
                  <div
                    ref={attachList}
                    className="k-ov-queue-scroll"
                    role="listbox"
                    aria-label={t('workbench.tabs.review')}
                  >
                    {visibleGrouped.blocking.length > 0 && (
                      <section className="k-ov-q-group" aria-label={t('workbench.groups.blocking')}>
                        <div className="k-ov-q-group__head">
                          <span>{t('workbench.groups.blocking')}</span>
                          <div className="k-ov-q-group__right">
                            {safePermissions.length >= 2 && (
                              <button
                                type="button"
                                className="k-ov-q-group__act"
                                onClick={selectAllSafe}
                              >
                                {pickedBatchItems.length === safePermissions.length
                                  ? t('inbox.batch.clearSelection')
                                  : t('home.batchSelectSafe')}
                              </button>
                            )}
                            <span className="k-ov-q-group__count k-ov-num">
                              {visibleGrouped.blocking.length}
                            </span>
                          </div>
                        </div>
                        {visibleGrouped.blocking.map((entry) => {
                          if (entry.kind !== 'blocking') return null
                          const tag = blockingTagOf(entry.item)
                          const remoteHost =
                            namesHosts && effectiveHostFilter === null
                              ? hostName(entry.hostId)
                              : null
                          const projectLabel =
                            entry.item.source === 'task'
                              ? basename(hostPath(entry.item.task.projectPath))
                              : entry.item.summary.scratch
                                ? ts('project.noProject')
                                : basename(hostPath(entry.item.projectPath))
                          return (
                            <QueueBlockingRow
                              key={entry.key}
                              item={entry.item}
                              selected={!picking && entry.key === activeKey}
                              checked={batchSet.has(entry.key)}
                              picking={picking}
                              sending={answeredHold?.key === entry.key}
                              tagLabel={tag.label}
                              tagTone={tag.tone}
                              projectLabel={projectLabel || entry.item.subtitleSession}
                              remoteHost={remoteHost}
                              now={now}
                              onSelect={selectRow}
                              onToggleBatch={toggleBatchKey}
                            />
                          )
                        })}
                      </section>
                    )}

                    {visibleGrouped.delivery.length > 0 && (
                      <section className="k-ov-q-group" aria-label={t('workbench.groups.delivery')}>
                        <div className="k-ov-q-group__head">
                          <span>{t('workbench.groups.delivery')}</span>
                          <span className="k-ov-q-group__count k-ov-num">
                            {visibleGrouped.delivery.length}
                          </span>
                        </div>
                        <QueueChunks entries={visibleGrouped.delivery} activeKey={activeKey}>
                          {(entry) => {
                            const remoteHost =
                              namesHosts && effectiveHostFilter === null
                                ? hostName(entry.hostId)
                                : null
                            if (entry.kind === 'bot_delivery') {
                              return (
                                <QueueBotDeliveryRow
                                  key={entry.key}
                                  rowKey={entry.key}
                                  request={entry.request}
                                  selected={!picking && entry.key === activeKey}
                                  picking={picking}
                                  remoteHost={remoteHost}
                                  now={now}
                                  onSelect={selectRow}
                                />
                              )
                            }
                            if (entry.kind === 'reminder') {
                              return (
                                <QueueReminderRow
                                  key={entry.key}
                                  item={entry.item}
                                  selected={!picking && entry.key === activeKey}
                                  picking={picking}
                                  remoteHost={remoteHost}
                                  now={now}
                                  onSelect={selectRow}
                                />
                              )
                            }
                            if (entry.kind !== 'message') return null
                            const tag = messageTagOf(entry.item)
                            return (
                              <QueueMessageRow
                                key={entry.key}
                                rowKey={entry.key}
                                msg={entry.item}
                                msgHostId={entry.hostId}
                                selected={!picking && entry.key === activeKey}
                                picking={picking}
                                sending={messageSentHold?.key === entry.key}
                                tagLabel={tag.label}
                                tagTone={tag.tone}
                                remoteHost={remoteHost}
                                now={now}
                                onSelect={selectRow}
                              />
                            )
                          }}
                        </QueueChunks>
                      </section>
                    )}

                    {visibleGrouped.failure.length > 0 && (
                      <section className="k-ov-q-group" aria-label={t('workbench.groups.failure')}>
                        <div className="k-ov-q-group__head">
                          <span>{t('workbench.groups.failure')}</span>
                          <span className="k-ov-q-group__count k-ov-num">
                            {visibleGrouped.failure.length}
                          </span>
                        </div>
                        <QueueChunks entries={visibleGrouped.failure} activeKey={activeKey}>
                          {(entry) => {
                            if (entry.kind !== 'message') return null
                            const tag = messageTagOf(entry.item)
                            const remoteHost =
                              namesHosts && effectiveHostFilter === null
                                ? hostName(entry.hostId)
                                : null
                            return (
                              <QueueMessageRow
                                key={entry.key}
                                rowKey={entry.key}
                                msg={entry.item}
                                msgHostId={entry.hostId}
                                selected={!picking && entry.key === activeKey}
                                picking={picking}
                                sending={messageSentHold?.key === entry.key}
                                tagLabel={tag.label}
                                tagTone={tag.tone}
                                remoteHost={remoteHost}
                                now={now}
                                onSelect={selectRow}
                              />
                            )
                          }}
                        </QueueChunks>
                      </section>
                    )}

                    {flatVisibleQueue.length === 0 && (
                      <p className="k-ov-queue-empty">
                        {allReviewItems.length > 0
                          ? t('workbench.queue.emptyFiltered')
                          : t('home.listEmptyOpen')}
                      </p>
                    )}
                  </div>
                )}

                {picking && (
                  <div className="k-ov-queue-batch">
                    <span>
                      {t('workbench.queue.batchSelected', { count: pickedBatchItems.length })}
                    </span>
                    <div className="k-ov-queue-batch__acts">
                      {narrow && (
                        <Button
                          variant="default"
                          size="xs"
                          className="shrink-0"
                          onClick={openNarrowBatchReview}
                        >
                          {t('workbench.queue.batchReview')}
                        </Button>
                      )}
                      <Button variant="ghost" size="xs" className="shrink-0" onClick={clearBatch}>
                        {t('inbox.batch.clearSelection')}
                      </Button>
                    </div>
                  </div>
                )}

                {/* Quiet 36px footer replacing the old bottom-left RunningNow popover */}
                <button
                  type="button"
                  className="k-ov-queue-footer"
                  onClick={() => setTab('panorama', true)}
                >
                  {liveJobs.length > 0 ? (
                    <Badge variant="attention">
                      {t('workbench.queue.runningFooter', { count: liveJobs.length })}
                    </Badge>
                  ) : (
                    <span>{t('workbench.queue.quietFooter')}</span>
                  )}
                  <Icon icon={ArrowRight01Icon} size={14} />
                </button>
              </aside>
            )}

            {/* Center 680px Single-Layer Reading Stage */}
            {showDetail && (
              <section
                ref={detailRef}
                className="k-ov-stage"
                aria-label={t('workbench.tabs.review')}
                {...stagePause.handlers}
              >
                <PausedTitle pause={stagePause.pause} />
                {narrow && (
                  <div className="k-ov-narrow-bar">
                    <Button variant="ghost" size="xs" onClick={() => setNarrowView('list')}>
                      <Icon icon={ArrowLeft01Icon} size={14} />
                      <span>{t('workbench.queue.backToQueue')}</span>
                    </Button>
                  </div>
                )}

                {enlargedBlockingDecision ? (
                  <div
                    className="k-ov-enlarged-wrap"
                    onCompositionStart={() => enlargedDecisionIme.onCompositionStart()}
                    onCompositionEnd={() => enlargedDecisionIme.onCompositionEnd()}
                    onBlur={() => enlargedDecisionIme.reset()}
                    onClickCapture={(event) => {
                      const btn = (event.target as HTMLElement | null)?.closest('button')
                      if (btn?.closest('.ks-dec__actions')) {
                        markActed(enlargedBlockingDecision.item)
                      }
                    }}
                    onKeyDownCapture={(event) => {
                      if (
                        resolveOverviewBlockingCardCaptureKey(event, {
                          isDecision: true,
                          imeGuard: enlargedDecisionIme,
                        }) === 'acted'
                      ) {
                        markActed(enlargedBlockingDecision.item)
                      }
                    }}
                  >
                    <OverviewAnswerScope
                      item={enlargedBlockingDecision.item}
                      onBegin={beginBlockingAnswer}
                    >
                      <DecisionFullCard
                        key={enlargedBlockingDecision.item.key}
                        sessionId={enlargedBlockingDecision.item.sessionId}
                        entry={enlargedBlockingDecision.entry}
                        agentName={enlargedBlockingDecision.agentDisplay}
                        enlarged
                        onCloseEnlarge={() => setEnlargedKey(null)}
                        backLabel={t('title')}
                      />
                    </OverviewAnswerScope>
                  </div>
                ) : enlargedMessagePick ? (
                  <div className="k-ov-enlarged-wrap">
                    <HomeEnlargedPick
                      item={enlargedMessagePick}
                      value={draftFor(enlargedMessagePick).option}
                      busy={msgBusyId === enlargedMessagePick.id}
                      onPick={(id) => updateDraft(enlargedMessagePick, { option: id })}
                      onSend={() => sendMessageAnswer(enlargedMessagePick)}
                      onClose={() => setEnlargedKey(null)}
                    />
                  </div>
                ) : loading ? (
                  <div className="k-ov-stage-scroll">
                    <div className="k-ov-stage-inner" aria-busy="true">
                      <Skeleton className="h-4 w-56" />
                      <Skeleton className="mt-4 h-7 w-3/4" />
                      <Skeleton className="mt-3 h-12 w-full" />
                      <Skeleton className="mt-5 h-32 w-full" />
                    </div>
                  </div>
                ) : picking ? (
                  <HomeBatchDetail
                    picked={pickedBatchItems}
                    allBlocking={blockingList}
                    busy={batchBusy}
                    error={batchError}
                    onRemove={(key) => {
                      if (pickedBatchItems.length <= 1) setNarrowView('list')
                      toggleBatchKey(key)
                    }}
                    onClear={clearBatch}
                    onRespond={(decision) => void handleBatchRespond(decision)}
                  />
                ) : answeredHold ? (
                  <div className="k-ov-stage-scroll">
                    <div className="k-ov-stage-inner">
                      {answeredHold.item && (
                        <>
                          <SourceBar
                            mark={
                              <HomeMark
                                size={14}
                                agentId={answeredHold.item.agentId}
                                agentHostId={answeredHold.item.agentHostId}
                                botId={answeredHold.item.summary.bot?.botId ?? null}
                              />
                            }
                            agentLabel={agentName(
                              answeredHold.item.agentId,
                              answeredHold.item.agentHostId,
                            )}
                            sessionTitle={answeredHold.item.subtitleSession}
                            branch={answeredHold.item.summary.branch ?? null}
                            hostLabel={
                              (namesHosts && effectiveHostFilter === null) ||
                              answeredHold.item.hostId !== null
                                ? hostName(answeredHold.item.hostId)
                                : null
                            }
                            timeText={longAgo(answeredHold.item.askedAt, now)}
                            openLabel={t('workbench.stage.openSession')}
                            onOpen={() => openRequestSession(answeredHold.item!)}
                          />
                          <h2 ref={headRef} className="k-ov-detail-title" tabIndex={-1} dir="auto">
                            {answeredHold.item.title}
                          </h2>
                        </>
                      )}
                      <HomeSentView
                        tone={answeredHold.undoFailure ? 'warning' : 'success'}
                        title={
                          answeredHold.undoFailure
                            ? answeredHold.undoFailure.status === 'partial'
                              ? t('inbox.answered.undoPartialToast', {
                                  succeeded: answeredHold.undoFailure.notifiedCount,
                                  total: answeredHold.undoFailure.totalCount,
                                  count: answeredHold.undoFailure.failed.length,
                                })
                              : answeredHold.undoFailure.failed.length > 1
                                ? t('inbox.answered.undoFailedSessions', {
                                    count: answeredHold.undoFailure.failed.length,
                                  })
                                : t('inbox.answered.undoFailed')
                            : t('home.sentTitle')
                        }
                        detail={
                          answeredHold.undoFailure
                            ? formatUndoFailureDetail(answeredHold.undoFailure.failed)
                            : answeredHold.batchCount !== undefined
                              ? answeredHold.outcome.kind === 'denied'
                                ? t('inbox.answered.batchDenied', {
                                    count: answeredHold.batchCount,
                                  })
                                : t('inbox.answered.batchAllowed', {
                                    count: answeredHold.batchCount,
                                  })
                              : answeredHold.outcome.kind === 'denied'
                                ? t('inbox.answered.denied')
                                : answeredHold.outcome.kind === 'allowed'
                                  ? t('inbox.answered.allowed')
                                  : t('inbox.answered.answered')
                        }
                        activity={answeredHold.undoFailure ? null : holdActivity}
                        onUndo={() => void handleUndo()}
                        undoLabel={
                          answeredHold.undoFailure
                            ? t('inbox.answered.undoRetry')
                            : t('inbox.answered.undo')
                        }
                        undoing={undoing}
                        onDismiss={
                          answeredHold.undoFailure && !holdNextItem
                            ? () => clearBlockingHold()
                            : undefined
                        }
                        dismissLabel={t('inbox.answered.undoDismiss')}
                        nextPreview={holdNextItem}
                        onSkipWait={() => {
                          const next = answeredHold.nextKey
                          clearBlockingHold()
                          if (next) setPicked('review', next)
                        }}
                      />
                    </div>
                  </div>
                ) : messageSentHold && messageSentDisplay ? (
                  <div className="k-ov-stage-scroll">
                    <div className="k-ov-stage-inner">
                      <SourceBar
                        mark={
                          <HomeMark
                            size={14}
                            agentId={messageSentHold.item.agentId}
                            agentHostId={agentInboxHosts[messageSentHold.item.id] ?? null}
                            botId={messageSentHold.item.botId ?? null}
                            sessionId={messageSentHold.item.sessionId}
                          />
                        }
                        agentLabel={
                          messageSentHold.item.agentName ||
                          (messageSentHold.item.agentId
                            ? agentName(
                                messageSentHold.item.agentId,
                                agentInboxHosts[messageSentHold.item.id] ?? null,
                              )
                            : '')
                        }
                        sessionTitle={messageSentHold.item.taskTitle}
                        branch={null}
                        hostLabel={
                          (namesHosts && effectiveHostFilter === null) ||
                          (agentInboxHosts[messageSentHold.item.id] ?? null) !== null
                            ? hostName(agentInboxHosts[messageSentHold.item.id] ?? null)
                            : null
                        }
                        timeText={longAgo(messageSentHold.item.createdAt, now)}
                        openLabel={t('workbench.stage.openSession')}
                        onOpen={() => openMessageSession(messageSentHold.item)}
                      />
                      <h2 ref={headRef} className="k-ov-detail-title" tabIndex={-1} dir="auto">
                        {messageSentDisplay.item.title}
                      </h2>
                      <HomeSentView
                        title={messageSentDisplay.title}
                        detail={messageSentDisplay.detail}
                      />
                    </div>
                  </div>
                ) : selectedReview ? (
                  selectedReview.kind === 'blocking' ? (
                    selectedReview.item.source === 'entry' ? (
                      <OverviewAnswerScope
                        key={selectedReview.key}
                        item={selectedReview.item}
                        onBegin={beginBlockingAnswer}
                      >
                        <HomeBlockingEntryBody
                          item={selectedReview.item}
                          header={renderSelectedHeader(selectedReview)}
                          contextChips={contextChipsNode}
                          replyRef={replyRef}
                          onMarkActed={(hint, note) =>
                            markActed(selectedReview.item as InboxEntryItem, hint, note)
                          }
                          onNoteDeliveryFailed={(error, retryNote) =>
                            showNoteDeliveryFailure(
                              error,
                              retryNote,
                              t('workbench.stage.noteSendFailed'),
                              t('workbench.stage.noteRetry'),
                              t('workbench.stage.noteRetrySent'),
                            )
                          }
                          onLater={() => handleLaterSelected()}
                          onEnlarge={
                            selectedReview.item.entry.kind === 'decision'
                              ? () => setEnlargedKey(selectedReview.key)
                              : undefined
                          }
                        />
                      </OverviewAnswerScope>
                    ) : selectedReview.item.source === 'suggestion' ? (
                      <OverviewAnswerScope
                        key={selectedReview.key}
                        item={selectedReview.item}
                        onBegin={beginBlockingAnswer}
                      >
                        <HomeBlockingSuggestionBody
                          item={selectedReview.item}
                          header={renderSelectedHeader(selectedReview)}
                          contextChips={contextChipsNode}
                          onMarkActed={(hint) =>
                            markActed(selectedReview.item as InboxSuggestionItem, hint)
                          }
                          onLater={() => handleLaterSelected()}
                        />
                      </OverviewAnswerScope>
                    ) : selectedReview.item.source === 'task' ? (
                      <HomeBlockingTaskBody
                        key={selectedReview.key}
                        item={selectedReview.item}
                        header={renderSelectedHeader(selectedReview)}
                        contextChips={contextChipsNode}
                        onLater={() => handleLaterSelected()}
                      />
                    ) : (
                      <div className="k-ov-stage-scroll">
                        <div className="k-ov-stage-inner">
                          {renderSelectedHeader(selectedReview)}
                          <div className="k-ov-card-skeleton" aria-busy="true">
                            <Skeleton className="h-4 w-48" />
                            <Skeleton className="h-24 w-full" />
                          </div>
                        </div>
                      </div>
                    )
                  ) : selectedReview.kind === 'bot_delivery' ? (
                    <NativeBotDeliveryDetail
                      key={selectedReview.key}
                      request={selectedReview.request}
                      header={renderSelectedHeader(selectedReview)}
                      contextChips={contextChipsNode}
                      replyRef={replyRef}
                      onLater={() => handleLaterSelected()}
                      onActed={(action, note) =>
                        handleBotDeliveryActed(selectedReview.request, action, note)
                      }
                      onNoteDeliveryFailed={(error, retryNote) =>
                        showNoteDeliveryFailure(
                          error,
                          retryNote,
                          t('workbench.stage.noteSendFailed'),
                          t('workbench.stage.noteRetry'),
                          t('workbench.stage.noteRetrySent'),
                        )
                      }
                    />
                  ) : selectedReview.kind === 'reminder' ? (
                    <ReminderDetail
                      key={selectedReview.key}
                      item={selectedReview.item}
                      header={renderSelectedHeader(selectedReview)}
                      contextChips={contextChipsNode}
                      onLater={() => handleLaterSelected()}
                    />
                  ) : (
                    <HomeAgentMessageBody
                      key={selectedReview.key}
                      item={selectedReview.item}
                      header={renderSelectedHeader(selectedReview)}
                      contextChips={contextChipsNode}
                      draft={draftFor(selectedReview.item)}
                      busy={msgBusyId === selectedReview.item.id}
                      replyRef={replyRef}
                      onDraftChange={(patch) => updateDraft(selectedReview.item, patch)}
                      onSend={() => sendMessageAnswer(selectedReview.item)}
                      onDecline={() => void finishMessageAction(selectedReview.item, 'decline')}
                      onArchive={() => void finishMessageAction(selectedReview.item, 'archive')}
                      onLater={() => handleLaterSelected()}
                      onEnlarge={
                        selectedReview.item.options?.some((o) => Boolean(o.preview))
                          ? () => setEnlargedKey(selectedReview.key)
                          : undefined
                      }
                    />
                  )
                ) : (
                  <div className="k-ov-empty-center">
                    <div className="k-ov-empty-center__icon" aria-hidden="true">
                      <Icon icon={CheckmarkCircle02Icon} size={20} />
                    </div>
                    <h2 ref={headRef} className="k-ov-empty-center__title" tabIndex={-1}>
                      {t('home.caughtUp')}
                    </h2>
                    <p className="k-ov-empty-center__desc">
                      {liveJobs.length > 0
                        ? t('home.caughtUpRunning', { count: liveJobs.length })
                        : t('workbench.stage.caughtUpDesc')}
                    </p>
                    <Button variant="default" size="sm" onClick={() => setTab('panorama', true)}>
                      <span>{t('workbench.stage.goToPanorama')}</span>
                      <Icon icon={ArrowRight01Icon} size={14} />
                    </Button>
                  </div>
                )}
              </section>
            )}

            {/* On-Demand Right Context Preview Drawer (380px, collapsed by default) */}
            <ContextDrawer
              open={drawerOpen && canToggleContext}
              subject={drawerSubject}
              activeTab={drawerTab}
              selectedArtifactId={drawerArtifactId}
              onSelectTab={setDrawerTab}
              onSelectArtifact={(id) => openDrawer('artifact', id)}
              onClose={() => setDrawerOpen(false)}
            />
          </div>
        ) : tab === 'panorama' ? (
          <PanoramaView
            hostFilter={effectiveHostFilter}
            loading={loading}
            reviewCounts={allGrouped.counts}
            liveJobs={listedJobs}
            onGoToReview={() => setTab('review', true)}
          />
        ) : (
          <ResolvedView
            items={doneItems}
            busyId={msgBusyId}
            onReopenMessage={(item) => void handleReopenMessage(item)}
            onOpenEntrySession={openHistoryEntrySession}
          />
        )}
      </div>
    </div>
  )
}

/* ---------- Compact Unified Source Bar (Decision Stage Top Row) ---------- */

function SourceBar({
  mark,
  agentLabel,
  sessionTitle,
  branch,
  hostLabel,
  timeText,
  openLabel,
  onOpen,
}: {
  mark: ReactNode
  agentLabel: string
  sessionTitle: string
  branch: string | null
  hostLabel: string | null
  timeText: string
  openLabel: string
  onOpen: () => void
}) {
  return (
    <div className="k-ov-source-bar">
      <div className="k-ov-source-bar__meta">
        <span className="k-ov-source-bar__agent">
          {mark}
          <span>{agentLabel}</span>
        </span>
        {sessionTitle && (
          <>
            <span className="k-ov-source-bar__sep" aria-hidden="true">
              ·
            </span>
            <span className="truncate" dir="auto" title={sessionTitle}>
              {sessionTitle}
            </span>
          </>
        )}
        {branch && (
          <span className="k-ov-branch-chip k-ov-mono" title={branch}>
            <Icon icon={GitBranchIcon} size={11} />
            <span className="truncate">{branch}</span>
          </span>
        )}
        {hostLabel && (
          <>
            <span className="k-ov-source-bar__sep" aria-hidden="true">
              ·
            </span>
            <span>{hostLabel}</span>
          </>
        )}
        <span className="k-ov-source-bar__sep" aria-hidden="true">
          ·
        </span>
        <span className="k-ov-num">{timeText}</span>
      </div>
      <div className="k-ov-source-bar__actions">
        <Button variant="ghost" size="xs" aria-keyshortcuts="E" onClick={onOpen}>
          <span>{openLabel}</span>
          <kbd className="k-ov-kbd">E</kbd>
          <Icon icon={ArrowUpRight01Icon} size={12} />
        </Button>
      </div>
||||||| d0b9fd1aa0d4444c797b943baf02bc9dc1d1b4dc
=======
// Main Overview & Inbox page (`main.kind === 'overview'`):
// - Segmented title-bar switcher between Overview (project-grouped live work) and Inbox
// - Kind filter tabs (collapsing to dropdown on narrow windows) and multi-select batch bar
// - Lazy right detail pane (440px for workflows, 392px for sessions/Bots/routines)
// - Pure local visibility/focus tracker driving the "While you were away" card

import { useCallback, useEffect, useMemo, useState } from 'react'
import {
  Archive03Icon,
  ArrowDown01Icon,
  CheckmarkCircle02Icon,
  Folder01Icon,
  StopCircleIcon,
  Tick02Icon,
} from '@hugeicons/core-free-icons'
import { useTranslation } from 'react-i18next'
import { Icon } from '@renderer/components/affect/app-shell'
import { SegmentedControl } from '@renderer/components/affect/segmented-control'
import { PartBoundary } from '@renderer/components/part-boundary'
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuTrigger,
} from '@renderer/components/ui/dropdown-menu'
import { toast } from '@renderer/components/ui/toast'
import { useInboxUiStore } from '@renderer/features/inbox/inbox-store'
import { useInboxSenders } from '@renderer/features/inbox/senders-model'
import { useInboxRequests } from '@renderer/features/inbox/use-requests'
import { useNarrowWindow } from '@renderer/features/shell/narrow'
import { TopBar } from '@renderer/features/shell/top-bar'
import { archivePickedWithUndo } from '@renderer/features/sidebar/archive-with-undo'
import { DeleteSessionDialog } from '@renderer/features/sidebar/session-menu'
import { DeleteTasksDialog } from '@renderer/features/tasks/delete-task-dialog'
import { errorMessage } from '@renderer/lib/host'
import { rowGlide } from '@renderer/lib/row-glide'
import { useNow } from '@renderer/lib/use-now'
import { OverviewAwayCard } from './overview-away-card'
import { OverviewDetailPane } from './overview-detail-pane'
import { useOverviewInboxModel } from './overview-inbox-model'
import { OverviewInboxView } from './overview-inbox-view'
import {
  useOverviewAwayCard,
  useOverviewModel,
  type OverviewAwaySummaryItem,
  type OverviewWorkItem,
} from './overview-model'
import { OverviewRow } from './overview-row'
import { OverviewStopDialog } from './overview-stop-dialog'
import { useOverviewUiStore, type OverviewFilterKind, type OverviewTab } from './overview-store'

const OVERVIEW_ROWS_GLIDE = rowGlide(
  '.k-ov-row',
  '[aria-current="true"]',
  (target, list) => target !== list && target.matches('.k-ov-group'),
)

const FILTER_ORDER: readonly OverviewFilterKind[] = ['all', 'flow', 'chat', 'bot', 'time']

export default function OverviewPage() {
  const { t, i18n } = useTranslation('overview')
  const narrow = useNarrowWindow()
  const now = useNow()

  const tab = useOverviewUiStore((s) => s.tab)
  const kind = useOverviewUiStore((s) => s.kind)
  const inboxProjectFilter = useOverviewUiStore((s) => s.inboxProjectFilter)
  const foldedProjects = useOverviewUiStore((s) => s.foldedProjects)
  const expandedSubs = useOverviewUiStore((s) => s.expandedSubs)
  const idleExpanded = useOverviewUiStore((s) => s.idleExpanded)
  const selectedKey = useOverviewUiStore((s) => s.selectedKey)
  const selectedStepId = useOverviewUiStore((s) => s.selectedStepId)
  const pickMode = useOverviewUiStore((s) => s.pickMode)
  const pickedKeys = useOverviewUiStore((s) => s.pickedKeys)
  const awaySince = useOverviewUiStore((s) => s.awaySince)
  const returnedAt = useOverviewUiStore((s) => s.returnedAt)
  const dismissedWatermark = useOverviewUiStore((s) => s.dismissedWatermark)
  const dismissedAwayIds = useOverviewUiStore((s) => s.dismissedAwayIds)

  const setTab = useOverviewUiStore((s) => s.setTab)
  const setKind = useOverviewUiStore((s) => s.setKind)
  const setInboxProjectFilter = useOverviewUiStore((s) => s.setInboxProjectFilter)
  const toggleProject = useOverviewUiStore((s) => s.toggleProject)
  const toggleSubs = useOverviewUiStore((s) => s.toggleSubs)
  const setIdleExpanded = useOverviewUiStore((s) => s.setIdleExpanded)
  const selectItem = useOverviewUiStore((s) => s.selectItem)
  const selectStep = useOverviewUiStore((s) => s.selectStep)
  const enterPickMode = useOverviewUiStore((s) => s.enterPickMode)
  const exitPickMode = useOverviewUiStore((s) => s.exitPickMode)
  const togglePicked = useOverviewUiStore((s) => s.togglePicked)
  const setPicked = useOverviewUiStore((s) => s.setPicked)
  const dismissAwayBatch = useOverviewUiStore((s) => s.dismissAwayBatch)

  const [stopTargets, setStopTargets] = useState<OverviewWorkItem[] | null>(null)
  const [deleteTarget, setDeleteTarget] = useState<OverviewWorkItem | null>(null)
  const [archivingBatch, setArchivingBatch] = useState(false)
  // Keep finished unread items in place after opening them during this Overview visit
  // so marking them read clears their dot without yanking the row or closing the detail pane.
  const [visitedDoneKeys, setVisitedDoneKeys] = useState<ReadonlySet<string>>(() => new Set())

  // Local visibility / focus presence tracker for "While you were away".
  useEffect(() => {
    const onHide = () => useOverviewUiStore.getState().noteWindowLeft()
    const onShow = () => useOverviewUiStore.getState().noteWindowReturned()
    const onVisibility = () => {
      if (document.visibilityState === 'hidden') onHide()
      else onShow()
    }
    document.addEventListener('visibilitychange', onVisibility)
    window.addEventListener('blur', onHide)
    window.addEventListener('focus', onShow)
    return () => {
      document.removeEventListener('visibilitychange', onVisibility)
      window.removeEventListener('blur', onHide)
      window.removeEventListener('focus', onShow)
    }
  }, [])

  const model = useOverviewModel(kind, visitedDoneKeys)
  const { badge: inboxBadge } = useInboxSenders()
  const requests = useInboxRequests(i18n.language)
  const inboxModel = useOverviewInboxModel(model, requests, inboxProjectFilter)
  const awayCard = useOverviewAwayCard(model, awaySince, dismissedWatermark, dismissedAwayIds)

  // If the selected filter kind empties out (except `chat` when idle sessions exist), reset to `all`.
  useEffect(() => {
    if (kind === 'all') return
    if (model.counts[kind] > 0) return
    if (kind === 'chat' && model.idleSessions.length > 0) return
    setKind('all')
  }, [kind, model.counts, model.idleSessions.length, setKind])

  const selectedItem = useMemo(() => {
    if (pickMode || !selectedKey) return null
    return model.byKey.get(selectedKey) ?? null
  }, [pickMode, selectedKey, model.byKey])

  // Visible rows for Select All in pick mode.
  const selectableItems = useMemo(() => {
    const out: OverviewWorkItem[] = []
    for (const group of model.groups) {
      if (foldedProjects[group.key]) continue
      out.push(...group.items)
    }
    if (kind === 'chat' && idleExpanded) {
      out.push(...model.idleSessions)
    }
    return out
  }, [model.groups, foldedProjects, kind, idleExpanded, model.idleSessions])

  const pickedItems = useMemo(
    () =>
      pickedKeys
        .map((key) => model.byKey.get(key))
        .filter((item): item is OverviewWorkItem => item !== undefined),
    [pickedKeys, model.byKey],
  )
  const pickedStoppable = useMemo(() => pickedItems.filter((item) => item.canStop), [pickedItems])
  const pickedArchivable = useMemo(
    () => pickedItems.filter((item) => item.canArchive),
    [pickedItems],
  )

  const rememberDoneVisit = useCallback((item: OverviewWorkItem | undefined) => {
    if (!item || (item.state !== 'done' && !item.unread)) return
    setVisitedDoneKeys((prev) => {
      if (prev.has(item.key)) return prev
      const next = new Set(prev)
      next.add(item.key)
      return next
    })
  }, [])

  const handleSelectRow = useCallback(
    (item: OverviewWorkItem) => {
      if (selectedKey !== item.key) rememberDoneVisit(item)
      selectItem(selectedKey === item.key ? null : item.key)
    },
    [selectItem, selectedKey, rememberDoneVisit],
  )

  const handleSelectStep = useCallback(
    (item: OverviewWorkItem, stepId: string) => {
      rememberDoneVisit(item)
      selectItem(item.key, stepId)
    },
    [selectItem, rememberDoneVisit],
  )

  const handleOpenInboxSender = useCallback(
    (senderKey: string) => {
      setInboxProjectFilter(null)
      useInboxUiStore.getState().selectSender(senderKey, {
        narrowOpen: true,
        showAllClear: false,
      })
      setTab('inbox')
    },
    [setTab, setInboxProjectFilter],
  )

  const handleAwayWaiting = useCallback(() => {
    setInboxProjectFilter(null)
    const firstInboxWaiting = inboxModel.waiting[0]
    const firstWorkWaiting = model.waitingItems[0]
    const firstKey = firstInboxWaiting?.key ?? firstWorkWaiting?.key ?? null
    if (firstKey) {
      const senderKey = firstInboxWaiting?.senderKey ?? firstWorkWaiting?.inboxSender?.key ?? null
      useInboxUiStore.getState().selectInboxItem(firstKey, {
        senderKey,
        narrowOpen: true,
        showAllClear: false,
      })
    } else {
      useInboxUiStore.getState().selectInboxItem(null, {
        senderKey: null,
        narrowOpen: false,
        showAllClear: false,
      })
    }
    setTab('inbox')
  }, [inboxModel.waiting, model.waitingItems, setInboxProjectFilter, setTab])

  const handleAwaySummary = useCallback(
    (summary: OverviewAwaySummaryItem) => {
      if (summary.itemKey && model.byKey.has(summary.itemKey)) {
        rememberDoneVisit(model.byKey.get(summary.itemKey))
        selectItem(summary.itemKey)
        return
      }
      handleOpenInboxSender(summary.senderKey)
    },
    [model.byKey, rememberDoneVisit, selectItem, handleOpenInboxSender],
  )

  const handleBatchArchive = async () => {
    if (archivingBatch || pickedArchivable.length === 0) return
    setArchivingBatch(true)
    try {
      const sessionIds = pickedArchivable
        .filter((item) => item.kind !== 'flow')
        .map((item) => item.id)
      const taskIds = pickedArchivable.filter((item) => item.kind === 'flow').map((item) => item.id)
      const allOk = await archivePickedWithUndo(sessionIds, taskIds)
      if (allOk) exitPickMode()
    } catch (caught) {
      toast(errorMessage(caught), undefined, { tone: 'warning' })
    } finally {
      setArchivingBatch(false)
    }
  }

  const visibleFilterKinds = useMemo(
    () =>
      FILTER_ORDER.filter(
        (k) =>
          k === 'all' || model.counts[k] > 0 || (k === 'chat' && model.idleSessions.length > 0),
      ),
    [model.counts, model.idleSessions.length],
  )

  const filterLabel = (k: OverviewFilterKind): string => {
    switch (k) {
      case 'all':
        return t('overview.filters.all')
      case 'flow':
        return t('overview.filters.flow')
      case 'chat':
        return t('overview.filters.chat')
      case 'bot':
        return t('overview.filters.bot')
      case 'time':
        return t('overview.filters.time')
    }
  }

  const switchTab = (next: OverviewTab) => {
    if (next !== tab) {
      setTab(next)
    }
  }

  const activeInboxProject =
    inboxProjectFilter && inboxModel.projects.some((p) => p.key === inboxProjectFilter)
      ? inboxModel.projects.find((p) => p.key === inboxProjectFilter)!
      : null
  const activeInboxProjectLabel = activeInboxProject
    ? activeInboxProject.isNoProject
      ? t('overview.noProject')
      : (activeInboxProject.name ?? t('overview.noProject'))
    : t('inbox.filter.allProjects')

  const hasAnySelectable = selectableItems.length > 0
  const allSelected =
    selectableItems.length > 0 && selectableItems.every((item) => pickedKeys.includes(item.key))

  const showQuietEmpty =
    model.groups.length === 0 && !(kind === 'chat' && model.idleSessions.length > 0)

  return (
    <div className="k-ov-page" data-kettu-region="overview" data-narrow={narrow ? '' : undefined}>
      <TopBar className="k-ov-top">
        <SegmentedControl<OverviewTab>
          variant="tray"
          kind="tabs"
          size="md"
          value={tab}
          onChange={switchTab}
          className="k-ov-seg app-region-no-drag"
          aria-label={t('overview.switcherLabel')}
          options={[
            { value: 'overview', label: t('overview.tabs.overview') },
            {
              value: 'inbox',
              label: (
                <span className="k-ov-seg__inbox">
                  <span>{t('overview.tabs.inbox')}</span>
                  {inboxModel.totalWaitingCount > 0 ? (
                    <span className="k-ov-seg__pill">{inboxModel.totalWaitingCount}</span>
                  ) : inboxModel.totalUnreadNewsCount > 0 || inboxBadge.unread > 0 ? (
                    <i className="k-ov-dot" aria-label={t('inbox.status.unread')} />
                  ) : null}
                </span>
              ),
            },
          ]}
        />

        <span className="flex-1" />

        {tab === 'inbox' && inboxModel.totalCount > 0 && (
          <div className="k-ov-top__right app-region-no-drag">
            <DropdownMenu>
              <DropdownMenuTrigger
                render={
                  <button
                    type="button"
                    className="k-ov-pick"
                    aria-label={t('inbox.filter.ariaLabel')}
                    data-overview-inbox-project=""
                  />
                }
              >
                <span className="max-w-40 truncate" dir="auto">
                  {activeInboxProjectLabel}
                </span>
                <Icon icon={ArrowDown01Icon} size={13} stroke={2} />
              </DropdownMenuTrigger>
              <DropdownMenuContent align="end">
                <DropdownMenuItem onClick={() => setInboxProjectFilter(null)}>
                  <span className="flex-1">{t('inbox.filter.allProjects')}</span>
                  <span className="text-tertiary tabular-nums">{inboxModel.totalCount}</span>
                  {activeInboxProject === null && (
                    <span className="ml-1.5 inline-flex text-ink">
                      <Icon icon={Tick02Icon} size={13} stroke={2.4} />
                    </span>
                  )}
                </DropdownMenuItem>
                {inboxModel.projects.map((proj) => {
                  const label = proj.isNoProject
                    ? t('overview.noProject')
                    : (proj.name ?? t('overview.noProject'))
                  const selected = activeInboxProject?.key === proj.key
                  return (
                    <DropdownMenuItem
                      key={proj.key}
                      onClick={() => setInboxProjectFilter(proj.key)}
                    >
                      <span className="flex-1 truncate" dir="auto">
                        {label}
                      </span>
                      <span className="text-tertiary tabular-nums">{proj.count}</span>
                      {selected && (
                        <span className="ml-1.5 inline-flex text-ink">
                          <Icon icon={Tick02Icon} size={13} stroke={2.4} />
                        </span>
                      )}
                    </DropdownMenuItem>
                  )
                })}
              </DropdownMenuContent>
            </DropdownMenu>
          </div>
        )}

        {tab === 'overview' && (
          <div className="k-ov-top__right app-region-no-drag">
            {visibleFilterKinds.length > 1 && !narrow && (
              <div
                className="k-ov-kinds"
                role="tablist"
                aria-label={t('overview.filters.ariaLabel')}
              >
                {visibleFilterKinds.map((k) => (
                  <button
                    key={k}
                    type="button"
                    role="tab"
                    aria-selected={kind === k}
                    data-overview-filter={k}
                    onClick={() => setKind(k)}
                  >
                    {filterLabel(k)}
                    <span>{model.counts[k]}</span>
                  </button>
                ))}
              </div>
            )}

            {visibleFilterKinds.length > 1 && narrow && (
              <DropdownMenu>
                <DropdownMenuTrigger
                  render={
                    <button type="button" className="k-ov-pick" data-overview-filter-menu="" />
                  }
                >
                  <span>{filterLabel(kind)}</span>
                  <Icon icon={ArrowDown01Icon} size={13} stroke={2} />
                </DropdownMenuTrigger>
                <DropdownMenuContent align="end">
                  {visibleFilterKinds.map((k) => (
                    <DropdownMenuItem key={k} onClick={() => setKind(k)}>
                      <span className="flex-1">{filterLabel(k)}</span>
                      <span className="text-tertiary tabular-nums">{model.counts[k]}</span>
                    </DropdownMenuItem>
                  ))}
                </DropdownMenuContent>
              </DropdownMenu>
            )}

            {(hasAnySelectable || pickMode) && (
              <button
                type="button"
                className="k-ov-pick"
                data-overview-pick=""
                onClick={() => (pickMode ? exitPickMode() : enterPickMode())}
              >
                {pickMode ? t('overview.actions.cancelSelect') : t('overview.actions.select')}
              </button>
            )}
          </div>
        )}
      </TopBar>

      {tab === 'inbox' ? (
        <div className="k-ov-two" data-kettu-region="overview-inbox">
          <PartBoundary>
            <OverviewInboxView model={inboxModel} narrow={narrow} />
          </PartBoundary>
        </div>
      ) : (
        <div
          className="k-ov-main"
          data-open={selectedItem ? '' : undefined}
          data-pick={pickMode ? '' : undefined}
          data-one={!model.showHost ? '' : undefined}
        >
          {!(narrow && selectedItem) && (
            <div className="k-ov-list">
              <div ref={OVERVIEW_ROWS_GLIDE} className="k-ov-in">
                {awayCard && (
                  <OverviewAwayCard
                    away={awayCard}
                    returnedAt={returnedAt ?? now}
                    selectedKey={selectedKey}
                    onHandleWaiting={handleAwayWaiting}
                    onOpenSummary={handleAwaySummary}
                    onDismiss={() => dismissAwayBatch(awayCard.batchIds)}
                  />
                )}

                {showQuietEmpty ? (
                  <div className="k-ov-empty" data-kettu-region="overview-empty">
                    <span className="k-ov-empty__icon" aria-hidden="true">
                      <Icon icon={CheckmarkCircle02Icon} size={20} stroke={1.8} />
                    </span>
                    <b>{t('overview.empty.title')}</b>
                    <p>{t('overview.empty.body')}</p>
                    {model.quietProjectsCount > 0 && (
                      <small>
                        {t('overview.quietProjects', { count: model.quietProjectsCount })}
                      </small>
                    )}
                  </div>
                ) : (
                  <>
                    {model.groups.map((group) => {
                      const shut = Boolean(foldedProjects[group.key])
                      const heading = group.isNoProject
                        ? t('overview.noProject')
                        : (group.name ?? t('overview.noProject'))
                      return (
                        <section
                          key={group.key}
                          className="k-ov-group"
                          data-shut={shut ? '' : undefined}
                          aria-label={heading}
                        >
                          <button
                            type="button"
                            className="k-ov-gh"
                            aria-expanded={!shut}
                            onClick={() => toggleProject(group.key)}
                          >
                            <Icon icon={ArrowDown01Icon} size={13} stroke={2} />
                            <b dir="auto">{heading}</b>
                            <span>{group.items.length}</span>
                            {shut && group.waitingCount > 0 && (
                              <em>{t('overview.group.waiting', { count: group.waitingCount })}</em>
                            )}
                            {shut && group.runningCount > 0 && (
                              <small>
                                {t('overview.group.running', { count: group.runningCount })}
                              </small>
                            )}
                          </button>

                          {!shut &&
                            group.items.map((item) => (
                              <OverviewRow
                                key={item.key}
                                item={item}
                                selected={selectedItem?.key === item.key}
                                selectedStepId={
                                  selectedItem?.key === item.key ? selectedStepId : null
                                }
                                pickMode={pickMode}
                                picked={pickedKeys.includes(item.key)}
                                subsExpanded={Boolean(expandedSubs[item.key])}
                                paneOpen={selectedItem !== null}
                                narrow={narrow}
                                showHost={model.showHost}
                                expandedFlowMode={kind === 'flow'}
                                now={now}
                                onSelect={handleSelectRow}
                                onSelectStep={handleSelectStep}
                                onTogglePick={togglePicked}
                                onToggleSubs={toggleSubs}
                                onRequestStop={(target) => setStopTargets([target])}
                                onRequestDelete={setDeleteTarget}
                              />
                            ))}
                        </section>
                      )
                    })}

                    {/* Idle ordinary sessions foldable section under Sessions filter */}
                    {kind === 'chat' && model.idleSessions.length > 0 && (
                      <section
                        className="k-ov-group k-ov-group--idle"
                        data-shut={!idleExpanded ? '' : undefined}
                        aria-label={t('overview.idleSessions')}
                      >
                        <button
                          type="button"
                          className="k-ov-gh"
                          aria-expanded={idleExpanded}
                          onClick={() => setIdleExpanded(!idleExpanded)}
                        >
                          <Icon icon={ArrowDown01Icon} size={13} stroke={2} />
                          <b>{t('overview.idleSessions')}</b>
                          <span>{model.idleSessions.length}</span>
                        </button>
                        {idleExpanded &&
                          model.idleSessions.map((item) => (
                            <OverviewRow
                              key={item.key}
                              item={item}
                              selected={selectedItem?.key === item.key}
                              selectedStepId={null}
                              pickMode={pickMode}
                              picked={pickedKeys.includes(item.key)}
                              subsExpanded={Boolean(expandedSubs[item.key])}
                              paneOpen={selectedItem !== null}
                              narrow={narrow}
                              showHost={model.showHost}
                              expandedFlowMode={false}
                              now={now}
                              onSelect={handleSelectRow}
                              onSelectStep={handleSelectStep}
                              onTogglePick={togglePicked}
                              onToggleSubs={toggleSubs}
                              onRequestStop={(target) => setStopTargets([target])}
                              onRequestDelete={setDeleteTarget}
                            />
                          ))}
                      </section>
                    )}

                    {/* Collapsed quiet projects footer line */}
                    {kind === 'all' && model.quietProjectsCount > 0 && (
                      <div className="k-ov-rest">
                        <Icon icon={Folder01Icon} size={15} stroke={1.7} />
                        <span>
                          {t('overview.quietProjects', { count: model.quietProjectsCount })}
                        </span>
                      </div>
                    )}
                  </>
                )}
              </div>
            </div>
          )}

          {selectedItem && (
            <OverviewDetailPane
              key={selectedItem.key}
              item={selectedItem}
              selectedStepId={selectedStepId}
              narrow={narrow}
              requests={requests}
              onSelectStep={selectStep}
              onClose={() => {
                selectItem(null)
              }}
              onOpenInboxSender={handleOpenInboxSender}
              onRequestStop={(target) => setStopTargets([target])}
            />
          )}

          {/* Floating multi-select batch bar */}
          {pickMode && (
            <div className="k-ov-bar" role="toolbar" data-kettu-region="overview-batch-bar">
              <span>
                {pickedItems.length > 0
                  ? t('overview.batch.selected', { count: pickedItems.length })
                  : t('overview.batch.hint')}
              </span>
              <button
                type="button"
                onClick={() =>
                  setPicked(allSelected ? [] : selectableItems.map((item) => item.key))
                }
              >
                {allSelected ? t('overview.batch.clearAll') : t('overview.batch.selectAll')}
              </button>
              <i aria-hidden="true" />
              <button
                type="button"
                disabled={pickedStoppable.length === 0}
                onClick={() => setStopTargets(pickedStoppable)}
              >
                <Icon icon={StopCircleIcon} size={15} stroke={1.7} />
                <span>
                  {pickedStoppable.length > 0
                    ? t('overview.batch.stopCount', { count: pickedStoppable.length })
                    : t('overview.actions.stop')}
                </span>
              </button>
              <button
                type="button"
                disabled={pickedArchivable.length === 0 || archivingBatch}
                onClick={() => void handleBatchArchive()}
              >
                <Icon icon={Archive03Icon} size={15} stroke={1.7} />
                <span>
                  {pickedArchivable.length > 0
                    ? t('overview.batch.archiveCount', { count: pickedArchivable.length })
                    : t('overview.actions.archive')}
                </span>
              </button>
            </div>
          )}
        </div>
      )}

      {/* Confirmation dialogs (single workflow stop, batch stop, delete session, delete workflow) */}
      <OverviewStopDialog
        targets={stopTargets ?? []}
        open={stopTargets !== null && stopTargets.length > 0}
        onOpenChange={(open) => !open && setStopTargets(null)}
        onSettled={() => {
          if (pickMode) exitPickMode()
        }}
      />

      {deleteTarget && deleteTarget.kind === 'flow' && deleteTarget.activityTask && (
        <DeleteTasksDialog
          tasks={[deleteTarget.activityTask.task]}
          open
          onOpenChange={(open) => !open && setDeleteTarget(null)}
          onDeleted={() => {
            if (selectedKey === deleteTarget.key) selectItem(null)
            setDeleteTarget(null)
          }}
        />
      )}

      {deleteTarget && deleteTarget.kind !== 'flow' && deleteTarget.kind !== 'time' && (
        <DeleteSessionDialog
          sessionId={deleteTarget.id}
          title={deleteTarget.title}
          open
          onOpenChange={(open) => !open && setDeleteTarget(null)}
          onDeleted={() => {
            if (selectedKey === deleteTarget.key) selectItem(null)
            setDeleteTarget(null)
          }}
        />
      )}
>>>>>>> 723e3ff8b3e7193bbecfc734eb25f473f836c8a9
    </div>
  )
}
