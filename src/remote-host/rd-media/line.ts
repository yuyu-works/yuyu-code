import { isIP } from 'node:net'
import type { IceServer, PeerConnection, Track } from 'node-datachannel'
import {
  MAX_P2P_CANDIDATE,
  MAX_P2P_CANDIDATES,
  MAX_P2P_SDP,
  selectStunServers,
} from '@shared/remote/p2p'
import type { MuxStream } from '@shared/remote/stream-mux'
import {
  encodeRemoteDesktopControlMessage,
  RemoteDesktopControlDecoder,
} from '@shared/remote-desktop'
import type { IceCredentials, RegisterUdp } from '../rd-relay-udp'
import { encodeSide, MTU, SIDE } from './packet'

export const MEDIA_CHANNEL = 'rd/media'
// A fresh key on the reliable stream can take longer than a brief media outage.
export const MEDIA_SILENCE_MS = 4000
const MID = 'v'
const RTP_HEADER = 12
const PAYLOAD_TYPE = 96

export type MediaStream = Pick<
  MuxStream,
  'closed' | 'onData' | 'onEnd' | 'onClose' | 'write' | 'consume' | 'cancel'
>
export type BackReason = 'silent' | 'stuck' | 'failed' | 'closed'
export interface MediaClock {
  now(): number
  random(): number
  after(ms: number, run: () => void): () => void
}
export const systemClock: MediaClock = {
  now: () => performance.now(),
  random: Math.random,
  after(ms, run) {
    const timeout = setTimeout(run, ms)
    return () => clearTimeout(timeout)
  },
}
export interface MediaConnection {
  peers: Pick<typeof import('node-datachannel'), 'PeerConnection' | 'Video'>
  stun: readonly string[]
  turn?: readonly IceServer[]
  register?: RegisterUdp
}
interface Events {
  open(): void
  packet(bytes: Uint8Array): void
  side?(data: Uint8Array): void
  back(reason: BackReason): void
}
type Candidate = { type: 'media.candidate'; candidate: string; mid: string }
type Signal =
  | Candidate
  | { type: 'media.offer' | 'media.answer'; sdp: string }
  | { type: 'media.back'; reason: BackReason }

function credentials(sdp: string): IceCredentials | undefined {
  const ufrag = /^a=ice-ufrag:([a-zA-Z0-9+/]{4,256})$/m.exec(sdp)?.[1]
  const pwd = /^a=ice-pwd:([a-zA-Z0-9+/]{22,256})$/m.exec(sdp)?.[1]
  return ufrag && pwd ? { ufrag, pwd } : undefined
}

function validCandidate(candidate: unknown): candidate is string {
  if (
    typeof candidate !== 'string' ||
    candidate.length > MAX_P2P_CANDIDATE ||
    /[^ -~]/.test(candidate)
  )
    return false
  const fields = candidate.split(/ +/)
  return (
    fields.length >= 8 &&
    fields.length % 2 === 0 &&
    /^(?:a=)?candidate:[a-z0-9+/]+$/i.test(fields[0]) &&
    fields[1] === '1' &&
    /^(udp|tcp)$/i.test(fields[2]) &&
    /^\d+$/.test(fields[3]) &&
    Number(fields[3]) <= 0xffffffff &&
    (isIP(fields[4]) !== 0 || /^[a-z0-9-]+\.local$/i.test(fields[4])) &&
    /^\d+$/.test(fields[5]) &&
    Number(fields[5]) > 0 &&
    Number(fields[5]) <= 65535 &&
    fields[6] === 'typ' &&
    /^(host|srflx|prflx|relay)$/.test(fields[7])
  )
}

// Count candidates in the SDP against the same budget as trickled candidates.
function inlineCandidates(sdp: string): number | null {
  if (Buffer.byteLength(sdp) > MAX_P2P_SDP || /\r(?!\n)|\0/.test(sdp)) return null
  const lines = sdp.split(/\r?\n/)
  if (
    lines[0] !== 'v=0' ||
    !lines[1]?.startsWith('o=') ||
    !lines[2]?.startsWith('s=') ||
    !lines.some((line) => /^t=\d+ \d+$/.test(line))
  )
    return null
  let media = 0
  let mid = 0
  let codec = 0
  let count = 0
  for (const line of lines) {
    if (!line) continue
    if (!/^[a-z]=/.test(line)) return null
    if (line.startsWith('m=')) {
      const section = /^m=video (\d+) UDP\/TLS\/RTP\/SAVPF 96$/.exec(line)
      if (!section || !Number(section[1]) || Number(section[1]) > 65535) return null
      media++
    } else if (line.startsWith('a=mid:')) {
      if (!media || line !== 'a=mid:v') return null
      mid++
    } else if (line.startsWith('a=rtpmap:')) {
      if (!media || !/^a=rtpmap:96 H264\/90000$/i.test(line)) return null
      codec++
    } else if (line.startsWith('a=candidate:')) {
      if (!validCandidate(line.slice(2))) return null
      count++
    }
  }
  return media === 1 && mid === 1 && codec === 1 ? count : null
}

