import { useCallback, useEffect, useMemo, useState } from 'react'
import { buildItems, replyKeys, type Item, type TurnStepChild } from './thread-items'

/** Remaining unrendered items below which an upward scroll silently prefetches the next page. */
export const PREFETCH_ITEMS = 8

export function firstEntryOf(item: Item | undefined): string | null {
  if (item?.type === 'entry') return item.id
  return item?.type === 'run' || item?.type === 'group' || item?.type === 'turn_steps'
    ? (item.ids[0] ?? null)
    : null
}

export function entryFrom(items: readonly Item[], index: number): string | null {
  for (let i = Math.max(0, index); i < items.length; i++) {
    const id = firstEntryOf(items[i])
    if (id !== null) return id
  }
  return null
}

export interface ThreadItemsBuild {
  order: string[]
  signature: string
  live: boolean
  autoCollapse: boolean
  gapIndex: number | null
  items: Item[]
  replies: (string | null)[]
  prependDelta: number
}

const lastBuildBySession = new Map<string, ThreadItemsBuild>()

/** Reuses existing suffix `Item` references verbatim when older entries prepend ahead of an unchanged tail. */
export function buildItemsIncremental(
  prev: ThreadItemsBuild | null,
  order: string[],
  signature: string,
  live: boolean,
  autoCollapse: boolean,
  gapIndex: number | null,
): ThreadItemsBuild {
  const base = { order, signature, live, autoCollapse, gapIndex }
  const sameFlags =
    prev !== null &&
    prev.live === live &&
    prev.autoCollapse === autoCollapse &&
    prev.gapIndex === gapIndex
  if (sameFlags && prev.order === order && prev.signature === signature) return prev
  const delta = sameFlags && gapIndex === null ? order.length - prev.order.length : -1
  const canPrepend =
    delta > 0 &&
    prev!.order.length > 0 &&
    signature.length === prev!.signature.length + delta &&
    signature.endsWith(prev!.signature) &&
    prev!.order.every((id, i) => order[delta + i] === id)
  if (canPrepend) {
    const splitOrder = prev!.signature.indexOf('u')
    const boundaryId = splitOrder >= 0 ? prev!.order[splitOrder] : undefined
    const splitItem =
      boundaryId === undefined
        ? -1
        : prev!.items.findIndex(
            (it) => it.type === 'entry' && it.id === boundaryId && it.turnStart && it.char === 'u',
          )
    if (splitItem >= 0) {
      const cut = delta + splitOrder
      const raw = buildItems(
        order.slice(0, cut),
        signature.slice(0, cut),
        false,
        autoCollapse,
        null,
      )
      const last = raw.at(-1)
      const prefix =
        last?.type === 'reply' && last.latest
          ? [...raw.slice(0, -1), { ...last, latest: false }]
          : raw
      const items = [...prefix, ...(splitItem === 0 ? prev!.items : prev!.items.slice(splitItem))]
      const replies = [
        ...replyKeys(prefix),
        ...(splitItem === 0 ? prev!.replies : prev!.replies.slice(splitItem)),
      ]
      return { ...base, items, replies, prependDelta: prefix.length - splitItem }
    }
  }
  const items = buildItems(order, signature, live, autoCollapse, gapIndex)
  return { ...base, items, replies: replyKeys(items), prependDelta: 0 }
}

export function useIncrementalThreadItems(
  sessionId: string,
  order: string[],
  signature: string,
  live: boolean,
  autoCollapseAfterTurn: boolean,
  gapIndex: number | null,
): ThreadItemsBuild {
  useEffect(() => () => void lastBuildBySession.delete(sessionId), [sessionId])
  return useMemo(() => {
    const next = buildItemsIncremental(
      lastBuildBySession.get(sessionId) ?? null,
      order,
      signature,
      live,
      autoCollapseAfterTurn,
      gapIndex,
    )
    lastBuildBySession.delete(sessionId)
    lastBuildBySession.set(sessionId, next)
    if (lastBuildBySession.size > 16)
      lastBuildBySession.delete(lastBuildBySession.keys().next().value!)
    return next
  }, [sessionId, order, signature, live, autoCollapseAfterTurn, gapIndex])
}

/** O(1)-indexed anchor for the first rendered item so prepending older pages never shifts visible rows. */
export function useShownFrom(
  items: readonly Item[],
  order: readonly string[],
  first: number,
  defaultStart: number,
): { shownFrom: number; showFrom: (index: number) => void } {
  const [from, setFrom] = useState(() => entryFrom(items, Math.min(first, defaultStart)))
  const firstEntryIndex = useMemo(() => {
    const map = new Map<string, number>()
    for (let i = 0; i < items.length; i++) {
      const id = firstEntryOf(items[i])
      if (id !== null && !map.has(id)) map.set(id, i)
    }
    return map
  }, [items])
  const shownFrom = useMemo(() => {
    if (from === null) return defaultStart
    const direct = firstEntryIndex.get(from)
    if (direct !== undefined) return direct
    const start = order.indexOf(from)
    if (start < 0) return defaultStart
    let cursor = 0
    for (let i = 0; i < items.length; i++) {
      const id = firstEntryOf(items[i])
      if (id === null) continue
      const pos = order.indexOf(id, cursor)
      if (pos >= 0 && (cursor = pos) >= start) return i
    }
    return items.length
  }, [from, firstEntryIndex, order, items, defaultStart])
  return {
    shownFrom,
    showFrom: useCallback((index: number) => setFrom(entryFrom(items, index)), [items]),
  }
}

