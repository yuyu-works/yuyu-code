import { readFileSync, writeFileSync } from 'node:fs'
import { expect, it } from 'vitest'
import {
  encodeRemoteDesktopControlMessage as signal,
  encodeRemoteDesktopVideoFrame as encode,
  type RemoteDesktopVideoPacket as Video,
  type RemoteDesktopViewerToHostControl as Control,
} from '@shared/remote-desktop'
import { CursorGate, InputCopies } from '@shared/remote-desktop-copies'
import { decodeFeedback, encodeFeedback, type Feedback } from './feedback'
import { MediaLine } from './line'
import { decodePing, decodeShard, encodePing, encodeShard, encodeSide, layout } from './packet'
import { parityShard, repair } from './parity'
import { decodePicture, matchesConfig } from './picture'
import { MediaReceiver } from './receiver'
import { clock, path, signals } from './testing'
import { MediaViewer } from './viewer'

const b64 = (bytes: Uint8Array) => Buffer.from(bytes).toString('base64')
const json = (value: unknown) => Buffer.from(JSON.stringify(value))
const max = 0xffffffff

function video(kind: Video['kind'], seq: number, size = 7): Video {
  return {
    kind,
    seq,
    width: 1280,
    height: 720,
    displayIndex: 1,
    cursorIncluded: false,
    hardwareEncoded: true,
    timestampUs: 123456789012,
    payload: Uint8Array.from({ length: size }, (_, i) => (seq + 79 * i) & 255),
  }
}

const config = video('config', 1)
const key = video('key', 2)
const delta = video('delta', 3)
const picture = Buffer.concat([encode(config), encode(key)])
const describeVideo = (p: Video) => ({ ...p, payload: b64(p.payload) })

function pictures() {
  const inputs = [
    picture,
    encode(key),
    encode(delta),
    encode(config),
    encode(video('jpeg', 1)),
    picture.subarray(0, -1),
    Buffer.concat([encode(config), encode(delta)]),
    Buffer.concat([encode(config), encode({ ...key, displayIndex: 0 })]),
    Buffer.concat([encode(key), encode(delta)]),
    Buffer.alloc(4),
  ]
  return inputs.map((bytes) => {
    const p = decodePicture(bytes)
    return {
      bytes: b64(bytes),
      frame: p ? describeVideo(p.frame) : null,
      config: p?.config ? describeVideo(p.config) : null,
    }
  })
}

function split(bytes: Uint8Array, frame: number, isKey: boolean, sequence: number, parity = 0) {
  const { size, count, blocks } = layout(bytes.length)
  expect(blocks).toBe(1)
  const data = Array.from({ length: count }, (_, i) => {
    const shard = new Uint8Array(size)
    shard.set(bytes.subarray(i * size, (i + 1) * size))
    return shard
  })
  return (index: number, resent = false) =>
    encodeShard({
      frame,
      bytes: bytes.length,
      key: isKey,
      captured: 10.25,
      block: 0,
      blocks,
      data: count,
      parity,
      index,
      sequence: (sequence + index) >>> 0,
      segment: sequence === max ? 65535 : 0,
      resent,
      sent: 12.5 + index,
      rtt: 200,
      payload: data[index] ?? parityShard(data, index),
    })
}

const first = split(picture, 1, true, max)(0)
const second = split(encode(delta), 2, false, 0)(0)
const large = split(encode(video('key', 2, 2281)), 1, true, 1, 1)
const third = split(encode(video('delta', 4)), 3, false, 1)(0)
function changed(bytes: Uint8Array, at: number, value: number) {
  const copy = Uint8Array.from(bytes)
  copy[at] = value
  return copy
}

