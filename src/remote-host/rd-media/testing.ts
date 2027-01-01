import type { MediaClock, MediaConnection, MediaStream } from './line'
import { PING } from './packet'

export function clock() {
  let time = 0
  const alarms = new Map<() => void, number>()
  const timer: MediaClock = {
    now: () => time,
    random: () => 0.25,
    after(ms, run) {
      const fire = () => run()
      alarms.set(fire, time + ms)
      return () => alarms.delete(fire)
    },
  }
  const advance = (ms: number) => {
    const end = time + ms
    while (alarms.size) {
      let next = Infinity
      let run: (() => void) | undefined
      for (const [callback, at] of alarms) {
        if (at < next) {
          next = at
          run = callback
        }
      }
      if (!run || next > end) break
      alarms.delete(run)
      time = next
      run()
    }
    time = end
  }
  return { timer, advance, alarms }
}

export function signals() {
  function side(): MediaStream & { push(bytes: Uint8Array): void; finish(): void } {
    let data: ((bytes: Uint8Array) => void) | undefined
    let end: (() => void) | undefined
    let close: (() => void) | undefined
    let closed = false
    return {
      get closed() {
        return closed
      },
      onClose(fn) {
        close = fn
        if (closed) fn()
        return () => {
          close = undefined
        }
      },
      onEnd(fn) {
        end = fn
        return () => {
          end = undefined
        }
      },
      onData(fn) {
        data = fn
        return () => {
          data = undefined
        }
      },
      consume() {},
      push(bytes) {
        data?.(bytes)
      },
      finish() {
        end?.()
      },
      async write(bytes) {
        const peer = this === host ? viewer : host
        peer.push(bytes.subarray(0, 3))
        peer.push(bytes.subarray(3))
      },
      async cancel() {
        if (closed) return
        closed = true
        close?.()
        const peer = this === host ? viewer : host
        if (!peer.closed) await peer.cancel()
      },
    }
  }
  const host = side()
  const viewer = side()
  return { host, viewer }
}

export function path(timer: MediaClock) {
  const sdp =
    'v=0\r\no=- 1 1 IN IP4 127.0.0.1\r\ns=-\r\nt=0 0\r\nm=video 9 UDP/TLS/RTP/SAVPF 96\r\na=mid:v\r\na=rtpmap:96 H264/90000\r\n'
  let seed = 77
  const link = {
    loss: 0.1,
    relay: false,
    dropPictures: false,
    dropReports: false,
    sent: 0,
    pictures: 0,
    reports: 0,
    closed: 0,
  }
  const tracks: Track[] = []
  class Track {
    open = () => {}
    closed = () => {}
    message: (p: Buffer) => void = () => {}
    onOpen(fn: () => void) {
      this.open = fn
    }
    onClosed(fn: () => void) {
      this.closed = fn
    }
    onMessage(fn: (p: Buffer) => void) {
      this.message = fn
    }
    onError() {}
    isOpen() {
      return false
    }
    close() {
      link.closed++
    }
    sendMessageBinary(p: Buffer) {
      const feedback = this === tracks[0]
      link.sent++
      if (feedback) link.reports++
      else if (p[12] !== PING) link.pictures++
      seed = (Math.imul(1664525, seed) + 1013904223) >>> 0
      if (
        seed / 2 ** 32 >= link.loss &&
        !(feedback ? link.dropReports : link.dropPictures && p[12] !== PING)
      ) {
        timer.after(115, () => {
          // A full outage also cuts packets still in flight.
          if (link.loss < 1) tracks[feedback ? 1 : 0].message(p)
        })
      }
      return true
    }
  }
  class Peer {
    addRemoteCandidate() {}
    track = new Track()
    description: (sdp: string, kind: string) => void = () => {}
    incoming: (t: Track) => void = () => {}
    constructor() {
      tracks.push(this.track)
    }
    getSelectedCandidatePair() {
      return { local: { type: 'host' }, remote: { type: link.relay ? 'relay' : 'host' } }
    }
    onLocalCandidate() {}
    onStateChange() {}
    onIceStateChange() {}
    onLocalDescription(fn: typeof this.description) {
      this.description = fn
    }
    onTrack(fn: typeof this.incoming) {
      this.incoming = fn
    }
    addTrack() {
      return this.track
    }
    setLocalDescription() {
      this.description(sdp, 'offer')
    }
    setRemoteDescription(_: string, kind: string) {
      if (kind === 'offer') {
        this.incoming(this.track)
        this.description(sdp, 'answer')
        this.track.open()
      } else this.track.open()
    }
    close() {}
  }
  const peers = {
    Video: class {
      addH264Codec() {}
      addSSRC() {}
    },
    PeerConnection: Peer,
  } as unknown as MediaConnection['peers']
  return { link, tracks, peers }
}
