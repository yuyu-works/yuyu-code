import type { HostParams, HostResult } from '@shared/agent-host'
import type { HostConnection, HostStatus } from '@shared/remote/hosts'
import { QUEUE_REORDER_FEATURE } from '@shared/remote/protocol'
import { isPointWithinSortableDropBounds, type SortableRect } from '@shared/sidebar-sortable'
import { errorMessage, host } from '@renderer/lib/host'
import { isWeb } from '@renderer/lib/platform'
import { useHostsStore } from '@renderer/stores/hosts'
import { useWebHostStore } from '@renderer/stores/web-host'

export type QueueReorderAction = 'up' | 'down' | 'front'

export type QueueMoveRevertReason = 'rejected' | 'error'

export interface QueueMovePlan {
  itemId: string
  beforeItemId: string | null
  toIndex: number
}

export interface QueueDropSlot extends QueueMovePlan {
  targetItemId: string
  position: 'before' | 'after'
}

export interface QueueRowRect {
  id: string
  top: number
  bottom: number
  height: number
}

export interface QueueReorderKeyEvent {
  key: string
  altKey: boolean
  metaKey: boolean
  ctrlKey: boolean
  shiftKey: boolean
  isComposing?: boolean
  keyCode?: number
}

export type MoveQueuedRpc = (
  params: HostParams<'sessions.moveQueued'>,
) => Promise<HostResult<'sessions.moveQueued'>>

export interface OptimisticQueueState {
  sessionId: string
  /** Server order snapshot recorded when the latest move settled, used to drop optimistic state once the host push arrives. */
  baseIds: string | null
  order: string[]
  token: number
  /** True while the latest reorder RPC is still in flight, so earlier host pushes cannot snap the list back. */
  inFlight: boolean
}

export interface ActiveQueueDragState {
  draggingId: string | null
  dropTarget: QueueDropSlot | null
}

export interface MovedQueueHighlight {
  sessionId: string
  itemId: string
  seq: number
  token: number
}

/**
 * Identifies dnd-kit's built-in DOM Accessibility plugin without relying on function names that
 * minification can mangle. Queue reorder is pointer-only on the drag handle and provides its own
 * localized keyboard shortcuts, menu, and aria-live announcements, so dnd-kit's English live
 * region and Space-bar instructions are filtered out.
 */
export function isDndAccessibilityPlugin(entry: unknown): boolean {
  const ctor =
    typeof entry === 'function'
      ? entry
      : entry && typeof entry === 'object' && 'plugin' in entry
        ? (entry as { plugin?: unknown }).plugin
        : null
  if (typeof ctor !== 'function') return false
  const source = Function.prototype.toString.call(ctor)
  return source.includes('aria-describedby') && source.includes('aria-roledescription')
}

/**
 * Resolves the 0-based index displayed inside the drag overlay pill: shows the live landing slot
 * number while hovering a valid insertion slot, falling back to the dragged item's current index.
 */
export function resolveDragOverlayIndex(
  draggedIndex: number,
  dropTarget: QueueDropSlot | null,
): number {
  return dropTarget ? dropTarget.toIndex : draggedIndex
}

/**
 * Computes FLIP vertical translation offsets (`fromTop - nextTop`) for rows whose content-relative
 * Y position changed after a reorder. For pointer drops, `dropOrigin` lets the landed row glide
 * from the overlay's release point instead of its pre-drag slot.
 */
export function computeQueueSettleOffsets(params: {
  prevTops: ReadonlyMap<string, number>
  nextTops: ReadonlyMap<string, number>
  dropOrigin?: { itemId: string; top: number } | null
}): Map<string, number> {
  const { prevTops, nextTops, dropOrigin } = params
  const offsets = new Map<string, number>()
  for (const [id, nextTop] of nextTops) {
    const fromTop = dropOrigin && dropOrigin.itemId === id ? dropOrigin.top : prevTops.get(id)
    if (fromTop === undefined) continue
    const deltaY = fromTop - nextTop
    if (Math.abs(deltaY) < 0.5) continue
    offsets.set(id, deltaY)
  }
  return offsets
}

