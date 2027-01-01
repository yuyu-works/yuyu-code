// Floating Request Card popover opened from the Request Bar.
// One blocking request at a time with Previous/Next paging, 4-second Undo bar,
// destructive permission safeguards, numbered question/decision keys (1-9), and
// reuse of existing thread answering helpers.

import { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react'
import { lastAgentMessageBefore, messagePreview } from './request-preview'
import { createPortal } from 'react-dom'
import {
  Alert02Icon,
  ArrowExpand01Icon,
  ArrowLeft01Icon,
  ArrowRight01Icon,
  Cancel01Icon,
  CommandLineIcon,
  Delete02Icon,
  Edit02Icon,
  File01Icon,
  FlowIcon,
  HelpCircleIcon,
  InformationCircleIcon,
  Tick02Icon,
} from '@hugeicons/core-free-icons'
import type { IconSvgElement } from '@hugeicons/react'
import { useTranslation } from 'react-i18next'
import { createImeCompositionGuard, shouldSubmitOnEnterKeyDown } from '@shared/ime-guard'
import { approvalInputOf, commandFields, showsCommandDirectory } from '@shared/command-input'
import { botChatOfSession, isExternalBotSource } from '@shared/bots'
import { hidesText, markHidden } from '@shared/hidden-text'
import { isMcpToolDisplay, KETTU_SERVER, mcpCallOf, parseJsonToolInput } from '@shared/mcp-call'
import {
  isSessionGrantOption,
  KETTU_ALLOW_BOT_MCP_OPTION_ID,
  KETTU_ALLOW_SESSION_OPTION_ID,
} from '@shared/permission-modes'
import {
  askedAccessOf,
  type ToolContent,
  type PermissionOption,
  type ToolKind,
  type ToolEntry,
  type BotWorkRequestEntry,
} from '@shared/thread'
import { openSessionHome } from '@renderer/features/bots/open-bot-chat'
import { Icon } from '@renderer/components/affect/app-shell'
import { PausedTitle } from '@renderer/components/paused-title'
import { ProtectedSurface } from '@renderer/components/ui/protected-surface'
import { Skeleton } from '@renderer/components/ui/skeleton'
import { toast } from '@renderer/components/ui/toast'
import { WorkflowSuggestionCard } from '@renderer/features/session/entries/suggestion-card'
import { DecisionPreviewMedia } from '@renderer/features/session/decision/decision-preview'
import {
  clippedApprovalDetails,
  hasMarkedHiddenLines,
  isHostClippedText,
  markHiddenLines,
} from '@renderer/features/session/entries/approval-text'
import { answeredBy, respondToQuestions } from '@renderer/features/session/entries/helpers'
import { isRealCommandInput } from '@renderer/features/session/entries/raw-params'
import { WorkChangesNotice } from '@renderer/features/session/entries/work-changes-notice'
import { hasOmittedWorkChanges } from '@renderer/features/session/entries/work-changes-state'
import { lazyPart } from '@renderer/components/lazy-part'
import { sameTaskRound } from '@renderer/features/tasks/same-task-round'
import { useTasksStore } from '@renderer/stores/tasks'
import { hasAriaOverlay } from '@renderer/features/session/session-overlay'
import { entryKey, isOwnAnswer, pendingAnswer, requestKey } from '@renderer/lib/own-answers'
import { AnswerPause, pauseHandlers } from '@renderer/lib/answer-pause'
import { setAnswerSubmitting, useAnswerSubmissions } from '@renderer/lib/use-answer-submissions'
import {
  descriptionWords,
  isGenericRejectAlwaysOption,
  optionName,
  toolTitle,
} from '@renderer/lib/host-words'
import {
  containsActiveElement,
  isEventInsideProtectedContainers,
} from '@renderer/lib/protected-surface'
import { basename } from '@renderer/lib/format'
import { errorCode, errorMessage, host, taskHost } from '@renderer/lib/host'
import { hostOfPath, hostPath } from '@renderer/lib/host-paths'
import { useProjectsStore } from '@renderer/stores/projects'
import { formatShortcut, isMac } from '@renderer/lib/platform'
import { rowGlide } from '@renderer/lib/row-glide'
import { sessionFolder } from '@renderer/lib/session-folder'
import { hostOfSession, useSessionsStore } from '@renderer/stores/sessions'
import { openSession } from '@renderer/stores/view'
import { revealMessage } from '@renderer/stores/reveal'
import { agentName } from '@renderer/stores/agents'
import { useBotsStore } from '@renderer/stores/bots'
import { pageIsKept, useKeptPage } from '@renderer/stores/kept-page'
import { isHostOnline, useOtherHosts } from '@renderer/stores/hosts'
import { focusSession, registerLiveViewer, useThreadsStore } from '@renderer/stores/threads'
import { useHostName } from '@renderer/stores/window-host'
import { useSuggestionsStore } from '@renderer/stores/workflow-suggestions'
import { InboxIdentityMark } from './inbox-mark'
import { useInboxUiStore } from './inbox-store'
import { undoRequest, useRequestPause, type RequestUndoRecord } from './request-actions'
import {
  dismissStaleRequest,
  markRequestAnsweredOptimistic,
  openRequestSession,
  isCurrentRequest,
  isDismissed,
  requestWasReplaced,
  requestInstance,
  requestHostOnline,
  useInboxRequestsStore,
  refreshSessionRequests,
} from './use-requests'
import {
  isEntryWaiting,
  permissionRiskOf,
  type InboxEntryItem,
  type InboxRequestItem,
  type InboxTaskItem,
} from './requests-model'
import { clearSentDraft, respondWithInboxNote } from './use-inbox-note'
import './request-card-more.css'

const OPTS_GLIDE = rowGlide('.k-ib-opt', '[data-picked]')
const UNDO_DURATION_MS = 4_000

export type { RequestUndoRecord }

type UndoRecord = RequestUndoRecord

function isTypingTarget(target: EventTarget | null): boolean {
  return (
    target instanceof HTMLElement &&
    (target.isContentEditable ||
      Boolean(target.closest('input, textarea, select, [contenteditable="true"], .cm-editor')))
  )
}

function platformModifier(event: Pick<KeyboardEvent, 'metaKey' | 'ctrlKey'>) {
  return isMac ? event.metaKey && !event.ctrlKey : event.ctrlKey && !event.metaKey
}

function splitRecommendedOption(label: string): { text: string; recommended: boolean } {
  const match = /\s*\((recommended)\)\s*$/i.exec(label)
  if (!match) return { text: label, recommended: false }
  return { text: label.slice(0, match.index).trim(), recommended: true }
}

function toolKindLabel(
  kind: ToolKind,
  t: ReturnType<typeof useTranslation<'overview'>>['t'],
): string {
  switch (kind) {
    case 'execute':
      return t('inbox.requests.toolKind.execute')
    case 'edit':
      return t('inbox.requests.toolKind.edit')
    case 'move':
      return t('inbox.requests.toolKind.move')
    case 'delete':
      return t('inbox.requests.toolKind.delete')
    case 'read':
      return t('inbox.requests.toolKind.read')
    case 'search':
      return t('inbox.requests.toolKind.search')
    default:
      return t('inbox.requests.toolKind.other')
  }
}

function toolIconOf(kind: ToolKind): IconSvgElement {
  switch (kind) {
    case 'execute':
      return CommandLineIcon
    case 'delete':
      return Delete02Icon
    case 'edit':
    case 'move':
      return Edit02Icon
    case 'read':
    case 'search':
      return File01Icon
    default:
      return InformationCircleIcon
  }
}

function useRequestProject(
  current: InboxRequestItem | null,
  requests: readonly InboxRequestItem[],
) {
  const projects = useProjectsStore((s) => s.projects)
  if (!current || (current.source !== 'task' && current.summary.scratch)) return ''
  const path = hostPath(current.projectPath)
  const siblings = [
    ...projects.filter((p) => hostOfPath(p.path) === current.hostId).map((p) => hostPath(p.path)),
    ...requests.filter((r) => r.hostId === current.hostId).map((r) => hostPath(r.projectPath)),
  ].filter((p) => p !== path && basename(p) === basename(path))
  if (!siblings.length) return basename(path)
  const parts = path.split(/[\\/]/)
  for (let n = 2; n < parts.length; n++) {
    const suffix = parts.slice(-n).join('/')
    if (!siblings.some((p) => p.split(/[\\/]/).slice(-n).join('/') === suffix)) return suffix
  }
  return path
}

export function RequestCard({
  requests,
  disconnected = null,
  anchorRef,
  inboxOnlyCount = 0,
  onOpenInbox,
}: {
  requests: readonly InboxRequestItem[]
  disconnected?: InboxRequestItem | null
  anchorRef: React.RefObject<HTMLButtonElement | null>
  inboxOnlyCount?: number
  onOpenInbox?: () => void
}) {
  const { t } = useTranslation('overview')
  const { t: ts } = useTranslation('session')
  const hostName = useHostName()
  const otherHosts = useOtherHosts()
  const botsById = useBotsStore((s) => s.byId)

  const open = useInboxUiStore((s) => s.requestCardOpen)
  const activeKey = useInboxUiStore((s) => s.activeRequestKey)
  const setActiveKey = useInboxUiStore((s) => s.setActiveRequestKey)
  const setHasUndo = useInboxUiStore((s) => s.setRequestCardHasUndo)
  const closeCard = useInboxUiStore((s) => s.closeRequestCard)
  const openDecisionCompare = useInboxUiStore((s) => s.openDecisionCompare)

  const target = useInboxUiStore((s) => s.pendingRequest)
  const currentIndex = useMemo(() => {
    if (target)
      return requests.findIndex(
        (r) =>
          r.source === 'entry' && r.sessionId === target.sessionId && r.entryId === target.entryId,
      )
    if (requests.length === 0) return -1
    if (activeKey) {
      const idx = requests.findIndex((r) => r.key === activeKey)
      if (idx >= 0) return idx
    }
    return 0
  }, [requests, activeKey, target])

  useLayoutEffect(() => {
    if (!target || !open || useInboxUiStore.getState().pendingRequest !== target) return
    if (currentIndex >= 0) {
      setActiveKey(requests[currentIndex]!.key)
      return
    }
    closeCard()
    const session = useSessionsStore.getState().byId[target.sessionId]
    revealMessage({ ...target, pos: null })
    if (session) openSessionHome(session)
    else openSession(target.sessionId, '')
  }, [currentIndex, requests, target, open, setActiveKey, closeCard])

  const current = disconnected ?? (currentIndex >= 0 ? requests[currentIndex]! : null)
  const project = useRequestProject(current, requests)

  const { ref: popRef, pause, handlers } = useRequestPause(current)
  const [lastAnswered, setLastAnswered] = useState<UndoRecord | null>(null)
  const undoTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null)
  const [pos, setPos] = useState<{ left: number; bottom: number }>({ left: 65, bottom: 72 })

  const clearUndo = useCallback(() => {
    if (undoTimerRef.current !== null) {
      clearTimeout(undoTimerRef.current)
      undoTimerRef.current = null
    }
    setLastAnswered(null)
    setHasUndo(false)
  }, [setHasUndo])

  useEffect(() => () => clearUndo(), [clearUndo])

  // Position popover directly above the Request Bar button, staying inside the viewport.
  useLayoutEffect(() => {
    if (!open && !lastAnswered) return
    const update = () => {
      const rect = anchorRef.current?.getBoundingClientRect()
      if (!rect) return
      const width = Math.min(440, window.innerWidth - 24)
      const left = Math.max(12, Math.min(rect.left, window.innerWidth - width - 12))
      const bottom = Math.max(16, window.innerHeight - rect.top + 8)
      setPos({ left, bottom })
    }
    update()
    window.addEventListener('resize', update)
    return () => window.removeEventListener('resize', update)
  }, [open, lastAnswered, anchorRef, requests.length])

  const [inFlight, setInFlight] = useState(0)
  const lastSubmitted = useRef<string | null>(null)
  const onSending = useCallback((sending: boolean, instance: string) => {
    if (sending) lastSubmitted.current = instance
    setInFlight((n) => n + (sending ? 1 : -1))
  }, [])

  // A live update can remove the selected request before a click or RPC reply.
  const shown = useRef(current)
  useLayoutEffect(() => {
    const prior = shown.current
    shown.current = current
    if (!open || prior?.source !== 'entry' || requests.some((item) => item.key === prior.key))
      return
    const { entry, entryId, sessionId } = prior
    if ((entry.kind !== 'tool' && entry.kind !== 'bot_work_request') || !entry.permission) return
    const id = entry.permission.requestId
    if (useAnswerSubmissions.getState().has(requestInstance(prior)) || isOwnAnswer(requestKey(id)))
      return
    if (isDismissed(entry, useInboxRequestsStore.getState().bySession[sessionId]?.dismissed)) return
    const live = useThreadsStore.getState().replicas[sessionId]?.state?.byId[entryId]
    if (live && !isEntryWaiting(live)) {
      toast(hasAnswer(live) ? t('inbox.requests.answered') : t('inbox.requests.expired'))
    }
  }, [current, open, requests, t])

  useLayoutEffect(() => {
    if (!open) return
    const trigger = anchorRef.current
    popRef.current?.focus({ preventScroll: true })
    return () => {
      if (trigger?.isConnected) trigger.focus({ preventScroll: true })
    }
  }, [open, anchorRef, popRef])
  useLayoutEffect(() => {
    const card = popRef.current
    if (open && card && document.activeElement === document.body && !hasAriaOverlay(card))
      card.focus({ preventScroll: true })
  })

  useLayoutEffect(() => {
    if (popRef.current) popRef.current.scrollTop = 0
  }, [current?.key, popRef])

  // Close when no requests and no undo bar remain.
  useEffect(() => {
    if (open && !current && !lastAnswered && !inFlight) {
      closeCard()
    }
  }, [open, current, lastAnswered, closeCard, inFlight])

  // Escape and outside pointer-down close the request card.
  useEffect(() => {
    if (!open) return
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.defaultPrevented || event.repeat || hasAriaOverlay(popRef.current ?? undefined))
        return
      if (event.key === 'Escape' && !event.isComposing && event.keyCode !== 229) {
        if (document.querySelector('[role="alertdialog"], [data-slot="alert-dialog-overlay"]')) {
          return
        }
        event.preventDefault()
        closeCard()
      }
    }
    const onPointerDown = (event: PointerEvent) => {
      const target = event.target as Node | null
      if (!target) return
      if (popRef.current && isEventInsideProtectedContainers(event, [popRef.current])) return
      if (anchorRef.current?.contains(target)) return
      if (
        target instanceof Element &&
        target.closest(
          '[data-kettu-region="decision-enlarge"], [role="menu"], [role="listbox"], [role="alertdialog"], [data-slot="alert-dialog-overlay"]',
        )
      ) {
        return
      }
      closeCard()
    }
    window.addEventListener('keydown', onKeyDown)
    window.addEventListener('pointerdown', onPointerDown, true)
    return () => {
      window.removeEventListener('keydown', onKeyDown)
      window.removeEventListener('pointerdown', onPointerDown, true)
    }
  }, [open, closeCard, anchorRef, popRef])

  const recordAnswered = useCallback(
    (record: UndoRecord) => {
      if (lastSubmitted.current !== record.instance) return
      if (undoTimerRef.current !== null) clearTimeout(undoTimerRef.current)
      setLastAnswered(record)
      setHasUndo(true)
      // Advance immediately to the next request in the list.
      const idx = requests.findIndex((r) => r.key === record.key)
      const next = requests[idx + 1] ?? requests[idx - 1] ?? null
      if (shown.current && requestInstance(shown.current) === record.instance) {
        setActiveKey(next && next.key !== record.key ? next.key : null)
      }
      undoTimerRef.current = setTimeout(() => {
        undoTimerRef.current = null
        setLastAnswered(null)
        setHasUndo(false)
      }, UNDO_DURATION_MS)
    },
    [requests, setActiveKey, setHasUndo],
  )

  const handleAnswerFailed = useCallback(
    (requestKey: string) => {
      setLastAnswered((prev) => {
        if (prev?.instance !== requestKey) return prev
        if (undoTimerRef.current !== null) {
          clearTimeout(undoTimerRef.current)
          undoTimerRef.current = null
        }
        setHasUndo(false)
        return null
      })
    },
    [setHasUndo],
  )

  const handleUndo = useCallback(async () => {
    if (!lastAnswered) return
    const rec = lastAnswered
    clearUndo()
    if ((await undoRequest(rec)) && rec.isDecision) setActiveKey(rec.key)
  }, [lastAnswered, clearUndo, setActiveKey])

  if (!open && !lastAnswered) return null
  if (!current && !lastAnswered) return null

  const undoStrip = lastAnswered ? (
    <div className="k-ib-last" role="status">
      <span className="k-ib-last__icon" aria-hidden="true">
        <Icon icon={Tick02Icon} size={14} stroke={2.2} />
      </span>
      <span className="k-ib-last__title" dir="auto">
        {lastAnswered.title}
      </span>
      <span className="max-w-1/2 shrink-0 truncate" dir="auto">
        {lastAnswered.label}
      </span>
      <button
        type="button"
        className="k-ib-last__undo"
        aria-description={lastAnswered.isDecision ? undefined : t('inbox.requests.pauseHint')}
        title={lastAnswered.isDecision ? undefined : t('inbox.requests.pauseHint')}
        onClick={() => void handleUndo()}
      >
        {lastAnswered.isDecision ? t('inbox.actions.undo') : t('inbox.requests.pause')}
      </button>
    </div>
  ) : null

  if (!current || !open) {
    return createPortal(
      <section
        ref={popRef}
        className="k-ib-pop k-ib-pop--end"
        style={{ left: pos.left, bottom: pos.bottom }}
        role="status"
      >
        {undoStrip}
      </section>,
      document.body,
    )
  }

  const sourceHost = current.source === 'task' ? current.hostId : hostOfSession(current.summary)
  const remoteIds = [...new Set([current.hostId, sourceHost])].filter(
    (id): id is string => id !== null,
  )
  const offline = remoteIds.find(
    (id) => !isHostOnline(otherHosts.find((h) => h.id === id)?.connection),
  )
  const hostLabel = remoteIds.length
    ? remoteIds
        .map((id) => t('inbox.requests.remote', { name: markHidden(hostName(id)) }))
        .join(' · ')
    : otherHosts.length
      ? hostName(null)
      : null
  const separator = t('inbox.meta.sep')
  const contextLine = [hostLabel, project].filter(Boolean).join(separator)
  const contextTitle = [hostLabel ?? hostName(null), project && hostPath(current.projectPath)]
    .filter(Boolean)
    .join(separator)
  const bot =
    current.source !== 'task' && current.summary.bot?.botId
      ? (botsById[current.summary.bot.botId] ?? null)
      : null

  const stepPage = (delta: number) => {
    if (requests.length <= 1) return
    const nextIdx = (currentIndex + delta + requests.length) % requests.length
    setActiveKey(requests[nextIdx]!.key)
  }

  return createPortal(
    <section
      ref={popRef}
      tabIndex={-1}
      className="k-ib-pop"
      style={{
        left: pos.left,
        bottom: pos.bottom,
        maxHeight: `calc(100dvh - ${pos.bottom}px - max(16px, calc(var(--title-row) + 4px)))`,
      }}
      role="dialog"
      aria-label={t('inbox.requests.dialogLabel')}
      data-kettu-region="request-card"
      {...handlers}
    >
      <PausedTitle pause={pause} />
      <header className="k-ib-pop__head">
        <span className="k-ib-who k-ib-who--sm">
          {current.source === 'task' ? (
            <Icon icon={FlowIcon} size={17} />
          ) : (
            <InboxIdentityMark
              agentId={current.agentId}
              bot={bot}
              size={18}
              botSize={22}
              hostId={current.agentHostId}
            />
          )}
        </span>
        <span className="k-ib-pop__meta">
          <span className="k-ib-pop__title" dir="auto" title={current.subtitleSession}>
            {current.subtitleSession}
          </span>
          {contextLine && (
            <span className="k-ib-pop__sub" title={contextTitle} dir="auto">
              {contextLine}
            </span>
          )}
        </span>
        {!disconnected && requests.length > 1 && (
          <span className="k-ib-pop__nav">
            <button
              type="button"
              className="k-ib-pop__icon-btn"
              aria-label={t('inbox.requests.previous')}
              onClick={() => stepPage(-1)}
            >
              <Icon icon={ArrowLeft01Icon} size={14} stroke={2} />
            </button>
            <span>
              {t('inbox.requests.pager', { current: currentIndex + 1, total: requests.length })}
            </span>
            <button
              type="button"
              className="k-ib-pop__icon-btn"
              aria-label={t('inbox.requests.next')}
              onClick={() => stepPage(1)}
            >
              <Icon icon={ArrowRight01Icon} size={14} stroke={2} />
            </button>
          </span>
        )}
        <button
          type="button"
          className="k-ib-pop__icon-btn k-ib-pop__icon-btn--close"
          aria-label={t('inbox.actions.close')}
          onClick={closeCard}
        >
          <Icon icon={Cancel01Icon} size={15} stroke={1.9} />
        </button>
      </header>

      {offline ? (
        <p role="status">{t('inbox.requests.offline', { name: markHidden(hostName(offline)) })}</p>
      ) : (
        <RequestCardBody
          key={current.key}
          inPopover
          item={current}
          ts={ts}
          onSending={onSending}
          onAnswered={recordAnswered}
          onAnswerFailed={handleAnswerFailed}
          onEnlargeDecision={(sessionId, entryId) => openDecisionCompare(sessionId, entryId)}
          onClose={closeCard}
        />
      )}

      {inboxOnlyCount > 0 && onOpenInbox && (
        <button
          type="button"
          className="k-ib-pop__more"
          data-has-undo={lastAnswered ? '' : undefined}
          data-kettu-region="request-card-more-in-inbox"
          onClick={onOpenInbox}
        >
          <span>{t('inbox.requests.moreInInbox', { count: inboxOnlyCount })}</span>
          <Icon icon={ArrowRight01Icon} size={14} stroke={1.9} />
        </button>
      )}

      {undoStrip}
    </section>,
    document.body,
  )
}

