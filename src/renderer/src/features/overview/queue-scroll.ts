// Where the rows of the review queue are, for those that are not drawn too.

import type { OverviewDecisionGroup } from '@shared/home-inbox'
import { computeRevealRowScrollTop } from '@shared/virtual-rows'

/** The space under a row, and a row with it: `.k-ov-q-rows > .k-ov-q-row` in overview.css. */
export const QUEUE_ROW_GAP = 1
export const QUEUE_ROW_HEIGHT = 51 + QUEUE_ROW_GAP

/** Scrolls the queue just enough to show a row of a group, drawn or not. */
export function revealQueueRow(
  queue: HTMLElement,
  group: OverviewDecisionGroup,
  index: number,
): void {
  const rows = queue.querySelector<HTMLElement>(`[data-queue-rows="${group}"]`)
  if (!rows) return
  const top = computeRevealRowScrollTop({
    scrollTop: queue.scrollTop,
    clientHeight: queue.clientHeight,
    paddingTop: rows.offsetTop,
    paddingBottom: 0,
    index,
    rowHeight: QUEUE_ROW_HEIGHT,
  })
  if (top !== null) queue.scrollTop = top
}
