import {
  memo,
  useCallback,
  useEffect,
  useId,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
  type CSSProperties,
  type PointerEvent as ReactPointerEvent,
  type ReactNode,
  type RefObject,
} from 'react'
import {
  ArrowDown01Icon,
  ArrowDownDoubleIcon,
  ArrowUp01Icon,
  ArrowUpDownIcon,
  ArrowUpRight01Icon,
  Cancel01Icon,
  DragDropVerticalIcon,
  Undo03Icon,
} from '@hugeicons/core-free-icons'
import { useTranslation } from 'react-i18next'
import { useShallow } from 'zustand/react/shallow'
import { splitSessionMentionsPrompt } from '@shared/bot-session-mentions'
import {
  findHostMentionTokens,
  formatHostMentionInlineMarker,
  splitHostMentionsPrompt,
} from '@shared/host-mentions'
import {
  findModelMentionTokens,
  formatModelMentionInlineMarker,
  splitModelMentionsPrompt,
} from '@shared/model-mentions'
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
import { useThemeComponent } from '@renderer/features/theme-components/hooks'
import { eventOriginTarget } from '@renderer/lib/affect-popover'
import { fullTime, sentTime } from '@renderer/lib/format'
import { errorMessage, host } from '@renderer/lib/host'
import { displayExplicitToolTitle } from '@shared/yuyu/tool-labels'
import { currentLocale } from '@renderer/lib/i18n'
import { formatShortcut } from '@renderer/lib/platform'
import { useClock } from '@renderer/lib/use-now'
import { uiScale, useUiScale } from '@renderer/lib/ui-scale'
import { agentsOn, useAgentsStore } from '@renderer/stores/agents'
import { hostOfSession } from '@renderer/stores/sessions'
import { prefersReducedMotion } from '@renderer/stores/settings'
import { useThreadsStore } from '@renderer/stores/threads'
import { composerRunState } from './composer/composer-state'
import { openSessionReport, sessionReportDisplay, useSender } from './entries/session-report'
import {
  applyQueueMove,
  computeQueueMenuMove,
  computeQueueMoveBeforeId,
  isFocusWithinQueue,
  queueIdsKey,
  queueIndexWhileDragging,
  reconcileOpenQueueMenuId,
  reconcileOptimisticQueue,
  reconcileOptimisticState,
  resolveQueueReorderShortcut,
  runQueueMove,
  settleOptimisticState,
  useHostSupportsQueueReorder,
  type OptimisticQueueState,
  type QueueMovePlan,
  type QueueReorderAction,
} from './queue-reorder'
import { canSendQueuedPromptNow, firstSendableQueuedPrompt, runQueuedSendNow } from './queue-send'
import { settleQueuedRequest } from './queue-request'
import {
  currentQueueError,
  queueShape,
  reportQueueError,
  tightenQueueScroll,
  type QueueError,
} from './queue-stack-state'
import { queuedAttachments, removeQueuedWithUndo } from './queue-undo'
import { ThemedQueueCard } from './themed-queue-card'

export const ComposerQueueSlot = memo(function ComposerQueueSlot({
  sessionId,
  onBeforeOpen,
  closeRef,
}: {
  sessionId: string
  onBeforeOpen?: () => void
  closeRef?: RefObject<(() => void) | null>
}) {
  const [queueError, setQueueError] = useState<QueueError>({ sessionId, shape: '', message: null })
  const onQueueError = useCallback(
    (message: string | null) => {
      const queue = useThreadsStore.getState().replicas[sessionId]?.state?.session.queue ?? []
      setQueueError((shown) => reportQueueError(shown, sessionId, queueShape(queue), message))
    },
    [sessionId],
  )
  const queueData = useThreadsStore(
    useShallow((s) => {
      const sess = s.replicas[sessionId]?.state?.session
      if (!sess || sess.queue.length === 0) return null
      return {
        id: sess.id,
        agentId: sess.agentId,
        origin: sess.origin,
        status: sess.status,
        waitingBackground: sess.waitingBackground,
        heldOutside: sess.heldOutside,
        turnStartedAt: sess.turnStartedAt,
        queue: sess.queue,
        queuePaused: sess.queuePaused,
      }
    }),
  )
  const error = currentQueueError(queueError, sessionId, queueShape(queueData?.queue ?? []))
  if (error !== queueError) setQueueError(error)
  const session = useThreadsStore.getState().replicas[sessionId]?.state?.session
  if (!queueData || !session || session.queue.length === 0) return null
  return (
    <QueueStack
      key={sessionId}
      session={session}
      error={error.message}
      onError={onQueueError}
      onBeforeOpen={onBeforeOpen}
      closeRef={closeRef}
    />
  )
})