/** Stable sequence key for comparing a queue's item order across server pushes. */
export function queueIdsKey(queue: readonly { id: string }[]): string {
  return queue.map((item) => item.id).join('\0')
}

/**
 * Reconciles the post-move row highlight against the current session, list visibility, and queue.
 * Keeps the highlight alive across the host's confirmation push, clearing it only when switching
 * sessions, closing/disabling reorder, or removing the moved item.
 */
export function reconcileMovedHighlight(
  highlight: MovedQueueHighlight | null,
  sessionId: string,
  ids: readonly string[],
  visible: boolean,
): MovedQueueHighlight | null {
  if (!highlight || !visible) return null
  if (highlight.sessionId !== sessionId || ids.length < 2 || !ids.includes(highlight.itemId)) {
    return null
  }
  return highlight
}

/**
 * Returns true only when `prevIds` and `nextIds` contain the exact same items in a different order.
 * Dispatches, removals, and newly queued items return false so settle animations never fire when
 * the list merely grows or shrinks.
 */
export function isQueueReorderOnly(
  prevIds: readonly string[],
  nextIds: readonly string[],
): boolean {
  if (prevIds.length !== nextIds.length || prevIds.length < 2) return false
  let orderChanged = false
  const prevCounts = new Map<string, number>()
  for (let i = 0; i < prevIds.length; i += 1) {
    const id = prevIds[i]!
    if (id !== nextIds[i]) orderChanged = true
    prevCounts.set(id, (prevCounts.get(id) ?? 0) + 1)
  }
  if (!orderChanged) return false
  for (const id of nextIds) {
    const remaining = prevCounts.get(id) ?? 0
    if (remaining <= 0) return false
    prevCounts.set(id, remaining - 1)
  }
  return true
}

/**
 * Reconciles stored optimistic state against the latest `(sessionId, serverIds)`.
 * While the latest move is still in flight, keeps the optimistic order across earlier host pushes
 * (preventing snap-back and lost presses on slow remote hosts). Once settled, returns `null` as
 * soon as the session changes or the host queue moves off `baseIds`, ensuring an earlier
 * optimistic reorder cannot resurrect if the queue later returns to that prior order.
 */
export function reconcileOptimisticState(
  optimistic: OptimisticQueueState | null,
  sessionId: string,
  serverIds: string,
): OptimisticQueueState | null {
  if (!optimistic) return null
  if (optimistic.sessionId !== sessionId) return null
  if (optimistic.inFlight) return optimistic
  if (optimistic.baseIds !== serverIds) return null
  return optimistic
}

/**
 * Marks `token` as settled after the host confirms `{ moved: true }`.
 * Ignores stale completions when a newer move is already active. Clears optimistic state
 * immediately if the latest server queue already matches the projected order; otherwise arms
 * `baseIds` so the next host push clears it permanently.
 */
export function settleOptimisticState<T extends { id: string }>(
  optimistic: OptimisticQueueState | null,
  token: number,
  serverQueue: readonly T[],
): OptimisticQueueState | null {
  if (!optimistic || optimistic.token !== token) return optimistic
  const serverIds = queueIdsKey(serverQueue)
  const projected = reconcileOptimisticQueue(serverQueue, optimistic.order)
  if (queueIdsKey(projected) === serverIds) return null
  return {
    ...optimistic,
    inFlight: false,
    baseIds: serverIds,
  }
}

/**
 * Reconciles the open row reorder menu ID against live queue IDs and reorder availability.
 * Clears the open menu when reordering turns off (e.g. queue shrinks to one item or capability is
 * lost) or when the row that owned the menu is sent or removed.
 */
export function reconcileOpenQueueMenuId(
  openMenuId: string | null,
  ids: readonly string[],
  canReorder: boolean,
): string | null {
  if (!openMenuId || !canReorder || ids.length < 2 || !ids.includes(openMenuId)) {
    return null
  }
  return openMenuId
}