const CancelTaskDialog = lazyPart(() =>
  import('@renderer/features/tasks/cancel-task-dialog').then((module) => ({
    default: module.CancelTaskDialog,
  })),
)

function TaskRequestBody({ item, onClose }: { item: InboxTaskItem; onClose: () => void }) {
  const { t } = useTranslation(['overview', 'tasks'])
  const [stopping, setStopping] = useState<InboxTaskItem['task'] | null>(null)
  const [busy, setBusy] = useState(false)
  const question = item.task.steps.find((s) => s.question)?.question
  return (
    <div>
      <div className="k-ib-ask">
        <div className="k-ib-ask__top">
          <span className="k-ib-ask__icon">
            <Icon icon={FlowIcon} size={16} stroke={1.7} />
          </span>
          <span className="k-ib-ask__label" dir="auto">
            {item.title}
          </span>
        </div>
        {question && (
          <p className="k-ib-note" dir="auto">
            {question}
          </p>
        )}
      </div>
      <footer className="k-ib-pop__foot">
        {item.task.status === 'running' && (
          <button
            type="button"
            className="k-ib-btn"
            disabled={busy}
            onClick={() => setStopping(item.task)}
          >
            {t('tasks:stepTray.stopWorkflow')}
          </button>
        )}
        <span className="flex-1" />
        <button
          type="button"
          className="k-ib-btn"
          data-kind="main"
          onClick={() => {
            onClose()
            openRequestSession(item)
          }}
        >
          {t('inbox.requests.openTask')}
        </button>
      </footer>
      {stopping && (
        <CancelTaskDialog
          task={stopping}
          open
          onOpenChange={(open) => {
            if (!open) setStopping(null)
          }}
          onCancelStart={(target) => {
            const state = useTasksStore.getState()
            const live = state.summaries[target.id]
            if (
              !live ||
              live.archivedAt != null ||
              live.status !== 'running' ||
              !sameTaskRound(target, live) ||
              (state.hosts[target.id] ?? null) !== item.hostId ||
              taskHost(target.id) !== item.hostId ||
              !requestHostOnline(item.hostId)
            )
              return false
            setBusy(true)
          }}
          onCancelSettled={() => setBusy(false)}
          onCancelled={onClose}
        />
      )}
    </div>
  )
}

