import { expect, it } from 'vitest'
import {
  encodeRemoteDesktopVideoFrame as encode,
  RemoteDesktopVideoStreamDecoder,
  type RemoteDesktopFrameKind,
  type RemoteDesktopVideoPacket,
} from '@shared/remote-desktop'
import { MediaHost } from './host'
import { decodeFeedback, type Feedback } from './feedback'
import { decodeShard, MTU, PING, SIDE } from './packet'
import { MediaViewer } from './viewer'
import type { MediaConnection, MediaClock } from './line'
import { clock, signals } from './testing'

function packet(
  kind: RemoteDesktopFrameKind,
  seq: number,
  displayIndex = 0,
  size = 1000,
): RemoteDesktopVideoPacket {
  return {
    kind,
    seq: seq >>> 0,
    displayIndex,
    width: displayIndex ? 1280 : 1920,
    height: 720,
    hardwareEncoded: true,
    cursorIncluded: false,
    timestampUs: 0,
    payload: new Uint8Array(size).fill(seq),
  }
}

function path(timer: MediaClock) {
  const sdp =
    'v=0\r\no=- 1 1 IN IP4 127.0.0.1\r\ns=-\r\nt=0 0\r\nm=video 9 UDP/TLS/RTP/SAVPF 96\r\na=mid:v\r\na=rtpmap:96 H264/90000\r\n'
  let seed = 77
  const link = {
    loss: 0.1,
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
    track = new Track()
    description: (sdp: string, kind: string) => void = () => {}
    incoming: (t: Track) => void = () => {}
    constructor() {
      tracks.push(this.track)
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

function setup(initial = 0) {
  const { timer, advance, alarms } = clock()
  const scheduled = new Map<number, number>()
  const after = timer.after
  timer.after = (ms, run) => {
    scheduled.set(ms, (scheduled.get(ms) ?? 0) + 1)
    return after(ms, run)
  }
  const { now } = timer
  const stream = signals()
  const { link, tracks, peers } = path(timer)
  const shown: { at: number; seq: number; display: number; key: boolean }[] = []
  let config: RemoteDesktopVideoPacket | undefined
  const reasons: string[] = []
  const viewer = new MediaViewer({
    clock: timer,
    back(reason) {
      reasons.push(reason)
    },
    show(p) {
      if (p.kind === 'config') {
        config = p
        return
      }
      const key = p.kind === 'key'
      if (key) {
        expect(config?.displayIndex).toBe(p.displayIndex)
        expect(config?.seq).toBe((p.seq - 1) >>> 0)
      } else if (p.kind === 'delta') {
        expect(config).toBeUndefined()
        expect(p.seq).toBe((shown.at(-1)!.seq + 1) >>> 0)
        expect(p.displayIndex).toBe(shown.at(-1)!.display)
      }
      config = undefined
      if (shown.length) expect((p.seq - shown.at(-1)!.seq) | 0).toBeGreaterThan(0)
      shown.push({ at: now(), seq: p.seq, display: p.displayIndex, key })
    },
  })
  const decoder = new RemoteDesktopVideoStreamDecoder()
  const video: number[] = []
  const events: { at: number; kind: 'key' | 'auto' | 'target'; fps?: number; bps?: number }[] = []
  let paused = false
  let key = true
  let seq = initial
  let display = 0
  const host = new MediaHost({
    clock: timer,
    writeVideo(bytes) {
      timer.after(1000, () => {
        const decoded = decoder.push(bytes)
        if (!decoded.ok) throw new Error(decoded.message)
        for (const packet of decoded.packets) {
          video.push(packet.seq)
          viewer.video(packet)
        }
      })
    },
    target(rate) {
      paused = rate?.fps === 0
      events.push({ at: now(), kind: rate ? 'target' : 'auto', ...rate })
    },
    requestKey() {
      key = true
      events.push({ at: now(), kind: 'key' })
    },
  })
  function send(forceKey = false, size?: number) {
    const fresh = forceKey || key
    seq = (seq + (fresh ? 2 : 1)) >>> 0
    const frame = encode(
      packet(fresh ? 'key' : 'delta', seq, display, size ?? (fresh ? 8000 : 3200)),
    )
    const bytes = fresh
      ? Buffer.concat([encode(packet('config', seq - 1, display, 16)), frame])
      : frame
    key = false
    host.video(bytes.subarray(0, 7))
    host.video(bytes.subarray(7, 43))
    host.video(bytes.subarray(43))
    return seq
  }
  function run(frames: number, interval = 34) {
    for (let i = 0; i < frames; i++) {
      if (!paused) send()
      advance(interval)
    }
  }
  function connect() {
    host.connect(stream.host, { peers, stun: [] })
    viewer.connect(stream.viewer, { peers, stun: [] })
  }
  function close() {
    host.close()
    viewer.close()
    const sent = link.sent
    advance(1100)
    expect(link.sent).toBe(sent)
    expect(alarms.size).toBe(0)
  }
  return {
    now,
    timer,
    scheduled,
    link,
    tracks,
    stream,
    events,
    reasons,
    viewer,
    host,
    send,
    run,
    connect,
    close,
    shown,
    advance,
    video,
    switchDisplay() {
      display++
    },
  }
}

it('exchanges opaque side packets only while open and reports a refused datagram', () => {
  const { timer, advance } = clock()
  const { peers, tracks, link } = path(timer)
  const stream = signals()
  link.loss = 0
  const input = new Uint8Array([1, 2, 3, 4])
  const cursor = new Uint8Array(MTU - 1).fill(42)
  const inputs: Uint8Array[] = []
  const cursors: Uint8Array[] = []
  let opened = 0
  const viewer = new MediaViewer({
    clock: timer,
    show() {},
    open() {
      opened++
    },
    side: (data) => cursors.push(new Uint8Array(data)),
  })
  const host = new MediaHost({
    clock: timer,
    writeVideo() {},
    requestKey() {},
    target() {},
    side: (data) => inputs.push(new Uint8Array(data)),
  })
  expect(viewer.sendSide(input)).toBe(false)
  host.connect(stream.host, { peers, stun: [] })
  expect(host.sendSide(cursor)).toBe(false)
  expect(opened).toBe(0)
  viewer.connect(stream.viewer, { peers, stun: [] })
  expect(opened).toBe(1)
  expect(viewer.sendSide(input)).toBe(true)
  expect(host.sendSide(cursor)).toBe(true)
  expect(host.sendSide(new Uint8Array(MTU))).toBe(false)
  advance(120)
  expect(inputs).toEqual([input])
  expect(cursors).toEqual([cursor])
  tracks[0].sendMessageBinary = () => false
  expect(viewer.sendSide(input)).toBe(false)
  expect(link.closed).toBe(0)
  viewer.close()
  host.close()
  expect(viewer.sendSide(input)).toBe(false)
  expect(host.sendSide(cursor)).toBe(false)
})

it('keeps rates, feedback, loss counts and idle polling identical with side traffic', () => {
  function run(side: boolean) {
    const s = setup()
    s.link.loss = 0
    s.connect()
    const reports: Feedback[] = []
    const [viewer, host] = s.tracks
    const send = viewer.sendMessageBinary.bind(viewer)
    viewer.sendMessageBinary = (p) => {
      const report = decodeFeedback(p.subarray(12))
      if (report) reports.push(report)
      return send(p)
    }
    let dropped = false
    const picture = host.sendMessageBinary.bind(host)
    host.sendMessageBinary = (p) => {
      if (!dropped && decodeShard(p.subarray(12))) {
        dropped = true
        return true
      }
      return picture(p)
    }
    const data = new Uint8Array(128)
    const exchange = () => {
      if (!side) return
      s.viewer.sendSide(data)
      s.host.sendSide(data)
    }
    s.advance(150)
    for (let i = 0; i < 30; i++) {
      exchange()
      s.run(1)
    }
    s.advance(1000)
    s.scheduled.clear()
    exchange()
    s.advance(250)
    expect(s.scheduled.has(3) || s.scheduled.has(8)).toBe(false)
    expect(reports.some((r) => r.losses.some(([, , lost]) => lost > 0))).toBe(true)
    expect(s.events.some((event) => event.bps)).toBe(true)
    s.close()
    return { reports, rates: s.events }
  }
  expect(run(true)).toEqual(run(false))
})

it('still detects media silence when only side packets get through', () => {
  const s = setup()
  s.link.loss = 0
  s.connect()
  s.run(30)
  for (const track of s.tracks) {
    const send = track.sendMessageBinary.bind(track)
    track.sendMessageBinary = (p) => p[12] !== SIDE || send(p)
  }
  const data = new Uint8Array(128)
  for (let i = 0; i < 22; i++) {
    s.host.sendSide(data)
    s.viewer.sendSide(data)
    s.advance(200)
  }
  expect(s.reasons).toEqual(['silent'])
  s.close()
})

it('keeps four deltas on reliable video after feedback and switches only at the next key', () => {
  const s = setup()
  s.link.loss = 0
  s.send()
  s.advance(1000)
  s.connect()
  s.advance(115)
  expect(s.events.map((e) => e.kind)).toEqual(['target', 'key'])
  const deltas = [3, 4, 5, 6]
  for (const seq of deltas) {
    s.host.video(encode(packet('delta', seq)))
    s.advance(34)
  }
  expect(s.link.pictures).toBe(0)
  s.advance(1000)
  expect(s.video).toEqual([1, 2, ...deltas])
  expect(s.shown.map((p) => p.seq)).toEqual([2, ...deltas])
  s.host.video(encode(packet('config', 7)))
  s.host.video(encode(packet('key', 8)))
  s.advance(200)
  expect(s.link.pictures).toBeGreaterThan(0)
  expect(s.shown.at(-1)).toMatchObject({ key: true, seq: 8 })
  s.advance(1000)
  expect(s.video).toEqual([1, 2, ...deltas])
  expect(s.reasons).toEqual([])
  s.close()
})

it('switches at a fresh key over a lossy 230 ms path, ignoring delayed video across wrap', () => {
  const s = setup(0xffffffc0)
  s.run(45)
  s.connect()
  s.run(150)
  expect(s.events.slice(0, 2).map((e) => e.kind)).toEqual(['target', 'key'])
  expect(s.events[0].at).toBeGreaterThanOrEqual(45 * 34 + 115)
  expect(s.shown.at(-1)!.seq).toBeGreaterThan(100)
  for (let i = 1; i < s.shown.length; i++)
    expect(s.shown[i].at - s.shown[i - 1].at).toBeLessThan(1000)
  expect(s.video).not.toContain(s.shown.at(-1)!.seq)
  expect(s.reasons).toEqual([])
  s.close()
})

it('returns to video within five seconds of a total outage and starts with a config and key', () => {
  const s = setup()
  s.run(40)
  s.connect()
  s.run(90)
  s.link.loss = 1
  const cut = s.now()
  // Capture at 30 Hz. Once stopped, it can restart on the first frame boundary
  // following the request for a key.
  for (let i = 0; i < 170; i++) {
    s.run(1, cut + Math.round(((i + 1) * 1000) / 30) - s.now())
  }
  const back = s.events.find((e) => e.kind === 'auto')!
  expect(back.at - cut).toBeLessThanOrEqual(4000)
  expect(s.reasons).toEqual(['silent'])
  const first = s.shown.find((frame) => frame.at >= back.at)!
  console.info(
    'Outage to fallback',
    back.at - cut,
    'ms, first reliable picture',
    first.at - cut,
    'ms',
  )
  expect(first.at - cut).toBeLessThanOrEqual(5000)
  expect(first.key).toBe(true)
  expect(s.video).toContain(first.seq)
  expect(s.shown.at(-1)!.at).toBeGreaterThan(cut + 5300)
  s.close()
})

it('recovers on the same track after a one second outage and resumes after an idle pause', () => {
  const s = setup()
  s.connect()
  s.run(90)
  s.link.loss = 1
  s.run(30)
  s.link.loss = 0.1
  s.run(90)
  expect(s.shown.at(-1)!.at).toBeGreaterThan(s.now() - 600)
  expect(s.events.some((e) => e.fps === 0)).toBe(true)
  expect(s.events.some((e) => e.kind === 'auto')).toBe(false)
  s.advance(3000)
  s.run(40)
  expect(s.shown.at(-1)!.at).toBeGreaterThan(s.now() - 600)
  expect(s.reasons).toEqual([])
  s.close()
})

it('resumes on the same track within 500 ms after a three second outage', () => {
  const s = setup()
  s.connect()
  s.run(90)
  s.link.loss = 1
  s.run(100, 30)
  expect(s.events.at(-1)?.fps).toBe(0)
  expect(s.reasons).toEqual([])
  const restored = s.now()
  const before = s.shown.length
  s.link.loss = 0.1
  s.run(30)
  expect(s.events.some((e) => e.kind === 'auto')).toBe(false)
  expect(s.reasons).toEqual([])
  expect(s.link.closed).toBe(0)
  const first = s.shown[before]
  expect(first.key).toBe(true)
  expect(first.at - restored).toBeLessThanOrEqual(500)
  console.info('First picture after a three second outage', first.at - restored, 'ms')
  s.close()
})

it('supersedes a large key on display change and tolerates two late frames during a stop', () => {
  const s = setup()
  s.link.loss = 0
  s.connect()
  s.run(30)
  const keys = s.events.filter((e) => e.kind === 'key').length
  s.send(true, 100_000)
  expect(s.events.at(-1)?.fps).toBe(0)
  s.send(false, 2000)
  s.send(false, 2000)
  s.advance(400)
  expect(s.events.filter((e) => e.kind === 'key')).toHaveLength(keys)
  s.send(true, 90_000)
  s.advance(6)
  s.switchDisplay()
  const latest = s.send(true)
  s.run(30)
  expect(s.shown.some((f) => f.seq === latest && f.display === 1)).toBe(true)
  expect(s.shown.at(-1)!.display).toBe(1)
  s.close()
})

it('retries a missing key every 500 ms and stops both ends mid-switch', () => {
  for (const side of ['host', 'viewer'] as const) {
    const s = setup()
    s.link.loss = 0
    s.connect()
    s.advance(700)
    expect(s.events.filter((e) => e.kind === 'key')).toHaveLength(2)
    s[side].close()
    const sent = s.link.sent
    s.send()
    s.advance(1100)
    expect(s.link.sent).toBe(sent)
    expect(s.link.closed).toBe(2)
    s.close()
  }
})

it('falls back immediately and delivers the first JPEG over reliable video', () => {
  const s = setup()
  s.link.loss = 0
  s.connect()
  s.advance(150)
  const key = s.send()
  s.advance(200)
  expect(s.shown.at(-1)?.seq).toBe(key)
  expect(s.video).toEqual([])
  s.host.video(encode(packet('jpeg', key + 1)))
  expect(s.reasons).toEqual(['failed'])
  s.advance(1000)
  expect(s.video).toEqual([key + 1])
  expect(s.shown.at(-1)?.seq).toBe(key + 1)
  s.close()
})

it('keeps a JPEG-only stream entirely on reliable video', () => {
  const s = setup()
  s.link.loss = 0
  s.connect()
  s.advance(150)
  expect(s.events.at(-1)?.kind).toBe('key')
  const frames = [1, 2, 3, 4]
  for (const seq of frames) {
    s.host.video(encode(packet('jpeg', seq, 0, 80_000)))
    s.advance(30)
  }
  s.advance(1000)
  expect(s.link.pictures).toBe(0)
  expect(s.video).toEqual(frames)
  expect(s.shown.map((p) => p.seq)).toEqual(frames)
  expect(s.reasons).toEqual([])
  s.close()
})

it('falls back on track close, suppressing deltas until the next key', () => {
  const s = setup()
  s.connect()
  s.run(60)
  const last = s.send()
  s.tracks[1].closed()
  s.host.video(encode(packet('delta', last + 1)))
  s.advance(600)
  s.host.video(encode(packet('config', last + 2)))
  s.host.video(encode(packet('key', last + 3)))
  s.host.video(encode(packet('delta', last + 4)))
  s.advance(1100)
  expect(s.reasons).toEqual(['closed'])
  expect(s.video).not.toContain(last + 1)
  expect(s.video.slice(-3)).toEqual([last + 2, last + 3, last + 4])
  expect(s.events.filter((e) => e.kind === 'auto')).toHaveLength(1)
  s.close()
})

it('recovers a completely lost first media key on a still desktop within a second', () => {
  const s = setup()
  s.link.loss = 0
  s.connect()
  s.advance(120)
  expect(s.events.at(-1)?.kind).toBe('key')
  s.link.dropPictures = true
  const first = s.send(true, 30_000)
  s.advance(120)
  expect(s.shown).toEqual([])
  s.link.dropPictures = false
  s.advance(880)
  expect(s.shown.map((p) => p.seq)).toEqual([first])
  expect(s.video).toEqual([])
  expect(s.reasons).toEqual([])
  s.close()
})

it('falls back when pings arrive but missing pictures never recover', () => {
  const s = setup()
  s.link.loss = 0
  s.connect()
  s.run(35)
  s.send(true, 70_000)
  s.advance(12)
  s.link.dropPictures = true
  s.advance(4900)
  expect(s.reasons).toEqual([])
  s.advance(500)
  expect(s.reasons).toEqual(['stuck'])
  s.close()
})

it('resumes with a fresh key after a partial key and a hidden outage', () => {
  const s = setup()
  s.link.loss = 0
  s.connect()
  s.advance(150)
  const lost = s.send(true, 200_000)
  s.advance(260)
  expect(s.link.pictures).toBeGreaterThan(0)
  expect(s.shown).toEqual([])
  s.viewer.setHidden(true)
  s.link.loss = 1
  s.advance(1000)
  s.link.loss = 0
  // Capture stays paused while the window is hidden.
  s.advance(10_000)
  expect(s.reasons).toEqual([])
  expect(s.shown).toEqual([])
  s.viewer.setHidden(false)
  const before = s.events.length
  s.advance(600)
  expect(s.events.slice(before).some((event) => event.kind === 'key')).toBe(true)
  s.run(20)
  expect(s.shown[0]).toMatchObject({ key: true, seq: lost + 2 })
  expect(s.shown.at(-1)?.key).toBe(false)
  expect(s.video).toEqual([])
  expect(s.reasons).toEqual([])
  s.close()
})

it('starts a fresh five second stall deadline when the viewer becomes visible', () => {
  const s = setup()
  s.link.loss = 0
  s.connect()
  s.advance(150)
  s.send(true, 200_000)
  s.advance(260)
  s.link.dropPictures = true
  s.viewer.setHidden(true)
  s.advance(3000)
  s.viewer.setHidden(false)
  s.advance(4900)
  expect(s.reasons).toEqual([])
  s.viewer.setHidden(false)
  s.advance(160)
  expect(s.reasons).toEqual(['stuck'])
  s.close()
})

it('still detects four seconds of silence while hidden', () => {
  const s = setup()
  s.link.loss = 0
  s.connect()
  s.run(30)
  s.viewer.setHidden(true)
  s.tracks[1].sendMessageBinary = () => true
  s.advance(3900)
  expect(s.reasons).toEqual([])
  s.advance(300)
  expect(s.reasons).toEqual(['silent'])
  s.close()
})

it('uses slower idle timers, throttles hidden reports and wakes on the first picture', () => {
  const s = setup()
  s.link.loss = 0
  s.connect()
  s.run(35)
  s.advance(1000)
  s.scheduled.clear()
  s.viewer.setHidden(true)
  const before = s.link.reports
  s.advance(1500)
  expect(s.link.reports - before).toBe(3)
  expect(s.scheduled.get(50)).toBe(60)
  expect(s.scheduled.has(3) || s.scheduled.has(8)).toBe(false)
  s.viewer.setHidden(false)
  const seq = s.send(true, 100)
  s.advance(130)
  expect(s.scheduled.has(3) && s.scheduled.has(8)).toBe(true)
  expect(s.shown.at(-1)!.seq).toBe(seq)
  expect(s.reasons).toEqual([])
  s.close()
})

it('replaces just the old attempt for a viewer and ignores its late callbacks', () => {
  const s = setup()
  s.link.loss = 0
  s.connect()
  s.run(35)
  const next = signals()
  const { peers, link } = path(s.timer)
  s.host.connect(next.host, { peers, stun: [] })
  expect(s.stream.host.closed).toBe(true)
  expect(s.link.closed).toBe(2)
  s.tracks[1].closed()
  expect(next.host.closed).toBe(false)
  expect(link.sent).toBe(0)
  s.close()
  expect(next.host.closed).toBe(true)
})

it('waits for valid feedback before changing rates and coalesces changes until the next update', () => {
  const s = setup()
  s.link.loss = 0
  s.link.dropReports = true
  s.connect()
  s.run(15)
  expect(s.events).toEqual([])
  s.link.dropReports = false
  s.advance(180)
  expect(s.events.map((e) => e.kind)).toEqual(['target', 'key'])
  const first = s.events[0]
  s.host.setLimits({ bps: 1_800_000, fps: 15 })
  s.host.setLimits({ bps: 1_500_000, fps: 15 })
  s.advance(60)
  const targets = s.events.filter((e) => e.kind === 'target')
  expect(targets.at(-1)?.at).toBeGreaterThanOrEqual(first.at + 50)
  expect(targets.at(-1)).toMatchObject({ bps: 1_500_000, fps: 15 })
  const count = targets.length
  s.host.setLimits({ bps: 1_520_000, fps: 15 })
  s.advance(100)
  expect(s.events.filter((e) => e.kind === 'target')).toHaveLength(count)
  s.close()
})

it('keeps old configs out of the decoder and requires a new key to change sources', () => {
  const s = setup()
  s.link.loss = 0
  s.connect()
  s.run(50)
  const last = s.shown.at(-1)!.seq
  s.viewer.video(packet('config', last - 1))
  s.viewer.video(packet('key', last))
  s.viewer.video(packet('delta', last + 1))
  expect(s.shown.at(-1)?.seq).toBe(last)
  s.viewer.video(packet('config', last + 29))
  s.viewer.video(packet('key', last + 30))
  s.run(10)
  expect(s.shown.at(-1)?.seq).toBe(last + 30)
  s.close()
})

it('stops on missing feedback even if pings continue to reach the viewer', () => {
  const s = setup()
  s.link.loss = 0
  s.connect()
  s.run(60)
  s.link.dropReports = true
  s.run(45)
  expect(s.events.at(-1)?.fps).toBe(0)
  s.run(45)
  expect(s.reasons).toEqual([])
  s.run(45)
  expect(s.events.filter((e) => e.kind === 'auto')).toHaveLength(1)
  expect(s.reasons).toEqual(['silent'])
  s.close()
})

it('forwards original reliable packet bytes, including split headers and empty payloads', () => {
  const sent: Uint8Array[] = []
  const host = new MediaHost({
    writeVideo(bytes) {
      sent.push(bytes)
    },
    target() {},
    requestKey() {},
  })
  const key = encode(packet('key', 1, 0, 0))
  key[3] |= 0x80
  const delta = encode(packet('delta', 2))
  const bytes = Buffer.concat([key, delta, delta])
  expect(host.video(bytes.subarray(0, 15))).toBe(true)
  expect(sent).toHaveLength(0)
  expect(host.video(bytes.subarray(15))).toBe(true)
  expect(Buffer.concat(sent)).toEqual(bytes)
  const bad = key.slice()
  bad.fill(255, 20)
  expect(host.video(bad)).toBe(false)
  expect(host.video(delta)).toBe(false)
  host.close()
})

it('keeps the legacy path going when the track never gets its first report', () => {
  const s = setup()
  s.link.dropReports = true
  s.connect()
  s.run(100)
  expect(s.reasons).toEqual([])
  s.run(30)
  expect(s.reasons).toEqual(['silent'])
  expect(s.events).toEqual([])
  expect(s.shown.at(-1)!.seq).toBeGreaterThan(65)
  s.close()
})

it('does not borrow an old display config for a new resolution during fallback', async () => {
  const written: Uint8Array[] = []
  const { timer, advance, alarms } = clock()
  const stream = signals()
  const { peers, tracks, link } = path(timer)
  link.loss = 0
  const viewer = new MediaViewer({ clock: timer, show() {} })
  const host = new MediaHost({
    clock: timer,
    writeVideo(p) {
      written.push(p)
    },
    target() {},
    requestKey() {},
  })
  host.connect(stream.host, { peers, stun: [] })
  viewer.connect(stream.viewer, { peers, stun: [] })
  advance(150)
  host.video(encode(packet('config', 1)))
  host.video(encode(packet('key', 2)))
  advance(150)
  tracks[1].closed()
  host.video(encode({ ...packet('key', 3), width: 1600 }))
  expect(written).toEqual([])
  host.video(encode({ ...packet('config', 4), width: 1600 }))
  host.video(encode({ ...packet('key', 5), width: 1600 }))
  expect(written).toHaveLength(2)
  host.close()
  viewer.close()
  await Promise.resolve()
  advance(200)
  expect(alarms.size).toBe(0)
})

it('keeps pictures flowing when every twentieth datagram is refused', () => {
  const s = setup()
  s.link.loss = 0
  s.connect()
  s.advance(150)
  let refused = 0
  for (const track of s.tracks) {
    const send = track.sendMessageBinary.bind(track)
    let attempts = 0
    track.sendMessageBinary = (bytes) => {
      if (++attempts % 20 !== 0) return send(bytes)
      refused++
      return false
    }
  }
  for (let second = 0; second < 5; second++) {
    const before = s.shown.length
    s.run(30, 1000 / 30)
    expect(s.reasons).toEqual([])
    expect(s.shown.length - before).toBeGreaterThan(20)
  }
  expect(refused).toBeGreaterThan(0)
  expect(s.video).toHaveLength(0)
  expect(s.link.closed).toBe(0)
  s.close()
})

it('falls back when the track throws on send', () => {
  const s = setup()
  s.link.loss = 0
  s.connect()
  s.advance(150)
  s.tracks[1].sendMessageBinary = () => {
    throw new Error('Track closed')
  }
  s.send()
  s.advance(10)
  expect(s.reasons).toEqual(['failed'])
  expect(s.link.closed).toBe(2)
  s.close()
})

it.each(['video', 'media'])('shows deltas across a config sequence gap on %s', (route) => {
  const { timer, advance, alarms } = clock()
  const { peers, link } = path(timer)
  link.loss = 0
  const shown: number[] = []
  const viewer = new MediaViewer({
    clock: timer,
    show(p) {
      shown.push(p.seq)
    },
  })
  const host = new MediaHost({
    clock: timer,
    writeVideo() {
      throw new Error('Unexpected fallback')
    },
    target() {},
    requestKey() {},
  })
  if (route === 'media') {
    const stream = signals()
    host.connect(stream.host, { peers, stun: [] })
    viewer.connect(stream.viewer, { peers, stun: [] })
    advance(150)
  }
  for (const p of [
    packet('config', 7),
    packet('key', 8),
    packet('delta', 9),
    packet('config', 10, 1),
    packet('delta', 11),
    packet('config', 12, 1),
    packet('key', 13, 1),
    packet('delta', 14, 1),
  ]) {
    if (route === 'media') host.video(encode(p))
    else viewer.video(p)
    advance(34)
  }
  advance(150)
  expect(shown).toEqual([7, 8, 9, 11, 12, 13, 14])
  host.close()
  viewer.close()
  advance(150)
  expect(alarms.size).toBe(0)
})

it('preserves every reliable byte when a config precedes a delta', () => {
  const sent: Uint8Array[] = []
  const host = new MediaHost({
    writeVideo(bytes) {
      sent.push(bytes)
    },
    target() {},
    requestKey() {},
  })
  const bytes = Buffer.concat(
    [
      packet('config', 7),
      packet('key', 8),
      packet('delta', 9),
      packet('config', 10, 1),
      packet('delta', 11),
      packet('config', 12, 1),
      packet('key', 13, 1),
    ].map(encode),
  )
  let start = 0
  for (const end of [7, 1031, 2050, 4090, 5077, bytes.length]) {
    expect(host.video(bytes.subarray(start, end))).toBe(true)
    start = end
  }
  expect(Buffer.concat(sent).equals(bytes)).toBe(true)
  host.close()
})

it('flushes held configs in order until a matching key switches to media', () => {
  const { timer, advance, alarms } = clock()
  const { peers, link } = path(timer)
  const stream = signals()
  const sent: Uint8Array[] = []
  const host = new MediaHost({
    clock: timer,
    writeVideo(bytes) {
      sent.push(bytes)
    },
    target() {},
    requestKey() {},
  })
  const viewer = new MediaViewer({ clock: timer, show() {} })
  link.loss = 0
  host.connect(stream.host, { peers, stun: [] })
  viewer.connect(stream.viewer, { peers, stun: [] })
  advance(150)
  const reliable = [
    packet('config', 1, 1),
    packet('config', 2, 1),
    packet('delta', 3),
    packet('config', 4, 1),
    packet('key', 5),
  ].map(encode)
  host.video(Buffer.concat([...reliable, encode(packet('config', 6)), encode(packet('key', 7))]))
  expect(Buffer.concat(sent).equals(Buffer.concat(reliable))).toBe(true)
  host.close()
  viewer.close()
  advance(150)
  expect(alarms.size).toBe(0)
})
