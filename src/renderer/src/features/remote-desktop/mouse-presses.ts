import { REMOTE_DESKTOP_MAX_CLICKS, type RemoteDesktopInputEvent } from '@shared/remote-desktop'

/** What a viewer sends for one mouse event, before the button, the position and the modifiers. */
export type RemoteDesktopPress = Pick<
  Extract<RemoteDesktopInputEvent, { kind: 'mouseButton' }>,
  'action' | 'clicks'
>

/**
 * Turns the mouse events of a viewer's picture into presses for the host.
 *
 * A host that takes `clicks` hears which click in a row each press is. The browser counts them only
 * on `mousedown`, since the `detail` of `pointerdown` is always 0. Any other host gets the presses
 * without a count and a `doubleClick` on top, as does one watched by touch or pen, whose
 * `mousedown` comes only once the finger is up.
 */
export class RemoteDesktopMousePresses {
  private awaitsMouseDown = false
  private clicks: number | undefined

  /** Returns null when the `mousedown` that follows has to say what to send. Let it come then. */
  pointerDown(
    event: {
      pointerType: string
      pointerId: number
      currentTarget: Pick<Element, 'setPointerCapture'>
    },
    hostTakesClicks: boolean,
  ): RemoteDesktopPress | null | undefined {
    try {
      event.currentTarget.setPointerCapture(event.pointerId)
    } catch {
      // The pointer is no longer active. Do not send a down we cannot pair with an up.
      return undefined
    }
    this.clicks = undefined
    this.awaitsMouseDown = hostTakesClicks && event.pointerType === 'mouse'
    return this.awaitsMouseDown ? null : { action: 'down' }
  }

  /**
   * Returns null for a `mousedown` whose `pointerdown` was sent, or that had none: a second button
   * pressed while another is held, whose release no `pointerup` would tell.
   */
  mouseDown(detail: number): RemoteDesktopPress | null {
    if (!this.awaitsMouseDown) return null
    this.awaitsMouseDown = false
    this.clicks = Math.min(Math.max(detail, 1), REMOTE_DESKTOP_MAX_CLICKS)
    return { action: 'down', clicks: this.clicks }
  }

  pointerUp(): RemoteDesktopPress {
    this.awaitsMouseDown = false
    return { action: 'up', ...(this.clicks !== undefined ? { clicks: this.clicks } : {}) }
  }

  /** Returns null when the presses before it already said it was a double click. */
  doubleClick(): RemoteDesktopPress | null {
    return this.clicks === undefined ? { action: 'doubleClick' } : null
  }
}