export function RequestCardBody({
  item,
  inPopover,
  ts,
  onAnswered,
  onAnswerFailed,
  onSending,
  onEnlargeDecision,
  onClose,
}: {
  item: InboxRequestItem
  inPopover?: boolean
  ts: ReturnType<typeof useTranslation<'session'>>['t']
  onAnswered: (record: UndoRecord) => void
  onAnswerFailed?: (requestKey: string) => void
  onSending?: (sending: boolean, instance: string) => void
  onEnlargeDecision: (sessionId: string, entryId: string) => void
  onClose: () => void
}) {
  const { t } = useTranslation('overview')

  if (item.source === 'loading') {
    if (item.error) {
      return (
        <SessionLink
          title={t('inbox.requests.loadFailed')}
          open={() => {
            onClose()
            openRequestSession(item)
          }}
          retry={() => refreshSessionRequests(item.sessionId)}
        />
      )
    }
    return (
      <div className="flex flex-col gap-2 py-2" aria-busy="true">
        <Skeleton className="h-4 w-48" />
        <Skeleton className="h-12 w-full" />
      </div>
    )
  }

  if (item.source === 'task') {
    return (
      <TaskRequestBody
        key={JSON.stringify([item.hostId, item.task.id])}
        item={item}
        onClose={onClose}
      />
    )
  }

  if (item.source === 'suggestion') {
    const live = useSuggestionsStore.getState().byId[item.suggestion.id] ?? item.suggestion
    const displayAgent = agentName(item.agentId, item.agentHostId)
    return (
      <div className="ks-thread">
        <WorkflowSuggestionCard card={live} hostId={item.hostId} agent={displayAgent} />
      </div>
    )
  }

  return (
    <EntryRequestBody
      item={item}
      inPopover={inPopover}
      ts={ts}
      onAnswered={onAnswered}
      onAnswerFailed={onAnswerFailed}
      onSending={onSending}
      onEnlargeDecision={onEnlargeDecision}
      onClose={onClose}
    />
  )
}