/** One ordered signaling stream owns one peer and exactly one bidirectional video track. */
export class MediaLine {
  private pc?: PeerConnection
  private track?: Track
  private stream?: MediaStream
  private opened = false
  private relayed = false
  private closed = false
  private described = false
  private remoteSet = false
  private candidates = 0
  private localCount = 0
  private pending: Candidate[] = []
  private cleanup: (() => void)[] = []
  private cancelTimeout?: () => void
  private sequence: number
  private readonly ssrc: number

  constructor(
    private readonly connection: MediaConnection,
    private readonly events: Events,
    private readonly clock: MediaClock = systemClock,
  ) {
    this.ssrc = (clock.random() * 2 ** 32) >>> 0 || 1
    // Leave room for initial loss before the first SRTP rollover.
    this.sequence = Math.floor(clock.random() * 0x8000)
  }

  start(role: 'host' | 'viewer', stream: MediaStream): void {
    if (this.closed || this.stream) return
    this.stream = stream
    this.cancelTimeout = this.clock.after(10_000, () => this.back('failed'))
    const decoder = new RemoteDesktopControlDecoder()
    const ended = () => this.finish('closed')
    this.cleanup.push(stream.onClose(ended))
    if (!this.closed) this.cleanup.push(stream.onEnd(ended))
    if (this.closed) return
    this.cleanup.push(
      stream.onData((bytes) => {
        if (this.closed) return
        stream.consume(bytes.length)
        const result = decoder.push(bytes)
        if (!result.ok) return this.back('failed')
        for (const message of result.messages) {
          if (this.closed) break
          try {
            this.signal(role, message)
          } catch {
            this.back('failed')
          }
        }
      }),
    )
    if (role === 'viewer' && !this.closed) {
      try {
        const pc = this.create()
        const video = new this.connection.peers.Video(MID, 'SendRecv')
        video.addH264Codec(PAYLOAD_TYPE)
        video.addSSRC(this.ssrc, MID)
        this.attach(pc.addTrack(video))
        pc.setLocalDescription()
      } catch {
        this.back('failed')
      }
    }
  }

  private create(device?: IceCredentials): PeerConnection {
    const { peers, stun, turn = [] } = this.connection
    const pc = (this.pc = new peers.PeerConnection('rd-media', {
      iceServers: [...selectStunServers(stun), ...turn],
    }))
    pc.onLocalDescription((sdp, type) => {
      if (this.closed || this.described) return
      this.described = true
      this.write({ type: type === 'offer' ? 'media.offer' : 'media.answer', sdp })
      for (const candidate of this.pending.splice(0)) this.write(candidate)
      if (device && type === 'answer') void this.addRelay(pc, device, sdp)
    })
    pc.onLocalCandidate((candidate, mid) => {
      if (
        this.closed ||
        this.opened ||
        this.localCount >= MAX_P2P_CANDIDATES ||
        mid !== MID ||
        !validCandidate(candidate)
      )
        return
      this.localCount++
      const msg: Candidate = { type: 'media.candidate', candidate, mid }
      if (this.described) this.write(msg)
      else this.pending.push(msg)
    })
    const stateChanged = (state: string) => {
      if (state === 'closed' || state === 'failed') this.back(state)
    }
    pc.onStateChange(stateChanged)
    pc.onIceStateChange(stateChanged)
    pc.onTrack((track) => this.attach(track))
    return pc
  }

  private async addRelay(pc: PeerConnection, device: IceCredentials, sdp: string): Promise<void> {
    const { register } = this.connection
    const host = credentials(sdp)
    if (!host || !register || this.closed) return
    const abort = new AbortController()
    this.cleanup.push(() => abort.abort())
    try {
      const node = await register(host, device, abort.signal)
      if (!node || this.closed || this.opened || this.localCount >= MAX_P2P_CANDIDATES) return
      const candidate = `candidate:1 1 UDP 1 ${node.address} ${node.port} typ relay raddr 0.0.0.0 rport 0`
      if (!validCandidate(candidate)) return
      pc.addRemoteCandidate(candidate, MID)
      this.localCount++
      this.write({ type: 'media.candidate', candidate, mid: MID })
    } catch {
      // Direct checks continue even if this optional candidate cannot be added.
    }
  }