function wire() {
  const f: Feedback = {
    sequence: max,
    key: 0,
    echo: 321.25,
    held: 14,
    delay: -17.5,
    samples: [
      {
        segment: 65535,
        count: 2,
        bytes: 105,
        first: 1,
        last: 9,
        firstSent: 18.5,
        lastSent: 26.5,
        delay: -17.5,
        idle: 8,
      },
    ],
    requests: [
      [max, 0, 2],
      [0, 255, 0],
      [1, 1, 255],
    ],
    losses: [[max, 0, 1]],
  }
  const full = encodeFeedback(f)
  const empty = encodeFeedback({
    sequence: 0,
    key: null,
    echo: null,
    held: 0,
    delay: null,
    samples: [],
    requests: [],
    losses: [],
  })
  return {
    shards: [
      first,
      second,
      large(3),
      large(1, true),
      first.subarray(0, 40),
      changed(first, 1, 4),
      changed(first, 7, 1),
      changed(first, 6, 6),
      changed(first, 36, 255),
      changed(first, 20, 127),
    ].map((bytes) => {
      const s = decodeShard(bytes)
      return { bytes: b64(bytes), shard: s ? { ...s, payload: b64(s.payload) } : null }
    }),
    pings: [encodePing(max), encodePing(0), Uint8Array.of(3, 1), Uint8Array.of(4, 0, 0, 0, 0)].map(
      (bytes) => ({ bytes: b64(bytes), frame: decodePing(bytes) }),
    ),
    sides: [
      json([{ n: 2, after: 1, event: { kind: 'mouseMove', x: 0, y: 1 } }]),
      new Uint8Array(1099),
      new Uint8Array(1100),
    ].map((payload) => {
      const side = encodeSide(payload)
      return { payload: b64(payload), bytes: side ? b64(side) : null }
    }),
    feedback: [
      full,
      empty,
      full.subarray(0, -1),
      changed(full, 1, 0),
      changed(full, 5, 1),
      changed(full, 2, 5),
      changed(full, 16, 127),
    ].map((bytes) => ({ bytes: b64(bytes), feedback: decodeFeedback(bytes) })),
    parity: [[0], [0, 2], [0, 1, 2]].map((missing) => {
      const data = [1, 2, 3, 4].map((n) => video('key', n, 31).payload)
      const parity = [4, 5].map((i) => parityShard(data, i))
      const shards = new Map(
        [...data, ...parity]
          .map((bytes, i) => [i, bytes] as const)
          .filter(([i]) => !missing.includes(i)),
      )
      const repaired = repair(shards, data.length)
      if (repaired) data.forEach((bytes, i) => expect(shards.get(i)).toEqual(bytes))
      return { data: data.map(b64), parity: parity.map(b64), missing, repaired }
    }),
    pictures: pictures(),
    matchesConfig: [
      config,
      { ...config, width: 0, height: 0 },
      { ...config, width: 10 },
      { ...config, height: 10 },
      { ...config, displayIndex: 0 },
    ].map((c) => ({
      config: describeVideo(c),
      frame: describeVideo(key),
      matches: matchesConfig(c, key),
    })),
  }
}

type Action = [at: number, packet?: Uint8Array, hidden?: boolean]
function trace(name: string, actions: Action[]) {
  const { timer, advance } = clock()
  const send: string[] = []
  const show: { bytes: string; captured: number }[] = []
  const receiver = new MediaReceiver({
    now: timer.now,
    send: (p) => {
      send.push(b64(p))
    },
    show: (bytes, captured) => show.push({ bytes: b64(bytes), captured }),
  })
  const steps = actions.map(([at, packet, hidden = false]) => {
    advance(at - timer.now())
    if (packet) receiver.receive(packet)
    else receiver.tick(hidden)
    return {
      at,
      packet: packet ? b64(packet) : null,
      hidden,
      send: send.splice(0),
      show: show.splice(0),
      waitingSince: receiver.waitingSince,
      lastReceived: receiver.lastReceived,
    }
  })
  return { name, steps }
}

function traces() {
  return [
    trace('clean', [[0], [20, first], [36, second], [40], [80]]),
    trace('parity', [[0], [20, large(0)], [22, large(2)], [25, large(3)], [40]]),
    trace('resend', [
      [0],
      [20, large(0)],
      [23, large(3)],
      [40],
      [48],
      [56],
      [252, large(1, true)],
      [256],
    ]),
    trace('reordered', [
      [10, first],
      [11, third],
      [13, third],
      [16],
      [24],
      [28, second],
      [32, second],
      [72],
    ]),
    trace('lost-tail', [
      [20, first],
      [40],
      [400, encodePing(2)],
      [408],
      [416],
      [610, split(encode(delta), 2, false, 2)(0, true)],
      [656],
    ]),
    trace('new-key', [
      [10, large(0)],
      [40],
      [48],
      [100, split(encode(video('key', 6)), 3, true, 7)(0)],
      [110, large(1)],
      [152],
    ]),
    trace('hidden', [
      [0],
      [4, first],
      [8, encodePing(2)],
      [40, undefined, true],
      [500, undefined, true],
      [510, undefined, true],
      [520],
      [1200],
      [1210, split(picture, 3, true, 4)(0)],
      [1260],
    ]),
    trace('invalid', [
      [1, changed(first, 7, 1)],
      [4, split(encode(delta), 1, true, 8)(0)],
      [8],
      [20, second],
      [40, split(picture, 3, true, 9)(0)],
      [48],
    ]),
  ]
}

