import { appName } from '@renderer/lib/yuyu-name'
import {
  useCallback,
  useEffect,
<<<<<<< HEAD
  useId,
||||||| parent of c19b7b9b8 (chore(sync): map Kettu paths and symbols)
=======
>>>>>>> c19b7b9b8 (chore(sync): map Kettu paths and symbols)
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
  type CSSProperties,
  type ReactNode,
  type RefObject,
} from 'react'
import {
<<<<<<< HEAD
  DragDropProvider,
  DragOverlay,
  PointerSensor,
  useDraggable,
  type DragEndEvent,
  type DragMoveEvent,
  type DragStartEvent,
} from '@dnd-kit/react'
import {
  ArrowDown01Icon,
||||||| parent of c19b7b9b8 (chore(sync): map Kettu paths and symbols)
  ArrowDown01Icon,
=======
>>>>>>> c19b7b9b8 (chore(sync): map Kettu paths and symbols)
  ArrowUp01Icon,
  ArrowUpDoubleIcon,
  ArrowUpDownIcon,
  ArrowUpRight01Icon,
  Cancel01Icon,
<<<<<<< HEAD
  Comment01Icon,
  DragDropVerticalIcon,
  LeftToRightListNumberIcon,
  LinkSquare02Icon,
||||||| parent of c19b7b9b8 (chore(sync): map Kettu paths and symbols)
  Comment01Icon,
  LeftToRightListNumberIcon,
  LinkSquare02Icon,
=======
>>>>>>> c19b7b9b8 (chore(sync): map Kettu paths and symbols)
  PencilEdit02Icon,
} from '@hugeicons/core-free-icons'
import { useTranslation } from 'react-i18next'
import { splitSessionMentionsPrompt } from '@shared/bot-session-mentions'
import {
  kettuEventFrom,
  sessionReportFrom,
  type FromYuyuEvent,
  type FromSession,
  type FromSessionEnded,
  type QueuedPrompt,
  type SessionView,
} from '@shared/thread'
import { editQueuedMessage } from '@renderer/app/actions'
import { emitAppEvent } from '@renderer/app/events'
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuShortcut,
  DropdownMenuTrigger,
} from '@renderer/components/ui/dropdown-menu'
import { Tooltip, TooltipContent, TooltipTrigger } from '@renderer/components/ui/tooltip'
import { Glyph } from '@renderer/features/shell/glyph'
import { usePhoneWindow } from '@renderer/features/shell/narrow'
import { eventOriginTarget } from '@renderer/lib/affect-popover'
import { errorMessage, host } from '@renderer/lib/host'
import { formatShortcut } from '@renderer/lib/platform'
import { useClock } from '@renderer/lib/use-now'
import { agentsOn, useAgentsStore } from '@renderer/stores/agents'
import { hostOfSession } from '@renderer/stores/sessions'
import { prefersReducedMotion } from '@renderer/stores/settings'
import { composerRunState } from './composer/composer-state'
import { openSessionReport, sessionReportDisplay, useSender } from './entries/session-report'
import {
  applyQueueMove,
  computeQueueMenuMove,
  computeQueueSettleOffsets,
  isDndAccessibilityPlugin,
  isFocusWithinQueue,
  isQueueReorderOnly,
  nextQueueListFocusAfterMenuChange,
  queueIdsKey,
  reconcileActiveDrag,
  reconcileMovedHighlight,
  reconcileOpenQueueMenuId,
  reconcileOptimisticQueue,
  reconcileOptimisticState,
  resolveDragOverlayIndex,
  resolveQueueDropAtPoint,
  resolveQueueReorderShortcut,
  runQueueMove,
  settleOptimisticState,
  useHostSupportsQueueReorder,
  type MovedQueueHighlight,
  type OptimisticQueueState,
  type QueueDropSlot,
  type QueueReorderAction,
} from './queue-reorder'
import { canSendQueuedPromptNow, firstSendableQueuedPrompt, runQueuedSendNow } from './queue-send'
import { settleQueuedRequest } from './queue-request'
import { tightenQueueScroll } from './queue-stack-state'
import { queuedAttachments, removeQueuedWithUndo } from './queue-undo'

function promptText(item: QueuedPrompt): string {
  const raw = item.content
    .map((c) => (c.type === 'text' ? c.text : c.ref.kind === 'link' ? c.ref.uri : ''))
    .join(' ')
    .trim()
<<<<<<< HEAD
}

/** Up to this many queued messages, each row takes up to two lines; past it, one line each. */
const ROOMY_MAX = 5
/** A one-line row's height. */
const COMPACT_ROW = 32
/** The most one-line rows in view at once. */
const COMPACT_SHOWN = 8
/** How long the moved row keeps its arrival highlight after a reorder. */
const MOVED_HIGHLIGHT_MS = 680
const MOVED_HIGHLIGHT_REDUCED_MS = 560
/** Fallback cleanup timeout for the 180 ms transform settle transition. */
const SETTLE_CLEANUP_MS = 240

const pointerDefaults = PointerSensor.defaults.activationConstraints
const queueDragSensors = [
  PointerSensor.configure({
    activationConstraints: (event, source) => {
      const constraints =
        typeof pointerDefaults === 'function' ? pointerDefaults(event, source) : pointerDefaults
      // Keep distance-only activation on mouse so handle drags start crisply without a hold delay.
      return event.pointerType === 'mouse' ? constraints?.slice(1) : constraints
    },
  }),
]

// Pointer-only drags do not use dnd-kit's keyboard sensor; removing its Accessibility plugin keeps
// English "Picked up draggable item <id>" announcements and Space-bar instructions out of the DOM.
const queueDragPlugins = <T,>(defaults: T[]): T[] =>
  defaults.filter((plugin) => !isDndAccessibilityPlugin(plugin))

function isMotionReducedFor(element: HTMLElement): boolean {
  if (prefersReducedMotion()) return true
  const raw = getComputedStyle(element).getPropertyValue('--motion-scale').trim()
  if (!raw) return false
  const scale = Number.parseFloat(raw)
  return Number.isFinite(scale) && scale <= 0
}

function pointerOf(event: DragStartEvent | DragMoveEvent | DragEndEvent): { x: number; y: number } {
  const point = 'to' in event && event.to ? event.to : event.operation.position.current
  return { x: point.x, y: point.y }
}

function sameDropSlot(a: QueueDropSlot | null, b: QueueDropSlot | null): boolean {
  if (a === b) return true
  if (!a || !b) return false
  return (
    a.itemId === b.itemId &&
    a.beforeItemId === b.beforeItemId &&
    a.targetItemId === b.targetItemId &&
    a.position === b.position &&
    a.toIndex === b.toIndex
  )
}

interface QueueTag {
  key: string
  icon?: IconSvgElement
  label: string
  /** What a one-line row shows beside the icon. */
  short?: string
}

/**
 * The messages waiting for the running turn, as the composer tray's bottom row. At rest a white
 * card with the next one, the cards behind it peeking below and "N more"; open, the whole queue in
 * the order it goes out, one line each past five, scrolling inside its card. Send now while a turn
 * runs, Edit in the composer and Remove act on one message; Remove all asks first.
 */
