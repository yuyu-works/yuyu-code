import type { HostParams, HostResult } from '@shared/agent-host'
import type { HostConnection, HostStatus } from '@shared/remote/hosts'
import { QUEUE_REORDER_FEATURE } from '@shared/remote/protocol'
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

/** Stable sequence key for comparing a queue's item order across server pushes. */
export function queueIdsKey(queue: readonly { id: string }[]): string {
  return queue.map((item) => item.id).join('\0')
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
 * the composer instead of dropping it to `document.body`.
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

/** The place item `index` shows in while the one at `from` is held over `to`. */
export function queueIndexWhileDragging(index: number, from: number, to: number): number {
  if (index === from) return to
  if (from < index && index <= to) return index - 1
  if (to <= index && index < from) return index + 1
  return index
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