export interface QueuePopoverElementLike {
  getAttribute(name: string): string | null
}

export interface QueueFocusNodeLike {
  closest?: (selector: string) => QueuePopoverElementLike | null
  parentElement?: { closest: (selector: string) => QueuePopoverElementLike | null } | null
}

export interface QueueFocusContainerLike<TNode = Node> {
  contains(node: TNode | null): boolean
}

/**
 * Whether `node` is inside the queue container or a portaled `[data-tray-popover]` owned by this
 * queue. Used on unmount so draining a queue while a row menu is open still hands focus back to
 * the composer instead of dropping it to `document.body`, and by `QueueList` pointer/blur guards.
 */
export function isFocusWithinQueue<TNode extends QueueFocusNodeLike = Node>(
  root: QueueFocusContainerLike<TNode> | null,
  node: TNode | null,
  popoverOwnerId?: string,
): boolean {
  if (!node) return false
  if (root?.contains(node)) return true
  const popover =
    typeof node.closest === 'function'
      ? node.closest('[data-tray-popover]')
      : (node.parentElement?.closest('[data-tray-popover]') ?? null)
  if (!popover) return false
  if (popoverOwnerId === undefined) return true
  return popover.getAttribute('data-queue-popover') === popoverOwnerId
}

/**
 * Updates whether the queue list owns focus when a portaled row menu opens or closes.
 * Opening a menu marks the list as owning focus even on WebKit/Safari where clicking a `<button>`
 * trigger does not focus the button inside the list. Closing due to `focus-out` (such as pressing
 * `Tab` or `Shift+Tab` out of the portaled popover) clears the flag; if the target that receives
 * focus afterward is still inside the list, `listRef`'s `onFocusCapture` restores it to `true`.
 */
export function nextQueueListFocusAfterMenuChange(
  hadFocusInList: boolean,
  nextOpen: boolean,
  reason?: string,
): boolean {
  if (nextOpen) return true
  if (reason === 'focus-out') return false
  return hadFocusInList
}

/**
 * Reconciles active drag state (`draggingId`, `dropTarget`) against live queue IDs.
 * Clears drag state immediately if fewer than two items remain or the dragged item was removed,
 * and otherwise re-resolves `dropTarget` against `ids` so sibling removals or reorders keep
 * `beforeItemId` aligned with the painted insertion slot (or clear a now-invalid/no-op slot).
 */
export function reconcileActiveDrag(
  ids: readonly string[],
  draggingId: string | null,
  dropTarget: QueueDropSlot | null,
): ActiveQueueDragState {
  if (!draggingId || ids.length < 2 || !ids.includes(draggingId)) {
    return { draggingId: null, dropTarget: null }
  }
  if (!dropTarget) {
    return { draggingId, dropTarget: null }
  }
  const nextDrop = resolveQueueDropPlan(
    ids,
    draggingId,
    dropTarget.targetItemId,
    dropTarget.position,
  )
  return { draggingId, dropTarget: nextDrop }
}

/** Whether a single host connection is online and advertises `QUEUE_REORDER_FEATURE`. */
export function hostConnectionSupportsQueueReorder(
  connection: HostConnection | null | undefined,
): boolean {
  return (
    connection?.state === 'online' && connection.features?.includes(QUEUE_REORDER_FEATURE) === true
  )
}

/**
 * Whether `hostId` supports `sessions.moveQueued`.
 * Desktop local host (`hostId === null` outside the web client) supports it directly; the web
 * client checks `useWebHostStore` and remote hosts check `useHostsStore` online `features`.
 */