export function QueueStack({
  session,
  open,
  onOpenChange,
  error,
  onError,
  maxListHeight = null,
}: {
  session: SessionView
  /** Whether the tray shows the queue opened; the tray opens one kind at a time. */
  open: boolean
  onOpenChange: (open: boolean) => void
  /** The latest action's error, shown in the queue's row. */
  error: string | null
  /** Sets the latest action's error, or clears it once another starts or the queue empties. */
  onError: (message: string | null) => void
  /** The most room the open list may take so the tray stays within half the session area. */
  maxListHeight?: number | null
}) {
  const { t } = useTranslation('session')
  const { t: tYuyu } = useTranslation('yuyu')
  const hostId = hostOfSession(session)
  const supportsReorder = useHostSupportsQueueReorder(hostId)
  const steering = useAgentsStore(
    (s) => !!agentsOn(s, hostId).byId[session.agentId]?.capabilities.steering,
  )
  const phone = usePhoneWindow()
  const { queue, queuePaused, status } = session
  const sessionId = session.id
  const serverIds = queueIdsKey(queue)
  const [optimistic, setOptimistic] = useState<OptimisticQueueState | null>(null)
  const [movedHighlight, setMovedHighlight] = useState<MovedQueueHighlight | null>(null)
  const moveToken = useRef(0)
  const movedHighlightTimer = useRef<ReturnType<typeof setTimeout> | null>(null)
  const serverQueueRef = useRef(queue)
  const [announcement, setAnnouncement] = useState<{ text: string; seq: number } | null>(null)
  useLayoutEffect(() => {
    serverQueueRef.current = queue
  }, [queue])
  const activeOptimistic = reconcileOptimisticState(optimistic, sessionId, serverIds)
  if (optimistic !== activeOptimistic) setOptimistic(activeOptimistic)
  const displayQueue = activeOptimistic
    ? reconcileOptimisticQueue(queue, activeOptimistic.order)
    : queue
  const displayIds = useMemo(() => displayQueue.map((entry) => entry.id), [displayQueue])
  const running = status === 'running' || status === 'awaiting_permission'
  const canInterruptOrSteer = session.origin !== 'subagent' || session.turnStartedAt !== null
  const runState = composerRunState({
    status,
    waitingBackground: session.waitingBackground,
    heldOutside: session.heldOutside === true,
  })
  const firstSendable = firstSendableQueuedPrompt(displayQueue)
  const canHintShortcut =
    !phone &&
    !session.heldOutside &&
    canInterruptOrSteer &&
    runState.activeRunning &&
    !runState.awaiting
  const n = displayQueue.length
  const canReorder = supportsReorder && n > 1
  const activeMovedHighlight = reconcileMovedHighlight(
    movedHighlight,
    sessionId,
    displayIds,
    open && canReorder,
  )
  if (movedHighlight !== activeMovedHighlight) setMovedHighlight(activeMovedHighlight)
  const root = useRef<HTMLDivElement>(null)
  const queuePopoverId = useId()
  const [confirming, setConfirming] = useState(false)
  if (confirming && (!open || n < 2)) setConfirming(false)

  useEffect(
    () => () => {
      if (movedHighlightTimer.current !== null) {
        clearTimeout(movedHighlightTimer.current)
        movedHighlightTimer.current = null
      }
    },
    [],
  )

  // Leaving with focus inside (including a portaled row menu), as when the last message goes,
  // hands it to the composer.
  useLayoutEffect(
    () => () => {
      if (isFocusWithinQueue(root.current, document.activeElement, queuePopoverId)) {
        emitAppEvent({ kind: 'focus-composer' })
      }
      onError(null)
    },
    [onError, queuePopoverId],
  )

  if (n === 0) return null

  const act = (request: Promise<unknown>) => {
    onError(null)
    request.catch((e: unknown) => onError(errorMessage(e)))
  }
  const sendNow = (item: QueuedPrompt) => {
    const request = runQueuedSendNow(sessionId, item.id, () =>
      host('sessions.sendNow', { sessionId, itemId: item.id }),
    )
    if (request) act(request)
  }
  const edit = (item: QueuedPrompt) =>
    act(
      editQueuedMessage(sessionId, item, hostId).then((overflow) => {
        if (overflow > 0) onError(t('attachments.limit', { ns: 'composer' }))
      }),
    )
  const discard = async (item: QueuedPrompt) => {
    await host('sessions.unqueue', { sessionId, itemId: item.id })
    await Promise.all(
      queuedAttachments(item).map((attachment) =>
        hostId === null
          ? host('attachments.remove', { id: attachment.id })
          : hostAt(hostId, 'attachments.remove', { id: attachment.id }),
      ),
    )
  }
  const remove = (item: QueuedPrompt) => act(removeQueuedWithUndo(sessionId, item, hostId))
  const removeAll = () => {
    const items = [...displayQueue]
    setConfirming(false)
    commitPendingQueueUndo(sessionId)
    act(
      (async () => {
        for (const item of items) await discard(item)
      })(),
    )
  }
  const resume = () => act(host('sessions.resumeQueue', { sessionId }))
  const moveItem = (itemId: string, beforeItemId: string | null): number | null => {
    if (!canReorder) return null
    const applied = applyQueueMove(displayQueue, itemId, beforeItemId)
    if (!applied) return null
    const token = ++moveToken.current
    onError(null)
    setOptimistic({
      sessionId,
      baseIds: null,
      order: applied.queue.map((entry) => entry.id),
      token,
      inFlight: true,
    })
    if (movedHighlightTimer.current !== null) {
      clearTimeout(movedHighlightTimer.current)
    }
    setMovedHighlight((prev) => ({
      sessionId,
      itemId,
      seq: (prev?.seq ?? 0) + 1,
      token,
    }))
    movedHighlightTimer.current = setTimeout(
      () => {
        movedHighlightTimer.current = null
        setMovedHighlight((prev) => (prev && prev.token === token ? null : prev))
      },
      prefersReducedMotion() ? MOVED_HIGHLIGHT_REDUCED_MS : MOVED_HIGHLIGHT_MS,
    )
    setAnnouncement((prev) => ({
      text: tYuyu('queueReorder.movedTo', { position: applied.toIndex + 1 }),
      seq: (prev?.seq ?? 0) + 1,
    }))
    void runQueueMove({
      sessionId,
      itemId,
      beforeItemId,
      onSettled: () => {
        setOptimistic((prev) => settleOptimisticState(prev, token, serverQueueRef.current))
      },
      onRevert: (reason) => {
        setOptimistic((prev) => (prev && prev.token === token ? null : prev))
        setMovedHighlight((prev) => (prev && prev.token === token ? null : prev))
        if (reason === 'rejected' && moveToken.current === token) {
          const restoredIndex = serverQueueRef.current.findIndex((entry) => entry.id === itemId)
          setAnnouncement((prev) => ({
            text:
              restoredIndex >= 0
                ? tYuyu('queueReorder.restoredAt', { position: restoredIndex + 1 })
                : tYuyu('queueReorder.restored'),
            seq: (prev?.seq ?? 0) + 1,
          }))
        }
      },
      onError: (reason) => onError(tYuyu('queueReorder.failed', { reason })),
    })
    return applied.toIndex
  }

  const actions = (item: QueuedPrompt, rowMenu?: ReactNode) => {
    const report = sessionReportFrom(item)
    return (
      <span className="ks-acts">
        {running && canInterruptOrSteer && canSendQueuedPromptNow(item) && (
          <QueueAction
            label={t('queue.sendNow')}
            tip={t(steering ? 'queue.steer' : 'queue.stopAndSend')}
            shortcut={canHintShortcut && firstSendable?.id === item.id ? 'Mod+Enter' : undefined}
            onClick={() => sendNow(item)}
          >
            <ReturnGlyph />
          </QueueAction>
        )}
        {!report && !item.kettu && !item.approval && (
          <QueueAction label={t('queue.edit')} onClick={() => edit(item)}>
            <Glyph icon={PencilEdit02Icon} size={14} />
          </QueueAction>
        )}
        {rowMenu}
        <QueueAction label={t('queue.remove')} onClick={() => remove(item)}>
          <Glyph icon={Cancel01Icon} size={14} />
        </QueueAction>
      </span>
    )
  }
  const resumeButton = (
    <button type="button" className="ks-tray-btn ks-tray-btn--quiet" onClick={resume}>
      <Glyph icon={PlayIcon} size={13} />
      {t('queue.resume')}
    </button>
  )

  if (!open) {
    const first = displayQueue[0]!
    const depth = Math.min(n - 1, 2)
    const openFromCard = (event: MouseEvent) => {
      if ((event.target as Element).closest('button, a')) return
      onOpenChange(true)
    }
    return (
      <div
        ref={root}
        className="ks-tray__section"
        data-section="queue"
        role="region"
        aria-label={t('queue.label', { count: n })}
      >
        <div className="ks-q" data-depth={n > 1 ? depth : undefined}>
          <div
            className="ks-row ks-q__card"
            tabIndex={n > 1 ? 0 : undefined}
            onClick={n > 1 ? openFromCard : undefined}
            onKeyDown={(event) => {
              if (n < 2 || event.target !== event.currentTarget) return
              if (event.key !== 'Enter' && event.key !== ' ') return
              event.preventDefault()
              onOpenChange(true)
            }}
          >
            <span className="ks-qi__n" data-next="" aria-hidden>
              1
            </span>
            {error ? (
              <span role="alert" className="ks-row__text ks-row__error" title={error}>
                {error}
              </span>
            ) : (
              <span className="ks-row__text" title={itemTitle(first, t)}>
                <QueueLine item={first} />
              </span>
            )}
            <div className="ks-row__end">
              {actions(first)}
              {queuePaused && (
                <>
                  <span className="ks-tray-chip">{t('queue.paused')}</span>
                  {resumeButton}
                </>
              )}
              {n > 1 && (
                <button
                  type="button"
                  className="ks-more ks-q__more"
                  aria-expanded={false}
                  onClick={() => onOpenChange(true)}
                >
                  {t('queue.more', { count: n - 1 })}
                  <Glyph icon={ArrowUp01Icon} size={12} />
                </button>
              )}
            </div>
          </div>
          {depth >= 1 && <span className="ks-q__edge" data-edge="1" aria-hidden />}
          {depth >= 2 && <span className="ks-q__edge" data-edge="2" aria-hidden />}
        </div>
      </div>
    )
  }

  return (
    <div
      ref={root}
      className="ks-tray__section"
      data-section="queue"
      role="region"
      aria-label={t('queue.label', { count: n })}
    >
      <div className="ks-row ks-row--head">
        {confirming ? (
          <>
            <span className="ks-row__mark ks-row__mark--danger" aria-hidden>
              <Glyph icon={Cancel01Icon} size={15} />
            </span>
            <span className="ks-row__text" role="alert">
              <b>{t('queue.removeAllAsk', { count: n })}</b>
              <span className="ks-row__sub ks-row__note">{t('queue.removeAllNote')}</span>
            </span>
            <div className="ks-row__end">
              <button
                type="button"
                className="ks-tray-btn ks-tray-btn--ghost"
                data-tray-collapse=""
                onClick={() => setConfirming(false)}
              >
                {t('actions.cancel', { ns: 'common' })}
              </button>
              <button type="button" className="ks-tray-btn ks-tray-btn--danger" onClick={removeAll}>
                {t('queue.removeAll')}
              </button>
            </div>
          </>
        ) : (
          <>
            <span className="ks-row__mark" aria-hidden>
              <Glyph icon={LeftToRightListNumberIcon} size={15} />
            </span>
            <span className="ks-row__text">
              <b>{t('queue.header', { count: n })}</b>
              <i aria-hidden>·</i>
              {error ? (
                <span role="alert" className="ks-row__error">
                  {error}
                </span>
              ) : (
                <span className="ks-row__sub">
                  {t(queuePaused ? 'queue.headerPaused' : 'queue.headerNote')}
                </span>
              )}
            </span>
            <div className="ks-row__end">
              {queuePaused && resumeButton}
              {n > 1 && (
                <button type="button" className="ks-more" onClick={() => setConfirming(true)}>
                  {t('queue.removeAll')}
                </button>
              )}
              <button
                type="button"
                className="ks-more"
                aria-expanded
                data-tray-collapse=""
                onClick={() => onOpenChange(false)}
              >
                {t('queue.hide')}
                <Glyph icon={ArrowDown01Icon} size={12} />
              </button>
            </div>
          </>
        )}
      </div>
      <QueueList
        key={sessionId}
        queue={displayQueue}
        maxHeight={maxListHeight}
        canReorder={canReorder}
        popoverOwnerId={queuePopoverId}
        movedHighlight={activeMovedHighlight}
        actions={actions}
        onMove={moveItem}
      />
      <span className="sr-only" role="status" aria-live="polite" aria-atomic="true">
        {announcement ? <span key={announcement.seq}>{announcement.text}</span> : null}
      </span>
    </div>
  )
}

/**
 * The open queue's card. Past five the rows are one line each and at most eight show, fewer when
 * the window is short; the rest scroll, with pills saying how many lie above and below.
 */