/** Shifts a virtualized window range to track the same items after a prepend in O(1) when possible. */
export function shiftWindowOnItemsChange<
  T extends { items: readonly Item[]; start: number; end: number },
>(w: T, nextItems: readonly Item[], prependDelta: number): T {
  if (w.items === nextItems) return w
  const first = w.items[w.start]
  if (!first || nextItems[w.start]?.key === first.key) return { ...w, items: nextItems }
  const hinted = w.start + prependDelta
  if (prependDelta > 0 && nextItems[hinted]?.key === first.key)
    return { ...w, items: nextItems, start: hinted, end: w.end + prependDelta }
  const start = nextItems.findIndex((item) => item.key === first.key)
  return start < 0
    ? { ...w, items: nextItems }
    : { ...w, items: nextItems, start, end: w.end + start - w.start }
}

/** Whether upward scrolling is close enough to the loaded start to silently prefetch the next page. */
export function shouldPrefetchOlder(
  view: Pick<HTMLElement, 'scrollTop' | 'clientHeight'> | null,
  eligible: boolean,
  shownFrom: number,
): boolean {
  return (
    eligible &&
    view !== null &&
    shownFrom >= 0 &&
    shownFrom <= PREFETCH_ITEMS &&
    view.scrollTop < Math.min(view.clientHeight * 1.2, 1080)
  )
}

/** Computes the mounted window update when prepending `MORE_ITEMS` during upward scroll. */
export function planShowMoreWindow(
  curWin: { start: number; end: number } | null,
  nextFrom: number,
  totalItems: number,
  hardCapMounted: number,
  canSlideWindow: boolean,
): { start: number; end: number; measureBeforeEvict: boolean } | null {
  const ceiling = hardCapMounted + 32
  const evictEnd = Math.min(totalItems - 1, nextFrom + hardCapMounted - 1)
  if (curWin) {
    if (nextFrom >= curWin.start) return null
    const evict = canSlideWindow && curWin.end - nextFrom + 1 > ceiling
    return { start: nextFrom, end: evict ? evictEnd : curWin.end, measureBeforeEvict: evict }
  }
  return canSlideWindow && totalItems - nextFrom > ceiling
    ? { start: nextFrom, end: evictEnd, measureBeforeEvict: true }
    : null
}

const sameStr = (a: readonly string[], b: readonly string[]): boolean =>
  a === b || (a.length === b.length && a.every((v, i) => v === b[i]))

const sameChildren = (a: readonly TurnStepChild[], b: readonly TurnStepChild[]): boolean =>
  a === b ||
  (a.length === b.length &&
    a.every((ca, i) => {
      const cb = b[i]!
      if (ca.type !== cb.type || ca.key !== cb.key) return false
      return ca.type === 'run' && cb.type === 'run'
        ? ca.signature === cb.signature && sameStr(ca.ids, cb.ids)
        : ca.type === 'entry' && cb.type === 'entry' && ca.id === cb.id && ca.char === cb.char
    }))

export function sameItem(a: Item, b: Item): boolean {
  if (a === b) return true
  if (a.type !== b.type || a.key !== b.key) return false
  if (a.type === 'entry') {
    const o = b as Extract<Item, { type: 'entry' }>
    return a.id === o.id && a.endId === o.endId && a.turnStart === o.turnStart && a.char === o.char
  }
  if (a.type === 'run') {
    const o = b as Extract<Item, { type: 'run' }>
    return a.signature === o.signature && sameStr(a.ids, o.ids)
  }
  if (a.type === 'turn_steps') {
    const o = b as Extract<Item, { type: 'turn_steps' }>
    return sameStr(a.ids, o.ids) && sameChildren(a.items, o.items)
  }
  if (a.type === 'group') return sameStr(a.ids, (b as Extract<Item, { type: 'group' }>).ids)
  if (a.type === 'reply') {
    const o = b as Extract<Item, { type: 'reply' }>
    return (
      a.endId === o.endId &&
      a.latest === o.latest &&
      sameStr(a.agentIds, o.agentIds) &&
      sameStr(a.toolIds, o.toolIds)
    )
  }
  return a.type === 'status'
    ? a.afterSent === (b as Extract<Item, { type: 'status' }>).afterSent
    : true
}
