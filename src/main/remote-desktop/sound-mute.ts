import { AUDIO_MUTE, type MuteState, type MuteStatus } from '@shared/remote-desktop-mute'
import { AUDIO_CAPTURE } from '@shared/remote-desktop-audio'
import type { RemoteDesktopPluginBridge } from './plugin-bridge'
import type { ViewerRecord } from './host-viewer'

/** A shared tap can be opening while the first requests arrive. Only an
 * accepted tap can mute. Never carry a request across a normal disconnect. */
export class OutputMute {
  private readonly requests = new Set<ViewerRecord>()
  private state: MuteState = 'off'
  private sent = false
  private ready = false
  private retry?: { device: string; viewer: string } | undefined
  private resuming: ViewerRecord | undefined
  private interrupted = new WeakSet<ViewerRecord>()
  private readonly unsubscribe

  constructor(
    private readonly bridge: RemoteDesktopPluginBridge,
    private readonly listeners: ReadonlyMap<ViewerRecord, unknown>,
    private readonly controls: (viewer: ViewerRecord) => boolean,
    private readonly send: (viewer: ViewerRecord, message: MuteStatus) => void,
  ) {
    this.unsubscribe = bridge.onMuteState?.((state) => this.changed(state))
  }

  dispose() {
    this.unsubscribe?.()
  }

  private supported() {
    const caps = this.bridge.state.capabilities
    return caps.includes(AUDIO_CAPTURE) && caps.includes(AUDIO_MUTE)
  }

  private controller(viewer: ViewerRecord) {
    return (
      !viewer.closing &&
      viewer.caller.kind !== 'agent' &&
      viewer.mode === 'control' &&
      this.controls(viewer)
    )
  }

  private tell(viewer: ViewerRecord, denied = false) {
    this.send(viewer, {
      type: 'audio.mute.state',
      state: this.supported() ? this.state : 'unsupported',
      requested: this.requests.has(viewer),
      ...(denied ? { denied: true } : {}),
    })
  }

  private changed(state: MuteState) {
    this.state = state
    if (state === 'local' || state === 'unsupported') {
      this.requests.clear()
      this.reset()
      this.sent = false
    }
    for (const viewer of this.listeners.keys()) this.tell(viewer)
  }

  request(viewer: ViewerRecord, on: boolean) {
    this.interrupted.delete(viewer)
    if (viewer === this.resuming) this.resuming = undefined
    if (!this.supported()) return this.tell(viewer)
    if (on && (!this.controller(viewer) || !this.listeners.has(viewer)))
      return this.tell(viewer, true)
    if (on) this.requests.add(viewer)
    else this.requests.delete(viewer)
    this.sync()
    this.tell(viewer)
  }

  reset() {
    this.retry = undefined
    this.resuming = undefined
    this.interrupted = new WeakSet()
  }

  // Consume the replacement identity at open, even if this viewer never listens.
  opened(viewer: ViewerRecord) {
    if (!this.retry) return
    const matches =
      this.retry.device === viewer.caller.deviceId && this.retry.viewer === viewer.replaces
    if (!matches && viewer.mode !== 'control') return
    this.retry = undefined
    if (matches && this.controller(viewer) && this.supported()) this.resuming = viewer
  }

  listen(viewer: ViewerRecord) {
    this.interrupted.delete(viewer)
    if (!this.supported()) return
    if (this.resuming === viewer) {
      this.resuming = undefined
      if (this.controller(viewer)) this.requests.add(viewer)
    }
    this.sync()
    this.tell(viewer)
  }

  capture(ready: boolean) {
    this.ready = ready
    this.sync()
  }

  // The shared audio socket can close before the controller's video socket.
  // Only a subsequent plugin_stopped for that viewer may transfer the request.
  ended(unavailable: boolean) {
    if (unavailable) for (const viewer of this.requests) this.interrupted.add(viewer)
    this.requests.clear()
    this.capture(false)
    this.state = 'off'
  }

  stop(viewer: ViewerRecord, restart: boolean) {
    if ((this.requests.delete(viewer) || this.interrupted.delete(viewer)) && restart) {
      this.retry = { device: viewer.caller.deviceId, viewer: viewer.viewerId }
    }
    this.sync()
    if (!this.listeners.size) this.state = 'off'
  }

  sync() {
    if (this.resuming && !this.controller(this.resuming)) this.resuming = undefined
    for (const viewer of this.requests) {
      // disconnectAll marks every viewer as closing before it stops them individually.
      if (viewer.closing || (this.controller(viewer) && this.listeners.has(viewer))) continue
      this.requests.delete(viewer)
      if (this.listeners.has(viewer)) this.tell(viewer)
    }
    const on = this.ready && this.requests.size > 0
    if (this.sent === on) return
    this.sent = on
    if (!this.bridge.setMute?.(on) && on) this.changed('unsupported')
  }
}