function QueueList({
  queue,
  maxHeight,
  canReorder,
  popoverOwnerId,
  movedHighlight,
  actions,
  onMove,
}: {
  queue: QueuedPrompt[]
  maxHeight: number | null
  canReorder: boolean
  popoverOwnerId: string
  movedHighlight: MovedQueueHighlight | null
  actions: (item: QueuedPrompt, rowMenu?: ReactNode) => ReactNode
  onMove: (itemId: string, beforeItemId: string | null) => number | null
}) {
  const { t } = useTranslation('session')
  const listRef = useRef<HTMLDivElement>(null)
  const scroller = useRef<HTMLDivElement>(null)
  const overlayRef = useRef<HTMLDivElement>(null)
  const pendingFocusRef = useRef<{ id: string; scrollIntoView: boolean } | null>(null)
  const hadFocusInListRef = useRef(false)
  const prevIdsRef = useRef<readonly string[] | null>(null)
  const prevTopsRef = useRef<Map<string, number>>(new Map())
  const dropOriginRef = useRef<{ itemId: string; top: number } | null>(null)
  const settleMovedIdRef = useRef<string | null>(null)
  const settleCleanupRef = useRef<(() => void) | null>(null)
  const [active, setActive] = useState(0)
  const [hidden, setHidden] = useState({ above: 0, below: 0 })
  const [openMenuId, setOpenMenuId] = useState<string | null>(null)
  const openMenuIdRef = useRef<string | null>(null)
  const [draggingId, setDraggingId] = useState<string | null>(null)
  const [dropTarget, setDropTarget] = useState<QueueDropSlot | null>(null)
  const draggingIdRef = useRef<string | null>(null)
  const dropTargetRef = useRef<QueueDropSlot | null>(null)
  const lastPointerRef = useRef<{ x: number; y: number } | null>(null)
  const queueIds = useMemo(() => queue.map((item) => item.id), [queue])
  const queueIdsRef = useRef<string[]>(queueIds)
  const activeMenuId = reconcileOpenQueueMenuId(openMenuId, queueIds, canReorder)
  if (activeMenuId !== openMenuId) setOpenMenuId(activeMenuId)
  const reconciledDrag = canReorder
    ? reconcileActiveDrag(queueIds, draggingId, dropTarget)
    : { draggingId: null, dropTarget: null }
  if (reconciledDrag.draggingId !== draggingId) setDraggingId(reconciledDrag.draggingId)
  if (!sameDropSlot(reconciledDrag.dropTarget, dropTarget)) {
    setDropTarget(reconciledDrag.dropTarget)
  }
  const activeDraggingId = reconciledDrag.draggingId
  const activeDropTarget = reconciledDrag.dropTarget
  const n = queue.length
  const compact = n > ROOMY_MAX
  const limit = compact
    ? Math.max(2, Math.min(COMPACT_SHOWN, Math.floor((maxHeight ?? Infinity) / COMPACT_ROW))) *
      COMPACT_ROW
    : maxHeight === null
      ? undefined
      : Math.max(3 * COMPACT_ROW, maxHeight)
  const focused = Math.min(active, n - 1)

  const measure = () => {
    const el = scroller.current
    if (!el) return
    const row = compact ? COMPACT_ROW : 48
    // Zero where there is no layout to read, as before the list is laid out.
    const above = Math.max(0, Math.round(el.scrollTop / row) || 0)
    const below = Math.max(
      0,
      Math.round((el.scrollHeight - el.clientHeight - el.scrollTop) / row) || 0,
    )
    setHidden((prev) => (prev.above === above && prev.below === below ? prev : { above, below }))
  }
  useLayoutEffect(measure)

  const rows = () => Array.from(scroller.current?.querySelectorAll<HTMLElement>('.ks-qi') ?? [])

  // Measure each row's viewport top compensated only by scrollTop (not boxRect.top). Because the
  // tray is bottom-anchored, shrinking/growing at the top moves boxRect.top without moving rows
  // on screen; viewport-based tops avoid spurious vertical bounces.
  const measureRowViewportTops = useCallback((): Map<string, number> => {
    const tops = new Map<string, number>()
    const box = scroller.current
    if (!box) return tops
    for (const el of box.querySelectorAll<HTMLElement>('.ks-qi[data-queue-item-id]')) {
      const id = el.dataset.queueItemId
      if (!id) continue
      tops.set(id, el.getBoundingClientRect().top + box.scrollTop)
    }
    return tops
  }, [])

  useEffect(() => {
    const onPointerDown = (event: PointerEvent) => {
      const target = event.target as Node | null
      if (isFocusWithinQueue(listRef.current, target, popoverOwnerId)) {
        return
      }
      hadFocusInListRef.current = false
    }
    document.addEventListener('pointerdown', onPointerDown, true)
    return () => {
      document.removeEventListener('pointerdown', onPointerDown, true)
      settleCleanupRef.current?.()
      settleCleanupRef.current = null
    }
  }, [popoverOwnerId])

  const setDrop = useCallback((next: QueueDropSlot | null) => {
    if (sameDropSlot(dropTargetRef.current, next)) return
    dropTargetRef.current = next
    setDropTarget(next)
  }, [])

  const resolveDropAt = useCallback(
    (sourceId: string, point: { x: number; y: number }): QueueDropSlot | null => {
      const box = scroller.current
      if (!box) return null
      const rowEls = Array.from(box.querySelectorAll<HTMLElement>('.ks-qi[data-queue-item-id]'))
      return resolveQueueDropAtPoint({
        ids: queueIdsRef.current,
        draggedId: sourceId,
        point,
        listRect: box.getBoundingClientRect(),
        rows: rowEls.map((el) => {
          const rect = el.getBoundingClientRect()
          return {
            id: el.dataset.queueItemId!,
            top: rect.top,
            bottom: rect.bottom,
            height: rect.height,
          }
        }),
      })
    },
    [],
  )

  useLayoutEffect(() => {
    queueIdsRef.current = queueIds
    if (!activeDraggingId) {
      draggingIdRef.current = null
      dropTargetRef.current = null
      lastPointerRef.current = null
      return
    }
    draggingIdRef.current = activeDraggingId
    const nextDrop = lastPointerRef.current
      ? resolveDropAt(activeDraggingId, lastPointerRef.current)
      : reconcileActiveDrag(queueIds, activeDraggingId, dropTargetRef.current).dropTarget
    setDrop(nextDrop)
  }, [activeDraggingId, queueIds, resolveDropAt, setDrop])

  useLayoutEffect(() => {
    openMenuIdRef.current = activeMenuId
  }, [activeMenuId])

  useLayoutEffect(() => {
    const pendingFocus = pendingFocusRef.current
    if (pendingFocus) {
      pendingFocusRef.current = null
      const el = rows().find((node) => node.dataset.queueItemId === pendingFocus.id)
      if (el) {
        el.focus({ preventScroll: true })
        if (pendingFocus.scrollIntoView) {
          el.scrollIntoView({ block: 'nearest' })
        }
        return
      }
    }
    const hasOwnOpenPopover = Array.from(
      document.querySelectorAll('[data-tray-popover][data-open]'),
    ).some((el) => el.getAttribute('data-queue-popover') === popoverOwnerId)
    // Keep keyboard focus inside the list when a focused row leaves, its menu row is removed,
    // or reordering turns off (2 -> 1).
    if (
      hadFocusInListRef.current &&
      activeMenuId === null &&
      !listRef.current?.contains(document.activeElement) &&
      (document.activeElement === document.body || document.activeElement === null) &&
      !hasOwnOpenPopover
    ) {
      const fallback = rows()[focused]
      if (fallback) {
        fallback.focus({ preventScroll: true })
        fallback.scrollIntoView({ block: 'nearest' })
      }
    }
  }, [activeMenuId, canReorder, focused, popoverOwnerId, queue])

  useLayoutEffect(() => {
    const box = scroller.current
    const prevIds = prevIdsRef.current
    if (!box) {
      prevIdsRef.current = queueIds
      return
    }
    if (prevIds === null) {
      prevIdsRef.current = queueIds
      prevTopsRef.current = measureRowViewportTops()
      return
    }
    if (prevIds.length === queueIds.length && prevIds.every((id, i) => id === queueIds[i])) {
      if (!settleCleanupRef.current) {
        prevTopsRef.current = measureRowViewportTops()
      }
      return
    }
    const reorderOnly = isQueueReorderOnly(prevIds, queueIds)
    prevIdsRef.current = queueIds
    const prevTops = prevTopsRef.current
    const dropOrigin = dropOriginRef.current
    const movedId = settleMovedIdRef.current
    dropOriginRef.current = null
    settleMovedIdRef.current = null

    settleCleanupRef.current?.()
    settleCleanupRef.current = null

    const nextTops = measureRowViewportTops()
    prevTopsRef.current = nextTops

    if (!reorderOnly || activeDraggingId !== null || isMotionReducedFor(box)) return

    const offsets = computeQueueSettleOffsets({ prevTops, nextTops, dropOrigin })
    if (offsets.size === 0) return

    const animated: Array<{ el: HTMLElement; id: string; deltaY: number }> = []
    for (const el of box.querySelectorAll<HTMLElement>('.ks-qi[data-queue-item-id]')) {
      const id = el.dataset.queueItemId
      if (!id) continue
      const deltaY = offsets.get(id)
      if (deltaY === undefined) continue
      animated.push({ el, id, deltaY })
    }
    if (animated.length === 0) return

    for (const { el, deltaY } of animated) {
      delete el.dataset.settling
      el.style.transform = `translate3d(0, ${deltaY}px, 0)`
    }
    // Commit the inverted positions before starting the 180 ms transform transition.
    void box.offsetHeight
    for (const { el, id } of animated) {
      el.dataset.settling = id === movedId ? 'moved' : 'shift'
      el.style.transform = 'translate3d(0, 0, 0)'
    }

    let remaining = animated.length
    let cleaned = false
    const listeners: Array<{ el: HTMLElement; handler: (event: TransitionEvent) => void }> = []
    const cleanup = () => {
      if (cleaned) return
      cleaned = true
      clearTimeout(timer)
      for (const { el, handler } of listeners) {
        el.removeEventListener('transitionend', handler)
        delete el.dataset.settling
        el.style.transform = ''
      }
      if (settleCleanupRef.current === cleanup) {
        settleCleanupRef.current = null
      }
    }
    for (const { el } of animated) {
      const handler = (event: TransitionEvent) => {
        if (event.target !== el || event.propertyName !== 'transform') return
        el.removeEventListener('transitionend', handler)
        delete el.dataset.settling
        el.style.transform = ''
        remaining -= 1
        if (remaining <= 0) cleanup()
      }
      el.addEventListener('transitionend', handler)
      listeners.push({ el, handler })
    }
    const timer = setTimeout(cleanup, SETTLE_CLEANUP_MS)
    settleCleanupRef.current = cleanup
  }, [activeDraggingId, measureRowViewportTops, queueIds])

  const handleDragStart = useCallback(
    (event: DragStartEvent) => {
      const id = String(event.operation.source?.id ?? '')
      if (!id || !queueIdsRef.current.includes(id)) return
      if (openMenuIdRef.current !== null) {
        openMenuIdRef.current = null
        setOpenMenuId(null)
      }
      const point = pointerOf(event)
      draggingIdRef.current = id
      lastPointerRef.current = point
      setDraggingId(id)
      setDrop(resolveDropAt(id, point))
    },
    [resolveDropAt, setDrop],
  )

  const handleDragMove = useCallback(
    (event: DragMoveEvent) => {
      const id = draggingIdRef.current
      if (!id || !queueIdsRef.current.includes(id)) return
      const point = pointerOf(event)
      lastPointerRef.current = point
      setDrop(resolveDropAt(id, point))
    },
    [resolveDropAt, setDrop],
  )

  const handleDragEnd = useCallback(
    (event: DragEndEvent) => {
      const activeId = draggingIdRef.current
      const rawTarget = dropTargetRef.current
      const overlayEl = overlayRef.current
      const box = scroller.current
      const dropTop =
        overlayEl && box ? overlayEl.getBoundingClientRect().top + box.scrollTop : null
      draggingIdRef.current = null
      dropTargetRef.current = null
      lastPointerRef.current = null
      setDraggingId(null)
      setDropTarget(null)
      if (event.canceled || !activeId) return
      // Re-validate the drop slot against the live queue right before committing so the RPC
      // always matches the current queue and painted insertion line.
      const validated = reconcileActiveDrag(queueIdsRef.current, activeId, rawTarget).dropTarget
      if (!validated) return
      prevTopsRef.current = measureRowViewportTops()
      dropOriginRef.current = dropTop !== null ? { itemId: validated.itemId, top: dropTop } : null
      settleMovedIdRef.current = validated.itemId
      const nextIndex = onMove(validated.itemId, validated.beforeItemId)
      if (nextIndex !== null) {
        pendingFocusRef.current = { id: validated.itemId, scrollIntoView: true }
        setActive(nextIndex)
      }
    },
    [measureRowViewportTops, onMove],
  )

  const moveByAction = (itemId: string, action: QueueReorderAction, keepFocus: boolean) => {
    const plan = computeQueueMenuMove(
      queue.map((entry) => entry.id),
      itemId,
      action,
    )
    if (!plan) return
    prevTopsRef.current = measureRowViewportTops()
    dropOriginRef.current = null
    settleMovedIdRef.current = plan.itemId
    const nextIndex = onMove(plan.itemId, plan.beforeItemId)
    if (nextIndex !== null) {
      if (keepFocus) pendingFocusRef.current = { id: plan.itemId, scrollIntoView: true }
      setActive(nextIndex)
    }
  }

  const moveTo = (index: number) => {
    const next = Math.max(0, Math.min(n - 1, index))
    setActive(next)
    const el = rows()[next]
    el?.focus({ preventScroll: true })
    el?.scrollIntoView({ block: 'nearest' })
  }
  const page = Math.max(1, Math.floor((limit ?? n * COMPACT_ROW) / COMPACT_ROW) - 1)
  const onKeyDown = (event: KeyboardEvent<HTMLDivElement>) => {
    const target = event.target as HTMLElement
    const row = target.closest<HTMLElement>('.ks-qi')
    if (!row) return
    const onRow = row === target || Boolean(target.closest('.ks-qi__drag'))
    if (!onRow) return
    const itemId = row.dataset.queueItemId
    if (canReorder && itemId) {
      const direction = resolveQueueReorderShortcut(event)
      if (direction) {
        event.preventDefault()
        moveByAction(itemId, direction, true)
        return
      }
    }
    if (row !== target || event.altKey || event.metaKey || event.ctrlKey) return
    const at = rows().indexOf(row)
    const to =
      event.key === 'ArrowDown'
        ? at + 1
        : event.key === 'ArrowUp'
          ? at - 1
          : event.key === 'PageDown'
            ? at + page
            : event.key === 'PageUp'
              ? at - page
              : event.key === 'Home'
                ? 0
                : event.key === 'End'
                  ? n - 1
                  : null
    if (to === null) return
    event.preventDefault()
    moveTo(to)
  }
  const scrollToEnd = (end: 'top' | 'bottom') => {
    const el = scroller.current
    if (!el) return
    el.scrollTo({
      top: end === 'top' ? 0 : el.scrollHeight,
      behavior: prefersReducedMotion() ? 'auto' : 'smooth',
    })
  }
  const fade =
    hidden.above > 0 && hidden.below > 0
      ? 'both'
      : hidden.above > 0
        ? 'top'
        : hidden.below > 0
          ? 'bottom'
          : undefined

  const draggedIndex = activeDraggingId
    ? queue.findIndex((entry) => entry.id === activeDraggingId)
    : -1
  const draggedItem = draggedIndex >= 0 ? queue[draggedIndex]! : null
  const overlayIndex = resolveDragOverlayIndex(draggedIndex, activeDropTarget)

  const handleScroll = () => {
    measure()
    const currentMenuId = openMenuIdRef.current
    if (currentMenuId !== null) {
      openMenuIdRef.current = null
      pendingFocusRef.current = { id: currentMenuId, scrollIntoView: false }
      setOpenMenuId(null)
    }
  }

  const listBody = (
    <div
      ref={listRef}
      className="ks-qlist"
      data-compact={compact ? '' : undefined}
      data-reorderable={canReorder ? '' : undefined}
      data-queue-dragging={activeDraggingId !== null ? '' : undefined}
      onFocusCapture={() => {
        hadFocusInListRef.current = true
      }}
      onBlurCapture={(event) => {
        const next = event.relatedTarget as Node | null
        if (next && !isFocusWithinQueue(event.currentTarget, next, popoverOwnerId)) {
          hadFocusInListRef.current = false
        }
      }}
    >
      <div
        ref={scroller}
        className="ks-qlist__in"
        role="list"
        data-fade={fade}
        style={limit === undefined ? undefined : { maxHeight: limit }}
        onScroll={handleScroll}
        onKeyDown={onKeyDown}
      >
        {queue.map((item, i) => (
          <QueueItem
            key={item.id}
            item={item}
            index={i}
            total={n}
            compact={compact}
            canReorder={canReorder}
            isDragging={activeDraggingId === item.id}
            popoverOwnerId={popoverOwnerId}
            menuOpen={activeMenuId === item.id}
            onMenuOpenChange={(nextOpen, reason) => {
              hadFocusInListRef.current = nextQueueListFocusAfterMenuChange(
                hadFocusInListRef.current,
                nextOpen,
                reason,
              )
              if (nextOpen) setActive(i)
              setOpenMenuId((prev) => (nextOpen ? item.id : prev === item.id ? null : prev))
            }}
            movedSeq={movedHighlight?.itemId === item.id ? movedHighlight.seq : null}
            dropPosition={
              activeDropTarget?.targetItemId === item.id ? activeDropTarget.position : null
            }
            tabbable={i === focused}
            onFocus={() => setActive(i)}
            actions={actions}
            onMenuAction={(action) => moveByAction(item.id, action, true)}
          />
        ))}
      </div>
      {hidden.above > 0 && (
        <button
          type="button"
          className="ks-qpill"
          data-at="top"
          tabIndex={-1}
          onClick={() => scrollToEnd('top')}
        >
          <Glyph icon={ArrowUp01Icon} size={12} />
          {t('queue.above', { count: hidden.above })}
        </button>
      )}
      {hidden.below > 0 && (
        <button
          type="button"
          className="ks-qpill"
          data-at="bottom"
          tabIndex={-1}
          onClick={() => scrollToEnd('bottom')}
        >
          {t('queue.below', { count: hidden.below })}
          <Glyph icon={ArrowDown01Icon} size={12} />
        </button>
      )}
    </div>
  )

  if (!canReorder) return listBody

  return (
    <DragDropProvider
      sensors={queueDragSensors}
      plugins={queueDragPlugins}
      onDragStart={handleDragStart}
      onDragMove={handleDragMove}
      onDragEnd={handleDragEnd}
    >
      {listBody}
      <DragOverlay dropAnimation={null}>
        {draggedItem && (
          <div ref={overlayRef} data-overlay-layer="" className="ks-qi-overlay">
            <span className="ks-qi__lead" aria-hidden>
              <span className="ks-qi__drag ks-qi__drag--overlay">
                <Glyph icon={DragDropVerticalIcon} size={15} />
              </span>
              <span className="ks-qi__n" data-next={overlayIndex === 0 ? '' : undefined}>
                {overlayIndex + 1}
              </span>
            </span>
            <span className="ks-qi-overlay__text">
              {rowPreviewText(draggedItem, t) || t('queue.attachment')}
            </span>
          </div>
        )}
      </DragOverlay>
    </DragDropProvider>
  )
}