const sdp =
  'v=0\r\no=- 1 1 IN IP4 192.0.2.1\r\ns=-\r\nt=0 0\r\nm=video 9 UDP/TLS/RTP/SAVPF 96\r\na=mid:v\r\na=rtpmap:96 H264/90000\r\n'
const candidate = 'candidate:1 1 UDP 100 192.0.2.1 5000 typ host'
function accepts(answer: string, trickle?: string, mid = 'v') {
  const { timer } = clock()
  const { peers, tracks } = path(timer)
  const { viewer } = signals()
  let valid = true
  const line = new MediaLine(
    { peers, stun: [] },
    {
      open() {},
      packet() {},
      back() {
        valid = false
      },
    },
    timer,
  )
  line.start('viewer', viewer)
  expect(tracks).toHaveLength(1)
  viewer.push(signal({ type: 'media.answer', sdp: answer }))
  if (trickle !== undefined)
    viewer.push(signal({ type: 'media.candidate', candidate: trickle, mid }))
  line.close()
  return valid
}

function signaling() {
  const inline = 'a=' + candidate + '\r\n'
  return {
    sdp: [
      sdp,
      sdp + inline,
      sdp.replaceAll('\r\n', '\n'),
      sdp + inline.repeat(33),
      sdp.replace('mid:v', 'mid:a'),
      sdp.replace('H264', 'VP8'),
      sdp + 'm=audio 9 UDP/TLS/RTP/SAVPF 96\n',
      sdp + 'a=candidate:bad\n',
      sdp.replace('video 9', 'video 0'),
    ].map((sdp) => ({ sdp, valid: accepts(sdp) })),
    candidates: [
      candidate,
      'a=' + candidate,
      candidate.replace('host', 'srflx raddr 192.0.2.2 rport 6000'),
      candidate.replace('UDP', 'TCP'),
      candidate.replace('5000', '70000'),
      candidate.replace('192.0.2.1', 'example.invalid'),
      candidate + '\na=mid:v',
      candidate.replace('100 ', '4294967296 '),
      candidate,
    ].map((value, i) => {
      const mid = i === 8 ? 'a' : 'v'
      return { candidate: value, mid, valid: accepts(sdp, value, mid) }
    }),
  }
}

type Step = { at: number; hidden?: boolean; packet?: Uint8Array; video?: Video }
function viewerTrace(name: string, actions: Step[]) {
  const { timer, advance } = clock()
  const { peers, tracks } = path(timer)
  const stream = signals()
  const send: { at: number; bytes: string }[] = []
  const show: { at: number; bytes: string }[] = []
  const back: { at: number; reason: string }[] = []
  const viewer = new MediaViewer({
    clock: timer,
    show: (v) => show.push({ at: timer.now(), bytes: b64(encode(v)) }),
    back: (reason) => back.push({ at: timer.now(), reason }),
  })
  viewer.connect(stream.viewer, { peers, stun: [] })
  const track = tracks[0]!
  track.sendMessageBinary = (p) => {
    send.push({ at: timer.now(), bytes: b64(p.subarray(12)) })
    return true
  }
  stream.viewer.push(signal({ type: 'media.answer', sdp }))
  const header = Buffer.alloc(12)
  header.set([128, 96])
  const steps = actions.map(({ at, hidden, packet, video }) => {
    advance(at - timer.now())
    if (hidden !== undefined) viewer.setHidden(hidden)
    if (video) viewer.video(video)
    if (packet) track.message(Buffer.concat([header, packet]))
    return {
      at,
      hidden: hidden ?? null,
      video: video ? b64(encode(video)) : null,
      packet: packet ? b64(packet) : null,
    }
  })
  viewer.close()
  return { name, steps, send, show, back }
}