export function hostSupportsQueueReorder(
  hostId: string | null,
  options?: {
    isWeb?: boolean
    webConnection?: HostConnection | null
    hosts?: readonly HostStatus[] | null
  },
): boolean {
  const webClient = options?.isWeb ?? isWeb
  if (hostId === null) {
    if (!webClient) return true
    const conn =
      options && 'webConnection' in options
        ? options.webConnection
        : useWebHostStore.getState().host?.connection
    return hostConnectionSupportsQueueReorder(conn)
  }
  const hosts =
    options && 'hosts' in options ? options.hosts : useHostsStore.getState().status?.hosts
  const match = hosts?.find((entry) => entry.id === hostId)
  return hostConnectionSupportsQueueReorder(match?.connection)
}

/** Reactive subscription to whether `hostId` supports reordering queued messages. */
export function useHostSupportsQueueReorder(hostId: string | null): boolean {
  const webSupports = useWebHostStore((state) => {
    if (!isWeb || hostId !== null) return false
    return hostConnectionSupportsQueueReorder(state.host?.connection)
  })
  const remoteSupports = useHostsStore((state) => {
    if (hostId === null) return false
    const match = state.status?.hosts?.find((entry) => entry.id === hostId)
    return hostConnectionSupportsQueueReorder(match?.connection)
  })
  if (hostId === null) return isWeb ? webSupports : true
  return remoteSupports
}

/**
 * Translates moving `itemId` to 0-based `targetIndex` in `ids` into the `sessions.moveQueued`
 * anchor (`beforeItemId`, or `null` for end of queue), or `null` when out of bounds or a no-op.
 */
export function computeQueueMoveBeforeId(
  ids: readonly string[],
  itemId: string,
  targetIndex: number,
): QueueMovePlan | null {
  if (ids.length < 2 || !Number.isInteger(targetIndex)) return null
  const fromIndex = ids.indexOf(itemId)
  if (fromIndex < 0 || targetIndex < 0 || targetIndex >= ids.length || fromIndex === targetIndex) {
    return null
  }
  const rest = ids.filter((id) => id !== itemId)
  const beforeItemId = rest[targetIndex] ?? null
  return { itemId, beforeItemId, toIndex: targetIndex }
}

/**
 * Resolves dropping `draggedId` before or after `targetId` into a `sessions.moveQueued` anchor.
 * Returns `null` when dropping onto a no-op slot adjacent to `draggedId`.
 */
export function resolveQueueDropPlan(
  ids: readonly string[],
  draggedId: string,
  targetId: string,
  position: 'before' | 'after',
): QueueDropSlot | null {
  if (ids.length < 2) return null
  const fromIndex = ids.indexOf(draggedId)
  const targetIndex = ids.indexOf(targetId)
  if (fromIndex < 0 || targetIndex < 0) return null
  const insertSlot = position === 'before' ? targetIndex : targetIndex + 1
  if (insertSlot === fromIndex || insertSlot === fromIndex + 1) return null
  const beforeItemId = insertSlot < ids.length ? ids[insertSlot]! : null
  const toIndex = insertSlot > fromIndex ? insertSlot - 1 : insertSlot
  return {
    itemId: draggedId,
    beforeItemId,
    toIndex,
    targetItemId: targetId,
    position,
  }
}

/**
 * Resolves the active insertion slot for a pointer position over the rendered queue rows, or
 * `null` when the pointer is outside the drop bounds or over a no-op slot.
 */
export function resolveQueueDropAtPoint(params: {
  ids: readonly string[]
  draggedId: string
  point: { x: number; y: number }
  listRect: SortableRect | null
  rows: readonly QueueRowRect[]
}): QueueDropSlot | null {
  const { ids, draggedId, point, listRect, rows } = params
  if (rows.length < 2) return null
  if (!isPointWithinSortableDropBounds({ point, listRect, isPointerEvent: true })) {
    return null
  }
  let targetId = rows[rows.length - 1]!.id
  let position: 'before' | 'after' = 'after'
  for (const row of rows) {
    const midY = row.top + row.height / 2
    if (point.y < midY) {
      targetId = row.id
      position = 'before'
      break
    }
    targetId = row.id
    position = 'after'
  }
  return resolveQueueDropPlan(ids, draggedId, targetId, position)
}