function SessionLink({
  title,
  open,
  retry,
}: {
  title: string
  open: (() => void) | null
  retry?: () => void
}) {
  const { t } = useTranslation('overview')
  return (
    <div data-kettu-region={retry ? 'inbox-request-error' : undefined}>
      <div className="k-ib-ask">
        <div className="k-ib-ask__top">
          <Icon icon={HelpCircleIcon} size={16} />
          <span className="k-ib-ask__label">{markHiddenLines(title)}</span>
        </div>
      </div>
      {open && (
        <footer className="k-ib-pop__foot">
          <span className="flex-1" />
          {retry && (
            <button type="button" className="k-ib-btn" onClick={retry}>
              {t('inbox.requests.retryLoad')}
            </button>
          )}
          <button type="button" className="k-ib-btn" onClick={open}>
            {t('inbox.requests.openSession')}
          </button>
        </footer>
      )}
    </div>
  )
}

type Tool = ToolEntry | BotWorkRequestEntry

// Keep both sides of every change in the protected text. Anything we cannot show
// completely (including non-text attachments) still requires the session.
function approvalPart(part: ToolContent, inPopover: boolean): string | null {
  if (part.type === 'markdown') return part.permissionLines?.length ? null : part.markdown
  if (inPopover) return null
  if (part.type === 'ref') {
    const ref = part.ref
    return ref.kind === 'link' && ![ref.name, ref.uri].some(isHostClippedText)
      ? `${markHidden(ref.name)} <${markHidden(ref.uri)}>`
      : null
  }
  if (
    part.type !== 'diff' ||
    part.beforeUnknown ||
    !part.path ||
    isHostClippedText(part.path) ||
    (part.hunks && (!part.hunks.length || part.oldText !== '' || part.newText !== ''))
  )
    return null
  const path = markHidden(part.path)
  const lines = [`--- ${part.oldText === null ? '/dev/null' : path}`, `+++ ${path}`]
  for (const hunk of part.hunks ?? [part]) {
    if (isHostClippedText(hunk.oldText) || isHostClippedText(hunk.newText)) return null
    if (hunk.oldStart !== undefined && hunk.newStart !== undefined)
      lines.push(`@@ -${hunk.oldStart} +${hunk.newStart} @@`)
    if (hunk.oldText !== null) lines.push('-' + hunk.oldText.replaceAll('\n', '\n-'))
    lines.push('+' + hunk.newText.replaceAll('\n', '\n+'))
  }
  return lines.join('\n')
}