function promptText(item: QueuedPrompt): string {
  const raw = item.content
    .map((c) => (c.type === 'text' ? c.text : c.ref.kind === 'link' ? c.ref.uri : ''))
    .join(' ')
    .trim()
  const afterSessions = splitSessionMentionsPrompt(raw)?.text ?? raw
  const parsedHosts = splitHostMentionsPrompt(afterSessions)
  let text = parsedHosts ? parsedHosts.text : afterSessions
  const parsedModels = splitModelMentionsPrompt(text)
  if (parsedModels) text = parsedModels.text
  if (parsedHosts && parsedHosts.hosts.length > 0) {
    const byId = new Map(parsedHosts.hosts.map((h) => [h.id, h]))
    for (const token of findHostMentionTokens(text, (id) => byId.get(id) ?? null).reverse()) {
      text =
        text.slice(0, token.from) + formatHostMentionInlineMarker(token.host) + text.slice(token.to)
    }
  }
  if (parsedModels && parsedModels.models.length > 0) {
    const byId = new Map(parsedModels.models.map((m) => [m.id, m]))
    for (const token of findModelMentionTokens(text, (id) => byId.get(id) ?? null).reverse()) {
      text =
        text.slice(0, token.from) +
        formatModelMentionInlineMarker(token.model) +
        text.slice(token.to)
    }
  }
  return text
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
  if (event.kind === 'work_asks') {
    if (event.ask === 'plan') return t('kettuEvent.workAsks.plan')
    const label =
      event.ask === 'permission' && event.label
        ? displayExplicitToolTitle(event.label, currentLocale())
        : event.label
    return label
      ? t(`kettuEvent.workAsks.${event.ask}`, { label })
      : t(`kettuEvent.workAsks.${event.ask}Bare`)
  }
  if (event.kind === 'file_access_allowed') {
    return t('kettuEvent.fileAccessAllowed', { label: event.label })
  }
  if (event.kind === 'file_access_reopened') return t('kettuEvent.fileAccessReopened')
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

const BASE_TAB = 32 // Card height as the tab, over the TUCK of it behind the composer tray
const BASE_STEP = 34 // Visible height of an open row above the one in front of it
const ROW_LAP = 12 // How much of an open row lies behind the one in front of it
const PEEK = 6 // Visible edge of a folded card above the one in front of it
const INSET = 12 // Horizontal narrowing per layer back on each side
const TUCK = 26 // Overlap tucked behind the tray top edge (.kettu-queue bottom margin)
const SHOWN = 3 // Max rows in view while fanned open
const FADE = [1, 0.74, 0.54] // Text opacity of rows in view, front to back
const TRAVEL = 44 // Trackpad travel in px that advances one row
const EASE = 70 // Exponential settle constant in ms
const DRAG_STEP_MS = 260 // Pace of stepping through the list while a card is held past either end

// The front card, which goes out next, is the lowest: up on screen is later in the queue.
const ON_SCREEN: Record<'up' | 'down', QueueReorderAction> = { up: 'down', down: 'up' }

/** A card held by its handle: where it was taken and where the pointer is. */
interface QueueDrag {
  id: string
  pointerId: number
  /** Its position in view when taken, 0 being the front. */
  from: number
  startY: number
  y: number
}

const clamp = (v: number, lo: number, hi: number) => Math.min(hi, Math.max(lo, v))
const lerp = (a: number, b: number, t: number) => a + (b - a) * t

function queueStackFoldedRise(count: number): number {
  if (count <= 1) return 0
  return Math.min(count - 1, 2) * PEEK
}

function queueStackOpenRise(count: number): number {
  if (count <= 1) return 0
  const shown = Math.min(count, SHOWN)
  const foldedAbove = Math.min(Math.max(0, count - SHOWN), 3)
  return (shown - 1) * BASE_STEP * uiScale() + foldedAbove * PEEK
}

/**
 * The queued messages waiting for the running turn, hanging as a tab above the composer tray with
 * its lower 26 px tucked behind the tray top edge. Pointing at or focusing the tab fans up to three
 * rows upward as layers over the thread bottom without shifting layout or covering the tray. Past
 * three, the wheel or trackpad steps through the list like a periscope. Where the host can, a card
 * dragged by its handle, moved from its menu or with Alt and an arrow key takes another place.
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
  const { t: own } = useTranslation('yuyu')
  const cardTheme = useThemeComponent('composer.queue')
  const hostId = hostOfSession(session)
  const supportsReorder = useHostSupportsQueueReorder(hostId)
  const steering = useAgentsStore(
    (s) => !!agentsOn(s, hostId).byId[session.agentId]?.capabilities.steering,
  )
  const phone = usePhoneWindow()
  const { queue: hostQueue, queuePaused, status } = session
  const sessionId = session.id
  // A moved message shows in its new place before the host answers.
  const [moved, setMoved] = useState<OptimisticQueueState | null>(null)
  const shownMove = reconcileOptimisticState(moved, sessionId, queueIdsKey(hostQueue))
  if (moved !== shownMove) setMoved(shownMove)
  const queue = shownMove ? reconcileOptimisticQueue(hostQueue, shownMove.order) : hostQueue
  const ids = useMemo(() => queue.map((item) => item.id), [queue])
  const hostQueueRef = useRef(hostQueue)
  useLayoutEffect(() => {
    hostQueueRef.current = hostQueue
  }, [hostQueue])
  const moveToken = useRef(0)
  const [announcement, setAnnouncement] = useState<{ text: string; seq: number } | null>(null)
  const announce = (text: string) =>
    setAnnouncement((last) => ({ text, seq: (last?.seq ?? 0) + 1 }))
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
  const n = queue.length
  const canReorder = supportsReorder && n > 1
  const scale = useUiScale()
  const step = BASE_STEP * scale
  const tab = BASE_TAB * scale + TUCK
  const root = useRef<HTMLDivElement>(null)
  const [open, setOpen] = useState(false)
  const [offset, setOffset] = useState(0)
  const [scrolling, setScrolling] = useState(false)
  const leave = useRef(0)
  const anim = useRef({ target: 0, current: 0, raf: 0, last: 0, settle: 0 })
  const max = Math.max(0, n - SHOWN)
  const popoverId = useId()
  const [menuAsked, setMenu] = useState<string | null>(null)
  const menu = reconcileOpenQueueMenuId(menuAsked, ids, canReorder)
  if (menuAsked !== menu) setMenu(menu)
  const [dragAsked, setDrag] = useState<QueueDrag | null>(null)
  // The card goes out or is removed while held.
  const drag = canReorder && dragAsked && ids.includes(dragAsked.id) ? dragAsked : null
  if (dragAsked !== drag) setDrag(drag)
  const refocus = useRef<string | null>(null)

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
    setMenu(null)
    setDrag(null)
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
      if (isFocusWithinQueue(root.current, document.activeElement, popoverId)) {
        emitAppEvent({ kind: 'focus-composer' })
      }
      onError(null)
    },
    [onError, popoverId],
  )

  // A card moved with the keyboard keeps the focus, which taking its new place can drop.
  useLayoutEffect(() => {
    const id = refocus.current
    if (id === null) return
    refocus.current = null
    const card = [...(root.current?.querySelectorAll<HTMLElement>('[data-queue-item]') ?? [])].find(
      (el) => el.dataset.queueItem === id,
    )
    if (card && card !== document.activeElement) card.focus({ preventScroll: true })
  }, [ids])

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
      if (target && isFocusWithinQueue(root.current, target, popoverId)) return
      close()
    }
    el.addEventListener('wheel', onWheel, { passive: false })
    document.addEventListener('pointerdown', onPointerDown, true)
    return () => {
      el.removeEventListener('wheel', onWheel)
      document.removeEventListener('pointerdown', onPointerDown, true)
    }
  }, [open, max, run, close, popoverId])

  // Clamp scrolled offset when items leave the queue.
  useEffect(() => {
    if (tightenQueueScroll(anim.current, max)) setOffset(max)
  }, [max])

  // Where the held card is in view, by the pointer; past either end the list steps along.
  const held = drag ? drag.from + (drag.startY - drag.y) / step : null
  const past = held === null ? 0 : held > SHOWN - 0.6 ? 1 : held < -0.4 ? -1 : 0
  useEffect(() => {
    if (past === 0 || max === 0) return
    const timer = setInterval(() => {
      const a = anim.current
      a.target = clamp(Math.round(a.target) + past, 0, max)
      run()
    }, DRAG_STEP_MS)
    return () => clearInterval(timer)
  }, [past, max, run])

  const dragging = drag !== null
  useEffect(() => {
    if (!dragging) return
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.key !== 'Escape') return
      event.preventDefault()
      event.stopPropagation()
      setDrag(null)
    }
    window.addEventListener('keydown', onKeyDown, true)
    return () => window.removeEventListener('keydown', onKeyDown, true)
  }, [dragging])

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
    // It stays fanned out while a card is held or its menu is open.
    if (drag || menu) return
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
  const remove = (item: QueuedPrompt) => {
    if (item.commentBatch) {
      act(
        settleQueuedRequest(
          sessionId,
          item.id,
          host('sessions.unqueue', { sessionId, itemId: item.id, holdForUndo: false }),
        ),
      )
      return
    }
    act(removeQueuedWithUndo(sessionId, item, hostId))
  }
  const resume = () => act(host('sessions.resumeQueue', { sessionId }))
  const move = (plan: QueueMovePlan | null, keepFocus: boolean) => {
    const applied = plan && canReorder && applyQueueMove(queue, plan.itemId, plan.beforeItemId)
    if (!plan || !applied) return
    const { itemId, beforeItemId } = plan
    const token = ++moveToken.current
    if (keepFocus) refocus.current = itemId
    onError(null)
    setMoved({
      sessionId,
      baseIds: null,
      order: applied.queue.map((item) => item.id),
      token,
      inFlight: true,
    })
    announce(own('queueReorder.movedTo', { position: applied.toIndex + 1 }))
    // Its new place comes into view.
    const a = anim.current
    a.target = clamp(
      clamp(Math.round(a.target), applied.toIndex - SHOWN + 1, applied.toIndex),
      0,
      max,
    )
    run()
    void runQueueMove({
      sessionId,
      itemId,
      beforeItemId,
      onSettled: () => setMoved((now) => settleOptimisticState(now, token, hostQueueRef.current)),
      onRevert: (reason) => {
        setMoved((now) => (now?.token === token ? null : now))
        if (reason !== 'rejected' || moveToken.current !== token) return
        const at = hostQueueRef.current.findIndex((item) => item.id === itemId)
        announce(
          at >= 0
            ? own('queueReorder.restoredAt', { position: at + 1 })
            : own('queueReorder.restored'),
        )
      },
      onError: (reason) => onError(own('queueReorder.failed', { reason })),
    })
  }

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
        y: d * step,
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
      return { y: -pos * step, depth: pos, shape: Math.min(pos, 1), content, front, alpha: 1, z }
    }
    // Above the view: folds into up to three 6 px edges.
    const d = pos - last
    return {
      y: -last * step - Math.min(d, 3) * PEEK,
      depth: last + Math.min(d, 3),
      shape: 1,
      content: FADE[last]! * clamp(1 - d, 0, 1),
      front: 0,
      alpha: clamp(3 - d, 0, 1),
      z,
    }
  }

  // The held card follows the pointer within the rows in view, and the others make room for it.
  const heldFrom = drag ? ids.indexOf(drag.id) : -1
  const heldAt = held === null ? 0 : clamp(held, 0, Math.min(n, SHOWN) - 1) + offset
  const heldTo = clamp(Math.round(heldAt), 0, n - 1)
  const grab = (event: ReactPointerEvent<HTMLElement>, id: string, index: number) => {
    if (event.button !== 0 || !open) return
    event.preventDefault()
    event.currentTarget.setPointerCapture(event.pointerId)
    setMenu(null)
    setDrag({
      id,
      pointerId: event.pointerId,
      from: index - offset,
      startY: event.clientY,
      y: event.clientY,
    })
  }
  const release = (event: ReactPointerEvent<HTMLElement>, drop: boolean) => {
    if (drag?.pointerId !== event.pointerId) return
    if (drop) move(computeQueueMoveBeforeId(ids, drag.id, heldTo), false)
    setDrag(null)
    // The pointer may have left the cards meanwhile, which only the next move would tell.
    const over = document.elementFromPoint(event.clientX, event.clientY)
    if (event.pointerType !== 'touch' && !root.current?.contains(over)) {
      clearTimeout(leave.current)
      leave.current = window.setTimeout(close, 160)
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
        data-reorderable={canReorder || undefined}
        data-dragging={dragging || undefined}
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
          if (event.key !== 'Escape' || !open || menu) return
          event.preventDefault()
          event.stopPropagation()
          close()
          emitAppEvent({ kind: 'focus-composer' })
        }}
      >
        {queue.map((item, i) => {
          const isHeld = i === heldFrom
          const at = heldFrom < 0 ? i : queueIndexWhileDragging(i, heldFrom, heldTo)
          const p = isHeld
            ? { ...place(heldAt), content: 1, alpha: 1, z: 200 }
            : place(heldFrom < 0 ? i : at)
          const report = sessionReportFrom(item)
          const decisionText = decisionEventText(kettuEventFrom(item), t)
          const decisionEvent =
            item.from?.event?.kind === 'decision_answer' ||
            item.from?.event?.kind === 'decision_undo'
          const text = report
            ? ''
            : (decisionText ??
              (item.commentBatch
                ? t('queue.artifactComments', {
                    count: item.commentBatch.items.length,
                    title: item.commentBatch.title,
                  })
                : item.comments
                  ? t('queue.comments', { count: item.comments.count, text: item.comments.text })
                  : promptText(item)))
          const answeredAt =
            item.from?.event?.kind === 'inbox_answer' ? item.from.event.answeredAt : undefined
          const attachments = queuedAttachments(item).length
          const canSend = running && canInterruptOrSteer && canSendQueuedPromptNow(item)
          const canEdit = !report && !item.kettu && !item.approval && !item.commentBatch
          const sendTip = t(steering ? 'queue.steer' : 'queue.stopAndSend')
          const sendKeys =
            canHintShortcut && firstSendable?.id === item.id ? 'Mod+Enter' : undefined
          const sender = item.from && (item.from.job ?? item.from.bot)?.name
          const fromTitle = sender || item.from?.title
          const from = [
            item.nextTurn && running && i === 0 && !queuePaused && t('queue.nextTurn'),
            item.device && t('queue.from', { device: item.device.name }),
            // Yuyu Code's notice about a session names that session alone, as the thread does.
            !report &&
              !decisionEvent &&
              (fromTitle
                ? t('queue.fromSession', { title: fromTitle })
                : item.kettu && t('queue.fromKettu')),
          ].filter((one): one is string => !!one)
          const source = from.join(' · ')
          const card = (
            <div
              key={item.id}
              className="kettu-queue__card"
              data-back={p.depth > 0 ? '' : undefined}
              data-row={(open && p.shape > 0.5 && p.content > 0) || undefined}
              data-queue-item={item.id}
              data-held={isHeld || undefined}
              data-menu-open={menu === item.id || undefined}
              aria-keyshortcuts={canReorder ? 'Alt+ArrowUp Alt+ArrowDown' : undefined}
              onKeyDown={(event) => {
                if (event.target !== event.currentTarget) return
                const direction = resolveQueueReorderShortcut({
                  ...pickKey(event),
                  isComposing: event.nativeEvent.isComposing,
                })
                if (!direction || !canReorder) return
                event.preventDefault()
                move(computeQueueMenuMove(ids, item.id, ON_SCREEN[direction]), true)
              }}
              style={
                {
                  transform: `translateY(${p.y}px)`,
                  left: p.depth * INSET,
                  right: p.depth * INSET,
                  height: lerp(tab, step + ROW_LAP, p.shape),
                  paddingBottom: lerp(TUCK, ROW_LAP, p.shape),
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
              {canReorder && (
                <span
                  className="kettu-queue__drag"
                  title={own('queueReorder.drag')}
                  aria-hidden
                  onPointerDown={(event) => grab(event, item.id, i)}
                  onPointerMove={(event) => {
                    const y = event.clientY
                    if (drag?.pointerId === event.pointerId) {
                      setDrag((now) => (now ? { ...now, y } : now))
                    }
                  }}
                  onPointerUp={(event) => release(event, true)}
                  onPointerCancel={(event) => release(event, false)}
                >
                  <Glyph icon={DragDropVerticalIcon} size={14} />
                </span>
              )}
              <span className="kettu-queue__n" aria-hidden>
                {at + 1}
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
              {(source || answeredAt !== undefined) && (
                <span className="kettu-queue__from" title={source || undefined}>
                  {source && <span className="flex-1 truncate">{source}</span>}
                  {answeredAt !== undefined && (
                    <span className="truncate tabular-nums" title={fullTime(answeredAt)}>
                      {sentTime(answeredAt)}
                    </span>
                  )}
                </span>
              )}
              {i === 0 && queuePaused && (
                <span className="kettu-queue__paused">
                  <span>{t('queue.paused')}</span>
                  <button type="button" className="kettu-queue__resume" onClick={resume}>
                    {t('queue.resume')}
                  </button>
                </span>
              )}
              <span className="kettu-queue__end">
                <span className="kettu-queue__count">
                  {t('queue.count', { count: n })}
                  <Glyph icon={ArrowUp01Icon} size={12} />
                </span>
                <span className="kettu-queue__actions">
                  {canSend && (
                    <QueueAction
                      label={t('queue.sendNow')}
                      tip={sendTip}
                      shortcut={sendKeys}
                      onClick={() => sendNow(item)}
                    >
                      <ReturnGlyph />
                    </QueueAction>
                  )}
                  {canEdit && (
                    <QueueAction label={t('queue.edit')} onClick={() => edit(item)}>
                      <Glyph icon={Undo03Icon} size={14} />
                    </QueueAction>
                  )}
                  {canReorder && (
                    <QueueMoveMenu
                      popoverId={popoverId}
                      index={i}
                      total={n}
                      open={menu === item.id}
                      onOpenChange={(next) => {
                        setMenu(next ? item.id : null)
                      }}
                      onMove={(action) => move(computeQueueMenuMove(ids, item.id, action), true)}
                    />
                  )}
                  <QueueAction label={t('queue.remove')} onClick={() => remove(item)}>
                    <Glyph icon={Cancel01Icon} size={14} />
                  </QueueAction>
                </span>
              </span>
            </div>
          )
          if (!cardTheme) return card
          const paused = i === 0 && queuePaused
          return (
            <ThemedQueueCard
              key={item.id}
              of={cardTheme}
              card={card}
              data={{
                number: i + 1,
                count: n,
                text: text || (attachments === 0 && !report ? t('queue.attachment') : ''),
                ...(source ? { from: source } : {}),
                paused,
                front: p.front > 0.5,
                shown: p.content,
                open,
                canSend,
                canEdit,
                words: {
                  attachments:
                    attachments > 0 ? t('queue.attachments', { count: attachments }) : '',
                  count: t('queue.count', { count: n }),
                  paused: t('queue.paused'),
                  resume: t('queue.resume'),
                },
              }}
              report={report && <QueueReportRow from={report} ended={report.ended} />}
              send={
                canSend
                  ? {
                      label: t('queue.sendNow'),
                      tip: [sendTip, sendKeys && formatShortcut(sendKeys)]
                        .filter(Boolean)
                        .join(' '),
                      onPress: () => sendNow(item),
                    }
                  : null
              }
              edit={
                canEdit
                  ? { label: t('queue.edit'), tip: t('queue.edit'), onPress: () => edit(item) }
                  : null
              }
              remove={{
                label: t('queue.remove'),
                tip: t('queue.remove'),
                onPress: () => remove(item),
              }}
              resume={paused ? { label: t('queue.resume'), onPress: resume } : null}
            />
          )
        })}
      </div>
      <span className="sr-only" role="status" aria-live="polite" aria-atomic="true">
        {announcement && <span key={announcement.seq}>{announcement.text}</span>}
      </span>
    </>
  )
}

/** The parts of a key press that say whether it moves a card. */
function pickKey(event: {
  key: string
  altKey: boolean
  metaKey: boolean
  ctrlKey: boolean
  shiftKey: boolean
  keyCode: number
}) {
  const { key, altKey, metaKey, ctrlKey, shiftKey, keyCode } = event
  return { key, altKey, metaKey, ctrlKey, shiftKey, keyCode }
}

/** Moves a card without dragging it: up or down as the cards show, or to the front. */
function QueueMoveMenu({
  popoverId,
  index,
  total,
  open,
  onOpenChange,
  onMove,
}: {
  popoverId: string
  index: number
  total: number
  open: boolean
  onOpenChange: (open: boolean) => void
  onMove: (action: QueueReorderAction) => void
}) {
  const { t } = useTranslation('yuyu')
  const label = t('queueReorder.moreActions')
  return (
    <DropdownMenu modal={false} open={open} onOpenChange={onOpenChange}>
      <DropdownMenuTrigger render={<button type="button" aria-label={label} title={label} />}>
        <Glyph icon={ArrowUpDownIcon} size={14} />
      </DropdownMenuTrigger>
      <DropdownMenuContent
        data-tray-popover=""
        data-queue-popover={popoverId}
        side="top"
        align="end"
        sideOffset={4}
        className="min-w-40"
      >
        <DropdownMenuItem disabled={index >= total - 1} onClick={() => onMove(ON_SCREEN.up)}>
          <Glyph icon={ArrowUp01Icon} size={14} />
          <span>{t('queueReorder.moveUp')}</span>
          <DropdownMenuShortcut>{formatShortcut('Alt+Up')}</DropdownMenuShortcut>
        </DropdownMenuItem>
        <DropdownMenuItem disabled={index === 0} onClick={() => onMove(ON_SCREEN.down)}>
          <Glyph icon={ArrowDown01Icon} size={14} />
          <span>{t('queueReorder.moveDown')}</span>
          <DropdownMenuShortcut>{formatShortcut('Alt+Down')}</DropdownMenuShortcut>
        </DropdownMenuItem>
        <DropdownMenuItem disabled={index === 0} onClick={() => onMove('front')}>
          <Glyph icon={ArrowDownDoubleIcon} size={14} />
          <span>{t('queueReorder.moveToFront')}</span>
        </DropdownMenuItem>
      </DropdownMenuContent>
    </DropdownMenu>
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
