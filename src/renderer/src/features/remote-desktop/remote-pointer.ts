import {
  useEffect,
  useLayoutEffect,
  useMemo,
  type MouseEvent,
  type PointerEvent,
  type RefObject,
} from 'react'
import type { Platform } from '@shared/platform'
import { platform } from '@renderer/lib/platform'
import { hostPlatformById, useHostPlatformsStore } from '@renderer/stores/host-platforms'
import { useSettingsStore } from '@renderer/stores/settings-store'
import {
  isRemoteDesktopSideButton,
  normalizeRemoteDesktopCoords,
  type RemoteDesktopMouseButton,
  type RemoteDesktopModifier,
} from '@shared/remote-desktop'
import {
  attachRemoteDesktopWheel,
  reconcileRemoteDesktopModifiers,
  releaseRemoteDesktopInputs,
  remoteDesktopTakesClicks,
  remoteDesktopTakesSideButtons,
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

const BUTTONS: readonly RemoteDesktopMouseButton[] = ['left', 'middle', 'right', 'back', 'forward']

function buttonOf(button: number): RemoteDesktopMouseButton | undefined {
  return BUTTONS[button]
}

function keepSideButton(event: Mouse): void {
  if (!isRemoteDesktopSideButton(buttonOf(event.button))) return
  event.preventDefault()
  event.stopPropagation()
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
      if (!button) return
      const point = position(event)
      const side = isRemoteDesktopSideButton(button)
      // Capture unsupported side buttons too, so a release outside the picture stays here.
      if (side) keepSideButton(event)
      const press = presses.pointerDown(event, !side && remoteDesktopTakesClicks(hostId))
      if (press === undefined) return
      const sent = press !== null && (!side || remoteDesktopTakesSideButtons(hostId))
      held = { id: event.pointerId, canvas: event.currentTarget, button, point, sent }
      if (sent) send(event, press, button, point)
    },
    onMouseUp: keepSideButton,
    onAuxClick: keepSideButton,
    onMouseDown(event: Mouse) {
      keepSideButton(event)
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
      keepSideButton(event)
      if (held?.id === event.pointerId) finish(event)
    },
    onDoubleClick(event: Mouse) {
      const button = buttonOf(event.button)
      if (!button || isRemoteDesktopSideButton(button)) return
      const press = presses.doubleClick()
      if (press) send(event, press, button, position(event))
    },
    onPointerCancel: cancel,
    onLostPointerCapture: cancel,
  }
}

export function useRemotePointer(
  hostId: string | null,
  active: boolean,
  canvas: RefObject<HTMLCanvasElement | null>,
  hostPlatform?: Platform,
) {
  const remote = useHostPlatformsStore((s) => hostPlatform ?? hostPlatformById(s, hostId))
  useLayoutEffect(() => {
    if (!active || !canvas.current) return
    return attachRemoteDesktopWheel(hostId, canvas.current, {
      local: platform,
      remote,
      zoom: () => useSettingsStore.getState().settings.appearance.zoom,
    })
  }, [active, canvas, hostId, remote])
  const pointer = useMemo(() => createRemotePointer(hostId), [hostId])
  useEffect(() => {
    if (!active) return
    const owner = canvas.current?.ownerDocument.defaultView ?? window
    owner.addEventListener('blur', pointer.blur)
    return () => {
      owner.removeEventListener('blur', pointer.blur)
      pointer.cancelDrag()
    }
  }, [active, pointer, canvas])
  const {
    blur,
    onPointerDown,
    onPointerMove,
    onPointerUp,
    onPointerCancel,
    onLostPointerCapture,
    onDoubleClick,
    onMouseDown,
    onMouseUp,
    onAuxClick,
  } = pointer
  return {
    blur,
    onPointerDown: active ? onPointerDown : undefined,
    handlers: active
      ? {
          'data-remote-control': true,
          onMouseUp,
          onAuxClick,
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
