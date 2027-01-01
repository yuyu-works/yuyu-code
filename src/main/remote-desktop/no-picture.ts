import type { RemoteDesktopInputEvent, RemoteDesktopNoticeCode } from '@shared/remote-desktop'
import type { DisplayStateInspector, DisplayWaker } from './display-wake'
import type { ViewerRecord } from './host-viewer'

const asleep = 'Host display is asleep and could not be woken.'

export async function snapshotBlock(inspect?: DisplayStateInspector) {
  const state = inspect ? await Promise.resolve(inspect()).catch(() => 'unknown') : 'asleep'
  if (state === 'active') return
  if (state === 'asleep') return 'The display is asleep.'
  return state === 'none' ? 'No active display is available.' : 'Could not check the display.'
}

export async function missingDisplay(inspect?: DisplayStateInspector) {
  const state = inspect && (await Promise.resolve(inspect(0)).catch(() => 'unknown'))
  return {
    code: state === 'asleep' ? 'display_asleep' : 'no_active_display',
    message: state === 'asleep' ? asleep : 'No active display is available on the host computer.',
    empty: state === 'none',
  } as const
}

export class NoPicture {
  partial?: number
  asleep = false
  private locked = ''
  private denied = false
  private wakeAt = -Infinity
  private timer?: ReturnType<typeof setTimeout>

  constructor(
    private readonly available: () => boolean,
    private readonly send: (code: RemoteDesktopNoticeCode, message: string) => void,
  ) {}

  ignoreProbe(confirmedEmpty: boolean): boolean {
    return this.denied || (this.asleep && !confirmedEmpty)
  }

  cancel(): void {
    this.partial = undefined
    clearTimeout(this.timer)
    this.timer = undefined
  }

  picture(): void {
    if (this.timer || this.partial !== undefined) this.cancel()
    this.asleep = this.denied = false
  }

  paused(reason: string): void {
    if (reason === 'sleep' && !this.asleep) this.send('display_asleep', asleep)
    if (reason === 'locked' && this.asleep) {
      this.asleep = false
      if (this.locked) this.send('screen_locked', this.locked)
    }
  }

  notice(code: RemoteDesktopNoticeCode, message: string, capturePause = false): void {
    if (code === 'display_waiting') {
      if (this.timer || this.denied || this.asleep || this.locked || !this.available()) return
      // Keep the handle until recovery so another wait cannot repeat the notice.
      this.timer = setTimeout(() => {
        if (this.available()) this.send('capture_failed', '')
      }, 10_000)
      this.timer.unref?.()
    } else if (code === 'screen_locked') {
      this.cancel()
      this.locked = message
      if (capturePause && this.asleep) this.send('display_asleep', asleep)
    } else if (code === 'screen_unlocked') this.locked = ''
    else if (code === 'display_ready') this.cancel()
    else if (
      code === 'display_asleep' ||
      code === 'permission_lost' ||
      code === 'no_active_display'
    ) {
      this.cancel()
      this.denied = code === 'permission_lost'
      this.asleep = code === 'display_asleep'
    }
  }

  consume(
    viewer: ViewerRecord,
    input: RemoteDesktopInputEvent,
    allowed: boolean,
    wake: DisplayWaker,
  ): boolean {
    if (!this.asleep) return false
    if (
      !allowed ||
      viewer.closing ||
      viewer.paused ||
      viewer.caller.kind === 'agent' ||
      viewer.mode !== 'control'
    )
      return true
    const now = Date.now()
    if (
      now - this.wakeAt >= 5000 &&
      (input.kind === 'mouseMove' ||
        input.kind === 'mouseMoveRel' ||
        (input.kind === 'key' && input.action !== 'up'))
    ) {
      this.wakeAt = now
      void Promise.resolve(wake()).catch(() => false)
    }
    return true
  }
}