interface QueueItemProps {
  item: QueuedPrompt
  index: number
  total: number
  compact: boolean
  canReorder: boolean
  popoverOwnerId: string
  isDragging: boolean
  menuOpen: boolean
  onMenuOpenChange: (open: boolean, reason?: string) => void
  movedSeq: number | null
  dropPosition: 'before' | 'after' | null
  tabbable: boolean
  onFocus: () => void
  actions: (item: QueuedPrompt, rowMenu?: ReactNode) => ReactNode
  onMenuAction: (action: QueueReorderAction) => void
}

function QueueItem(props: QueueItemProps) {
  if (!props.canReorder) return <QueueItemView {...props} />
  return <DraggableQueueItem {...props} />
}

function DraggableQueueItem(props: QueueItemProps) {
  const { ref, handleRef } = useDraggable({ id: props.item.id })
  return <QueueItemView {...props} rowRef={ref} handleRef={handleRef} />
}

function QueueItemView({
  item,
  index,
  total,
  compact,
  canReorder,
  popoverOwnerId,
  isDragging,
  menuOpen,
  onMenuOpenChange,
  movedSeq,
  dropPosition,
  tabbable,
  onFocus,
  actions,
  onMenuAction,
  rowRef,
  handleRef,
}: QueueItemProps & {
  rowRef?: (element: Element | null) => void
  handleRef?: (element: Element | null) => void
}) {
  const { t } = useTranslation('session')
  const rowElRef = useRef<HTMLDivElement | null>(null)
  const setRowRef = useCallback(
    (node: HTMLDivElement | null) => {
      rowElRef.current = node
      rowRef?.(node)
    },
    [rowRef],
  )
  const report = sessionReportFrom(item)
  const tags = itemTags(item, t)
  const text = rowPreviewText(item, t)
  const rowMenu = canReorder ? (
    <QueueRowMenu
      index={index}
      total={total}
      popoverOwnerId={popoverOwnerId}
      open={menuOpen}
      onOpenChange={onMenuOpenChange}
      returnFocusRef={rowElRef}
      onAction={onMenuAction}
    />
  ) : undefined

  return (
    <div
      ref={setRowRef}
      className="ks-qi"
      role="listitem"
      tabIndex={tabbable ? 0 : -1}
      aria-keyshortcuts={canReorder ? 'Alt+ArrowUp Alt+ArrowDown' : undefined}
      onFocus={onFocus}
      data-queue-index={index}
      data-queue-item-id={item.id}
      data-dragging={isDragging ? '' : undefined}
      data-menu-open={menuOpen ? '' : undefined}
      data-just-moved={movedSeq !== null ? '' : undefined}
    >
      {movedSeq !== null && <span key={movedSeq} className="ks-qi__flash" aria-hidden />}
      {dropPosition && <span className="ks-qi__drop" data-at={dropPosition} aria-hidden />}
      <span className="ks-qi__lead">
        {canReorder && <QueueDragHandle handleRef={handleRef} />}
        <span className="ks-qi__n" data-next={index === 0 ? '' : undefined} aria-hidden>
          {index + 1}
        </span>
      </span>
      <div className="ks-qi__body">
        <div className="ks-qi__text" title={compact ? itemTitle(item, t) : undefined}>
          {report ? (
            <QueueReportRow from={report} ended={report.ended} />
          ) : (
            text || <span className="ks-row__sub">{t('queue.attachment')}</span>
          )}
        </div>
        {!compact && tags.length > 0 && (
          <div className="ks-qi__meta">
            {tags.map((tag) => (
              <span key={tag.key} className="ks-qtag">
                {tag.icon && <Glyph icon={tag.icon} size={12} />}
                {tag.label}
              </span>
            ))}
          </div>
        )}
      </div>
      {compact && tags.length > 0 && (
        <span className="ks-qi__icons">
          {tags.map((tag) => (
            <span key={tag.key} className="ks-qi__icon" title={tag.label}>
              {tag.icon && <Glyph icon={tag.icon} size={13} />}
              {tag.short}
            </span>
          ))}
        </span>
      )}
      <span className="ks-qi__end">
        {index === 0 && <span className="ks-qnext">{t('queue.next')}</span>}
        {actions(item, rowMenu)}
      </span>
    </div>
  )
||||||| parent of c19b7b9b8 (chore(sync): map Kettu paths and symbols)
}