function viewers() {
  const silent = viewerTrace('silent', [{ at: 400 }, { at: 3999 }, { at: 4060 }])
  const stuck = viewerTrace('stuck', [
    { at: 10, packet: encodePing(2) },
    { at: 3010, packet: encodePing(2) },
    { at: 5030 },
  ])
  expect(silent.back[0]?.reason).toBe('silent')
  expect(stuck.back[0]?.reason).toBe('stuck')
  return [
    silent,
    stuck,
    viewerTrace('hidden', [
      { at: 8, packet: encodePing(1) },
      { at: 10, hidden: true },
      { at: 3000, packet: encodePing(1) },
      { at: 5500, hidden: false },
      { at: 5520, packet: split(picture, 2, true, 11)(0) },
      { at: 5600 },
    ]),
    viewerTrace('display', [
      { at: 1, video: video('key', max - 1) },
      { at: 2, video: video('delta', max) },
      { at: 3, packet: first },
      { at: 4, video: delta },
      { at: 5, packet: second },
      { at: 6, video: video('key', 2) },
      { at: 7, video: video('config', 4) },
      { at: 8, video: video('key', 5) },
      { at: 9, packet: split(encode(video('delta', 6)), 3, false, 6)(0) },
      { at: 10, video: video('delta', 6) },
      { at: 11, video: video('config', 7) },
      { at: 12, video: { ...video('key', 8), width: 123 } },
      { at: 13, packet: split(encode(video('key', 9)), 4, true, 7)(0) },
      { at: 14, video: video('delta', 10) },
    ]),
  ]
}

function inputs() {
  const { timer, advance } = clock()
  const send: { at: number; bytes: string }[] = []
  const copies = new InputCopies(timer, (bytes) =>
    send.push({ at: timer.now(), bytes: b64(bytes) }),
  )
  const move = (x: number): Control => ({ type: 'input', event: { kind: 'mouseMove', x, y: 0 } })
  const actions: [number, Control | boolean | null][] = [
    [0, move(0)],
    [1, true],
    [2, move(0.1)],
    [4, move(0.2)],
    [9, move(0.3)],
    [11, { type: 'input', event: { kind: 'mouseButton', button: 'left', action: 'down' } }],
    [15, move(0.4)],
    [20, move(0.5)],
    [25, { type: 'input.releaseAll' }],
    [130, { type: 'input', event: { kind: 'wheel', deltaX: 0, deltaY: 10 } }],
    [160, false],
    [170, move(1)],
    [200, true],
    [240, { type: 'input', event: { kind: 'text', text: 'ok' } }],
    [245, { type: 'video.ack', seq: 2 }],
    [248, { type: 'video.pause', paused: true }],
    [350, null],
  ]
  const steps = actions.map(([at, action]) => {
    advance(at - timer.now())
    const open = typeof action === 'boolean' ? action : null
    if (open !== null) copies.setOpen(open)
    const message = typeof action === 'object' ? action : null
    return { at, open, message, reliable: message ? copies.take(message) : null }
  })
  return { steps, send }
}

function cursors() {
  const gate = new CursorGate()
  const state = { type: 'cursor.state', x: 0, y: 1, visible: true, shape: 'arrow' } as const
  const image = '0123456789abcdef'
  const reliable = (n?: number) => {
    const message = n === undefined ? state : { ...state, n }
    return { reliable: message, accept: gate.reliable(message) }
  }
  const copy = (n: number, id?: string) => {
    const bytes = json({ ...state, n, image: id })
    return { copy: b64(bytes), accept: gate.copy(bytes) !== null }
  }
  const remember = () => {
    gate.image(image)
    return { image }
  }
  return [
    reliable(),
    copy(1),
    reliable(1),
    reliable(2),
    copy(2),
    copy(3, image),
    remember(),
    copy(3, image),
    reliable(),
    copy(5),
    copy(4),
    reliable(6),
  ]
}

it('reproduces the shared media vectors from the wire implementations', () => {
  const file = 'src/shared/remote/rd-media-vectors.json'
  const vectors = {
    version: 1,
    ...wire(),
    traces: traces(),
    viewers: viewers(),
    inputs: inputs(),
    cursors: cursors(),
    ...signaling(),
  }
  if ('1' === process.env.UPDATE_RD_MEDIA_VECTORS) writeFileSync(file, JSON.stringify(vectors))
  const text = readFileSync(file, 'utf8')
  expect(Buffer.byteLength(text)).toBeLessThan(300000)
  expect(JSON.parse(text)).toEqual(vectors)
})
