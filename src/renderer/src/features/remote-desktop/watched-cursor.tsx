import type { Ref } from 'react'
import type { Platform } from '@shared/platform'
import type { RemoteDesktopCursorShape, RemoteDesktopDisplay } from '@shared/remote-desktop'
import { hotspots, type WatchedCursor } from './desktop-cursor'

// Standard shapes have no bitmap. The tip, fingertip or center is at the corresponding hotspot.
const glyphs: Record<RemoteDesktopCursorShape, [number, number, string]> = {
  arrow: [12, 18, 'M.5 .5V14L4 10.7 7 17.5 9.6 16.3 6.6 9.8H11.5Z'],
  pointingHand: [
    20,
    22,
    'M6.5 12V3.5a1.5 1.5 0 0 1 3 0V9a1.5 1.5 0 0 1 3 0v1a1.5 1.5 0 0 1 3 0v1.2a1.5 1.5 0 0 1 3 0V14c0 3.5-1.8 4.4-2 6.5H8c-.7-2.7-3.6-4.8-5.6-8.2-1.1-2 .9-3.1 2.4-1.8Z',
  ],
  ibeam: [
    14,
    20,
    'M3 1H5.5L7 2.1 8.5 1H11V3H9L8 3.8V16.2L9 17H11V19H8.5L7 17.9 5.5 19H3V17H5L6 16.2V3.8L5 3H3Z',
  ],
  crosshair: [18, 18, 'M8 .5H10V8H17.5V10H10V17.5H8V10H.5V8H8Z'],
  resizeHorizontal: [20, 14, 'M.5 7 6 1.5V6H14V1.5L19.5 7 14 12.5V8H6V12.5Z'],
  resizeVertical: [14, 20, 'M7 .5 12.5 6H8V14H12.5L7 19.5 1.5 14H6V6H1.5Z'],
}
const windowsArrow = 'M.5 .5V14.5L4 11 7 17.5 9.4 16.4 6.5 10H11.5Z'

function cursorScale(width?: number, display?: RemoteDesktopDisplay, frameWidth?: number) {
  const factor = display?.scaleFactor ?? 1
  const points = display?.width
    ? display.width / (Number.isFinite(factor) && factor > 0 ? factor : 1)
    : frameWidth
  if (!width || !points || points <= 0) return 1
  return Math.min(1.5, Math.max(5 / 6, width / points))
}

export function ViewerCursor({
  cursor,
  platform,
  width,
  display,
  frameWidth,
  ref,
}: {
  cursor: WatchedCursor
  platform?: Platform
  width?: number
  display?: RemoteDesktopDisplay
  frameWidth?: number
  ref?: Ref<HTMLSpanElement>
}) {
  const { picture, transform, shape } = cursor
  const [x, y] = hotspots[shape]
  const [w, h, path] = glyphs[shape]
  const windows = platform === 'win32'
  // Scale the art about its hotspot. The outer translation always addresses the full viewport.
  const style = {
    transformOrigin: `${picture?.hotX ?? x}px ${picture?.hotY ?? y}px`,
    transform: `scale(${cursorScale(width, display, frameWidth)})`,
  }
  return (
    <span ref={ref} className="k-rd-cursor" style={{ transform }} aria-hidden>
      {picture ? (
        <img
          alt=""
          width={picture.width}
          height={picture.height}
          style={style}
          src={`data:image/png;base64,${picture.png}`}
          draggable={false}
        />
      ) : (
        <svg
          width={w}
          height={h}
          viewBox={`0 0 ${w} ${h}`}
          style={style}
          fill={windows ? 'var(--canvas)' : 'var(--canvas-ink)'}
          stroke={windows ? 'var(--canvas-ink)' : 'var(--canvas)'}
          strokeWidth="1"
          strokeLinejoin="round"
          aria-hidden
        >
          <path d={windows && shape === 'arrow' ? windowsArrow : path} />
        </svg>
      )}
    </span>
  )
}
