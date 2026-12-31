import { useState, type ReactNode } from 'react'
import { computeVirtualWindow, nextVirtualViewport } from '@shared/virtual-rows'
import { useUiScale } from '@renderer/lib/ui-scale'

/** Match the scroll limit, sticky header and rows in usage.css. */
const HEIGHT = 360
const HEADER = 22
const ROW = 26
const OVERSCAN = 2

/** Keep the native table and its shared column widths, with padding for offscreen rows. */
export function BreakdownTable({
  count,
  columns,
  expanded,
  header,
  children,
}: {
  count: number
  columns: number
  expanded: boolean
  header: ReactNode
  children: (index: number) => ReactNode
}) {
  const scale = useUiScale()
  const rowHeight = ROW * scale
  const height = HEIGHT - HEADER * scale
  const [viewport, setViewport] = useState({ top: 0, height })
  const { first, last, offsetY } = computeVirtualWindow(
    { top: viewport.top, height },
    count,
    rowHeight,
    OVERSCAN,
  )
  return (
    <div
      className="k-u-bd__scroll"
      data-expanded={expanded || undefined}
      onScroll={(event) => {
        const top = event.currentTarget.scrollTop
        setViewport((prev) => nextVirtualViewport(prev, top, height, rowHeight, OVERSCAN))
      }}
    >
      <table className="k-u-bd__table" data-cols={columns} aria-rowcount={count + 1}>
        <thead>
          <tr aria-rowindex={1}>{header}</tr>
        </thead>
        <tbody style={{ paddingTop: offsetY, paddingBottom: (count - last) * rowHeight }}>
          {Array.from({ length: last - first }, (_, i) => children(first + i))}
        </tbody>
      </table>
    </div>
  )
}