/** Up to this many queued messages, each row takes up to two lines; past it, one line each. */
const ROOMY_MAX = 5
/** A one-line row's height. */
const COMPACT_ROW = 32
/** The most one-line rows in view at once. */
const COMPACT_SHOWN = 8

interface QueueTag {
  key: string
  icon?: IconSvgElement
  label: string
  /** What a one-line row shows beside the icon. */
  short?: string
}

/**
 * The messages waiting for the running turn, as the composer tray's bottom row. At rest a white
 * card with the next one, the cards behind it peeking below and "N more"; open, the whole queue in
 * the order it goes out, one line each past five, scrolling inside its card. Send now while a turn
 * runs, Edit in the composer and Remove act on one message; Remove all asks first.
 */
export function QueueStack({
  session,
  open,
  onOpenChange,
  error,
  onError,
  maxListHeight = null,
}: {
  session: SessionView
  /** Whether the tray shows the queue opened; the tray opens one kind at a time. */
  open: boolean
  onOpenChange: (open: boolean) => void
  /** The latest action's error, shown in the queue's row. */
  error: string | null
  /** Sets the latest action's error, or clears it once another starts or the queue empties. */
  onError: (message: string | null) => void
  /** The most room the open list may take so the tray stays within half the session area. */
  maxListHeight?: number | null
}) {
  const { t } = useTranslation('session')
  const hostId = hostOfSession(session)
  const steering = useAgentsStore(
    (s) => !!agentsOn(s, hostId).byId[session.agentId]?.capabilities.steering,
  )
  const phone = usePhoneWindow()
  const { queue, queuePaused, status } = session
  const running = status === 'running' || status === 'awaiting_permission'
  const canInterruptOrSteer = session.origin !== 'subagent' || session.turnStartedAt !== null
  const runState = composerRunState({
    status,
    waitingBackground: session.waitingBackground,
    heldOutside: session.heldOutside === true,
  })
  const firstSendable = firstSendableQueuedPrompt(queue)
  const canHintShortcut =
    !phone &&
    !session.heldOutside &&
    canInterruptOrSteer &&
    runState.activeRunning &&
    !runState.awaiting
  const sessionId = session.id
  const n = queue.length
  const root = useRef<HTMLDivElement>(null)
  const [confirming, setConfirming] = useState(false)
  if (confirming && (!open || n < 2)) setConfirming(false)

  // Leaving with focus inside, as when the last message goes, hands it to the composer.
  useLayoutEffect(
    () => () => {
      if (root.current?.contains(document.activeElement)) {
        emitAppEvent({ kind: 'focus-composer' })
      }
      onError(null)
    },
    [onError],
  )

  if (n === 0) return null

  const act = (request: Promise<unknown>) => {
    onError(null)
    request.catch((e: unknown) => onError(errorMessage(e)))
  }
  const sendNow = (item: QueuedPrompt) => {
    const request = runQueuedSendNow(sessionId, item.id, () =>
      host('sessions.sendNow', { sessionId, itemId: item.id }),
    )
    if (request) act(request)
  }
  const edit = (item: QueuedPrompt) =>
    act(
      editQueuedMessage(sessionId, item, hostId).then((overflow) => {
        if (overflow > 0) onError(t('attachments.limit', { ns: 'composer' }))
      }),
    )
  const discard = async (item: QueuedPrompt) => {
    await host('sessions.unqueue', { sessionId, itemId: item.id })
    await Promise.all(
      queuedAttachments(item).map((attachment) =>
        hostId === null
          ? host('attachments.remove', { id: attachment.id })
          : hostAt(hostId, 'attachments.remove', { id: attachment.id }),
      ),
    )
  }
  const remove = (item: QueuedPrompt) => act(removeQueuedWithUndo(sessionId, item, hostId))
  const removeAll = () => {
    const items = [...queue]
    setConfirming(false)
    commitPendingQueueUndo(sessionId)
    act(
      (async () => {
        for (const item of items) await discard(item)
      })(),
    )
  }
  const resume = () => act(host('sessions.resumeQueue', { sessionId }))

  const actions = (item: QueuedPrompt) => {
    const report = sessionReportFrom(item)
    return (
      <span className="ks-acts">
        {running && canInterruptOrSteer && canSendQueuedPromptNow(item) && (
          <QueueAction
            label={t('queue.sendNow')}
            tip={t(steering ? 'queue.steer' : 'queue.stopAndSend')}
            shortcut={canHintShortcut && firstSendable?.id === item.id ? 'Mod+Enter' : undefined}
            onClick={() => sendNow(item)}
          >
            <ReturnGlyph />
          </QueueAction>
        )}
        {!report && !item.kettu && !item.approval && (
          <QueueAction label={t('queue.edit')} onClick={() => edit(item)}>
            <Glyph icon={PencilEdit02Icon} size={14} />
          </QueueAction>
        )}
        <QueueAction label={t('queue.remove')} onClick={() => remove(item)}>
          <Glyph icon={Cancel01Icon} size={14} />
        </QueueAction>
      </span>
    )
  }
  const resumeButton = (
    <button type="button" className="ks-tray-btn ks-tray-btn--quiet" onClick={resume}>
      <Glyph icon={PlayIcon} size={13} />
      {t('queue.resume')}
    </button>
  )

  if (!open) {
    const first = queue[0]!
    const depth = Math.min(n - 1, 2)
    const openFromCard = (event: MouseEvent) => {
      if ((event.target as Element).closest('button, a')) return
      onOpenChange(true)
    }
    return (
      <div
        ref={root}
        className="ks-tray__section"
        data-section="queue"
        role="region"
        aria-label={t('queue.label', { count: n })}
      >
        <div className="ks-q" data-depth={n > 1 ? depth : undefined}>
          <div
            className="ks-row ks-q__card"
            tabIndex={n > 1 ? 0 : undefined}
            onClick={n > 1 ? openFromCard : undefined}
            onKeyDown={(event) => {
              if (n < 2 || event.target !== event.currentTarget) return
              if (event.key !== 'Enter' && event.key !== ' ') return
              event.preventDefault()
              onOpenChange(true)
            }}
          >
            <span className="ks-qi__n" data-next="" aria-hidden>
              1
            </span>
            {error ? (
              <span role="alert" className="ks-row__text ks-row__error" title={error}>
                {error}
              </span>
            ) : (
              <span className="ks-row__text" title={itemTitle(first, t)}>
                <QueueLine item={first} />
              </span>
            )}
            <div className="ks-row__end">
              {actions(first)}
              {queuePaused && (
                <>
                  <span className="ks-tray-chip">{t('queue.paused')}</span>
                  {resumeButton}
                </>
              )}
              {n > 1 && (
                <button
                  type="button"
                  className="ks-more ks-q__more"
                  aria-expanded={false}
                  onClick={() => onOpenChange(true)}
                >
                  {t('queue.more', { count: n - 1 })}
                  <Glyph icon={ArrowUp01Icon} size={12} />
                </button>
              )}
            </div>
          </div>
          {depth >= 1 && <span className="ks-q__edge" data-edge="1" aria-hidden />}
          {depth >= 2 && <span className="ks-q__edge" data-edge="2" aria-hidden />}
        </div>
      </div>
    )
  }

  return (
    <div
      ref={root}
      className="ks-tray__section"
      data-section="queue"
      role="region"
      aria-label={t('queue.label', { count: n })}
    >
      <div className="ks-row ks-row--head">
        {confirming ? (
          <>
            <span className="ks-row__mark ks-row__mark--danger" aria-hidden>
              <Glyph icon={Cancel01Icon} size={15} />
            </span>
            <span className="ks-row__text" role="alert">
              <b>{t('queue.removeAllAsk', { count: n })}</b>
              <span className="ks-row__sub ks-row__note">{t('queue.removeAllNote')}</span>
            </span>
            <div className="ks-row__end">
              <button
                type="button"
                className="ks-tray-btn ks-tray-btn--ghost"
                data-tray-collapse=""
                onClick={() => setConfirming(false)}
              >
                {t('actions.cancel', { ns: 'common' })}
              </button>
              <button type="button" className="ks-tray-btn ks-tray-btn--danger" onClick={removeAll}>
                {t('queue.removeAll')}
              </button>
            </div>
          </>
        ) : (
          <>
            <span className="ks-row__mark" aria-hidden>
              <Glyph icon={LeftToRightListNumberIcon} size={15} />
            </span>
            <span className="ks-row__text">
              <b>{t('queue.header', { count: n })}</b>
              <i aria-hidden>·</i>
              {error ? (
                <span role="alert" className="ks-row__error">
                  {error}
                </span>
              ) : (
                <span className="ks-row__sub">
                  {t(queuePaused ? 'queue.headerPaused' : 'queue.headerNote')}
                </span>
              )}
            </span>
            <div className="ks-row__end">
              {queuePaused && resumeButton}
              {n > 1 && (
                <button type="button" className="ks-more" onClick={() => setConfirming(true)}>
                  {t('queue.removeAll')}
                </button>
              )}
              <button
                type="button"
                className="ks-more"
                aria-expanded
                data-tray-collapse=""
                onClick={() => onOpenChange(false)}
              >
                {t('queue.hide')}
                <Glyph icon={ArrowDown01Icon} size={12} />
              </button>
            </div>
          </>
        )}
      </div>
      <QueueList queue={queue} maxHeight={maxListHeight} actions={actions} />
    </div>
  )
}

