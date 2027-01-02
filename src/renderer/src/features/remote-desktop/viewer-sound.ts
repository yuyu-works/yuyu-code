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

type MuteNotice = 'local' | 'unsupported' | 'denied' | 'unanswered'

/** How long the host may take to answer before the button can be used again. */
const MUTE_ANSWER_MS = 5_000

interface Status {
  on: boolean
  pending?: true
  reconnecting?: true
  error?: AudioFailure
  mute?: MuteStatus
  canMute?: true | undefined
  /** The host has been asked and may still answer. */
  muteAsking?: true | undefined
  muteNotice?: { reason: MuteNotice } | undefined
}

export function audioStatusKey(
  status: Pick<Status, 'pending' | 'reconnecting'>,
  otherWindow: boolean,
) {
  if (status.pending) return otherWindow ? 'viewer.audioInOtherWindow' : 'viewer.readingAudio'
  return status.reconnecting ? 'viewer.reconnectingAudio' : null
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
  private refused = false
  private controlling = false
  /** The request the host has not answered yet. */
  private asked: boolean | undefined
  /** It took too long. Its answer still counts, and another click may go ahead of it. */
  private overdue = false
  private answerTimer?: ReturnType<typeof setTimeout> | undefined
  /** The saved choice, or undefined until it has been read. */
  private muteWanted: boolean | undefined
  /** An early click is local to the listener until the host accepts it. */
  private muteDue: 'saved' | 'click' | undefined
  private wanted = false
  private retried = false
  /** The speaker's last choice here, when the browser keeps nothing. */
  private unsaved: boolean | undefined
  private readonly key: string

  constructor(
    private readonly id: string,
    private readonly play = createPlayer,
    private readonly web = false,
    private readonly preference?: (
      id: string,
      value: boolean | null,
      mute?: true,
    ) => Promise<boolean | null>,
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
    const canMute = (this.canMute && status.on && !status.reconnecting) || undefined
    const waits = this.muteDue === 'click' || (this.asked !== undefined && !this.overdue)
    const muteAsking = (canMute && waits) || undefined
    this.status = { ...status, canMute, muteAsking }
    if (!muteAsking) this.stopWaiting()
    else this.answerTimer ??= setTimeout(this.unanswered, MUTE_ANSWER_MS)
    for (const fn of this.listeners) fn()
  }

  private stopWaiting() {
    clearTimeout(this.answerTimer)
    this.answerTimer = undefined
  }
  private readonly unanswered = () => {
    this.overdue = true
    if (this.muteDue === 'click') this.muteDue = undefined
    this.update({ ...this.status, muteNotice: { reason: 'unanswered' } })
  }

  attach = (handle: RemoteDesktopBinaryViewerHandle | null) => {
    if (this.handle === handle) return
    this.release()
    this.handle = handle
    this.canMute = this.refused = false
    this.asked = this.muteWanted = this.muteDue = undefined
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
    this.wanted = this.unsaved ?? this.wanted
    this.start()
  }
  output(capabilities: string[] | undefined) {
    const canMute =
      !this.refused &&
      Array.isArray(capabilities) &&
      capabilities.includes(AUDIO_MUTE) &&
      capabilities.includes('audio.listen')
    if (canMute === this.canMute) return
    this.canMute = canMute
    if (canMute && this.muteWanted === undefined) void this.readMute()
    const { mute, ...rest } = this.status
    this.update(canMute && mute ? { ...rest, mute } : rest)
  }
  private async readMute() {
    const { handle } = this
    let saved: boolean | null = false
    try {
      if (this.preference) saved = await this.preference(this.id, null, true)
      else saved = !!this.id && localStorage.getItem('rd.mute.' + this.id) === '1'
    } catch {
      /* storage is optional */
    }
    if (this.handle !== handle || this.muteWanted !== undefined) return
    this.muteWanted = saved === true
    this.repeatMute()
  }
  private saveMute(on: boolean) {
    this.muteWanted = on
    try {
      if (this.preference) void this.preference(this.id, on, true).catch(() => {})
      else localStorage.setItem('rd.mute.' + this.id, on ? '1' : '0')
    } catch {
      /* storage is optional */
    }
  }
  /** Mutes the remote computer's own speakers. This device keeps playing. */
  mute = (on: boolean) => {
    if (!this.canMute || !this.player || !this.controlling) return
    if (this.asked !== undefined && !this.overdue) return
    if (!on) this.saveMute(false)
    if (this.status.mute) this.ask(on)
    else {
      this.muteDue = on ? 'click' : undefined
      this.update(this.status)
    }
  }
  private ask(on: boolean) {
    this.muteDue = undefined
    this.asked = on
    this.overdue = false
    this.stopWaiting()
    this.update(this.status)
    this.handle?.send({ type: AUDIO_MUTE, on })
  }
  control(on: boolean) {
    if (this.controlling === on) return
    this.controlling = on
    this.asked = undefined
    this.overdue = false
    this.muteDue = on && !this.refused ? 'saved' : undefined
    if (this.status.muteAsking) this.update(this.status)
    this.repeatMute()
  }
  /** The picture and its sound are on another route, where nothing has been asked yet. */
  moved() {
    const due = this.asked === true || this.muteDue === 'click' ? 'click' : 'saved'
    // After the button was freed, only another click asks again.
    this.muteDue = this.overdue ? undefined : due
    this.asked = undefined
    const { mute, ...rest } = this.status
    if (mute || this.status.muteAsking) this.update(rest)
  }
  /** The host tells a new listener its state. A request before that could come too early. */
  private repeatMute() {
    const { mute } = this.status
    if (!mute || !this.muteDue || !this.controlling || this.asked !== undefined) return
    if (this.muteDue === 'saved' && this.muteWanted === undefined) return
    const on = this.muteDue === 'click' || this.muteWanted
    this.muteDue = undefined
    if (!on || mute.requested) return
    // The desktop preference may arrive after the first unsupported status.
    if (this.refused) this.update({ ...this.status, muteNotice: { reason: 'unsupported' } })
    else if (this.canMute) this.ask(true)
  }
  private answered(message: MuteStatus) {
    const { state, requested, denied } = message
    const wasOn = this.controlling && this.status.mute?.requested === true
    const waiting = this.asked === true || this.muteDue === 'click'
    let reason: MuteNotice | undefined
    if (requested) {
      if (waiting && !this.muteWanted) this.saveMute(true)
      this.muteDue = undefined
    } else if (state === 'unsupported') {
      this.refused = true
      this.canMute = false
      this.asked = undefined
      if (wasOn || waiting || (this.controlling && this.muteWanted)) {
        reason = 'unsupported'
        this.muteDue = undefined
      }
    } else if (denied) {
      reason = 'denied'
      this.muteDue = undefined
    } else if (state === 'local' && wasOn) {
      reason = 'local'
      this.saveMute(false)
    }
    if (denied || requested === this.asked) this.asked = undefined
    if (requested && this.asked === undefined) this.overdue = false
    const shown = this.status.muteNotice
    const muteNotice = reason ? { reason } : shown?.reason === 'unanswered' ? undefined : shown
    this.update({ ...this.status, mute: message, muteNotice })
    this.repeatMute()
  }
  dismissMuteNotice = () => {
    if (this.status.muteNotice) this.update({ ...this.status, muteNotice: undefined })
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
      this.unsaved = undefined
    } catch {
      this.unsaved = this.wanted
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
      this.asked = undefined
      this.overdue = false
      this.muteDue = 'saved'
      if (this.status.muteAsking) this.update(this.status)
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
      if (!this.canMute || !this.player || !isMuteStatus(message)) return
      this.answered(message)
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
