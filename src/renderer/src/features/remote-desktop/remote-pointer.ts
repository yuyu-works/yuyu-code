import { useEffect, useMemo, type MouseEvent, type PointerEvent } from 'react'
import {
  normalizeRemoteDesktopCoords,
  type RemoteDesktopMouseButton,
  type RemoteDesktopModifier,
} from '@shared/remote-desktop'
import {
  reconcileRemoteDesktopModifiers,
  releaseRemoteDesktopInputs,
  remoteDesktopTakesClicks,
  sendRemoteDesktopInput,
} from '@renderer/stores/remote-desktop-sessions'
import { RemoteDesktopMousePresses, type RemoteDesktopPress } from './mouse-presses'

type Pointer = PointerEvent<HTMLCanvasElement>
type Mouse = MouseEvent<HTMLCanvasElement>
type Point = { x: number; y: number }

function position(event: Mouse, sample: Pick<Mouse, 'clientX' | 'clientY'> = event): Point {
  const rect = event.currentTarget.getBoundingClientRect()
  return normalizeRemoteDesktopCoords(rect, sample.clientX, sample.clientY)
}

function modifiers(event: Mouse): RemoteDesktopModifier[] {
  const keys: RemoteDesktopModifier[] = []
  if (event.metaKey) keys.push('meta')
  if (event.ctrlKey) keys.push('ctrl')
  if (event.altKey) keys.push('alt')
  if (event.shiftKey) keys.push('shift')
  return keys
}

function buttonOf(button: number): RemoteDesktopMouseButton {
  return button === 2 ? 'right' : button === 1 ? 'middle' : 'left'
}

export function createRemotePointer(hostId: string | null) {
  const presses = new RemoteDesktopMousePresses()
  let held: {
    id: number
    canvas: HTMLCanvasElement
    button: RemoteDesktopMouseButton
    point: Point
    sent: boolean
  } | null = null

  function send(
    event: Mouse,
    press: RemoteDesktopPress,
    button: RemoteDesktopMouseButton,
    point: Point,
  ): void {
    event.preventDefault()
    reconcileRemoteDesktopModifiers(hostId, event)
    sendRemoteDesktopInput(hostId, {
      kind: 'mouseButton',
      button,
      ...point,
      modifiers: modifiers(event),
      ...press,
    })
  }

  function finish(event?: Pointer): void {
    if (!held) return
    const { id, canvas, button, point, sent } = held
    held = null
    const up = presses.pointerUp()
    if (sent) {
      if (event) send(event, up, button, position(event))
      else sendRemoteDesktopInput(hostId, { kind: 'mouseButton', button, ...point, ...up })
    }
    if (canvas.hasPointerCapture(id)) canvas.releasePointerCapture(id)
  }

  function blur(): void {
    finish()
    releaseRemoteDesktopInputs(hostId)
  }

  function cancel(event: Pointer): void {
    if (event.pointerId === held?.id) blur()
  }

  return {
    blur,
    cancelDrag: () => {
      if (held) blur()
    },
    onPointerDown(event: Pointer) {
      if (held) return
      const button = buttonOf(event.button)
      const point = position(event)
      const press = presses.pointerDown(event, remoteDesktopTakesClicks(hostId))
      if (press === undefined) return
      held = { id: event.pointerId, canvas: event.currentTarget, button, point, sent: !!press }
      if (press) send(event, press, button, point)
    },
    onMouseDown(event: Mouse) {
      if (!held || held.button !== buttonOf(event.button)) return
      const press = presses.mouseDown(event.detail)
      if (!press) return
      held.sent = true
      send(event, press, held.button, held.point)
    },
    onPointerMove(event: Pointer) {
      if (held && held.id !== event.pointerId) return
      const sample = event.nativeEvent.getCoalescedEvents?.().at(-1)
      const point = position(event, sample)
      if (held) held.point = point
      sendRemoteDesktopInput(hostId, { kind: 'mouseMove', ...point })
    },
    onPointerUp(event: Pointer) {
      if (held?.id === event.pointerId) finish(event)
    },
    onDoubleClick(event: Mouse) {
      const press = presses.doubleClick()
      if (press) send(event, press, buttonOf(event.button), position(event))
    },
    onPointerCancel: cancel,
    onLostPointerCapture: cancel,
  }
}

export function useRemotePointer(hostId: string | null, active: boolean) {
  const pointer = useMemo(() => createRemotePointer(hostId), [hostId])
  useEffect(() => {
    if (!active) return
    window.addEventListener('blur', pointer.blur)
    return () => {
      window.removeEventListener('blur', pointer.blur)
      pointer.cancelDrag()
    }
  }, [active, pointer])
  const {
    blur,
    onPointerDown,
    onPointerMove,
    onPointerUp,
    onPointerCancel,
    onLostPointerCapture,
    onDoubleClick,
    onMouseDown,
  } = pointer
  return {
    blur,
    onPointerDown: active ? onPointerDown : undefined,
    handlers: active
      ? {
          onPointerMove,
          onPointerUp,
          onPointerCancel,
          onLostPointerCapture,
          onDoubleClick,
          onMouseDown,
        }
      : {},
  }
}
