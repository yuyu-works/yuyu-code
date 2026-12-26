import type { Platform } from '@shared/platform'
import {
  normalizeRemoteDesktopCoords,
  type RemoteDesktopInputEvent,
  type RemoteDesktopKeyTracker,
  type RemoteDesktopModifierFlagsLike,
} from '@shared/remote-desktop'

const WHEEL_IDLE = 200
const ZOOM_IDLE = 150
const WINDOWS_STEP = 40
const PINCH_STEP = 10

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

type Turn = 'scroll' | 'pinch' | 'steps'

/** A turn belongs to one canvas and one kind of input, even across a modifier change mid-frame. */
export function attachRemoteWheel(canvas: HTMLCanvasElement, session: WheelSession) {
  const { remote, send, keys } = session
  let physicalCtrl = false
  let turn: Turn | null = null
  let borrowed: 'ControlLeft' | 'MetaLeft' | null = null
  let point = { x: 0, y: 0 }
  let dx = 0
  let dy = 0
  let frame: number | undefined
  let idle: ReturnType<typeof setTimeout> | undefined

  function zooming(): boolean {
    return turn === 'pinch'
  }

  function pressModifier(): void {
    if (borrowed || turn !== 'steps' || keys.has('ControlLeft') || keys.has('ControlRight')) return
    borrowed = 'ControlLeft'
    send({ kind: 'key', action: 'down', code: borrowed })
  }

  function flush(): void {
    frame = undefined
    if (zooming()) {
      const amount = Math.expm1(-dy / 100)
      dy = 0
      if (amount) send({ kind: 'zoom', phase: 'change', amount: Math.max(-0.9, Math.min(9, amount)), ...point })
      return
    }
    const deltaX = dx
    const units = turn === 'steps' ? Math.trunc(dy / PINCH_STEP) : dy
    dx = 0
    dy = turn === 'steps' ? dy - units * PINCH_STEP : 0
    if (!deltaX && !units) return
    pressModifier()
    send({ kind: 'wheel', deltaX, deltaY: turn === 'steps' ? units * WINDOWS_STEP : units, ...point })
  }

  function stop(): void {
    clearTimeout(idle)
    if (frame !== undefined) cancelAnimationFrame(frame)
    frame = undefined
    if (zooming()) send({ kind: 'zoom', phase: 'end', amount: 0, ...point })
    if (borrowed && keys.has(borrowed)) send({ kind: 'key', code: borrowed, action: 'up' })
    borrowed = null
    turn = null
    dx = dy = 0
  }

  // A quick key release or click may beat the animation frame. Preserve the input order.
  function finish(): void {
    if (frame !== undefined) {
      cancelAnimationFrame(frame)
      flush()
    }
    stop()
  }

  function kind(event: WheelEvent): Turn | null {
    if (event.ctrlKey && !physicalCtrl) {
      if (session.canZoom()) return 'pinch'
      return remote === 'win32' ? 'steps' : null
    }
    return 'scroll'
  }

  function onWheel(event: WheelEvent): void {
    event.preventDefault()
    const next = kind(event)
    if (turn !== next) finish()
    if (!next) return
    session.reconcile({
      ctrlKey: physicalCtrl && event.ctrlKey,
      metaKey: event.metaKey,
      altKey: event.altKey,
      shiftKey: event.shiftKey,
    })
    point = normalizeRemoteDesktopCoords(canvas.getBoundingClientRect(), event.clientX, event.clientY)
    const first = turn === null
    turn = next
    if (first && zooming()) send({ kind: 'zoom', phase: 'begin', amount: 0, ...point })
    if (turn === 'scroll') dx += event.deltaX
    dy += event.deltaY
    if (frame === undefined) frame = requestAnimationFrame(flush)
    clearTimeout(idle)
    idle = setTimeout(finish, zooming() ? ZOOM_IDLE : WHEEL_IDLE)
  }

  function modifier(event: KeyboardEvent | PointerEvent): void {
    physicalCtrl = event.ctrlKey
  }
  function blur(): void {
    physicalCtrl = false
    stop()
  }
  canvas.addEventListener('wheel', onWheel, { passive: false })
  window.addEventListener('keydown', modifier, true)
  window.addEventListener('keyup', modifier, true)
  window.addEventListener('pointermove', modifier, { capture: true, passive: true })
  window.addEventListener('pointerdown', finish, true)
  window.addEventListener('blur', blur)
  return {
    stop,
    finish,
    detach() {
      canvas.removeEventListener('wheel', onWheel)
      window.removeEventListener('keydown', modifier, true)
      window.removeEventListener('keyup', modifier, true)
      window.removeEventListener('pointermove', modifier, true)
      window.removeEventListener('pointerdown', finish, true)
      window.removeEventListener('blur', blur)
      stop()
    },
  }
}