/**
 * The open queue's card. Past five the rows are one line each and at most eight show, fewer when
 * the window is short; the rest scroll, with pills saying how many lie above and below.
 */
function QueueList({
  queue,
  maxHeight,
  actions,
}: {
  queue: QueuedPrompt[]
  maxHeight: number | null
  actions: (item: QueuedPrompt) => ReactNode
}) {
  const { t } = useTranslation('session')
  const scroller = useRef<HTMLDivElement>(null)
  const [active, setActive] = useState(0)
  const [hidden, setHidden] = useState({ above: 0, below: 0 })
  const n = queue.length
  const compact = n > ROOMY_MAX
  const limit = compact
    ? Math.max(2, Math.min(COMPACT_SHOWN, Math.floor((maxHeight ?? Infinity) / COMPACT_ROW))) *
      COMPACT_ROW
    : maxHeight === null
      ? undefined
      : Math.max(3 * COMPACT_ROW, maxHeight)
  const focused = Math.min(active, n - 1)

  const measure = () => {
    const el = scroller.current
    if (!el) return
    const row = compact ? COMPACT_ROW : 48
    // Zero where there is no layout to read, as before the list is laid out.
    const above = Math.max(0, Math.round(el.scrollTop / row) || 0)
    const below = Math.max(
      0,
      Math.round((el.scrollHeight - el.clientHeight - el.scrollTop) / row) || 0,
    )
    setHidden((prev) => (prev.above === above && prev.below === below ? prev : { above, below }))
  }
  useLayoutEffect(measure)

  const rows = () => Array.from(scroller.current?.querySelectorAll<HTMLElement>('.ks-qi') ?? [])
  const moveTo = (index: number) => {
    const next = Math.max(0, Math.min(n - 1, index))
    setActive(next)
    const el = rows()[next]
    el?.focus({ preventScroll: true })
    el?.scrollIntoView({ block: 'nearest' })
  }
  const page = Math.max(1, Math.floor((limit ?? n * COMPACT_ROW) / COMPACT_ROW) - 1)
  const onKeyDown = (event: KeyboardEvent<HTMLDivElement>) => {
    const row = (event.target as HTMLElement).closest<HTMLElement>('.ks-qi')
    if (!row || row !== event.target) return
    const at = rows().indexOf(row)
    const to =
      event.key === 'ArrowDown'
        ? at + 1
        : event.key === 'ArrowUp'
          ? at - 1
          : event.key === 'PageDown'
            ? at + page
            : event.key === 'PageUp'
              ? at - page
              : event.key === 'Home'
                ? 0
                : event.key === 'End'
                  ? n - 1
                  : null
    if (to === null) return
    event.preventDefault()
    moveTo(to)
  }
  const scrollToEnd = (end: 'top' | 'bottom') => {
    const el = scroller.current
    if (!el) return
    el.scrollTo({
      top: end === 'top' ? 0 : el.scrollHeight,
      behavior: prefersReducedMotion() ? 'auto' : 'smooth',
    })
  }
  const fade =
    hidden.above > 0 && hidden.below > 0
      ? 'both'
      : hidden.above > 0
        ? 'top'
        : hidden.below > 0
          ? 'bottom'
          : undefined

  return (
    <div className="ks-qlist" data-compact={compact ? '' : undefined}>
      <div
        ref={scroller}
        className="ks-qlist__in"
        role="list"
        data-fade={fade}
        style={limit === undefined ? undefined : { maxHeight: limit }}
        onScroll={measure}
        onKeyDown={onKeyDown}
      >
        {queue.map((item, i) => (
          <QueueItem
            key={item.id}
            item={item}
            index={i}
            compact={compact}
            tabbable={i === focused}
            onFocus={() => setActive(i)}
            actions={actions(item)}
          />
        ))}
      </div>
      {hidden.above > 0 && (
        <button
          type="button"
          className="ks-qpill"
          data-at="top"
          tabIndex={-1}
          onClick={() => scrollToEnd('top')}
        >
          <Glyph icon={ArrowUp01Icon} size={12} />
          {t('queue.above', { count: hidden.above })}
        </button>
      )}
      {hidden.below > 0 && (
        <button
          type="button"
          className="ks-qpill"
          data-at="bottom"
          tabIndex={-1}
          onClick={() => scrollToEnd('bottom')}
        >
          {t('queue.below', { count: hidden.below })}
          <Glyph icon={ArrowDown01Icon} size={12} />
        </button>
      )}
    </div>
  )
}

function QueueItem({
  item,
  index,
  compact,
  tabbable,
  onFocus,
  actions,
}: {
  item: QueuedPrompt
  index: number
  compact: boolean
  tabbable: boolean
  onFocus: () => void
  actions: ReactNode
}) {
  const { t } = useTranslation('session')
  const report = sessionReportFrom(item)
  const decisionText = decisionEventText(item.from?.event, t)
  const tags = itemTags(item, t)
  const text = decisionText ?? (item.comments ? item.comments.text : promptText(item))
  return (
    <div
      className="ks-qi"
      role="listitem"
      tabIndex={tabbable ? 0 : -1}
      onFocus={onFocus}
      data-queue-index={index}
    >
      <span className="ks-qi__n" data-next={index === 0 ? '' : undefined} aria-hidden>
        {index + 1}
      </span>
      <div className="ks-qi__body">
        <div className="ks-qi__text" title={compact ? itemTitle(item, t) : undefined}>
          {report ? (
            <QueueReportRow from={report} ended={report.ended} />
          ) : (
            text || <span className="ks-row__sub">{t('queue.attachment')}</span>
          )}
        </div>
        {!compact && tags.length > 0 && (
          <div className="ks-qi__meta">
            {tags.map((tag) => (
              <span key={tag.key} className="ks-qtag">
                {tag.icon && <Glyph icon={tag.icon} size={12} />}
                {tag.label}
              </span>
            ))}
          </div>
        )}
      </div>
      {compact && tags.length > 0 && (
        <span className="ks-qi__icons">
          {tags.map((tag) => (
            <span key={tag.key} className="ks-qi__icon" title={tag.label}>
              {tag.icon && <Glyph icon={tag.icon} size={13} />}
              {tag.short}
            </span>
          ))}
        </span>
      )}
      <span className="ks-qi__end">
        {index === 0 && <span className="ks-qnext">{t('queue.next')}</span>}
        {actions}
      </span>
    </div>
  )
=======
  return splitSessionMentionsPrompt(raw)?.text ?? raw
>>>>>>> c19b7b9b8 (chore(sync): map Kettu paths and symbols)
}

function QueueDragHandle({ handleRef }: { handleRef?: (element: Element | null) => void }) {
  const { t } = useTranslation('yuyu')
  const label = t('queueReorder.drag')
  return (
    <button
      ref={handleRef}
      type="button"
      className="ks-qi__drag"
      tabIndex={-1}
      aria-hidden="true"
      title={label}
    >
      <Glyph icon={DragDropVerticalIcon} size={15} />
    </button>
  )
}

function QueueRowMenu({
  index,
  total,
  popoverOwnerId,
  open,
  onOpenChange,
  returnFocusRef,
  onAction,
}: {
  index: number
  total: number
  popoverOwnerId: string
  open: boolean
  onOpenChange: (open: boolean, reason?: string) => void
  returnFocusRef: RefObject<HTMLDivElement | null>
  onAction: (action: QueueReorderAction) => void
}) {
  const { t } = useTranslation('yuyu')
  const label = t('queueReorder.moreActions')
  const skipReturnFocusRef = useRef(false)
  useLayoutEffect(() => {
    if (open) skipReturnFocusRef.current = false
  }, [open])
  const handleOpenChange = useCallback(
    (nextOpen: boolean, details?: { reason?: string }) => {
      const reason = details?.reason
      if (nextOpen) {
        skipReturnFocusRef.current = false
      } else {
        skipReturnFocusRef.current = reason === 'outside-press' || reason === 'focus-out'
      }
      onOpenChange(nextOpen, reason)
    },
    [onOpenChange],
  )
  const finalFocus = useCallback(
    () => (skipReturnFocusRef.current ? false : (returnFocusRef.current ?? false)),
    [returnFocusRef],
  )
  return (
    <DropdownMenu modal={false} open={open} onOpenChange={handleOpenChange}>
      <DropdownMenuTrigger
        render={
          <button
            type="button"
            className="ks-ibtn"
            data-tray-menu-trigger=""
            aria-label={label}
            title={label}
          />
        }
      >
        <Glyph icon={ArrowUpDownIcon} size={14} />
      </DropdownMenuTrigger>
      <DropdownMenuContent
        data-tray-popover=""
        data-queue-popover={popoverOwnerId}
        side="top"
        align="end"
        sideOffset={4}
        finalFocus={finalFocus}
        className="min-w-40"
      >
        <DropdownMenuItem disabled={index === 0} onClick={() => onAction('up')}>
          <Glyph icon={ArrowUp01Icon} size={14} />
          <span>{t('queueReorder.moveUp')}</span>
          <DropdownMenuShortcut>{formatShortcut('Alt+Up')}</DropdownMenuShortcut>
        </DropdownMenuItem>
        <DropdownMenuItem disabled={index >= total - 1} onClick={() => onAction('down')}>
          <Glyph icon={ArrowDown01Icon} size={14} />
          <span>{t('queueReorder.moveDown')}</span>
          <DropdownMenuShortcut>{formatShortcut('Alt+Down')}</DropdownMenuShortcut>
        </DropdownMenuItem>
        <DropdownMenuItem disabled={index === 0} onClick={() => onAction('front')}>
          <Glyph icon={ArrowUpDoubleIcon} size={14} />
          <span>{t('queueReorder.moveToFront')}</span>
        </DropdownMenuItem>
      </DropdownMenuContent>
    </DropdownMenu>
  )
}

function rowPreviewText(item: QueuedPrompt, t: Translate): string {
  const decisionText = decisionEventText(item.from?.event, t)
  return decisionText ?? (item.comments ? item.comments.text : promptText(item))
}

type Translate = ReturnType<typeof useTranslation<'session'>>['t']

