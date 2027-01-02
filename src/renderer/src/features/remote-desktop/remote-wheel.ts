import type { Platform } from '@shared/platform'
import {
  normalizeRemoteDesktopCoords,
  repeatedRemoteDesktopModifier,
  type RemoteDesktopInputEvent,
  type RemoteDesktopKeyTracker,
  type RemoteDesktopModifierFlagsLike,
} from '@shared/remote-desktop'
import { wheelNotches } from '@renderer/app/wheel-zoom'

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
  canScroll(): boolean
  canZoom(): boolean
  keys: RemoteDesktopKeyTracker
  reconcile(flags: RemoteDesktopModifierFlagsLike): void
  send(event: RemoteDesktopInputEvent): void
}

type Turn = 'scroll' | 'ctrl' | 'cmd' | 'pinch' | 'steps' | 'ctrlZoom'

/** A turn belongs to one canvas and one kind of input, even across a modifier change mid-frame. */
export function attachRemoteWheel(canvas: HTMLCanvasElement, session: WheelSession) {
  const { local, remote, send, keys } = session
  const owner = canvas.ownerDocument?.defaultView ?? window
  let physicalCtrl = false
  let plainGlide = false
  let turn: Turn | null = null
  let borrowed: 'ControlLeft' | 'MetaLeft' | null = null
  let point = { x: 0, y: 0 }
  let dx = 0
  let dy = 0
  let frame: number | undefined
  let idle: ReturnType<typeof setTimeout> | undefined

  function zooming(): boolean {
    return turn === 'pinch' || turn === 'ctrlZoom'
  }

  function pressModifier(): void {
    if (borrowed || turn === 'scroll') return
    const code = turn === 'cmd' && remote !== 'win32' ? 'Meta' : 'Control'
    if (keys.has(`${code}Left`) || keys.has(`${code}Right`)) return
    borrowed = code === 'Control' ? 'ControlLeft' : 'MetaLeft'
    // No DOM modifier flags: a borrowed Ctrl may come from Cmd or a pinch with no Ctrl held.
    send({ kind: 'key', action: 'down', code: borrowed })
  }

  function flush(): void {
    frame = undefined
    if (zooming()) {
      const amount = turn === 'pinch' ? Math.expm1(-dy / 100) : dy
      dy = 0
      if (amount)
        send({
          kind: 'zoom',
          phase: 'change',
          amount: Math.max(-0.9, Math.min(9, amount)),
          ...point,
        })
      return
    }
    const deltaX = Math.trunc(dx)
    const step = turn === 'steps' ? PINCH_STEP : 1
    const units = Math.trunc(dy / step)
    dx -= deltaX
    dy -= units * step
    if (!deltaX && !units) return
    pressModifier()
    send({
      kind: 'wheel',
      deltaX,
      deltaY: turn === 'steps' ? units * WINDOWS_STEP : units,
      ...point,
    })
  }

  function endTurn(): void {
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
    endTurn()
  }

  function stop(): void {
    plainGlide = false
    endTurn()
  }

  function kind(event: WheelEvent): Turn | null {
    if (event.ctrlKey && !physicalCtrl) {
      if (session.canZoom()) return 'pinch'
      return remote === 'win32' ? 'steps' : null
    }
    if (event.ctrlKey) {
      if (local !== 'darwin' && remote === 'darwin' && session.canZoom()) return 'ctrlZoom'
      return 'ctrl'
    }
    if (local === 'darwin' && event.metaKey) return 'cmd'
    return 'scroll'
  }

  function onWheel(event: WheelEvent): void {
    event.preventDefault()
    if (!session.canScroll()) return
    if (!event.ctrlKey) physicalCtrl = false
    const { momentum, wheelDeltaY } = event as WheelEvent & {
      momentum?: boolean
      wheelDeltaY?: number
    }
    let next = kind(event)
    // A glide belongs to the fingers that started it. A newly pressed key cannot turn
    // scrolling into zoom, and releasing a zoom modifier discards the remaining glide.
    if (!momentum) plainGlide = next === 'scroll'
    else if (plainGlide) next = 'scroll'
    else if (turn !== next) next = null
    if (turn !== next) finish()
    if (!next) return
    session.reconcile({
      ctrlKey: physicalCtrl && event.ctrlKey,
      metaKey: event.metaKey,
      altKey: event.altKey,
      shiftKey: event.shiftKey,
    })
    point = normalizeRemoteDesktopCoords(
      canvas.getBoundingClientRect(),
      event.clientX,
      event.clientY,
    )
    const first = turn === null
    turn = next
    if (first && zooming()) send({ kind: 'zoom', phase: 'begin', amount: 0, ...point })
    const notches =
      local !== 'darwin' && (remote === 'win32' || turn === 'ctrlZoom')
        ? wheelNotches(wheelDeltaY ?? 0, session.zoom())
        : 0
    if (turn === 'ctrlZoom') {
      dy -= notches ? (Math.sign(event.deltaY) * notches) / 10 : event.deltaY / 1000
    } else if (turn === 'steps' || turn === 'pinch') {
      dy += event.deltaY
    } else {
      dx += event.deltaX
      dy += notches ? Math.sign(event.deltaY) * notches * WINDOWS_STEP : event.deltaY
    }
    if (frame === undefined) frame = requestAnimationFrame(flush)
    clearTimeout(idle)
    idle = setTimeout(finish, zooming() ? ZOOM_IDLE : WHEEL_IDLE)
  }

  function modifier(event: KeyboardEvent | PointerEvent): void {
    physicalCtrl = event.ctrlKey
    if ('repeat' in event && repeatedRemoteDesktopModifier(event)) return
    if (
      event.type === 'keydown' ||
      (turn === 'cmd' && !event.metaKey) ||
      ((turn === 'ctrl' || turn === 'ctrlZoom') && !physicalCtrl)
    )
      finish()
  }
  function blur(): void {
    physicalCtrl = false
    stop()
  }
  canvas.addEventListener('wheel', onWheel, { passive: false })
  owner.addEventListener('keydown', modifier, true)
  owner.addEventListener('keyup', modifier, true)
  owner.addEventListener('pointermove', modifier, { capture: true, passive: true })
  owner.addEventListener('pointerdown', finish, true)
  owner.addEventListener('blur', blur)
  return {
    stop,
    finish,
    detach() {
      canvas.removeEventListener('wheel', onWheel)
      owner.removeEventListener('keydown', modifier, true)
      owner.removeEventListener('keyup', modifier, true)
      owner.removeEventListener('pointermove', modifier, true)
      owner.removeEventListener('pointerdown', finish, true)
      owner.removeEventListener('blur', blur)
      stop()
    },
  }
}