/** Resolves a row menu reorder action (`up`, `down`, `front`) into a move plan, or `null`. */
export function computeQueueMenuMove(
  ids: readonly string[],
  itemId: string,
  action: QueueReorderAction,
): QueueMovePlan | null {
  const fromIndex = ids.indexOf(itemId)
  if (fromIndex < 0 || ids.length < 2) return null
  const targetIndex = action === 'up' ? fromIndex - 1 : action === 'down' ? fromIndex + 1 : 0
  return computeQueueMoveBeforeId(ids, itemId, targetIndex)
}

/**
 * Recognizes Option+Up/Down (macOS) and Alt+Up/Down (Windows/Linux) for reordering the focused
 * queued row. Returns `null` for plain arrows or unrelated modifier combinations.
 */
export function resolveQueueReorderShortcut(event: QueueReorderKeyEvent): 'up' | 'down' | null {
  if (!event.altKey || event.metaKey || event.ctrlKey || event.shiftKey) return null
  if (event.isComposing || event.keyCode === 229) return null
  if (event.key === 'ArrowUp') return 'up'
  if (event.key === 'ArrowDown') return 'down'
  return null
}

/**
 * Applies a `sessions.moveQueued` anchor optimistically to a queue snapshot using the same rules
 * as the host: missing items, self-anchors, or unchanged order return `null`.
 */
export function applyQueueMove<T extends { id: string }>(
  queue: readonly T[],
  itemId: string,
  beforeItemId: string | null,
): { queue: T[]; toIndex: number } | null {
  const fromIndex = queue.findIndex((item) => item.id === itemId)
  if (fromIndex < 0 || beforeItemId === itemId) return null
  if (beforeItemId !== null && !queue.some((item) => item.id === beforeItemId)) return null
  const moved = queue[fromIndex]!
  const rest = queue.filter((item) => item.id !== itemId)
  const toIndex =
    beforeItemId === null ? rest.length : rest.findIndex((item) => item.id === beforeItemId)
  if (toIndex < 0) return null
  const next = [...rest]
  next.splice(toIndex, 0, moved)
  if (next.every((item, index) => item.id === queue[index]?.id)) return null
  return { queue: next, toIndex }
}

/**
 * Projects an optimistic ID order over the latest server queue without resurrecting removed items
 * or hiding newly enqueued ones.
 */
export function reconcileOptimisticQueue<T extends { id: string }>(
  serverQueue: readonly T[],
  optimisticOrder: readonly string[] | null,
): T[] {
  if (!optimisticOrder || optimisticOrder.length === 0) return [...serverQueue]
  const byId = new Map<string, T>()
  for (const item of serverQueue) byId.set(item.id, item)
  const seen = new Set<string>()
  const out: T[] = []
  for (const id of optimisticOrder) {
    const item = byId.get(id)
    if (!item || seen.has(id)) continue
    seen.add(id)
    out.push(item)
  }
  for (const item of serverQueue) {
    if (!seen.has(item.id)) out.push(item)
  }
  return out
}

/**
 * Dispatches `sessions.moveQueued`. A `{ moved: false }` result silently clears the optimistic
 * order without surfacing an error, letting the host's pushed queue win; transport/host errors
 * revert and surface via `onError`.
 */
export async function runQueueMove(options: {
  sessionId: string
  itemId: string
  beforeItemId: string | null
  moveQueued?: MoveQueuedRpc
  onSettled?: () => void
  onRevert: (reason: QueueMoveRevertReason) => void
  onError: (message: string) => void
}): Promise<boolean> {
  const call: MoveQueuedRpc =
    options.moveQueued ?? ((params) => host('sessions.moveQueued', params))
  try {
    const result = await call({
      sessionId: options.sessionId,
      itemId: options.itemId,
      beforeItemId: options.beforeItemId,
    })
    if (!result.moved) {
      options.onRevert('rejected')
      return false
    }
    options.onSettled?.()
    return true
  } catch (error: unknown) {
    options.onRevert('error')
    options.onError(errorMessage(error))
    return false
  }
}
