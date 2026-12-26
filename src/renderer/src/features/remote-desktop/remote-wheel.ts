import type { Platform } from '@shared/platform'
import {
  normalizeRemoteDesktopCoords,
  type RemoteDesktopInputEvent,
  type RemoteDesktopKeyTracker,
  type RemoteDesktopModifierFlagsLike,
} from '@shared/remote-desktop'

export interface WheelPlatforms {
  local: Platform
  remote?: Platform
  zoom(): number
}

interface WheelSession extends WheelPlatforms {
  canZoom(): boolean
  keys: RemoteDesktopKeyTracker
  reconcile(flags: RemoteDesktopModifierFlagsLike): void
  send(event: RemoteDesktopInputEvent): void
}

/** Keep the latest pointer position and combine wheel deltas until the next frame. */
export function attachRemoteWheel(canvas: HTMLCanvasElement, session: WheelSession) {
  let point = { x: 0, y: 0 }
  let dx = 0
  let dy = 0
  let frame: number | undefined

  function flush(): void {
    frame = undefined
    if (dx || dy) session.send({ kind: 'wheel', deltaX: dx, deltaY: dy, ...point })
    dx = dy = 0
  }

  function stop(): void {
    if (frame !== undefined) cancelAnimationFrame(frame)
    frame = undefined
    dx = dy = 0
  }

  function finish(): void {
    if (frame === undefined) return
    cancelAnimationFrame(frame)
    flush()
  }

  function onWheel(event: WheelEvent): void {
    event.preventDefault()
    point = normalizeRemoteDesktopCoords(canvas.getBoundingClientRect(), event.clientX, event.clientY)
    dx += event.deltaX
    dy += event.deltaY
    if (frame === undefined) frame = requestAnimationFrame(flush)
  }

  canvas.addEventListener('wheel', onWheel, { passive: false })
  window.addEventListener('blur', stop)
  return {
    stop,
    finish,
    detach() {
      canvas.removeEventListener('wheel', onWheel)
      window.removeEventListener('blur', stop)
      stop()
    },
  }
}