  private signal(role: 'host' | 'viewer', message: unknown): void {
    if (!message || typeof message !== 'object') return this.back('failed')
    const msg = message as Signal
    switch (msg.type) {
      case 'media.back':
        if (!['closed', 'failed', 'silent', 'stuck'].includes(msg.reason))
          return this.back('failed')
        return this.finish(msg.reason)
      case 'media.candidate':
        if (
          !this.remoteSet ||
          msg.mid !== MID ||
          !validCandidate(msg.candidate) ||
          ++this.candidates > MAX_P2P_CANDIDATES
        )
          return this.back('failed')
        this.pc?.addRemoteCandidate(msg.candidate, MID)
        return
      case 'media.offer':
      case 'media.answer': {
        const offer = msg.type === 'media.offer'
        if (this.remoteSet || offer !== (role === 'host') || typeof msg.sdp !== 'string')
          return this.back('failed')
        const count = inlineCandidates(msg.sdp)
        if (count === null || count > MAX_P2P_CANDIDATES) return this.back('failed')
        this.candidates = count
        this.remoteSet = true
        const pc = offer
          ? this.create(this.connection.register ? credentials(msg.sdp) : undefined)
          : this.pc
        if (!pc) return this.back('failed')
        pc.setRemoteDescription(msg.sdp, offer ? 'offer' : 'answer')
        return
      }
      default:
        return this.back('failed')
    }
  }

  private write(message: Signal): void {
    if (!this.closed)
      void this.stream
        ?.write(encodeRemoteDesktopControlMessage(message))
        .catch(() => this.finish('failed'))
  }

  private attach(track: Track): void {
    if (this.closed || this.track) {
      track.close()
      return
    }
    this.track = track
    const open = () => {
      if (this.closed || this.opened) return
      this.opened = true
      this.cancelTimeout?.()
      try {
        const pair = this.pc?.getSelectedCandidatePair()
        this.relayed = pair?.local.type === 'relay' || pair?.remote.type === 'relay'
      } catch {
        // Missing path diagnostics must not prevent the track from opening.
      }
      this.events.open()
    }
    track.onOpen(open)
    track.onClosed(() => this.back('closed'))
    track.onError(() => this.back('failed'))
    track.onMessage((packet) => {
      if (
        !this.opened ||
        this.closed ||
        packet.length <= RTP_HEADER ||
        packet.length > MTU + RTP_HEADER ||
        packet[0] !== 0x80 ||
        packet[1] !== PAYLOAD_TYPE
      )
        return
      // Side traffic must not count as media activity or wake either poller.
      if (packet[RTP_HEADER] === SIDE) this.events.side?.(packet.subarray(RTP_HEADER + 1))
      else this.events.packet(packet.subarray(RTP_HEADER))
    })
    if (track.isOpen()) open()
  }

  get viaNode(): boolean {
    return this.relayed
  }

  sendSide(data: Uint8Array): boolean {
    const packet = encodeSide(data)
    return packet !== null && this.send(packet)
  }

  send(bytes: Uint8Array): boolean {
    if (this.closed || !this.opened || !bytes.length || bytes.length > MTU) return false
    const packet = Buffer.allocUnsafe(RTP_HEADER + bytes.length)
    packet[0] = 0x80
    packet[1] = PAYLOAD_TYPE
    packet.writeUInt16BE(this.sequence++ & 0xffff, 2)
    packet.writeUInt32BE((this.clock.now() * 90) >>> 0, 4)
    packet.writeUInt32BE(this.ssrc, 8)
    packet.set(bytes, RTP_HEADER)
    try {
      // A full socket queue can refuse one datagram without closing the track.
      return this.track?.sendMessageBinary(packet) ?? false
    } catch {
      this.back('failed')
      return false
    }
  }

  back(reason: BackReason): void {
    this.finish(reason, true)
  }
  close(): void {
    this.finish()
  }

  private finish(reason?: BackReason, notify = false): void {
    if (this.closed) return
    this.closed = true
    this.cancelTimeout?.()
    for (const off of this.cleanup.splice(0)) off()
    try {
      this.track?.close()
    } catch {
      /* Already closed. */
    }
    try {
      this.pc?.close()
    } catch {
      /* Already closed. */
    }
    const stream = this.stream
    if (stream && !stream.closed) void this.finishStream(stream, notify ? reason : undefined)
    if (reason) this.events.back(reason)
  }

  private async finishStream(stream: MediaStream, reason?: BackReason): Promise<void> {
    const cancel = () => {
      if (!stream.closed) void stream.cancel().catch(() => {})
    }
    if (reason) {
      // Give the fallback message time to flush, but never wait indefinitely for credit.
      const stop = this.clock.after(1000, cancel)
      try {
        await stream.write(encodeRemoteDesktopControlMessage({ type: 'media.back', reason }))
      } catch {
        // Cancelling a stream also rejects its pending writes.
      } finally {
        stop()
      }
    }
    cancel()
  }
}
