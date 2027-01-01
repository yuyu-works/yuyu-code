import { AUDIO_MUTE, isMuteStatus, type MuteStatus } from '@shared/remote-desktop-mute'
import type {
  RemoteDesktopBinaryViewerHandle,
  RemoteDesktopViewerInbound,
  ViewerAudioPacket,
} from '@shared/remote-desktop'
import type { AudioFailure } from '@shared/remote-desktop-audio'
import workletUrl from './audio-worklet.ts?worker&url'
import decoderUrl from './audio-decoder.ts?worker&url'

interface Player {
  push(packet: ViewerAudioPacket): void
  close(): void
}

function createPlayer(fail: (code: AudioFailure) => void): Player {
  const context = new AudioContext({ sampleRate: 48000, latencyHint: 'interactive' })
  let node: AudioWorkletNode | undefined
  let worker: Worker | undefined
  let closed = false
  const pending: ViewerAudioPacket[] = []
  // Request playback synchronously in the click handler, before loading the processor.
  void Promise.all([context.resume(), context.audioWorklet.addModule(workletUrl)])
    .then(() => {
      if (closed) return
      node = new AudioWorkletNode(context, 'remote-output', {
        numberOfInputs: 0,
        numberOfOutputs: 1,
        outputChannelCount: [2],
      })
      node.onprocessorerror = () => fail('audio_failed')
      node.connect(context.destination)
      worker = new Worker(decoderUrl, { type: 'module' })
      worker.onerror = () => fail('audio_failed')
      worker.onmessage = () => fail('audio_failed')
      worker.postMessage(node.port, [node.port])
      for (const packet of pending.splice(0)) worker.postMessage(packet)
    })
    .catch(() => {
      if (!closed) fail('audio_failed')
    })
  return {
    push(packet) {
      if (closed) return
      if (worker) worker.postMessage(packet)
      else {
        if (pending.length === 10) pending.shift()
        pending.push(packet)
      }
    },
    close() {
      closed = true
      worker?.terminate()
      node?.disconnect()
      void context.close().catch(() => {})
    },
  }
}

interface Status {
  on: boolean
  pending?: true
  reconnecting?: true
  error?: AudioFailure
  mute?: MuteStatus
}

// Shared across replacement canvases using the same viewer port. Local to this renderer.
let nextRequest = 0

export class ViewerSound {
  private requestId = 0
  private status: Status = { on: false }
  private listeners = new Set<() => void>()
  private handle: RemoteDesktopBinaryViewerHandle | null = null
  private player: Player | null = null
  private retry?: ReturnType<typeof setTimeout> | undefined
  private supported = false
  private canMute = false
  private wanted = false
  private retried = false
  private readonly key: string

  constructor(
    private readonly id: string,
    private readonly play = createPlayer,
    private readonly web = false,
    private readonly preference?: (id: string, value: boolean | null) => Promise<boolean | null>,
  ) {
    this.key = 'rd.sound.' + id
    if (preference) this.status = { on: false, pending: true }
  }
  snapshot = () => this.status
  subscribe = (callback: () => void) => {
    this.listeners.add(callback)
    return () => {
      this.listeners.delete(callback)
    }
  }
  private update(status: Status) {
    this.status = status
    for (const fn of this.listeners) fn()
  }

  attach = (handle: RemoteDesktopBinaryViewerHandle | null) => {
    if (this.handle === handle) return
    this.release()
    this.handle = handle
    this.canMute = false
    this.retried = false
    // A clean audio end silences only this session. Re-read the choice for each new viewer.
    this.wanted = false
    this.update(this.preference ? { on: false, pending: true } : { on: false })
    if (!handle) return
    if (this.preference) {
      void this.preference(this.id, null)
        .then((wanted) => {
          if (wanted === null || this.handle !== handle || !this.status.pending) return
          this.wanted = wanted
          this.update({ on: false })
          this.start()
        })
        .catch(() => {})
      return
    }
    try {
      this.wanted = !!this.id && localStorage.getItem(this.key) === '1'
    } catch {
      /* storage is optional */
    }
    this.start()
  }
  output(capabilities: string[] | undefined) {
    this.canMute =
      Array.isArray(capabilities) &&
      capabilities.includes(AUDIO_MUTE) &&
      capabilities.includes('audio.listen')
    if (!this.canMute && this.status.mute) this.update({ on: this.status.on })
  }
  mute(on: boolean) {
    if (this.canMute && this.player) this.handle?.send({ type: AUDIO_MUTE, on })
  }
  available(supported: boolean) {
    if (this.supported === supported) return
    this.supported = supported
    if (!supported) this.stop()
    else this.start()
  }
  dismissError = () => {
    if (this.status.error) this.update({ on: false })
  }
  toggle = () => {
    if (this.status.pending) return
    this.wanted = !this.status.on
    this.retried = false
    try {
      if (this.preference) void this.preference(this.id, this.wanted).catch(() => {})
      else localStorage.setItem(this.key, this.wanted ? '1' : '0')
    } catch {
      /* storage is optional */
    }
    if (this.wanted) this.start()
    else this.stop()
  }

  private start() {
    const handle = this.handle
    if (!this.wanted || !this.supported || !handle?.listen || this.player) return
    // Browsers may suspend autoplay until a real gesture. Leave the speaker available for that click.
    if (
      this.web &&
      typeof navigator !== 'undefined' &&
      navigator.userActivation?.hasBeenActive === false &&
      !this.retried
    )
      return
    this.update({ on: true })
    try {
      const player: Player = this.play((code) => {
        if (this.player === player) this.failed(code)
      })
      this.player = player
      this.requestId = ++nextRequest
      handle.listen(true, this.requestId)
    } catch {
      this.failed('audio_unsupported')
    }
  }

  receive(
    message:
      | Extract<RemoteDesktopViewerInbound, { type: 'audio' | 'audio-error' | 'audio-ended' }>
      | MuteStatus,
  ) {
    if (message.type === 'audio.mute.state') {
      if (this.canMute && this.player && isMuteStatus(message))
        this.update({ ...this.status, mute: message })
      return
    }
    if (!this.player || (message.requestId !== undefined && message.requestId !== this.requestId))
      return
    if (message.type === 'audio') this.player.push(message.packet)
    else if (message.type === 'audio-ended') {
      this.wanted = false
      this.stop()
    } else this.failed(message.code)
  }

  private failed(error: AudioFailure) {
    this.release()
    if (error === 'audio_failed' && !this.retried) {
      this.retried = true
      this.update({ on: true, reconnecting: true })
      this.retry = setTimeout(() => this.start(), 1000)
      return
    }
    this.wanted = false
    this.update({ on: false, error })
  }
  private release() {
    clearTimeout(this.retry)
    if (this.player) {
      this.handle?.listen?.(false)
      this.player.close()
      this.player = null
    }
  }
  private stop() {
    this.release()
    if (!this.status.pending) this.update({ on: false })
  }
}