// Omit only an exact duplicate. A flag, alternate destination or changed body
// must be visible even when the agent supplied a diff.
function repeatsFileDetails(entry: Tool): boolean {
  if (entry.commandInput || !entry.rawInput) return false
  const diff = entry.content?.[0]
  if (
    entry.toolKind === 'edit' &&
    entry.content?.length === 1 &&
    diff?.type === 'diff' &&
    !diff.hunks
  )
    return (
      entry.rawInput ===
      JSON.stringify({
        file_path: diff.path,
        old_string: diff.oldText,
        new_string: diff.newText,
      })
    )
  if (entry.toolKind !== 'delete' || !entry.locations.length) return false
  const fields = parseJsonToolInput(entry.rawInput)
  if (!fields) return false
  const nonNull = Object.entries(fields).filter(([, value]) => value !== null)
  return (
    nonNull.length === 1 &&
    nonNull.every(
      ([key, value]) =>
        (key === 'path' || key === 'file_path') &&
        entry.locations.some(({ path }) => path === value),
    ) &&
    JSON.stringify(fields) === entry.rawInput
  )
}

function permissionDetails(entry: Tool, folder: string, inPopover = false, includeTitle = false) {
  const title = entry.kind === 'tool' ? entry.title : entry.toolTitle
  const reason = entry.kind === 'tool' ? entry.description : entry.reason
  const input = approvalInputOf(entry)
  const namedCall = mcpCallOf(title) !== null
  const content = entry.content ?? []
  const parts = content.map((part) => approvalPart(part, inPopover))
  const cwd =
    !inPopover && !namedCall && entry.toolKind === 'execute' && !showsCommandDirectory(input)
      ? hostPath(folder)
      : ''
  const redundant = !inPopover && !parts.includes(null) && repeatsFileDetails(entry)
  const lines = [
    ...(redundant ? [] : [input, entry.rawInput]),
    cwd && `cwd: ${markHidden(cwd)}`,
    ...entry.locations.map(({ path, line }) =>
      line === undefined ? markHidden(path) : `${markHidden(path)}:${line}`,
    ),
    ...parts,
    entry.permission?.reason,
    reason,
  ].filter((v): v is string => Boolean(v))
  const fields = commandFields(input)
  const command = fields?.command
  const hasCommand =
    isRealCommandInput({ toolKind: entry.toolKind, title, rawInput: input, content }) ||
    (typeof command === 'string' && command.trim() !== '') ||
    (Array.isArray(command) &&
      command.length > 0 &&
      command.every((arg) => typeof arg === 'string'))
  const incomplete =
    (entry.toolKind === 'execute' && !hasCommand && !namedCall) ||
    (entry.toolKind === 'delete' && !input && !entry.locations.length) ||
    entry.permission?.commandPreview !== undefined ||
    (entry.kind === 'tool'
      ? clippedApprovalDetails(entry)
      : Boolean(entry.permission?.clippedDetails?.length)) ||
    hasOmittedWorkChanges(entry) ||
    entry.locations.some((loc) => isHostClippedText(loc.path)) ||
    parts.includes(null) ||
    [title, cwd, input, entry.rawInput, ...lines].some(isHostClippedText)
  const full = [title, ...new Set(lines)].join('\n')
  // The host preserves the entire command and directory even when extras are clipped.
  const tooLong =
    full.length > 64 * 1024 &&
    (inPopover || namedCall || entry.toolKind !== 'execute' || !hasCommand)
  const hidden =
    !tooLong &&
    (hasMarkedHiddenLines(full) ||
      hidesText(cwd) ||
      entry.locations.some(({ path }) => hidesText(path)))
  // The inbox heading names the tool kind, but only the original title may name the target.
  if (includeTitle || namedCall) lines.unshift(title)
  return {
    title,
    body: tooLong ? '' : markHiddenLines([...new Set(lines)].join('\n')),
    incomplete: incomplete || tooLong || title.length > 512,
    hidden,
    needsReview:
      hidden ||
      namedCall ||
      content.some((part) => part.type !== 'markdown') ||
      full.length > 240 ||
      full.split('\n').length > 5,
  }
}

function hasAnswer(entry: InboxEntryItem['entry']): boolean {
  return entry.kind === 'decision'
    ? entry.status === 'answered'
    : (entry.kind === 'tool' || entry.kind === 'bot_work_request') &&
        typeof entry.permissionResult === 'object' &&
        entry.permissionResult !== null
}

function useNeedsSession(item: InboxEntryItem, forwarded: boolean) {
  const source = item.summary.bot
  const work = item.workSummary?.bot
  const chatKind = useBotsStore((s) => {
    const bot = source && s.byId[source.botId]
    return bot ? botChatOfSession(bot, item.sessionId)?.kind : undefined
  })
  if (
    isExternalBotSource(source?.sourceKind) ||
    isExternalBotSource(work?.sourceKind) ||
    chatKind === 'channel'
  )
    return true
  // The main chat can relay work from elsewhere. Do not assume a missing origin was local.
  return forwarded && (!work?.sourceKind || (!source?.sourceKind && !chatKind))
}

interface EntryRequestProps {
  item: InboxEntryItem
  inPopover?: boolean
  ts: ReturnType<typeof useTranslation<'session'>>['t']
  omitQuestionHeading?: boolean
  preferToolNameHeading?: boolean
  /** The Inbox reader has an Open session row under the card. */
  sessionLinkBelow?: boolean
  onAnswered: (record: UndoRecord) => void
  onAnswerFailed?: (requestKey: string) => void
  onSending?: (sending: boolean, instance: string) => void
  onEnlargeDecision: (sessionId: string, entryId: string) => void
  onClose: () => void
}

export function EntryRequestBody(props: EntryRequestProps) {
  const { item, inPopover } = props
  if (inPopover || item.entry.kind !== 'bot_work_request') return <RequestContent {...props} />
  return (
    <>
      <WorkTarget item={item} entry={item.entry} />
      <RequestContent {...props} />
    </>
  )
}

function WorkTarget({ item, entry }: { item: InboxEntryItem; entry: BotWorkRequestEntry }) {
  const { t } = useTranslation('overview')
  const work = item.workSummary
  const hostName = useHostName()
  const computer = item.workSummary
    ? hostName(item.hostId)
    : entry.workHostName || hostName(item.hostId)
  const path = item.workSummary?.projectPath ?? entry.workProjectPath
  const project = item.workSummary?.scratch
    ? t('overview.noProject')
    : path
      ? markHiddenLines(hostPath(path))
      : t('inbox.requests.unknownWorkProject')
  const label = t('inbox.requests.workTarget', { computer: markHidden(computer), project })
  return (
    <>
      <p className="k-ib-note mb-2 wrap-anywhere" dir="auto" title={label}>
        {label}
      </p>
      {work && hasOmittedWorkChanges(entry) && (
        <WorkChangesNotice onOpen={() => openSession(work.id, work.projectPath)} />
      )}
    </>
  )
}

