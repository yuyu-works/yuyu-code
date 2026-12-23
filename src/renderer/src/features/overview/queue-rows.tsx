// The rows of one group of the review queue. Open messages stay however many there are, so a long
// group draws only the rows near the view.

import { useLayoutEffect, useRef, useState, type ReactNode } from 'react'
import type { OverviewDecisionGroup } from '@shared/home-inbox'
import { computeVirtualWindow, nextVirtualViewport } from '@shared/virtual-rows'
import { QUEUE_ROW_GAP, QUEUE_ROW_HEIGHT } from './queue-scroll'

/** A group up to this long draws all its rows. */
const WHOLE_ROWS = 40

export function QueueRows<T>({
  group,
  items,
  children,
}: {
  group: OverviewDecisionGroup
  items: readonly T[]
  /** Draws a row, which says its place in the group, as not all rows are in the page. */
  children: (item: T, index: number) => ReactNode
}) {
  const rows = useRef<HTMLDivElement>(null)
  const [view, setView] = useState({ top: 0, height: 0 })
  const count = items.length
  const whole = count <= WHOLE_ROWS

  const sync = (): void => {
    const list = rows.current
    const queue = list?.closest('.k-ov-queue-scroll')
    if (!list || !queue) return
    // Scrolled past, the group keeps its last rows drawn.
    const top = Math.min(queue.scrollTop - list.offsetTop, count * QUEUE_ROW_HEIGHT)
    setView((prev) => nextVirtualViewport(prev, top, queue.clientHeight, QUEUE_ROW_HEIGHT))
  }
  const syncRef = useRef(sync)
  // After every change of the queue as well: the groups above may have grown or shrunk.
  useLayoutEffect(() => {
    syncRef.current = sync
    if (!whole) sync()
  })
  useLayoutEffect(() => {
    const queue = rows.current?.closest('.k-ov-queue-scroll')
    if (whole || !queue) return
    const onView = (): void => syncRef.current()
    queue.addEventListener('scroll', onView, { passive: true })
    const observer = new ResizeObserver(onView)
    observer.observe(queue)
    return () => {
      queue.removeEventListener('scroll', onView)
      observer.disconnect()
    }
  }, [whole])

  const { first, last } = whole
    ? { first: 0, last: count }
    : computeVirtualWindow(view, count, QUEUE_ROW_HEIGHT)
  return (
    <div ref={rows} data-queue-rows={group} className="k-ov-q-rows">
      {/* Elements of their own hold the space of the rows not drawn: were it padding, the browser
          would not keep the view in place as messages come and go above it. */}
      {!whole && <div style={{ height: first * QUEUE_ROW_HEIGHT }} />}
      {items.slice(first, last).map((item, at) => children(item, first + at))}
      {/* The gap under a group's last row is no part of it. */}
      {last < count && (
        <div style={{ height: (count - last) * QUEUE_ROW_HEIGHT - QUEUE_ROW_GAP }} />
      )}
    </div>
  )
}