function decisionEventText(event: FromYuyuEvent | undefined, t: Translate): string | null {
  if (!event) return null
  if (event.kind === 'decision_answer') {
    if (event.answer === 'pick') {
      return event.note
        ? t('kettuEvent.decisionAnswer.pickWithNote', {
            label: event.optionLabel ?? event.optionId ?? '',
            note: event.note,
          })
        : t('kettuEvent.decisionAnswer.pick', {
            label: event.optionLabel ?? event.optionId ?? '',
          })
    }
    if (event.answer === 'revise') {
      return event.note
        ? t('kettuEvent.decisionAnswer.revise', { note: event.note })
        : t('kettuEvent.decisionAnswer.reviseBare')
    }
    return event.note
      ? t('kettuEvent.decisionAnswer.noneWithNote', { note: event.note })
      : t('kettuEvent.decisionAnswer.none')
  }
  if (event.kind === 'decision_undo') {
    return t('kettuEvent.decisionUndo')
  }
  if (event.kind === 'work_stall') {
    return t('kettuEvent.workStall', { count: event.minutes })
  }
  if (event.kind === 'inbox_answer') {
    if (event.label) {
      return event.note
        ? t('kettuEvent.inboxAnswer.withLabelAndNote', { label: event.label, note: event.note })
        : t('kettuEvent.inboxAnswer.withLabel', { label: event.label })
    }
    return event.note
      ? t('kettuEvent.inboxAnswer.withNote', { note: event.note })
      : t('kettuEvent.inboxAnswer.bare')
  }
  return null
}