function RequestContent(props: EntryRequestProps) {
  const { item, onClose } = props
  const { t } = useTranslation('overview')
  const liveEntry = useThreadsStore((s) => s.replicas[item.sessionId]?.state?.byId[item.entryId])
  const entry = liveEntry ?? item.entry
  const hostName = useHostName()
  const hosts = useOtherHosts()
  const offline = [hostOfSession(item.summary), item.hostId].find(
    (id) => id !== null && !isHostOnline(hosts.find((h) => h.id === id)?.connection),
  )
  const open = () => {
    onClose()
    openRequestSession(item)
  }
  const kept = useKeptPage(item.sessionId)
  const needsSession = useNeedsSession(item, entry.kind === 'bot_work_request')
  useEffect(() => {
    void focusSession(item.sessionId)
    return registerLiveViewer(item.sessionId)
  }, [item.sessionId])

  if (offline) {
    return (
      <p role="status">{t('inbox.requests.offline', { name: markHidden(hostName(offline)) })}</p>
    )
  }
  if (!isEntryWaiting(entry)) {
    const answered = hasAnswer(entry)
    return (
      <p role="status">{answered ? t('inbox.requests.answered') : t('inbox.requests.expired')}</p>
    )
  }
  // Decisions keep both links, as do fallback forms and questions missing from the thread.
  const linkBelow =
    props.sessionLinkBelow === true &&
    item.requestKind !== 'decision' &&
    (liveEntry != null || item.requestKind === 'permission' || item.requestKind === 'plan')
  const sessionOnly = () => <SessionLink title={item.title} open={linkBelow ? null : open} />
  if (entry !== item.entry && JSON.stringify(entry) !== JSON.stringify(item.entry)) {
    return sessionOnly()
  }
  if (kept || needsSession) return sessionOnly()
  if (entry.kind === 'decision') {
    return <AnswerBody key={requestInstance(item)} {...props} onClose={open} tool={null} />
  }
  if ((entry.kind !== 'tool' && entry.kind !== 'bot_work_request') || !entry.permission)
    return sessionOnly()
  const permission = entry.permission
  const title = entry.kind === 'tool' ? entry.title : entry.toolTitle
  // Older agents can send a directly named MCP call as an execute request.
  // Only its full, unambiguous argument object can be reviewed outside the session.
  const call = mcpCallOf(title)
  const namedCall =
    !props.inPopover &&
    item.requestKind === 'permission' &&
    entry.kind === 'tool' &&
    entry.toolKind === 'execute' &&
    call?.direct &&
    call.server.toLowerCase() !== KETTU_SERVER &&
    /^[\w.-]+$/.test(call.server) &&
    /^[\w.-]+$/.test(call.tool) &&
    !entry.commandInput &&
    parseJsonToolInput(entry.rawInput) !== null
  if (
    permission.mustAsk ||
    permission.autoReview?.decision === 'escalated' ||
    permission.plan ||
    permission.elicitation ||
    permission.mcpTool ||
    permission.displayMcpTool ||
    permission.options.some((o) => o.id === KETTU_ALLOW_BOT_MCP_OPTION_ID) ||
    (isMcpToolDisplay({ title, rawInput: entry.rawInput }) && !namedCall) ||
    askedAccessOf(entry) !== null ||
    (item.requestKind !== 'permission' && item.requestKind !== 'question')
  ) {
    return sessionOnly()
  }
  return (
    <AnswerBody
      key={requestInstance(item)}
      {...props}
      sessionLinkBelow={linkBelow}
      onClose={open}
      tool={entry}
    />
  )
}

function RequestContext({ item }: { item: InboxEntryItem }) {
  const { t } = useTranslation('overview')
  const previous = useThreadsStore(
    (s) =>
      lastAgentMessageBefore(s.replicas[item.sessionId]?.state, item.entryId) ??
      (item.workSummary &&
        lastAgentMessageBefore(s.replicas[item.workSummary.id]?.state, item.entryId)),
  )
  const text = useMemo(
    () => previous && messagePreview(previous, t('inbox.codeBlock')),
    [previous, t],
  )
  if (!text) return null
  return (
    <blockquote className="k-ib-note">
      <span className="shrink-0 whitespace-nowrap">{t('inbox.itJustSaid')}</span>
      <p className="line-clamp-3 min-w-0 wrap-anywhere" dir="auto">
        {markHiddenLines(text)}
      </p>
    </blockquote>
  )
}

