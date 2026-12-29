// Review one request at a time. A follow-up message cannot reverse an answer.

import { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react'
import { createPortal } from 'react-dom'
import {
  Alert02Icon,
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
import { approvalInputOf, commandFields } from '@shared/command-input'
import { botChatOfSession, isExternalBotSource } from '@shared/bots'
import { hidesText, markHidden } from '@shared/hidden-text'
import { isMcpToolDisplay } from '@shared/mcp-call'
import {
  isSessionGrantOption,
  KETTU_ALLOW_BOT_MCP_OPTION_ID,
  KETTU_ALLOW_SESSION_OPTION_ID,
} from '@shared/permission-modes'
import {
  askedAccessOf,
  type PermissionOption,
  type ToolKind,
  type ToolEntry,
  type BotWorkRequestEntry,
} from '@shared/thread'
import { Icon } from '@renderer/components/affect/app-shell'
import { PausedTitle } from '@renderer/components/paused-title'
import { ProtectedSurface } from '@renderer/components/ui/protected-surface'
import { Skeleton } from '@renderer/components/ui/skeleton'
import { toast } from '@renderer/components/ui/toast'
import { useOverviewUiStore } from '@renderer/features/overview/use-overview'
import { isOwnAnswer, requestKey } from '@renderer/lib/own-answers'
import { isTypingTarget } from '@renderer/features/overview/overview-page-helpers'
import {
  clippedApprovalDetails,
  hasMarkedHiddenLines,
  isHostClippedText,
  markHiddenLines,
} from '@renderer/features/session/entries/approval-text'
import {
  answeredBy,
  respondToPermission,
  respondToQuestions,
} from '@renderer/features/session/entries/helpers'
import { isRealCommandInput } from '@renderer/features/session/entries/raw-params'
import { hasOmittedWorkChanges } from '@renderer/features/session/entries/work-changes-state'
import { hasAriaOverlay } from '@renderer/features/session/session-overlay'
import { AnswerPause, pauseHandlers } from '@renderer/lib/answer-pause'
import { descriptionWords, isGenericRejectAlwaysOption, optionName } from '@renderer/lib/host-words'
import {
  containsActiveElement,
  isEventInsideProtectedContainers,
} from '@renderer/lib/protected-surface'
import { basename } from '@renderer/lib/format'
import { errorCode, errorMessage } from '@renderer/lib/host'
import { hostPath } from '@renderer/lib/host-paths'
import { formatShortcut, isMac } from '@renderer/lib/platform'
import { rowGlide } from '@renderer/lib/row-glide'
import { hostOfSession } from '@renderer/stores/sessions'
import { useBotsStore } from '@renderer/stores/bots'
import { pageIsKept, useKeptPage } from '@renderer/stores/kept-page'
import { isHostOnline, useOtherHosts } from '@renderer/stores/hosts'
import { focusSession, registerLiveViewer, useThreadsStore } from '@renderer/stores/threads'
import { useHostName } from '@renderer/stores/window-host'
import {
  isEntryWaiting,
  permissionRiskOf,
  settledOutcomeOf,
  type InboxEntryItem,
  type InboxRequestItem,
} from './requests-model'
import { InboxIdentityMark } from './inbox-mark'
import { useInboxUiStore } from './inbox-store'
import { sendInboxNote } from './send-note'
<<<<<<< dbf21d0609b40b7fdc377518cc3e7867d69340f4
import { dismissStaleRequest, openRequestSession, useInboxRequestsStore } from './use-requests'
||||||| d0b9fd1aa0d4444c797b943baf02bc9dc1d1b4dc
import { dismissStaleRequest, openRequestSession, refreshSessionRequests } from './use-requests'
import type { InboxEntryItem, InboxRequestItem } from './requests-model'
=======
import {
  clearOptimisticRequest,
  dismissStaleRequest,
  markRequestAnsweredOptimistic,
  openRequestSession,
  refreshSessionRequests,
} from './use-requests'
import type { InboxEntryItem, InboxRequestItem } from './requests-model'
import './request-card-more.css'
>>>>>>> 723e3ff8b3e7193bbecfc734eb25f473f836c8a9

const OPTS_GLIDE = rowGlide('.k-ib-opt', '[data-picked]')
const RECEIPT_MS = 4_000

<<<<<<< dbf21d0609b40b7fdc377518cc3e7867d69340f4
function platformModifier(event: Pick<KeyboardEvent, 'metaKey' | 'ctrlKey'>) {
  return isMac ? event.metaKey && !event.ctrlKey : event.ctrlKey && !event.metaKey
||||||| d0b9fd1aa0d4444c797b943baf02bc9dc1d1b4dc
interface UndoRecord {
  key: string
  sessionId: string
  entryId: string | null
  isDecision: boolean
  title: string
  label: string
=======
export interface RequestUndoRecord {
  key: string
  sessionId: string
  entryId: string | null
  isDecision: boolean
  title: string
  label: string
  /** Optional in-flight RPC promise so clicking Undo waits for the answer call to settle first. */
  settlePromise?: Promise<unknown>
>>>>>>> 723e3ff8b3e7193bbecfc734eb25f473f836c8a9
}

<<<<<<< dbf21d0609b40b7fdc377518cc3e7867d69340f4
interface AnswerRecord {
  key: string
  sessionId: string
  title: string
  label: string
||||||| d0b9fd1aa0d4444c797b943baf02bc9dc1d1b4dc
function plainOptionName(name: string): string {
  return codeSpans(name)
    .map((part) => part.text)
    .join('')
=======
type UndoRecord = RequestUndoRecord

function plainOptionName(name: string): string {
  return codeSpans(name)
    .map((part) => part.text)
    .join('')
>>>>>>> 723e3ff8b3e7193bbecfc734eb25f473f836c8a9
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

export function RequestCard({
  requests,
  anchorRef,
  inboxOnlyCount = 0,
  onOpenInbox,
}: {
  requests: readonly InboxRequestItem[]
  anchorRef: React.RefObject<HTMLButtonElement | null>
  inboxOnlyCount?: number
  onOpenInbox?: () => void
}) {
  const { t } = useTranslation('overview')
  const hostName = useHostName()
  const otherHosts = useOtherHosts()
  const botsById = useBotsStore((s) => s.byId)

  const open = useInboxUiStore((s) => s.requestCardOpen)
  const activeKey = useInboxUiStore((s) => s.activeRequestKey)
  const setActiveKey = useInboxUiStore((s) => s.setActiveRequestKey)
  const setHasReceipt = useInboxUiStore((s) => s.setRequestCardHasUndo)
  const closeCard = useInboxUiStore((s) => s.closeRequestCard)
  const [pause] = useState(() => new AnswerPause())

  const [busy, setBusy] = useState(false)
  const mounted = useRef(false)
  const [lastAnswered, setLastAnswered] = useState<AnswerRecord | null>(null)
  const receiptTimer = useRef<ReturnType<typeof setTimeout> | null>(null)
  const popRef = useRef<HTMLElement>(null)
  const [pos, setPos] = useState<{ left: number; bottom: number }>({ left: 65, bottom: 72 })

  const clearReceipt = useCallback(() => {
    if (receiptTimer.current !== null) {
      clearTimeout(receiptTimer.current)
      receiptTimer.current = null
    }
    setLastAnswered(null)
    setHasReceipt(false)
  }, [setHasReceipt])

  useEffect(() => {
    mounted.current = true
    return () => {
      mounted.current = false
      clearReceipt()
    }
  }, [clearReceipt])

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

  const currentIndex = useMemo(() => {
    if (requests.length === 0) return -1
    if (activeKey) {
      const idx = requests.findIndex((r) => r.key === activeKey)
      if (idx >= 0) return idx
    }
    return 0
  }, [requests, activeKey])

  const current = currentIndex >= 0 ? requests[currentIndex]! : null

  // A live update can remove the selected request before a click or RPC reply.
  const shown = useRef(current)
  useLayoutEffect(() => {
    const prior = shown.current
    shown.current = current
    if (!open || prior?.source !== 'entry' || requests.some((item) => item.key === prior.key))
      return
    const { entry, entryId, sessionId, key } = prior
    if ((entry.kind !== 'tool' && entry.kind !== 'bot_work_request') || !entry.permission) return
    const id = entry.permission.requestId
    if (
      isOwnAnswer(requestKey(id)) ||
      (useOverviewUiStore.getState().deferredBlocking[key] ?? 0) > Date.now()
    )
      return
    if (useInboxRequestsStore.getState().bySession[sessionId]?.dismissed?.has(id)) return
    const live = useThreadsStore.getState().replicas[sessionId]?.state?.byId[entryId]
    if (live && !isEntryWaiting(live)) {
      toast(hasAnswer(live) ? t('inbox.requests.answered') : t('inbox.requests.expired'))
    }
  }, [current, open, requests, t])

  // A host may replace a permission in place without changing the inbox selection.
  const liveEntry = useThreadsStore((s) =>
    current?.source === 'entry'
      ? s.replicas[current.sessionId]?.state?.byId[current.entryId]
      : undefined,
  )
  const entry = liveEntry ?? (current?.source === 'entry' ? current.entry : undefined)
  const requestId =
    entry?.kind === 'tool' || entry?.kind === 'bot_work_request'
      ? entry.permission?.requestId
      : undefined
  const identity =
    current?.source === 'entry'
      ? JSON.stringify([current.sessionId, current.entryId, requestId])
      : current?.key
  const previous = useRef(identity)
  useLayoutEffect(() => {
    if (!open) return
    const trigger = anchorRef.current
    popRef.current?.focus({ preventScroll: true })
    return () => {
      if (trigger?.isConnected) trigger.focus({ preventScroll: true })
    }
  }, [open, anchorRef])
  useLayoutEffect(() => () => pause.end(), [pause])

  useLayoutEffect(() => {
    const changed = previous.current !== identity
    previous.current = identity
    const card = popRef.current
    if (!open || !card) return
    // A control may have disappeared. Leave focus alone if it moved to another surface.
    if (
      (document.activeElement === document.body || (changed && containsActiveElement(card))) &&
      !hasAriaOverlay(card)
    )
      card.focus({ preventScroll: true })
    if (!changed || !current) return
    card.scrollTo(0, 0)
    pause.start(card)
    pause.say([current.subtitleSession, current.title].filter(Boolean).join(' · '))
  })

  // Keep the receipt available after the last request leaves.
  useEffect(() => {
    if (open && !current && !lastAnswered && !busy) {
      closeCard()
    }
  }, [open, current, lastAnswered, busy, closeCard])

  // Escape and outside pointer-down close the request card.
  useEffect(() => {
    if (!open) return
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.key === 'Escape' && !event.isComposing && event.keyCode !== 229) {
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
        target.closest('[data-kettu-region="decision-enlarge"], [role="menu"], [role="listbox"]')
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
  }, [open, closeCard, anchorRef])

  const recordAnswered = useCallback(
    (record: AnswerRecord) => {
      if (!mounted.current) return
      if (receiptTimer.current !== null) clearTimeout(receiptTimer.current)
      setLastAnswered(record)
      setHasReceipt(true)
      // Advance immediately to the next request in the list.
      if (shown.current?.key === record.key) {
        const idx = requests.findIndex((r) => r.key === record.key)
        const next = requests[idx + 1] ?? requests[idx - 1] ?? null
        setActiveKey(next?.key ?? null)
      }
      receiptTimer.current = setTimeout(() => {
        receiptTimer.current = null
        setLastAnswered(null)
        setHasReceipt(false)
      }, RECEIPT_MS)
    },
    [requests, setActiveKey, setHasReceipt],
  )

<<<<<<< dbf21d0609b40b7fdc377518cc3e7867d69340f4
  const askToPause = useCallback(async () => {
||||||| d0b9fd1aa0d4444c797b943baf02bc9dc1d1b4dc
  const handleUndo = useCallback(async () => {
=======
  const handleAnswerFailed = useCallback(
    (requestKey: string) => {
      setLastAnswered((prev) => {
        if (prev?.key !== requestKey) return prev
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
>>>>>>> 723e3ff8b3e7193bbecfc734eb25f473f836c8a9
    if (!lastAnswered) return
    const rec = lastAnswered
<<<<<<< dbf21d0609b40b7fdc377518cc3e7867d69340f4
    clearReceipt()
||||||| d0b9fd1aa0d4444c797b943baf02bc9dc1d1b4dc
    clearUndo()
=======
    clearUndo()
    if (rec.settlePromise) {
      try {
        await rec.settlePromise
      } catch {
        // Original answer failed; EntryRequestBody already surfaced the error and restored Waiting.
        return
      }
    }
>>>>>>> 723e3ff8b3e7193bbecfc734eb25f473f836c8a9
    try {
<<<<<<< dbf21d0609b40b7fdc377518cc3e7867d69340f4
      await sendInboxNote(rec.sessionId, t('inbox.requests.pausePrompt'))
      toast(t('inbox.requests.pauseSent'))
||||||| d0b9fd1aa0d4444c797b943baf02bc9dc1d1b4dc
      if (rec.isDecision && rec.entryId) {
        await host('decisions.undo', { sessionId: rec.sessionId, entryId: rec.entryId })
        refreshSessionRequests(rec.sessionId)
        setActiveKey(rec.key)
        return
      }
      await sendInboxNote(rec.sessionId, t('inbox.requests.undoPrompt'))
      toast(t('inbox.requests.undoneToast'))
=======
      if (rec.isDecision && rec.entryId) {
        clearOptimisticRequest(rec.key)
        await host('decisions.undo', { sessionId: rec.sessionId, entryId: rec.entryId })
        refreshSessionRequests(rec.sessionId)
        setActiveKey(rec.key)
        return
      }
      await sendInboxNote(rec.sessionId, t('inbox.requests.undoPrompt'))
      toast(t('inbox.requests.undoneToast'))
>>>>>>> 723e3ff8b3e7193bbecfc734eb25f473f836c8a9
    } catch (caught) {
      toast(errorMessage(caught), undefined, { tone: 'warning' })
    }
  }, [lastAnswered, clearReceipt, t])

  if (!open && !lastAnswered) return null
  if (!current && !lastAnswered) return null

  const receipt = lastAnswered ? (
    <div className="k-ib-last" role="status">
      <span className="k-ib-last__icon" aria-hidden="true">
        <Icon icon={Tick02Icon} size={14} stroke={2.2} />
      </span>
      <span className="k-ib-last__title" dir="auto">
        {lastAnswered.title}
      </span>
      <span className="k-ib-last__label">{lastAnswered.label}</span>
      <button
        type="button"
        className="k-ib-last__undo"
        title={t('inbox.requests.pauseHint')}
        aria-description={t('inbox.requests.pauseHint')}
        onClick={() => void askToPause()}
      >
        {t('inbox.requests.pause')}
      </button>
    </div>
  ) : null

  if (!current || !open) {
    return createPortal(
      <section
        ref={popRef}
        tabIndex={-1}
        className="k-ib-pop k-ib-pop--end"
        style={{
          left: pos.left,
          bottom: pos.bottom,
          maxHeight: window.innerHeight - pos.bottom - 12,
        }}
        role="status"
      >
        {receipt}
      </section>,
      document.body,
    )
  }

  const project =
    current.source === 'task'
      ? basename(hostPath(current.projectPath))
      : current.summary.scratch
        ? ''
        : basename(hostPath(current.projectPath))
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
  const contextLine = [hostLabel, project].filter(Boolean).join(', ')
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
        maxHeight: window.innerHeight - pos.bottom - 12,
      }}
      role="dialog"
      aria-label={t('inbox.requests.dialogLabel')}
      data-kettu-region="request-card"
      {...pauseHandlers(() => true, pause)}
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
          <span className="k-ib-pop__title" dir="auto">
            {current.subtitleSession}
          </span>
          {contextLine && (
            <span className="k-ib-pop__sub" title={contextLine} dir="auto">
              {contextLine}
            </span>
          )}
        </span>
        {requests.length > 1 && (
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

<<<<<<< dbf21d0609b40b7fdc377518cc3e7867d69340f4
      {offline ? (
        <p role="status" className="k-ib-note">
          {t('inbox.requests.offline', { name: markHidden(hostName(offline)) })}
        </p>
      ) : (
        <RequestCardBody
          key={current.key}
          cardRef={popRef}
          item={
            current.source === 'entry' && liveEntry && liveEntry !== current.entry
              ? { ...current, entry: liveEntry }
              : current
          }
          pause={pause}
          busy={busy}
          setBusy={setBusy}
          onAnswered={recordAnswered}
          onClose={closeCard}
        />
      )}
||||||| d0b9fd1aa0d4444c797b943baf02bc9dc1d1b4dc
      <RequestCardBody
        key={current.key}
        item={current}
        ts={ts}
        onAnswered={recordAnswered}
        onEnlargeDecision={(sessionId, entryId) => openDecisionCompare(sessionId, entryId)}
        onClose={closeCard}
      />
=======
      <RequestCardBody
        key={current.key}
        item={current}
        ts={ts}
        onAnswered={recordAnswered}
        onAnswerFailed={handleAnswerFailed}
        onEnlargeDecision={(sessionId, entryId) => openDecisionCompare(sessionId, entryId)}
        onClose={closeCard}
      />
>>>>>>> 723e3ff8b3e7193bbecfc734eb25f473f836c8a9

<<<<<<< dbf21d0609b40b7fdc377518cc3e7867d69340f4
      {receipt}
||||||| d0b9fd1aa0d4444c797b943baf02bc9dc1d1b4dc
      {undoStrip}
=======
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
>>>>>>> 723e3ff8b3e7193bbecfc734eb25f473f836c8a9
    </section>,
    document.body,
  )
}

<<<<<<< dbf21d0609b40b7fdc377518cc3e7867d69340f4
interface BodyProps {
  cardRef: React.RefObject<HTMLElement | null>
  busy: boolean
  setBusy: (busy: boolean) => void
||||||| d0b9fd1aa0d4444c797b943baf02bc9dc1d1b4dc
function RequestCardBody({
  item,
  ts,
  onAnswered,
  onEnlargeDecision,
  onClose,
}: {
=======
export function RequestCardBody({
  item,
  ts,
  onAnswered,
  onAnswerFailed,
  onEnlargeDecision,
  onClose,
}: {
>>>>>>> 723e3ff8b3e7193bbecfc734eb25f473f836c8a9
  item: InboxRequestItem
<<<<<<< dbf21d0609b40b7fdc377518cc3e7867d69340f4
  pause: AnswerPause
  onAnswered: (record: AnswerRecord) => void
||||||| d0b9fd1aa0d4444c797b943baf02bc9dc1d1b4dc
  ts: ReturnType<typeof useTranslation<'session'>>['t']
  onAnswered: (record: UndoRecord) => void
  onEnlargeDecision: (sessionId: string, entryId: string) => void
=======
  ts: ReturnType<typeof useTranslation<'session'>>['t']
  onAnswered: (record: UndoRecord) => void
  onAnswerFailed?: (requestKey: string) => void
  onEnlargeDecision: (sessionId: string, entryId: string) => void
>>>>>>> 723e3ff8b3e7193bbecfc734eb25f473f836c8a9
  onClose: () => void
}

function RequestCardBody({ item, onClose, ...controls }: BodyProps) {
  const { t } = useTranslation('overview')
  const error = useInboxRequestsStore(
    (s) => item.source === 'loading' && s.bySession[item.sessionId]?.error,
  )
  const openSession = () => {
    onClose()
    openRequestSession(item)
  }
  if (item.source === 'loading' && !error) {
    return (
      <div className="flex flex-col gap-2 py-2" aria-busy="true">
        <Skeleton className="h-4 w-48" />
        <Skeleton className="h-12 w-full" />
      </div>
    )
  }

  if (item.source === 'task') {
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
      </div>
    )
  }

  if (item.source === 'entry') {
    return <EntryRequestBody item={item} {...controls} onClose={openSession} />
  }
<<<<<<< dbf21d0609b40b7fdc377518cc3e7867d69340f4
  return <SessionLink title={error ? t('inbox.loadFailed') : item.title} open={openSession} />
||||||| d0b9fd1aa0d4444c797b943baf02bc9dc1d1b4dc

  return (
    <EntryRequestBody
      item={item}
      ts={ts}
      onAnswered={onAnswered}
      onEnlargeDecision={onEnlargeDecision}
      onClose={onClose}
    />
  )
=======

  return (
    <EntryRequestBody
      item={item}
      ts={ts}
      onAnswered={onAnswered}
      onAnswerFailed={onAnswerFailed}
      onEnlargeDecision={onEnlargeDecision}
      onClose={onClose}
    />
  )
>>>>>>> 723e3ff8b3e7193bbecfc734eb25f473f836c8a9
}

<<<<<<< dbf21d0609b40b7fdc377518cc3e7867d69340f4
function SessionLink({ title, open }: { title: string; open: () => void }) {
||||||| d0b9fd1aa0d4444c797b943baf02bc9dc1d1b4dc
function EntryRequestBody({
  item,
  ts,
  onAnswered,
  onEnlargeDecision,
  onClose,
}: {
  item: InboxEntryItem
  ts: ReturnType<typeof useTranslation<'session'>>['t']
  onAnswered: (record: UndoRecord) => void
  onEnlargeDecision: (sessionId: string, entryId: string) => void
  onClose: () => void
}) {
=======
export function EntryRequestBody({
  item,
  ts,
  omitQuestionHeading = false,
  preferToolNameHeading = false,
  onAnswered,
  onAnswerFailed,
  onEnlargeDecision,
  onClose,
}: {
  item: InboxEntryItem
  ts: ReturnType<typeof useTranslation<'session'>>['t']
  omitQuestionHeading?: boolean
  preferToolNameHeading?: boolean
  onAnswered: (record: UndoRecord) => void
  onAnswerFailed?: (requestKey: string) => void
  onEnlargeDecision: (sessionId: string, entryId: string) => void
  onClose: () => void
}) {
>>>>>>> 723e3ff8b3e7193bbecfc734eb25f473f836c8a9
  const { t } = useTranslation('overview')
<<<<<<< dbf21d0609b40b7fdc377518cc3e7867d69340f4
||||||| d0b9fd1aa0d4444c797b943baf02bc9dc1d1b4dc
  const replica = useThreadsStore((s) => s.replicas[item.sessionId])
  const liveEntry = replica?.state?.byId[item.entryId] ?? item.entry
  const [busy, setBusy] = useState(false)
  const [ownText, setOwnText] = useState('')
  const [ime] = useState(createImeCompositionGuard)
  const ownInputRef = useRef<HTMLInputElement>(null)

  useEffect(() => {
    void focusSession(item.sessionId)
    return registerLiveViewer(item.sessionId)
  }, [item.sessionId])

  const toolLike =
    liveEntry.kind === 'tool' || liveEntry.kind === 'bot_work_request' ? liveEntry : null
  const permission = toolLike?.permission ?? null

  // 1. Plain Permission (safe / risky / destructive)
  const isPermission =
    item.requestKind === 'permission' &&
    permission !== null &&
    !permission.plan &&
    !permission.elicitation &&
    !permission.questions

  // 2. Question
  const isQuestion = item.requestKind === 'question' && Boolean(permission?.questions?.length)

  // 3. Decision / Pick
  const decisionEntry = liveEntry.kind === 'decision' ? liveEntry : null

  // 4. Plan
  const isPlan = item.requestKind === 'plan' && Boolean(permission?.plan)

  const handleSubmitError = (caught: unknown) => {
    if (answeredBy(caught) !== undefined || errorCode(caught) === 'not_found') {
      dismissStaleRequest(item.sessionId, item.entryId)
      if (answeredBy(caught) === undefined) {
        toast(errorMessage(caught))
      }
      return
    }
    toast(errorMessage(caught), undefined, { tone: 'warning' })
  }

  const submitPermission = async (option: PermissionOption, label: string) => {
    if (!permission || busy) return
    setBusy(true)
    try {
      await respondToPermission(item.sessionId, permission.requestId, option.id)
      refreshSessionRequests(item.sessionId)
      onAnswered({
        key: item.key,
        sessionId: item.sessionId,
        entryId: item.entryId,
        isDecision: false,
        title: item.subtitleSession,
        label,
      })
    } catch (caught) {
      handleSubmitError(caught)
    } finally {
      setBusy(false)
    }
  }

  const submitSingleQuestionChoice = async (choiceIndex: number | null, answerText: string) => {
    if (!permission?.questions || busy) return
    setBusy(true)
    try {
      await respondToQuestions(item.sessionId, permission.requestId, [
        choiceIndex !== null
          ? { question: 0, choices: [choiceIndex] }
          : { question: 0, choices: [], text: answerText },
      ])
      refreshSessionRequests(item.sessionId)
      onAnswered({
        key: item.key,
        sessionId: item.sessionId,
        entryId: item.entryId,
        isDecision: false,
        title: item.subtitleSession,
        label: answerText,
      })
    } catch (caught) {
      handleSubmitError(caught)
    } finally {
      setBusy(false)
    }
  }

  const submitDecisionPick = async (optionId: string, label: string) => {
    if (!decisionEntry || busy) return
    setBusy(true)
    try {
      await host('decisions.answer', {
        sessionId: item.sessionId,
        entryId: decisionEntry.id,
        kind: 'pick',
        optionId,
      })
      refreshSessionRequests(item.sessionId)
      onAnswered({
        key: item.key,
        sessionId: item.sessionId,
        entryId: decisionEntry.id,
        isDecision: true,
        title: item.subtitleSession,
        label,
      })
    } catch (caught) {
      handleSubmitError(caught)
    } finally {
      setBusy(false)
    }
  }

  // Keyboard shortcuts for Question (1-9) and Decision (1-4) and Destructive (Mod+Enter).
  useEffect(() => {
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.defaultPrevented || event.isComposing || event.keyCode === 229) return
      const target = event.target as HTMLElement | null
      const typing =
        target?.tagName === 'INPUT' ||
        target?.tagName === 'TEXTAREA' ||
        Boolean(target?.isContentEditable)

      // Destructive permissions: Cmd/Ctrl+Enter allows once; bare Enter does nothing.
      if (isPermission && permission && item.risk === 'destructive') {
        if ((event.metaKey || event.ctrlKey) && event.key === 'Enter' && !busy) {
          const allowOnce = permission.options.find((o) => o.kind === 'allow_once')
          if (allowOnce) {
            event.preventDefault()
            void submitPermission(allowOnce, t('inbox.requests.allowedOnce'))
          }
        }
        return
      }

      if (typing || event.metaKey || event.ctrlKey || event.altKey) return

      if (isQuestion && permission?.questions && permission.questions.length === 1 && !busy) {
        const q = permission.questions[0]!
        if (!q.multiSelect && !q.secret && /^[1-9]$/.test(event.key)) {
          const idx = Number(event.key) - 1
          if (idx < q.options.length) {
            event.preventDefault()
            void submitSingleQuestionChoice(idx, q.options[idx]!.label)
          } else if (idx === q.options.length && (q.allowsText || q.options.length === 0)) {
            event.preventDefault()
            ownInputRef.current?.focus()
          }
        }
        return
      }

      if (decisionEntry && decisionEntry.status === 'waiting' && !busy) {
        if (/^[1-9]$/.test(event.key)) {
          const opt = decisionEntry.options[Number(event.key) - 1]
          if (opt) {
            event.preventDefault()
            void submitDecisionPick(opt.id, opt.label)
          }
        }
      }
    }
    window.addEventListener('keydown', onKeyDown)
    return () => window.removeEventListener('keydown', onKeyDown)
  })

  // ---- 1. Plain Permission ----
  if (isPermission && toolLike && permission) {
    const isDestructive = item.risk === 'destructive'
    const isRisky = item.risk === 'risky'
    const options = permission.options
    const allowOnce =
      options.find((o) => o.kind === 'allow_once') ??
      options.find((o) => o.kind === 'allow_always' && !isDestructive) ??
      options[0] ??
      null
    const denyOption =
      options.find((o) => o.kind === 'reject_once') ??
      options.find((o) => o.kind === 'reject_always') ??
      null
    const alwaysOption = !isDestructive
      ? (options.find(
          (o) =>
            o !== allowOnce &&
            o !== denyOption &&
            (o.id === KETTU_ALLOW_SESSION_OPTION_ID ||
              o.id === KETTU_ALLOW_BOT_MCP_OPTION_ID ||
              o.kind === 'allow_always'),
        ) ?? null)
      : null

    const syntheticTool: Pick<ToolEntry, 'toolKind' | 'title' | 'locations' | 'rawInput'> = {
      toolKind: toolLike.toolKind,
      title: toolLike.kind === 'tool' ? toolLike.title : toolLike.toolTitle,
      locations: toolLike.locations,
      rawInput: toolLike.rawInput,
    }
    const label = toolLabel(syntheticTool, item.projectPath)
    const headline =
      label.kind === 'command'
        ? (toolLike.kind === 'tool' ? toolLike.description : toolLike.reason)?.trim() ||
          labelText(label)
        : labelText(label)
    const command = label.kind === 'command' ? label.target : null
    const reason =
      permission.reason ??
      (label.kind !== 'command'
        ? toolLike.kind === 'tool'
          ? toolLike.description
          : toolLike.reason
        : undefined)
    const extraContent =
      toolLike.kind === 'tool'
        ? toolLike.content.filter((c) => !(command && isCommandEcho(c, command)))
        : []

    const alwaysLabel = alwaysOption
      ? alwaysOption.id === KETTU_ALLOW_SESSION_OPTION_ID
        ? t('inbox.requests.allowSession')
        : alwaysOption.id === KETTU_ALLOW_BOT_MCP_OPTION_ID
          ? ts('permission.card.allowBotMcp')
          : plainOptionName(alwaysOption.name) || t('inbox.requests.allowAlways')
      : null

    const allowOnceLabel =
      allowOnce?.kind === 'allow_once'
        ? t('inbox.requests.allowOnce')
        : allowOnce
          ? plainOptionName(allowOnce.name)
          : t('inbox.requests.allowOnce')

    return (
      <ProtectedSurface surface="permission" scope="plain" elevated>
        <div className="k-ib-ask">
          <div className="k-ib-ask__top">
            <span className="k-ib-ask__icon" aria-hidden="true">
              <Icon icon={toolIconOf(toolLike.toolKind)} size={16} stroke={1.7} />
            </span>
            <span className="k-ib-ask__label" dir="auto">
              {headline || item.title}
            </span>
            {(isRisky || isDestructive) && (
              <em className="k-ib-ask__risk" data-level={isDestructive ? 'destructive' : 'risky'}>
                {isDestructive ? t('inbox.requests.destructive') : t('inbox.requests.risky')}
              </em>
            )}
          </div>

          {command && (headline !== labelText(label) || command.includes('\n')) && (
            <code className="k-ib-ask__code" data-selectable="">
              {command}
            </code>
          )}

          {extraContent.length > 0 && (
            <div className="mt-2 max-h-40 overflow-y-auto">
              {extraContent.map((content, idx) => (
                <ContentBlock
                  key={idx}
                  sessionId={item.sessionId}
                  entryId={item.entryId}
                  index={idx}
                  content={content}
                  projectPath={item.projectPath}
                />
              ))}
            </div>
          )}

          {reason && (
            <p
              className="k-ib-note"
              data-tone={isDestructive ? 'danger' : isRisky ? 'warn' : undefined}
              dir="auto"
            >
              <Icon icon={isDestructive ? Alert02Icon : ViewIcon} size={14} stroke={1.8} />
              <span>{reason}</span>
            </p>
          )}
        </div>

        <footer className="k-ib-pop__foot">
          {alwaysOption && alwaysLabel && (
            <button
              type="button"
              className="k-ib-quiet"
              disabled={busy}
              title={alwaysOption.description}
              onClick={() => void submitPermission(alwaysOption, alwaysLabel)}
            >
              <Icon icon={TickDouble02Icon} size={15} stroke={1.8} />
              <span className="truncate">{alwaysLabel}</span>
            </button>
          )}
          <span className="flex-1" />
          {denyOption && (
            <button
              type="button"
              className="k-ib-btn"
              disabled={busy}
              onClick={() => void submitPermission(denyOption, t('inbox.requests.denied'))}
            >
              {t('inbox.requests.deny')}
            </button>
          )}
          <button
            type="button"
            className="k-ib-btn"
            data-kind={isDestructive ? 'danger' : 'main'}
            disabled={busy || !allowOnce}
            onClick={() => allowOnce && void submitPermission(allowOnce, allowOnceLabel)}
          >
            <span>{allowOnceLabel}</span>
            {isDestructive && <kbd className="k-ib-btn__kbd">{formatShortcut('Mod+Enter')}</kbd>}
          </button>
        </footer>
      </ProtectedSurface>
    )
  }

  // ---- 2. Question (single question, single-select) ----
  if (isQuestion && permission?.questions && permission.questions.length === 1) {
    const q = permission.questions[0]!
    if (!q.multiSelect && !q.secret) {
      const allowsText = q.allowsText || q.options.length === 0
      return (
        <div>
          <p className="k-ib-q" dir="auto">
            {q.question}
          </p>
          <div ref={OPTS_GLIDE} className="k-ib-opts">
            {q.options.map((opt, idx) => {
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
                    if (shouldSubmitOnEnterKeyDown(e, { imeGuard: ime }) && ownText.trim()) {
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
  }

  // ---- 3. Decision / Pick (numbered options + thumbnails + Enlarge over session) ----
  if (decisionEntry) {
    return (
      <div>
        <p className="k-ib-q" dir="auto">
          {decisionEntry.title}
        </p>
        <div ref={OPTS_GLIDE} className="k-ib-opts">
          {decisionEntry.options.map((opt, idx) => (
            <button
              key={opt.id}
              type="button"
              className="k-ib-opt"
              disabled={busy}
              onClick={() => void submitDecisionPick(opt.id, opt.label)}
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
        <footer className="k-ib-pop__foot">
          <button
            type="button"
            className="k-ib-quiet"
            onClick={() => onEnlargeDecision(item.sessionId, decisionEntry.id)}
          >
            <Icon icon={ArrowExpand01Icon} size={14} stroke={1.8} />
            <span>{t('inbox.requests.enlargeCompare')}</span>
          </button>
          <span className="flex-1" />
          <button
            type="button"
            className="k-ib-btn"
            onClick={() => {
              onClose()
              openRequestSession(item)
            }}
          >
            {t('inbox.requests.openSession')}
          </button>
        </footer>
      </div>
    )
  }

  // ---- 4. Plan approval ----
  if (isPlan && permission?.plan) {
    const keepOption =
      permission.options.find((o) => o.note) ??
      permission.options.find((o) => o.kind === 'reject_once' || o.kind === 'reject_always') ??
      null
    const approveOption =
      permission.options.find((o) => o.preferred && o !== keepOption) ??
      permission.options.find((o) => o !== keepOption) ??
      null

    return (
      <div>
        <div className="k-ib-ask">
          <div className="k-ib-ask__top">
            <span className="k-ib-ask__icon" aria-hidden="true">
              <Icon icon={File01Icon} size={16} stroke={1.7} />
            </span>
            <span className="k-ib-ask__label" dir="auto">
              {t('inbox.requests.planReady')}
            </span>
          </div>
        </div>
        <div ref={ROWS_GLIDE} className="k-ib-rows">
          <button
            type="button"
            className="k-ib-att"
            onClick={() => {
              onClose()
              openRequestSession(item)
            }}
          >
            <span className="k-ib-att__icon" aria-hidden="true">
              <Icon icon={File01Icon} size={17} stroke={1.6} />
            </span>
            <span className="k-ib-att__name" dir="auto">
              {item.title}
            </span>
            <span className="k-ib-att__detail">{t('inbox.requests.viewFullPlan')}</span>
            <span className="k-ib-att__end" aria-hidden="true">
              <Icon icon={ArrowUpRight01Icon} size={14} stroke={1.9} />
            </span>
          </button>
        </div>
        <footer className="k-ib-pop__foot">
          <span className="flex-1" />
          {keepOption && (
            <button
              type="button"
              className="k-ib-btn"
              disabled={busy}
              onClick={() => {
                onClose()
                openRequestSession(item)
              }}
            >
              {t('inbox.requests.sendBack')}
            </button>
          )}
          <button
            type="button"
            className="k-ib-btn"
            data-kind="main"
            disabled={busy || !approveOption}
            onClick={() =>
              approveOption && void submitPermission(approveOption, t('inbox.requests.approved'))
            }
          >
            {t('inbox.requests.approve')}
          </button>
        </footer>
      </div>
    )
  }

  // ---- 5. Fallback for multi-question, forms, access, settings/MCP/extension changes ----
  const displayAgent = agentName(item.agentId, item.agentHostId)
  if (replica?.state?.byId[item.entryId]) {
    return (
      <div className="ks-thread max-h-96 overflow-y-auto">
        <Entry
          sessionId={item.sessionId}
          entryId={item.entryId}
          projectPath={item.summary.projectPath}
          agentName={displayAgent}
        />
      </div>
    )
  }

=======
  const replica = useThreadsStore((s) => s.replicas[item.sessionId])
  const liveEntry = replica?.state?.byId[item.entryId] ?? item.entry
  const [busy, setBusy] = useState(false)
  const [ownText, setOwnText] = useState('')
  const [ime] = useState(createImeCompositionGuard)
  const ownInputRef = useRef<HTMLInputElement>(null)

  useEffect(() => {
    void focusSession(item.sessionId)
    return registerLiveViewer(item.sessionId)
  }, [item.sessionId])

  const toolLike =
    liveEntry.kind === 'tool' || liveEntry.kind === 'bot_work_request' ? liveEntry : null
  const permission = toolLike?.permission ?? null

  // 1. Plain Permission (safe / risky / destructive)
  const isPermission =
    item.requestKind === 'permission' &&
    permission !== null &&
    !permission.plan &&
    !permission.elicitation &&
    !permission.questions

  // 2. Question
  const isQuestion = item.requestKind === 'question' && Boolean(permission?.questions?.length)

  // 3. Decision / Pick
  const decisionEntry = liveEntry.kind === 'decision' ? liveEntry : null

  // 4. Plan
  const isPlan = item.requestKind === 'plan' && Boolean(permission?.plan)

  const handleSubmitError = (caught: unknown) => {
    if (answeredBy(caught) !== undefined || errorCode(caught) === 'not_found') {
      dismissStaleRequest(item.sessionId, item.entryId)
      if (answeredBy(caught) === undefined) {
        toast(errorMessage(caught))
      }
      return
    }
    toast(errorMessage(caught), undefined, { tone: 'warning' })
  }

  const submitPermission = async (option: PermissionOption, label: string) => {
    if (!permission || busy) return
    setBusy(true)
    markRequestAnsweredOptimistic(item.sessionId, item.key, item.entryId)
    const rpcPromise = respondToPermission(item.sessionId, permission.requestId, option.id)
    onAnswered({
      key: item.key,
      sessionId: item.sessionId,
      entryId: item.entryId,
      isDecision: false,
      title: item.subtitleSession,
      label,
      settlePromise: rpcPromise,
    })
    try {
      await rpcPromise
      refreshSessionRequests(item.sessionId)
    } catch (caught) {
      clearOptimisticRequest(item.key)
      onAnswerFailed?.(item.key)
      handleSubmitError(caught)
    } finally {
      setBusy(false)
    }
  }

  const submitSingleQuestionChoice = async (choiceIndex: number | null, answerText: string) => {
    if (!permission?.questions || busy) return
    setBusy(true)
    markRequestAnsweredOptimistic(item.sessionId, item.key, item.entryId)
    const rpcPromise = respondToQuestions(item.sessionId, permission.requestId, [
      choiceIndex !== null
        ? { question: 0, choices: [choiceIndex] }
        : { question: 0, choices: [], text: answerText },
    ])
    onAnswered({
      key: item.key,
      sessionId: item.sessionId,
      entryId: item.entryId,
      isDecision: false,
      title: item.subtitleSession,
      label: answerText,
      settlePromise: rpcPromise,
    })
    try {
      await rpcPromise
      refreshSessionRequests(item.sessionId)
    } catch (caught) {
      clearOptimisticRequest(item.key)
      onAnswerFailed?.(item.key)
      handleSubmitError(caught)
    } finally {
      setBusy(false)
    }
  }

  const submitDecisionPick = async (optionId: string, label: string) => {
    if (!decisionEntry || busy) return
    setBusy(true)
    markRequestAnsweredOptimistic(item.sessionId, item.key, decisionEntry.id)
    const rpcPromise = host('decisions.answer', {
      sessionId: item.sessionId,
      entryId: decisionEntry.id,
      kind: 'pick',
      optionId,
    })
    onAnswered({
      key: item.key,
      sessionId: item.sessionId,
      entryId: decisionEntry.id,
      isDecision: true,
      title: item.subtitleSession,
      label,
      settlePromise: rpcPromise,
    })
    try {
      await rpcPromise
      refreshSessionRequests(item.sessionId)
    } catch (caught) {
      clearOptimisticRequest(item.key)
      onAnswerFailed?.(item.key)
      handleSubmitError(caught)
    } finally {
      setBusy(false)
    }
  }

  // Keyboard shortcuts for Question (1-9) and Decision (1-4) and Destructive (Mod+Enter).
  useEffect(() => {
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.defaultPrevented || event.repeat || event.isComposing || event.keyCode === 229) {
        return
      }
      const target = event.target as HTMLElement | null
      const typing =
        target?.tagName === 'INPUT' ||
        target?.tagName === 'TEXTAREA' ||
        Boolean(target?.isContentEditable)

      // Destructive permissions: Cmd/Ctrl+Enter allows once; bare Enter does nothing.
      if (isPermission && permission && item.risk === 'destructive') {
        if ((event.metaKey || event.ctrlKey) && event.key === 'Enter' && !busy) {
          const allowOnce = permission.options.find((o) => o.kind === 'allow_once')
          if (allowOnce) {
            event.preventDefault()
            void submitPermission(allowOnce, t('inbox.requests.allowedOnce'))
          }
        }
        return
      }

      if (typing || event.metaKey || event.ctrlKey || event.altKey) return

      if (isQuestion && permission?.questions && permission.questions.length === 1 && !busy) {
        const q = permission.questions[0]!
        if (!q.multiSelect && !q.secret && /^[1-9]$/.test(event.key)) {
          const idx = Number(event.key) - 1
          if (idx < q.options.length) {
            event.preventDefault()
            void submitSingleQuestionChoice(idx, q.options[idx]!.label)
          } else if (idx === q.options.length && (q.allowsText || q.options.length === 0)) {
            event.preventDefault()
            ownInputRef.current?.focus()
          }
        }
        return
      }

      if (decisionEntry && decisionEntry.status === 'waiting' && !busy) {
        if (/^[1-9]$/.test(event.key)) {
          const opt = decisionEntry.options[Number(event.key) - 1]
          if (opt) {
            event.preventDefault()
            void submitDecisionPick(opt.id, opt.label)
          }
        }
      }
    }
    window.addEventListener('keydown', onKeyDown)
    return () => window.removeEventListener('keydown', onKeyDown)
  })

  // ---- 1. Plain Permission ----
  if (isPermission && toolLike && permission) {
    const isDestructive = item.risk === 'destructive'
    const isRisky = item.risk === 'risky'
    const options = permission.options
    const allowOnce =
      options.find((o) => o.kind === 'allow_once') ??
      options.find((o) => o.kind === 'allow_always' && !isDestructive) ??
      options[0] ??
      null
    const denyOption =
      options.find((o) => o.kind === 'reject_once') ??
      options.find((o) => o.kind === 'reject_always') ??
      null
    const alwaysOption = !isDestructive
      ? (options.find(
          (o) =>
            o !== allowOnce &&
            o !== denyOption &&
            (o.id === KETTU_ALLOW_SESSION_OPTION_ID ||
              o.id === KETTU_ALLOW_BOT_MCP_OPTION_ID ||
              o.kind === 'allow_always'),
        ) ?? null)
      : null

    const syntheticTool: Pick<ToolEntry, 'toolKind' | 'title' | 'locations' | 'rawInput'> = {
      toolKind: toolLike.toolKind,
      title: toolLike.kind === 'tool' ? toolLike.title : toolLike.toolTitle,
      locations: toolLike.locations,
      rawInput: toolLike.rawInput,
    }
    const label = toolLabel(syntheticTool, item.projectPath)
    const headline =
      label.kind === 'command'
        ? (toolLike.kind === 'tool' ? toolLike.description : toolLike.reason)?.trim() ||
          labelText(label)
        : labelText(label)
    const command = label.kind === 'command' ? label.target : null
    const reason =
      permission.reason ??
      (label.kind !== 'command'
        ? toolLike.kind === 'tool'
          ? toolLike.description
          : toolLike.reason
        : undefined)
    const extraContent =
      toolLike.kind === 'tool'
        ? toolLike.content.filter((c) => !(command && isCommandEcho(c, command)))
        : []

    const alwaysLabel = alwaysOption
      ? alwaysOption.id === KETTU_ALLOW_SESSION_OPTION_ID
        ? t('inbox.requests.allowSession')
        : alwaysOption.id === KETTU_ALLOW_BOT_MCP_OPTION_ID
          ? ts('permission.card.allowBotMcp')
          : plainOptionName(alwaysOption.name) || t('inbox.requests.allowAlways')
      : null

    const allowOnceLabel =
      allowOnce?.kind === 'allow_once'
        ? t('inbox.requests.allowOnce')
        : allowOnce
          ? plainOptionName(allowOnce.name)
          : t('inbox.requests.allowOnce')

    return (
      <ProtectedSurface surface="permission" scope="plain" elevated>
        <div className="k-ib-ask">
          <div className="k-ib-ask__top">
            <span className="k-ib-ask__icon" aria-hidden="true">
              <Icon icon={toolIconOf(toolLike.toolKind)} size={16} stroke={1.7} />
            </span>
            <span className="k-ib-ask__label" dir="auto">
              {preferToolNameHeading ? toolKindLabel(toolLike.toolKind, t) : headline || item.title}
            </span>
            {(isRisky || isDestructive) && (
              <em className="k-ib-ask__risk" data-level={isDestructive ? 'destructive' : 'risky'}>
                {isDestructive ? t('inbox.requests.destructive') : t('inbox.requests.risky')}
              </em>
            )}
          </div>

          {command && (headline !== labelText(label) || command.includes('\n')) && (
            <code className="k-ib-ask__code" data-selectable="">
              {command}
            </code>
          )}

          {extraContent.length > 0 && (
            <div className="mt-2 max-h-40 overflow-y-auto">
              {extraContent.map((content, idx) => (
                <ContentBlock
                  key={idx}
                  sessionId={item.sessionId}
                  entryId={item.entryId}
                  index={idx}
                  content={content}
                  projectPath={item.projectPath}
                />
              ))}
            </div>
          )}

          {reason && (
            <p
              className="k-ib-note"
              data-tone={isDestructive ? 'danger' : isRisky ? 'warn' : undefined}
              dir="auto"
            >
              <Icon icon={isDestructive ? Alert02Icon : ViewIcon} size={14} stroke={1.8} />
              <span>{reason}</span>
            </p>
          )}
        </div>

        <footer className="k-ib-pop__foot">
          {alwaysOption && alwaysLabel && (
            <button
              type="button"
              className="k-ib-quiet"
              disabled={busy}
              title={alwaysOption.description}
              onClick={() => void submitPermission(alwaysOption, alwaysLabel)}
            >
              <Icon icon={TickDouble02Icon} size={15} stroke={1.8} />
              <span className="truncate">{alwaysLabel}</span>
            </button>
          )}
          <span className="flex-1" />
          {denyOption && (
            <button
              type="button"
              className="k-ib-btn"
              disabled={busy}
              onClick={() => void submitPermission(denyOption, t('inbox.requests.denied'))}
            >
              {t('inbox.requests.deny')}
            </button>
          )}
          <button
            type="button"
            className="k-ib-btn"
            data-kind={isDestructive ? 'danger' : 'main'}
            disabled={busy || !allowOnce}
            onClick={() => allowOnce && void submitPermission(allowOnce, allowOnceLabel)}
          >
            <span>{allowOnceLabel}</span>
            {isDestructive && <kbd className="k-ib-btn__kbd">{formatShortcut('Mod+Enter')}</kbd>}
          </button>
        </footer>
      </ProtectedSurface>
    )
  }

  // ---- 2. Question (single question, single-select) ----
  if (isQuestion && permission?.questions && permission.questions.length === 1) {
    const q = permission.questions[0]!
    if (!q.multiSelect && !q.secret) {
      const allowsText = q.allowsText || q.options.length === 0
      return (
        <div>
          {!omitQuestionHeading && (
            <p className="k-ib-q" dir="auto">
              {q.question}
            </p>
          )}
          <div ref={OPTS_GLIDE} className="k-ib-opts">
            {q.options.map((opt, idx) => {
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
                    if (shouldSubmitOnEnterKeyDown(e, { imeGuard: ime }) && ownText.trim()) {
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
  }

  // ---- 3. Decision / Pick (numbered options + thumbnails + Enlarge over session) ----
  if (decisionEntry) {
    return (
      <div>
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
              onClick={() => void submitDecisionPick(opt.id, opt.label)}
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
        <footer className="k-ib-pop__foot">
          <button
            type="button"
            className="k-ib-quiet"
            onClick={() => onEnlargeDecision(item.sessionId, decisionEntry.id)}
          >
            <Icon icon={ArrowExpand01Icon} size={14} stroke={1.8} />
            <span>{t('inbox.requests.enlargeCompare')}</span>
          </button>
          <span className="flex-1" />
          <button
            type="button"
            className="k-ib-btn"
            onClick={() => {
              onClose()
              openRequestSession(item)
            }}
          >
            {t('inbox.requests.openSession')}
          </button>
        </footer>
      </div>
    )
  }

  // ---- 4. Plan approval ----
  if (isPlan && permission?.plan) {
    const keepOption =
      permission.options.find((o) => o.note) ??
      permission.options.find((o) => o.kind === 'reject_once' || o.kind === 'reject_always') ??
      null
    const approveOption =
      permission.options.find((o) => o.preferred && o !== keepOption) ??
      permission.options.find((o) => o !== keepOption) ??
      null

    return (
      <div>
        <div className="k-ib-ask">
          <div className="k-ib-ask__top">
            <span className="k-ib-ask__icon" aria-hidden="true">
              <Icon icon={File01Icon} size={16} stroke={1.7} />
            </span>
            <span className="k-ib-ask__label" dir="auto">
              {t('inbox.requests.planReady')}
            </span>
          </div>
        </div>
        <div ref={ROWS_GLIDE} className="k-ib-rows">
          <button
            type="button"
            className="k-ib-att"
            onClick={() => {
              onClose()
              openRequestSession(item)
            }}
          >
            <span className="k-ib-att__icon" aria-hidden="true">
              <Icon icon={File01Icon} size={17} stroke={1.6} />
            </span>
            <span className="k-ib-att__name" dir="auto">
              {item.title}
            </span>
            <span className="k-ib-att__detail">{t('inbox.requests.viewFullPlan')}</span>
            <span className="k-ib-att__end" aria-hidden="true">
              <Icon icon={ArrowUpRight01Icon} size={14} stroke={1.9} />
            </span>
          </button>
        </div>
        <footer className="k-ib-pop__foot">
          <span className="flex-1" />
          {keepOption && (
            <button
              type="button"
              className="k-ib-btn"
              disabled={busy}
              onClick={() => {
                onClose()
                openRequestSession(item)
              }}
            >
              {t('inbox.requests.sendBack')}
            </button>
          )}
          <button
            type="button"
            className="k-ib-btn"
            data-kind="main"
            disabled={busy || !approveOption}
            onClick={() =>
              approveOption && void submitPermission(approveOption, t('inbox.requests.approved'))
            }
          >
            {t('inbox.requests.approve')}
          </button>
        </footer>
      </div>
    )
  }

  // ---- 5. Fallback for multi-question, forms, access, settings/MCP/extension changes ----
  const displayAgent = agentName(item.agentId, item.agentHostId)
  if (replica?.state?.byId[item.entryId]) {
    return (
      <div className="ks-thread max-h-96 overflow-y-auto">
        <Entry
          sessionId={item.sessionId}
          entryId={item.entryId}
          projectPath={item.summary.projectPath}
          agentName={displayAgent}
        />
      </div>
    )
  }

>>>>>>> 723e3ff8b3e7193bbecfc734eb25f473f836c8a9
  return (
    <div>
      <div className="k-ib-ask">
        <div className="k-ib-ask__top">
          <Icon icon={HelpCircleIcon} size={16} />
          <span className="k-ib-ask__label">{markHiddenLines(title)}</span>
        </div>
      </div>
      <footer className="k-ib-pop__foot">
        <span className="flex-1" />
        <button type="button" className="k-ib-btn" onClick={open}>
          {t('inbox.requests.openSession')}
        </button>
      </footer>
    </div>
  )
}

type Tool = ToolEntry | BotWorkRequestEntry

// Use plain, marked text. Diffs, references and access lists require the full session renderer.
function permissionDetails(entry: Tool) {
  const title = entry.kind === 'tool' ? entry.title : entry.toolTitle
  const reason = entry.kind === 'tool' ? entry.description : entry.reason
  const input = approvalInputOf(entry)
  const content = entry.content ?? []
  const lines = [
    input,
    entry.rawInput,
    ...entry.locations.map(({ path, line }) =>
      line === undefined ? markHidden(path) : `${markHidden(path)}:${line}`,
    ),
    ...content.map((part) => (part.type === 'markdown' ? part.markdown : null)),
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
    (entry.toolKind === 'execute' && !hasCommand) ||
    (entry.toolKind === 'delete' && !input && !entry.locations.length) ||
    entry.permission?.commandPreview !== undefined ||
    (entry.kind === 'tool'
      ? clippedApprovalDetails(entry)
      : Boolean(entry.permission?.clippedDetails?.length)) ||
    hasOmittedWorkChanges(entry) ||
    entry.locations.some((loc) => isHostClippedText(loc.path)) ||
    content.some((part) => part.type !== 'markdown') ||
    [title, ...lines].some(isHostClippedText)
  const full = [title, ...new Set(lines)].join('\n')
  const tooLong = full.length > 64 * 1024
  const hidden =
    !tooLong && (hasMarkedHiddenLines(full) || entry.locations.some(({ path }) => hidesText(path)))
  return {
    title: markHiddenLines(title.slice(0, 512)),
    body: tooLong ? '' : markHiddenLines([...new Set(lines)].join('\n')),
    incomplete: incomplete || tooLong || title.length > 512,
    hidden,
    needsReview: hidden || full.length > 240 || full.split('\n').length > 5,
  }
}

function hasAnswer(entry: InboxEntryItem['entry']): boolean {
  if (
    (entry.kind === 'tool' || entry.kind === 'bot_work_request') &&
    typeof entry.permissionResult === 'string'
  )
    return false
  return settledOutcomeOf(entry) !== null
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

function EntryRequestBody({ item, onClose, ...controls }: BodyProps & { item: InboxEntryItem }) {
  const { t } = useTranslation('overview')
  const { entry } = item
  const kept = useKeptPage(item.sessionId)
  const needsSession = useNeedsSession(item, entry.kind === 'bot_work_request')
  useLayoutEffect(() => {
    const card = controls.cardRef.current
    if (kept && card && document.activeElement === document.body && !hasAriaOverlay(card))
      card.focus({ preventScroll: true })
  }, [kept, controls.cardRef])
  useEffect(() => {
    void focusSession(item.sessionId)
    return registerLiveViewer(item.sessionId)
  }, [item.sessionId])
  if (!isEntryWaiting(entry)) {
    return (
      <p role="status">
        {hasAnswer(entry) ? t('inbox.requests.answered') : t('inbox.requests.expired')}
      </p>
    )
  }
  if ((entry.kind !== 'tool' && entry.kind !== 'bot_work_request') || !entry.permission)
    return <SessionLink title={item.title} open={onClose} />
  const permission = entry.permission
  const title = entry.kind === 'tool' ? entry.title : entry.toolTitle
  if (
    kept ||
    needsSession ||
    permission.mustAsk ||
    permission.autoReview?.decision === 'escalated' ||
    permission.plan ||
    permission.elicitation ||
    permission.mcpTool ||
    permission.displayMcpTool ||
    permission.options.some((o) => o.id === KETTU_ALLOW_BOT_MCP_OPTION_ID) ||
    isMcpToolDisplay({ title, rawInput: entry.rawInput }) ||
    askedAccessOf(entry) !== null ||
    (item.requestKind !== 'permission' && item.requestKind !== 'question')
  ) {
    return <SessionLink title={item.title} open={onClose} />
  }
  return (
    <AnswerBody
      key={permission.requestId}
      item={item}
      tool={entry}
      {...controls}
      onClose={onClose}
    />
  )
}

function AnswerBody({
  item,
  tool,
  cardRef,
  busy,
  setBusy,
  pause,
  onAnswered,
  onClose,
}: BodyProps & { item: InboxEntryItem; tool: Tool }) {
  const { t } = useTranslation('overview')
  const { t: ts } = useTranslation('session')
  const permission = tool.permission!
  const [settled, setSettled] = useState<string | null>(null)
  const [ownText, setOwnText] = useState('')
  const [ime] = useState(createImeCompositionGuard)
  const ownInputRef = useRef<HTMLInputElement>(null)
  const [allowPause] = useState(() => new AnswerPause())
  const [reviewed, setReviewed] = useState<Tool | null>(null)
  const details = useMemo(() => permissionDetails(tool), [tool])
  const q = permission.questions?.length === 1 ? permission.questions[0] : null
  const single =
    q &&
    !details.incomplete &&
    !q.secret &&
    !q.multiSelect &&
    !permission.questionsTogether &&
    item.requestKind === 'question'
  const plain =
    item.requestKind === 'permission' &&
    !permission.questions &&
    !(tool.kind === 'tool' && tool.question !== undefined)
  const risk = permissionRiskOf(tool.toolKind, permission)
  const destructive = risk === 'destructive'
  const options = permission.options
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
    options.find((o) => o.kind === 'reject_once' && unique(o)) ??
    options.find((o) => o.kind === 'reject_always' && unique(o))
  const needsReview = details.needsReview && reviewed !== tool
  const canAllow = plain && !details.incomplete && !needsReview && plainOnce && once
  const submit = async (send: () => Promise<unknown>, label: string) => {
    if (busy || settled || pause.active || pageIsKept(item.sessionId)) return
    // Stores can change after render and before the button or shortcut runs.
    const bucket = useInboxRequestsStore.getState().bySession[item.sessionId]
    const latest =
      useThreadsStore.getState().replicas[item.sessionId]?.state?.byId[item.entryId] ??
      bucket?.entries.find((e) => e.id === item.entryId) ??
      item.entry
    if (
      (latest.kind !== 'tool' && latest.kind !== 'bot_work_request') ||
      latest.permission?.requestId !== permission.requestId ||
      bucket?.dismissed?.has(permission.requestId)
    )
      return
    setBusy(true)
    try {
      await send()
      setSettled(label)
      onAnswered({ key: item.key, sessionId: item.sessionId, title: item.subtitleSession, label })
      dismissStaleRequest(item.sessionId, item.entryId, permission.requestId)
    } catch (caught) {
      if (errorCode(caught) === 'not_found') {
        const message =
          answeredBy(caught) !== undefined
            ? t('inbox.requests.answered')
            : t('inbox.requests.expired')
        setSettled(message)
        toast(message)
        dismissStaleRequest(item.sessionId, item.entryId, permission.requestId)
      } else toast(errorMessage(caught), undefined, { tone: 'warning' })
    } finally {
      setBusy(false)
    }
  }
  const respond = (option: PermissionOption, label: string) =>
    submit(() => respondToPermission(item.sessionId, permission.requestId, option.id), label)
  const submitSingleQuestionChoice = (index: number | null, label: string) =>
    submit(
      () =>
        respondToQuestions(item.sessionId, permission.requestId, [
          index === null
            ? { question: 0, choices: [], text: label }
            : { question: 0, choices: [index] },
        ]),
      label,
    )
  useEffect(() => {
    const keydown = (event: KeyboardEvent) => {
      if (
        event.defaultPrevented ||
        event.repeat ||
        event.altKey ||
        event.shiftKey ||
        ime.isComposingKeyDown(event) ||
        busy ||
        settled ||
        pause.active
      )
        return
      if (
        event.composedPath().some(isTypingTarget) ||
        isTypingTarget(document.activeElement) ||
        (event.target instanceof Element && event.target.closest('[contenteditable="true"]'))
      )
        return
      const grant = event.key === 'Enter' && platformModifier(event) && destructive && canAllow
      if (!grant && (!single || event.metaKey || event.ctrlKey || !/^[1-9]$/.test(event.key)))
        return
      const card = cardRef.current
      if (!card || !isEventInsideProtectedContainers(event, [card])) return
      if (grant) event.preventDefault()
      if (!document.hasFocus() || !containsActiveElement(card) || hasAriaOverlay(card)) return
      if (grant) {
        if (!allowPause.dropsKey(event.key, event.repeat)) {
          void respond(grant, t('inbox.requests.allowedOnce'))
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
  if (single) {
    const allowsText = q.allowsText || q.options.length === 0
    return (
      <div>
        <p className="k-ib-q" dir="auto">
          {q.question}
        </p>
        <div ref={OPTS_GLIDE} className="k-ib-opts">
          {q.options.map((opt, idx) => {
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
  if (!plain) return <SessionLink title={item.title} open={onClose} />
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
    <ProtectedSurface surface="permission" scope="plain" elevated>
      <div className="k-ib-ask">
        <div className="k-ib-ask__top">
          <span className="k-ib-ask__icon" aria-hidden="true">
            <Icon icon={toolIconOf(tool.toolKind)} size={16} />
          </span>
          <span className="k-ib-ask__label" dir="auto">
            {details.title}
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
            {needsReview ? details.body.slice(0, 180) : details.body}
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
              setReviewed(tool)
              cardRef.current?.focus({ preventScroll: true })
            }}
          >
            {t('inbox.requests.reveal')}
          </button>
        )}
        {!details.incomplete &&
          !destructive &&
          inSession.map((o) => (
            <p key={o.id} className="k-ib-note">
              {t('inbox.requests.scope', { scope: scope(o) })}
            </p>
          ))}
      </div>
      <footer className="k-ib-pop__foot">
        {(!canAllow || inSession.length > 0) && (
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
  )
}

export default RequestCard