<<<<<<< HEAD
/** Attachments, comments and where the message came from, as the tags under it. */
function itemTags(item: QueuedPrompt, t: Translate): QueueTag[] {
  const tags: QueueTag[] = []
  const attachments = queuedAttachments(item).length
  if (attachments > 0) {
    tags.push({
      key: 'attachments',
      icon: Attachment01Icon,
      label: t('queue.attachments', { count: attachments }),
      short: String(attachments),
    })
  }
  if (item.comments) {
    tags.push({
      key: 'comments',
      icon: Comment01Icon,
      label: t('queue.commentsTag', { count: item.comments.count }),
      short: String(item.comments.count),
    })
  }
  if (item.device) {
    tags.push({
      key: 'device',
      icon: SmartPhone01Icon,
      label: t('queue.from', { device: item.device.name }),
    })
  }
  const report = sessionReportFrom(item)
  const decisionEvent =
    item.from?.event?.kind === 'decision_answer' || item.from?.event?.kind === 'decision_undo'
  if (item.from && !report && !decisionEvent && (item.from.bot?.name || item.from.title)) {
    tags.push({
      key: 'session',
      icon: LinkSquare02Icon,
      label: t('queue.fromSession', { title: item.from.bot?.name ?? item.from.title }),
    })
  }
  if (item.kettu && !report && !decisionEvent) {
    tags.push({ key: 'kettu', label: t('queue.fromKettu'), short: appName() })
  }
  return tags
||||||| parent of c19b7b9b8 (chore(sync): map Kettu paths and symbols)
/** Attachments, comments and where the message came from, as the tags under it. */
function itemTags(item: QueuedPrompt, t: Translate): QueueTag[] {
  const tags: QueueTag[] = []
  const attachments = queuedAttachments(item).length
  if (attachments > 0) {
    tags.push({
      key: 'attachments',
      icon: Attachment01Icon,
      label: t('queue.attachments', { count: attachments }),
      short: String(attachments),
    })
  }
  if (item.comments) {
    tags.push({
      key: 'comments',
      icon: Comment01Icon,
      label: t('queue.commentsTag', { count: item.comments.count }),
      short: String(item.comments.count),
    })
  }
  if (item.device) {
    tags.push({
      key: 'device',
      icon: SmartPhone01Icon,
      label: t('queue.from', { device: item.device.name }),
    })
  }
  const report = sessionReportFrom(item)
  const decisionEvent =
    item.from?.event?.kind === 'decision_answer' || item.from?.event?.kind === 'decision_undo'
  if (item.from && !report && !decisionEvent && (item.from.bot?.name || item.from.title)) {
    tags.push({
      key: 'session',
      icon: LinkSquare02Icon,
      label: t('queue.fromSession', { title: item.from.bot?.name ?? item.from.title }),
    })
  }
  if (item.kettu && !report && !decisionEvent) {
    tags.push({ key: 'kettu', label: t('queue.fromKettu'), short: 'Kettu' })
  }
  return tags
=======
const TAB = 58 // Card height as the tab, TUCK of it tucked behind the composer tray
const ROW = 46 // Card height as an open row
const STEP = 34 // Visible height of an open row above the one in front of it
const PEEK = 6 // Visible edge of a folded card above the one in front of it
const INSET = 12 // Horizontal narrowing per layer back on each side
const TUCK = 26 // Overlap tucked behind the tray top edge (.kettu-queue bottom margin)
const SHOWN = 3 // Max rows in view while fanned open
const FADE = [1, 0.74, 0.54] // Text opacity of rows in view, front to back
const TRAVEL = 44 // Trackpad travel in px that advances one row
const EASE = 70 // Exponential settle constant in ms

const clamp = (v: number, lo: number, hi: number) => Math.min(hi, Math.max(lo, v))
const lerp = (a: number, b: number, t: number) => a + (b - a) * t

function queueStackFoldedRise(count: number): number {
  if (count <= 1) return 0
  return Math.min(count - 1, 2) * PEEK
>>>>>>> c19b7b9b8 (chore(sync): map Kettu paths and symbols)
}

function queueStackOpenRise(count: number): number {
  if (count <= 1) return 0
  const shown = Math.min(count, SHOWN)
  const foldedAbove = Math.min(Math.max(0, count - SHOWN), 3)
  return (shown - 1) * STEP + foldedAbove * PEEK
}

/**
 * The queued messages waiting for the running turn, hanging as a tab above the composer tray with
 * its lower 26 px tucked behind the tray top edge. Pointing at or focusing the tab fans up to three
 * rows upward as layers over the thread bottom without shifting layout or covering the tray. Past
 * three, the wheel or trackpad steps through the list like a periscope.
 */
export function QueueStack({
  session,
  error,
  onError,
  onBeforeOpen,
  closeRef,
}: {
  session: SessionView
  /** The latest action's error, shown above the cards until the next action or queue change. */
  error: string | null
  /** Sets the latest action's error, or clears it once another starts or the queue empties. */
  onError: (message: string | null) => void
  /** Called before fanning open so an open composer tray panel closes first. */
  onBeforeOpen?: () => void
  /** Imperative close handle so opening a composer tray panel closes the fan immediately. */
  closeRef?: RefObject<(() => void) | null>
}) {
  const { t } = useTranslation('session')
  const hostId = hostOfSession(session)
  const steering = useAgentsStore(
    (s) => !!agentsOn(s, hostId).byId[session.agentId]?.capabilities.steering,
  )
  const phone = usePhoneWindow()
  const { queue, queuePaused, status } = session
  const running = status === 'running' || status === 'awaiting_permission'
  const canInterruptOrSteer = session.origin !== 'subagent' || session.turnStartedAt !== null
  const runState = composerRunState({
    status,
    waitingBackground: session.waitingBackground,
    heldOutside: session.heldOutside === true,
  })
  const firstSendable = firstSendableQueuedPrompt(queue)
  const canHintShortcut =
    !phone &&
    !session.heldOutside &&
    canInterruptOrSteer &&
    runState.activeRunning &&
    !runState.awaiting
  const sessionId = session.id
  const n = queue.length
  const root = useRef<HTMLDivElement>(null)
  const [open, setOpen] = useState(false)
  const [offset, setOffset] = useState(0)
  const [scrolling, setScrolling] = useState(false)
  const leave = useRef(0)
  const anim = useRef({ target: 0, current: 0, raf: 0, last: 0, settle: 0 })
  const max = Math.max(0, n - SHOWN)

  const stop = useCallback(() => {
    const a = anim.current
    cancelAnimationFrame(a.raf)
    clearTimeout(a.settle)
    a.raf = 0
  }, [])

  const close = useCallback(() => {
    clearTimeout(leave.current)
    stop()
    anim.current.target = anim.current.current = 0
    setScrolling(false)
    setOpen(false)
    setOffset(0)
  }, [stop])

  const run = useCallback(() => {
    const a = anim.current
    if (prefersReducedMotion()) {
      a.current = a.target
      a.raf = 0
      setOffset(a.current)
      setScrolling(false)
      return
    }
    if (a.raf) return
    setScrolling(true)
    a.last = performance.now()
    const tick = (now: number) => {
      const k = 1 - Math.exp(-(now - a.last) / EASE)
      a.last = now
      a.current += (a.target - a.current) * k
      if (Math.abs(a.target - a.current) < 0.002) {
        a.current = a.target
        a.raf = 0
        setOffset(a.current)
        setScrolling(false)
        return
      }
      setOffset(a.current)
      a.raf = requestAnimationFrame(tick)
    }
    a.raf = requestAnimationFrame(tick)
  }, [])

  useLayoutEffect(() => {
    if (!closeRef) return
    closeRef.current = close
    return () => {
      if (closeRef.current === close) closeRef.current = null
    }
  }, [closeRef, close])

  // Leaving with focus inside, as when the last message goes, hands it to the composer.
  useLayoutEffect(
    () => () => {
      if (root.current?.contains(document.activeElement)) {
        emitAppEvent({ kind: 'focus-composer' })
      }
      onError(null)
    },
    [onError],
  )

  useEffect(
    () => () => {
      clearTimeout(leave.current)
      stop()
    },
    [stop],
  )

  useEffect(() => {
    const el = root.current
    if (!el || !open) return
    const onWheel = (e: WheelEvent) => {
      if (!max) return
      e.preventDefault()
      const a = anim.current
      if (Math.abs(e.deltaY) >= 50) {
        // Mouse wheel notch steps one whole row.
        a.target = clamp(Math.round(a.target) + (e.deltaY < 0 ? 1 : -1), 0, max)
      } else {
        // Trackpad drags smoothly with slight resistance past either end.
        const delta = -e.deltaY / TRAVEL
        const next = a.target + delta
        a.target = next < 0 || next > max ? clamp(a.target + delta * 0.3, -0.3, max + 0.3) : next
      }
      clearTimeout(a.settle)
      a.settle = window.setTimeout(() => {
        a.target = clamp(Math.round(a.target), 0, max)
        run()
      }, 140)
      run()
    }
    const onPointerDown = (e: PointerEvent) => {
      const origin = eventOriginTarget(e)
      const target = origin instanceof Element ? origin : (e.target as Element | null)
      if (target && root.current?.contains(target)) return
      close()
    }
    el.addEventListener('wheel', onWheel, { passive: false })
    document.addEventListener('pointerdown', onPointerDown, true)
    return () => {
      el.removeEventListener('wheel', onWheel)
      document.removeEventListener('pointerdown', onPointerDown, true)
    }
  }, [open, max, run, close])

  // Clamp scrolled offset when items leave the queue.
  useEffect(() => {
    if (tightenQueueScroll(anim.current, max)) setOffset(max)
  }, [max])

  if (n === 0) return null

  const show = () => {
    clearTimeout(leave.current)
    if (!open) {
      onBeforeOpen?.()
      setOpen(true)
    }
  }
  const hide = () => {
    clearTimeout(leave.current)
    leave.current = window.setTimeout(close, 160)
  }

  const act = (request: Promise<unknown>) => {
    onError(null)
    request.catch((e: unknown) => onError(errorMessage(e)))
  }
  const sendNow = (item: QueuedPrompt) => {
    const request = runQueuedSendNow(sessionId, item.id, () =>
      settleQueuedRequest(
        sessionId,
        item.id,
        host('sessions.sendNow', { sessionId, itemId: item.id }),
      ),
    )
    if (request) act(request)
  }
  const edit = (item: QueuedPrompt) =>
    act(
      editQueuedMessage(sessionId, item, hostId).then((overflow) => {
        if (overflow > 0) onError(t('attachments.limit', { ns: 'composer' }))
      }),
    )
  const remove = (item: QueuedPrompt) => act(removeQueuedWithUndo(sessionId, item, hostId))
  const resume = () => act(host('sessions.resumeQueue', { sessionId }))

  // Continuous geometry in card position so fanning and wheeling never jump.
  const place = (i: number) => {
    if (!open) {
      const k = Math.min(i, 2)
      return {
        y: -k * PEEK,
        depth: k,
        shape: 0,
        content: i === 0 ? 1 : 0,
        front: i === 0 ? 1 : 0,
        alpha: i > 2 ? 0 : 1,
        z: 50 - i,
      }
    }
    const pos = i - offset
    const z = 100 - Math.round(pos * 10)
    const front = clamp(1 - Math.abs(pos), 0, 1)
    if (pos < 0) {
      // Scrolled past: slides down behind the composer tray.
      const d = -pos
      return {
        y: d * STEP,
        depth: 0,
        shape: 0,
        content: clamp(1 - d * 1.4, 0, 1),
        front,
        alpha: clamp(1 - d, 0, 1),
        z,
      }
    }
    const last = SHOWN - 1
    if (pos <= last) {
      const lo = Math.floor(pos)
      const content = lerp(FADE[lo]!, FADE[Math.min(lo + 1, last)]!, pos - lo)
      return { y: -pos * STEP, depth: pos, shape: Math.min(pos, 1), content, front, alpha: 1, z }
    }
    // Above the view: folds into up to three 6 px edges.
    const d = pos - last
    return {
      y: -last * STEP - Math.min(d, 3) * PEEK,
      depth: last + Math.min(d, 3),
      shape: 1,
      content: FADE[last]! * clamp(1 - d, 0, 1),
      front: 0,
      alpha: clamp(3 - d, 0, 1),
      z,
    }
  }

  const foldedRise = queueStackFoldedRise(n)
  const openRise = queueStackOpenRise(n)

  return (
    <>
      {error !== null && (
        <p
          role="alert"
          className="kettu-queue-error"
          data-selectable=""
          style={{ transform: `translateY(${open ? foldedRise - openRise : 0}px)` }}
        >
          {error}
        </p>
      )}
      <div
        ref={root}
        role="region"
        className="kettu-queue"
        data-open={open || undefined}
        data-single={n === 1 || undefined}
        data-scrolling={scrolling || undefined}
        style={
          {
            '--shown': Math.min(n, SHOWN),
            '--folded-rise': `${foldedRise}px`,
            '--open-rise': `${openRise}px`,
          } as CSSProperties
        }
        aria-label={t('queue.label', { count: n })}
        onPointerEnter={(event) => {
          if (event.pointerType !== 'touch') show()
        }}
        onPointerLeave={(event) => {
          if (event.pointerType !== 'touch') hide()
        }}
        onClick={(event) => {
          if (n > 1 && !open && !(event.target as Element).closest('button, a')) show()
        }}
        onFocus={show}
        onBlur={(e) => {
          if (!e.currentTarget.contains(e.relatedTarget as Node | null)) hide()
        }}
        onKeyDown={(event) => {
          if (event.key !== 'Escape' || !open) return
          event.preventDefault()
          event.stopPropagation()
          close()
          emitAppEvent({ kind: 'focus-composer' })
        }}
      >
        {queue.map((item, i) => {
          const p = place(i)
          const report = sessionReportFrom(item)
          const decisionText = decisionEventText(kettuEventFrom(item), t)
          const decisionEvent =
            item.from?.event?.kind === 'decision_answer' ||
            item.from?.event?.kind === 'decision_undo'
          const text = report
            ? ''
            : (decisionText ??
              (item.comments
                ? t('queue.comments', { count: item.comments.count, text: item.comments.text })
                : promptText(item)))
          const attachments = queuedAttachments(item).length
          return (
            <div
              key={item.id}
              className="kettu-queue__card"
              data-back={p.depth > 0 ? '' : undefined}
              data-row={(open && p.shape > 0.5 && p.content > 0) || undefined}
              style={
                {
                  transform: `translateY(${p.y}px)`,
                  left: p.depth * INSET,
                  right: p.depth * INSET,
                  height: lerp(TAB, ROW, p.shape),
                  paddingBottom: lerp(TUCK, ROW - STEP, p.shape),
                  borderRadius: `${14 - 2 * p.shape}px ${14 - 2 * p.shape}px ${12 * p.shape}px ${12 * p.shape}px`,
                  opacity: p.alpha,
                  zIndex: p.z,
                  '--c': p.content,
                  '--front': p.front,
                  '--count': clamp(p.front * 2 - 1, 0, 1),
                  '--mix': `${Math.min(p.depth, 3) * 20}%`,
                } as CSSProperties
              }
              tabIndex={p.content > 0.3 ? 0 : -1}
            >
              <span className="kettu-queue__n" aria-hidden>
                {i + 1}
              </span>
              {report ? (
                <QueueReportRow from={report} ended={report.ended} />
              ) : (
                <span className="kettu-queue__text">
                  {text || (attachments === 0 && t('queue.attachment'))}
                  {attachments > 0 && (
                    <span className="kettu-queue__dim">
                      {text && ' · '}
                      {t('queue.attachments', { count: attachments })}
                    </span>
                  )}
                </span>
              )}
              {item.device && (
                <span className="kettu-queue__from">
                  {t('queue.from', { device: item.device.name })}
                </span>
              )}
              {item.from &&
                !report &&
                !decisionEvent &&
                (item.from.bot?.name || item.from.title) && (
                  <span className="kettu-queue__from">
                    {t('queue.fromSession', { title: item.from.bot?.name ?? item.from.title })}
                  </span>
                )}
              {item.kettu && !report && !decisionEvent && (
                <span className="kettu-queue__from">{t('queue.fromKettu')}</span>
              )}
              {i === 0 && queuePaused && (
                <span className="kettu-queue__paused">
                  {t('queue.paused')}
                  <button type="button" className="kettu-queue__resume" onClick={resume}>
                    {t('queue.resume')}
                  </button>
                </span>
              )}
              <span className="kettu-queue__count">
                {t('queue.count', { count: n })}
                <Glyph icon={ArrowUp01Icon} size={12} />
              </span>
              <span className="kettu-queue__actions">
                {running && canInterruptOrSteer && canSendQueuedPromptNow(item) && (
                  <QueueAction
                    label={t('queue.sendNow')}
                    tip={t(steering ? 'queue.steer' : 'queue.stopAndSend')}
                    shortcut={
                      canHintShortcut && firstSendable?.id === item.id ? 'Mod+Enter' : undefined
                    }
                    onClick={() => sendNow(item)}
                  >
                    <ReturnGlyph />
                  </QueueAction>
                )}
                {!report && !item.kettu && !item.approval && (
                  <QueueAction label={t('queue.edit')} onClick={() => edit(item)}>
                    <Glyph icon={PencilEdit02Icon} size={14} />
                  </QueueAction>
                )}
                <QueueAction label={t('queue.remove')} onClick={() => remove(item)}>
                  <Glyph icon={Cancel01Icon} size={14} />
                </QueueAction>
              </span>
            </div>
          )
        })}
      </div>
    </>
  )
}

const queueDayStart = (now: number): number => new Date(now).setHours(0, 0, 0, 0)

/**
 * Draws a queued child-session completion report with the same sentence, round label, completion
 * time, and direct-jump link as `ReportLine` in the thread history.
 */
export function QueueReportRow({ from, ended }: { from: FromSession; ended: FromSessionEnded }) {
  useTranslation('session')
  const sender = useSender(from.sessionId)
  const today = useClock(queueDayStart)
  const title = sender?.title ?? from.title
  const displayTitle = from.hostName ? `${from.hostName} · ${title}` : title
  const display = sessionReportDisplay(ended, displayTitle, today)
  return (
    <span className="kettu-queue__report">
      <span
        className="kettu-queue__report-sentence"
        title={display.retryTime?.title ?? display.sentence}
      >
        {display.sentence}
      </span>
      {sender ? (
        <button
          type="button"
          className="kettu-queue__report-link"
          aria-label={display.openLabel}
          title={display.openLabel}
          onClick={(event) => {
            event.stopPropagation()
            openSessionReport(sender, ended)
          }}
        >
          <span className="truncate">{displayTitle}</span>
          {display.roundLabel && (
            <span className="kettu-queue__report-round">· {display.roundLabel}</span>
          )}
          <Glyph icon={ArrowUpRight01Icon} size={12} className="kettu-queue__report-arrow" />
        </button>
      ) : displayTitle ? (
        <span className="kettu-queue__report-static">
          <span className="truncate">{displayTitle}</span>
          {display.roundLabel && (
            <span className="kettu-queue__report-round">· {display.roundLabel}</span>
          )}
        </span>
      ) : null}
      {display.time && (
        <time
          dateTime={display.time.iso}
          title={display.time.title}
          className="kettu-queue__report-time"
        >
          {display.time.label}
        </time>
      )}
    </span>
  )
}

function QueueAction({
  label,
  tip = label,
  shortcut,
  onClick,
  children,
}: {
  label: string
  tip?: string
  shortcut?: string
  onClick: () => void
  children: ReactNode
}) {
  return (
    <Tooltip>
      <TooltipTrigger render={<button type="button" aria-label={label} onClick={onClick} />}>
        {children}
      </TooltipTrigger>
      <TooltipContent>
        {tip}
        {shortcut && <span className="opacity-60">{formatShortcut(shortcut)}</span>}
      </TooltipContent>
    </Tooltip>
  )
}

/** The return key glyph, at the shell's stroke: the icon set only has curved turn arrows. */
function ReturnGlyph() {
  return (
    <svg
      width={14}
      height={14}
      viewBox="0 0 24 24"
      fill="none"
      stroke="currentColor"
      strokeWidth={1.9}
      strokeLinecap="round"
      strokeLinejoin="round"
      aria-hidden
    >
      <path d="M20 5v6a4 4 0 0 1-4 4H4" />
      <path d="m9 10-5 5 5 5" />
    </svg>
  )
}