function AnswerBody({
  item,
  inPopover,
  ts,
  tool,
  omitQuestionHeading,
  preferToolNameHeading,
  sessionLinkBelow,
  onAnswered,
  onAnswerFailed,
  onSending,
  onEnlargeDecision,
  onClose,
}: EntryRequestProps & { tool: Tool | null }) {
  const { t } = useTranslation('overview')
  const cardRef = useRef<HTMLDivElement>(null)
  const [busy, setBusy] = useState(false)
  const permission = tool?.permission
  const decisionEntry = item.entry.kind === 'decision' ? item.entry : null
  const [pickedId, setPickedId] = useState<string | null>(null)
  const picked = decisionEntry?.options.find((option) => option.id === pickedId)
  const draftKey = JSON.stringify([
    'question',
    item.sessionId,
    item.entryId,
    permission?.requestId,
    permission?.questions,
  ])
  const ownText = useInboxUiStore((s) => s.drafts[draftKey] ?? '')
  const setOwnText = (value: string) => useInboxUiStore.getState().setDraft(draftKey, value)
  const [settled, setSettled] = useState<string | null>(null)
  const [ime] = useState(createImeCompositionGuard)
  const ownInputRef = useRef<HTMLInputElement>(null)
  const [allowPause] = useState(() => new AnswerPause())
  const [reviewed, setReviewed] = useState<ReturnType<typeof permissionDetails> | null>(null)
  useEffect(() => () => allowPause.end(), [allowPause])
  const target = item.workSummary ?? item.summary
  const folder = target.scratch && !target.worktree ? '' : sessionFolder(target)
  const details = useMemo(
    () => tool && permissionDetails(tool, folder, inPopover, preferToolNameHeading),
    [tool, folder, inPopover, preferToolNameHeading],
  )
  const q = permission?.questions?.length === 1 ? permission.questions[0] : null
  const single =
    q &&
    details &&
    !details.incomplete &&
    !q.secret &&
    !q.multiSelect &&
    !permission?.questionsTogether &&
    item.requestKind === 'question'
  const plain =
    item.requestKind === 'permission' &&
    !permission?.questions &&
    !(tool?.kind === 'tool' && tool.question !== undefined)
  const risk = tool ? permissionRiskOf(tool.toolKind, permission) : 'safe'
  const destructive = risk === 'destructive'
  const options = permission?.options ?? []
  const unique = (option: PermissionOption) =>
    options.filter((other) => other.id === option.id).length === 1
  const singleUse = options.filter((o) => o.kind === 'allow_once')
  const once = singleUse.length === 1 ? singleUse[0] : undefined
  const plainOnce =
    once &&
    unique(once) &&
    !isSessionGrantOption(once.id) &&
    !once.note &&
    !once.ruleMeta &&
    !once.description &&
    !once.descriptionTemplate
  const deny =
    options.find((o) => o.kind === 'reject_once' && unique(o) && !isSessionGrantOption(o.id)) ??
    options.find((o) => o.kind === 'reject_always' && unique(o) && !isSessionGrantOption(o.id))
  const needsReview = (details?.needsReview || risk !== 'safe') && reviewed !== details
  const canAllow = plain && details && !details.incomplete && !needsReview && plainOnce && once

  const instance = requestInstance(item)
  const pendingElsewhere = useAnswerSubmissions((s) => s.has(instance)) && !busy
  const submit = async (send: () => Promise<unknown>, label: string, optionId?: string) => {
    if (
      busy ||
      settled ||
      useAnswerSubmissions.getState().has(instance) ||
      pageIsKept(item.sessionId)
    )
      return
    if (
      decisionEntry &&
      pendingAnswer(entryKey(item.sessionId, item.entryId), decisionEntry.version)
    )
      return
    if (!isCurrentRequest(item)) {
      toast(t('inbox.requests.expired'))
      refreshSessionRequests(item.sessionId)
      return
    }
    setAnswerSubmitting(instance, true)
    const edit = useInboxUiStore.getState().draftEdits[draftKey]
    onSending?.(true, instance)
    setBusy(true)
    try {
      const result = await send()
      if (requestWasReplaced(item)) return
      const decided =
        decisionEntry &&
        optionId &&
        result &&
        typeof result === 'object' &&
        'answeredAt' in result &&
        typeof result.answeredAt === 'number'
          ? { version: decisionEntry.version, optionId, answeredAt: result.answeredAt }
          : undefined
      setSettled(label)
      clearSentDraft(draftKey, edit)
      onAnswered({
        key: item.key,
        instance,
        sessionId: item.sessionId,
        entryId: item.entryId,
        title: item.subtitleSession,
        label,
        isDecision: Boolean(decisionEntry),
        decision: decided,
        hostIds: [hostOfSession(item.summary), item.hostId],
      })
      if (permission)
        dismissStaleRequest(item.sessionId, item.entryId, permission.requestId, permission.version)
      else {
        markRequestAnsweredOptimistic(
          item.sessionId,
          item.key,
          item.entryId,
          decisionEntry?.version,
        )
        refreshSessionRequests(item.sessionId)
      }
    } catch (caught) {
      if (requestWasReplaced(item)) return
      onAnswerFailed?.(instance)
      if (errorCode(caught) === 'not_found' || answeredBy(caught) !== undefined) {
        const message =
          answeredBy(caught) !== undefined
            ? t('inbox.requests.answered')
            : t('inbox.requests.expired')
        setSettled(message)
        toast(message)
        dismissStaleRequest(
          item.sessionId,
          item.entryId,
          permission?.requestId,
          permission?.version,
        )
      } else toast(errorMessage(caught), undefined, { tone: 'warning' })
    } finally {
      setAnswerSubmitting(instance, false)
      onSending?.(false, instance)
      setBusy(false)
    }
  }
  const respond = (option: PermissionOption, label: string) =>
    permission && submit(() => respondWithInboxNote(item, permission, option), label)
  const submitSingleQuestionChoice = (index: number | null, label: string) =>
    permission &&
    submit(
      () =>
        respondToQuestions(item.sessionId, permission, [
          index === null
            ? { question: 0, choices: [], text: label }
            : { question: 0, choices: [index] },
        ]),
      label,
    )
  const submitDecisionPick = (optionId: string, label: string) => {
    if (!decisionEntry) return
    const ui = useInboxUiStore.getState()
    const note = !ui.busyBySender[instance] && ui.drafts[instance]?.trim()
    const edit = ui.draftEdits[instance]
    return submit(
      async () => {
        const receipt = await host('decisions.answer', {
          sessionId: item.sessionId,
          entryId: item.entryId,
          version: decisionEntry.version,
          kind: 'pick',
          optionId,
          ...(note ? { note } : {}),
        })
        if (note) clearSentDraft(instance, edit)
        return receipt
      },
      label,
      optionId,
    )
  }
  const choose = (option: { id: string; label: string; then: string }) => {
    if (option.then?.trim()) setPickedId(option.id)
    else void submitDecisionPick(option.id, option.label)
  }
  useEffect(() => {
    const keydown = (event: KeyboardEvent) => {
      if (
        event.defaultPrevented ||
        event.repeat ||
        event.altKey ||
        event.shiftKey ||
        ime.isComposingKeyDown(event) ||
        busy ||
        pendingElsewhere ||
        settled
      )
        return
      if (event.composedPath().some(isTypingTarget) || isTypingTarget(document.activeElement))
        return
      const grant = event.key === 'Enter' && platformModifier(event) && destructive && canAllow
      if (
        !grant &&
        ((!single && !decisionEntry) ||
          event.metaKey ||
          event.ctrlKey ||
          !/^[1-9]$/.test(event.key))
      )
        return
      const card =
        cardRef.current?.closest<HTMLElement>('[data-kettu-region="request-card"]') ??
        cardRef.current
      if (!card || !isEventInsideProtectedContainers(event, [card])) return
      if (grant) event.preventDefault()
      if (!document.hasFocus() || !containsActiveElement(card) || hasAriaOverlay(card)) return
      if (grant) {
        if (!allowPause.dropsKey(event.key, event.repeat)) {
          void respond(grant, t('inbox.requests.allowedOnce'))
        }
        return
      }
      if (decisionEntry) {
        const option = decisionEntry.options[Number(event.key) - 1]
        if (option) {
          event.preventDefault()
          choose(option)
        }
        return
      }
      if (!single) return
      const idx = Number(event.key) - 1
      const option = q.options[idx]
      if (option) {
        event.preventDefault()
        void submitSingleQuestionChoice(idx, option.label)
      } else if (idx === q.options.length) ownInputRef.current?.focus()
    }
    window.addEventListener('keydown', keydown)
    return () => window.removeEventListener('keydown', keydown)
  })
  if (settled) return <p role="status">{settled}</p>
  if (pendingElsewhere && !(single && ownText)) {
    return (
      <div aria-busy="true">
        <Skeleton className="h-4 w-48" />
      </div>
    )
  }
  if (single) {
    const allowsText = q.allowsText || q.options.length === 0
    const options = pendingElsewhere ? [] : q.options
    return (
      <div ref={cardRef} tabIndex={-1}>
        {!omitQuestionHeading && (
          <p className="k-ib-q" dir="auto">
            {q.question}
          </p>
        )}
        <div ref={OPTS_GLIDE} className="k-ib-opts">
          {options.map((opt, idx) => {
            const parsed = splitRecommendedOption(opt.label)
            return (
              <button
                key={`${opt.label}:${idx}`}
                type="button"
                className="k-ib-opt"
                disabled={busy}
                onClick={() => void submitSingleQuestionChoice(idx, parsed.text)}
              >
                <kbd className="k-ib-opt__kbd">{idx + 1}</kbd>
                <span className="k-ib-opt__body">
                  <span className="k-ib-opt__title" dir="auto">
                    {parsed.text}
                  </span>
                  {opt.description && (
                    <span className="k-ib-opt__desc" dir="auto">
                      {opt.description}
                    </span>
                  )}
                </span>
                {parsed.recommended ? (
                  <em className="k-ib-opt__tag">{t('inbox.requests.recommended')}</em>
                ) : null}
              </button>
            )
          })}
          {allowsText && (
            <label className="k-ib-opt k-ib-opt--own">
              <kbd className="k-ib-opt__kbd">{q.options.length + 1}</kbd>
              <input
                ref={ownInputRef}
                type="text"
                className="k-ib-opt__input"
                value={ownText}
                disabled={busy}
                placeholder={t('inbox.requests.somethingElse')}
                aria-label={t('inbox.requests.somethingElse')}
                dir="auto"
                onChange={(e) => setOwnText(e.target.value)}
                onBlur={() => ime.reset()}
                onCompositionStart={() => ime.onCompositionStart()}
                onCompositionEnd={() => ime.onCompositionEnd()}
                onKeyDown={(e) => {
                  if (
                    !e.repeat &&
                    !e.ctrlKey &&
                    !e.metaKey &&
                    !e.altKey &&
                    shouldSubmitOnEnterKeyDown(e, { imeGuard: ime }) &&
                    ownText.trim()
                  ) {
                    e.preventDefault()
                    void submitSingleQuestionChoice(null, ownText.trim())
                  }
                }}
              />
            </label>
          )}
        </div>
      </div>
    )
  }
  // ---- 3. Decision / Pick (numbered options + thumbnails + Enlarge over session) ----
  if (decisionEntry) {
    return (
      <div ref={cardRef} tabIndex={-1}>
        {!omitQuestionHeading && (
          <p className="k-ib-q" dir="auto">
            {decisionEntry.title}
          </p>
        )}
        <div ref={OPTS_GLIDE} className="k-ib-opts">
          {decisionEntry.options.map((opt, idx) => (
            <button
              key={opt.id}
              type="button"
              className="k-ib-opt"
              disabled={busy}
              aria-pressed={pickedId === opt.id}
              data-picked={pickedId === opt.id ? '' : undefined}
              onClick={() => choose(opt)}
            >
              <kbd className="k-ib-opt__kbd">{idx + 1}</kbd>
              {opt.preview && (
                <span className="k-ib-opt__thumb">
                  <DecisionPreviewMedia sessionId={item.sessionId} option={opt} />
                </span>
              )}
              <span className="k-ib-opt__body">
                <span className="k-ib-opt__title" dir="auto">
                  {opt.label}
                </span>
                {opt.summary && (
                  <span className="k-ib-opt__desc" dir="auto">
                    {opt.summary}
                  </span>
                )}
              </span>
              {opt.recommended && (
                <em className="k-ib-opt__tag">{t('inbox.requests.recommended')}</em>
              )}
            </button>
          ))}
        </div>
        {picked && (
          <p className="k-ib-q whitespace-pre-wrap wrap-anywhere" dir="auto" role="status">
            {ts('decision.ifPicked', { then: picked.then })}
          </p>
        )}
        <footer className="k-ib-pop__foot">
          <button
            type="button"
            className="k-ib-quiet"
            onClick={() => {
              const replica = useThreadsStore.getState().replicas[item.sessionId]
              // A waiting decision can be older than the page available to the comparison.
              if (replica?.state?.byId[decisionEntry.id]?.kind !== 'decision') return onClose()
              onEnlargeDecision(item.sessionId, decisionEntry.id)
            }}
          >
            <Icon icon={ArrowExpand01Icon} size={14} stroke={1.8} />
            <span>{t('inbox.requests.enlargeCompare')}</span>
          </button>
          <span className="flex-1" />
          <button type="button" className="k-ib-btn" onClick={onClose}>
            {t('inbox.requests.openSession')}
          </button>
          {picked && (
            <button
              type="button"
              className="k-ib-btn"
              data-kind="main"
              disabled={busy}
              onClick={() => void submitDecisionPick(picked.id, picked.label)}
            >
              {ts('decision.pickLabelAndGo', { label: picked.label })}
            </button>
          )}
        </footer>
      </div>
    )
  }
  if (!plain || !tool || !details)
    return <SessionLink title={item.title} open={sessionLinkBelow ? null : onClose} />
  // Command, clipping and MCP checks above need the original title.
  const displayTitle = toolTitle({
    title: details.title,
    titleTemplate: tool.kind === 'tool' ? tool.titleTemplate : tool.toolTitleTemplate,
    toolKind: tool.toolKind,
    rawInput: tool.rawInput,
  })
  // Leave mode changes, rule edits and scoped grants to the session, where their
  // controls can show the whole scope and any additional confirmation.
  const inSession = options.filter((o) => o.kind === 'allow_always')
  const scope = (o: PermissionOption) => {
    const description = descriptionWords(o)
    if (o.id === KETTU_ALLOW_SESSION_OPTION_ID) {
      return description
        ? markHiddenLines([t('inbox.requests.allowSession'), description].join(' · '))
        : t('inbox.requests.allowSessionMode')
    }
    const label = isSessionGrantOption(o.id) ? optionName(o) : ts('permission.card.allowAlways')
    return markHiddenLines(
      [...new Set([label, optionName(o), description])].filter(Boolean).join(' · '),
    )
  }
  const denyLabel =
    deny?.kind === 'reject_always'
      ? isGenericRejectAlwaysOption(deny)
        ? ts('permission.card.denyAlways')
        : markHidden(optionName(deny))
      : t('inbox.requests.deny')
  return (
    <div ref={cardRef} tabIndex={-1}>
      <ProtectedSurface surface="permission" scope="plain" elevated>
        <div className="k-ib-ask">
          <div className="k-ib-ask__top">
            <span className="k-ib-ask__icon" aria-hidden="true">
              <Icon icon={toolIconOf(tool.toolKind)} size={16} />
            </span>
            <span className="k-ib-ask__label" dir="auto">
              {preferToolNameHeading
                ? toolKindLabel(tool.toolKind, t)
                : markHiddenLines(displayTitle.slice(0, 512))}
            </span>
            {risk !== 'safe' && (
              <em className="k-ib-ask__risk" data-level={risk}>
                {destructive ? t('inbox.requests.destructive') : t('inbox.requests.risky')}
              </em>
            )}
          </div>
          {details.hidden && <p className="k-ib-note">{t('inbox.requests.hidden')}</p>}
          {details.body && (
            <code className="k-ib-ask__code" data-selectable="">
              {needsReview && !details.incomplete ? details.body.slice(0, 180) : details.body}
            </code>
          )}
          {details.incomplete && (
            <p className="k-ib-note" role="status">
              <Icon icon={Alert02Icon} size={14} />
              {t('inbox.requests.incomplete')}
            </p>
          )}
          {!details.incomplete && needsReview && (
            <button
              type="button"
              className="k-ib-btn"
              onClick={() => {
                allowPause.start(null)
                setReviewed(details)
                const root = cardRef.current
                const card =
                  root?.closest<HTMLElement>('[data-kettu-region="request-card"]') ?? root
                card?.focus({ preventScroll: true })
              }}
            >
              {t('inbox.requests.reveal')}
            </button>
          )}
          {!inPopover && <RequestContext item={item} />}
          {!details.incomplete &&
            !destructive &&
            inSession.map((o) => (
              <p key={o.id} className="k-ib-note">
                {t('inbox.requests.scope', { scope: scope(o) })}
              </p>
            ))}
        </div>
        <footer className="k-ib-pop__foot">
          {!sessionLinkBelow && (!canAllow || inSession.length > 0) && (
            <button type="button" className="k-ib-quiet" onClick={onClose}>
              {t('inbox.requests.openSession')}
            </button>
          )}
          <span className="flex-1" />
          {deny && (
            <button
              type="button"
              className="k-ib-btn"
              disabled={busy}
              onClick={() => void respond(deny, t('inbox.requests.denied'))}
            >
              {denyLabel}
            </button>
          )}
          {canAllow && (
            <button
              type="button"
              className="k-ib-btn"
              {...pauseHandlers(() => true, allowPause)}
              data-kind={destructive ? 'danger' : 'main'}
              disabled={busy}
              onKeyDown={(e) => {
                if (
                  e.key === 'Enter' &&
                  (((risk !== 'safe' || e.ctrlKey || e.metaKey) &&
                    !(destructive && platformModifier(e))) ||
                    e.altKey ||
                    e.shiftKey ||
                    e.repeat ||
                    e.nativeEvent.isComposing ||
                    e.keyCode === 229)
                )
                  e.preventDefault()
              }}
              onClick={() => void respond(canAllow, t('inbox.requests.allowedOnce'))}
            >
              <span>{t('inbox.requests.allowOnce')}</span>
              {destructive && <kbd className="k-ib-btn__kbd">{formatShortcut('Mod+Enter')}</kbd>}
            </button>
          )}
        </footer>
      </ProtectedSurface>
    </div>
  )
}

export default RequestCard
