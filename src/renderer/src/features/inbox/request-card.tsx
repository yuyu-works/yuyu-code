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
import {
  dismissStaleRequest,
  openRequestSession,
  refreshSessionRequests,
  useInboxRequestsStore,
} from './use-requests'

const OPTS_GLIDE = rowGlide('.k-ib-opt', '[data-picked]')
const RECEIPT_MS = 4_000

function platformModifier(event: Pick<KeyboardEvent, 'metaKey' | 'ctrlKey'>) {
  return isMac ? event.metaKey && !event.ctrlKey : event.ctrlKey && !event.metaKey
}

interface AnswerRecord {
  key: string
  sessionId: string
  title: string
  label: string
}

function splitRecommendedOption(label: string): { text: string; recommended: boolean } {
  const match = /\s*\((recommended)\)\s*$/i.exec(label)
  if (!match) return { text: label, recommended: false }
  return { text: label.slice(0, match.index).trim(), recommended: true }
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
}: {
  requests: readonly InboxRequestItem[]
  anchorRef: React.RefObject<HTMLButtonElement | null>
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

  const askToPause = useCallback(async () => {
    if (!lastAnswered) return
    const rec = lastAnswered
    clearReceipt()
    try {
      await sendInboxNote(rec.sessionId, t('inbox.requests.pausePrompt'))
      toast(t('inbox.requests.pauseSent'))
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

      {receipt}
    </section>,
    document.body,
  )
}

interface BodyProps {
  cardRef: React.RefObject<HTMLElement | null>
  busy: boolean
  setBusy: (busy: boolean) => void
  item: InboxRequestItem
  pause: AnswerPause
  onAnswered: (record: AnswerRecord) => void
  onClose: () => void
}

function RequestCardBody({ item, onClose, ...controls }: BodyProps) {
  const { t } = useTranslation('overview')
  const openSession = () => {
    onClose()
    openRequestSession(item)
  }
  if (item.source === 'loading') {
    if (item.error) {
      return (
        <SessionLink
          title={t('inbox.loadFailed')}
          open={openSession}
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
  return <SessionLink title={item.title} open={openSession} />
}

function SessionLink({
  title,
  open,
  retry,
}: {
  title: string
  open: () => void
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
      <footer className="k-ib-pop__foot">
        <span className="flex-1" />
        {retry && (
          <button type="button" className="k-ib-btn" onClick={retry}>
            {t('inbox.retry')}
          </button>
        )}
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
    title,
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
    <ProtectedSurface surface="permission" scope="plain" elevated>
      <div className="k-ib-ask">
        <div className="k-ib-ask__top">
          <span className="k-ib-ask__icon" aria-hidden="true">
            <Icon icon={toolIconOf(tool.toolKind)} size={16} />
          </span>
          <span className="k-ib-ask__label" dir="auto">
            {markHiddenLines(displayTitle.slice(0, 512))}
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
