import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { encodeRemoteDesktopVideoFrame, RemoteDesktopControlDecoder } from '@shared/remote-desktop'
import type { MuxStream } from '@shared/remote/stream-mux'
import { MediaHost } from './rd-media/host'
import { MEDIA_CHANNEL, systemClock } from './rd-media/line'
import { path, signals } from './rd-media/testing'
import { HostViewer } from './rd-viewer-lane'
import { Host, Line, RTT } from './rd-viewer-session.test-host'

beforeEach(() => {
  vi.useFakeTimers()
})
afterEach(() => {
  vi.useRealTimers()
})

it('passes the first ack of each new media key and still throttles ordinary frames', async () => {
  const line = new Line(new Host(), 'lan-direct')
  const { link, peers } = path(systemClock)
  link.loss = 0
  const connection = { peers, stun: [] }
  const stream = signals()
  const open = line.openStream.bind(line)
  line.openStream = async (target, meta) =>
    target.kind === 'plugin' && target.channel === MEDIA_CHANNEL
      ? (stream.viewer as unknown as MuxStream)
      : open(target, meta)
  const media = new MediaHost({ writeVideo: vi.fn(), target: vi.fn(), requestKey: vi.fn() })
  const shown: number[] = []
  const viewer = new HostViewer(
    'test',
    line,
    {
      control: vi.fn(),
      packet({ seq, kind }) {
        if (kind === 'config') return
        shown.push(seq)
        // A late decode from the preceding stream must not consume the new key's first ack.
        if (seq === 4) viewer.write({ type: 'video.ack', seq: 2, decodeMs: 120 })
        viewer.write({ type: 'video.ack', seq })
        viewer.write({ type: 'video.ack', seq, decodeMs: 3 })
      },
      closed: vi.fn(),
      warn: vi.fn(),
    },
    connection,
  )
  const send = (kind: 'config' | 'key' | 'delta', seq: number) =>
    media.video(
      encodeRemoteDesktopVideoFrame({
        kind,
        seq,
        displayIndex: 0,
        width: 64,
        height: 48,
        cursorIncluded: false,
        hardwareEncoded: true,
        timestampUs: seq * 1000,
        payload: Uint8Array.of(seq),
      }),
    )
  try {
    const opened = viewer.openControl({ mode: 'control' }, viewer.signal)
    await vi.advanceTimersByTimeAsync(RTT)
    await opened
    media.connect(stream.host, connection)
    void viewer.openMedia(vi.fn())
    await vi.advanceTimersByTimeAsync(150)
    send('config', 1)
    send('key', 2)
    await vi.advanceTimersByTimeAsync(120)
    media.discardPictures()
    send('config', 3)
    send('key', 4)
    await vi.advanceTimersByTimeAsync(300)
    send('delta', 5)
    await vi.advanceTimersByTimeAsync(300)
    send('delta', 6)
    await vi.advanceTimersByTimeAsync(200)
    expect(shown).toEqual([2, 4, 5, 6])
    expect(line.host.viewers.get('test')!.read.filter((m) => m.type === 'video.ack')).toEqual([
      { type: 'video.ack', seq: 2 },
      { type: 'video.ack', seq: 4 },
      { type: 'video.ack', seq: 6, decodeMs: 3 },
    ])
  } finally {
    viewer.close()
    media.close()
  }
})

it('holds just the latest move while a control write is pending and never passes a click', async () => {
  const line = new Line(new Host(), 'lan-direct')
  const viewer = new HostViewer('test', line, {
    control: vi.fn(),
    packet: vi.fn(),
    closed: vi.fn(),
    warn: vi.fn(),
  })
  const opened = viewer.openControl(
    { mode: 'control', cursorImages: true },
    new AbortController().signal,
  )
  await vi.advanceTimersByTimeAsync(RTT)
  await opened
  const stream = line.host.viewers.get('test')!.control
  const sent: unknown[] = []
  const decoder = new RemoteDesktopControlDecoder()
  let resume!: () => void
  const pending = new Promise<void>((resolve) => {
    resume = resolve
  })
  stream.write = async (bytes) => {
    const parsed = decoder.push(bytes)
    if (parsed.ok) sent.push(...parsed.messages)
    await pending
  }
  const move = (x: number) => viewer.write({ type: 'input', event: { kind: 'mouseMove', x, y: 0 } })
  move(0)
  move(0.1)
  move(0.2)
  expect(sent).toHaveLength(1)
  viewer.write({ type: 'input', event: { kind: 'mouseButton', button: 'left', action: 'down' } })
  move(0.3)
  move(0.4)
  resume()
  await vi.advanceTimersByTimeAsync(0)
  expect(sent).toMatchObject([
    { event: { x: 0 } },
    { event: { x: 0.2 } },
    { event: { action: 'down' } },
    { event: { x: 0.4 } },
  ])
  viewer.close()
})

it.each(['grant', 'timeout', 'view', 'close'])('ends one takeover on %s', async (end) => {
  const host = new Host()
  const line = new Line(host, 'lan-direct')
  const viewer = new HostViewer('direct', line, {
    control: vi.fn(),
    packet: vi.fn(),
    closed: vi.fn(),
    warn: vi.fn(),
  })
  const opened = viewer.openControl({ mode: 'view' }, new AbortController().signal)
  await vi.advanceTimersByTimeAsync(2 * RTT)
  await opened
  const direct = host.viewers.get('direct')!
  if (end === 'timeout') direct.control.send = () => {}
  const grant = viewer.requestControl(3000)
  await vi.advanceTimersByTimeAsync(RTT / 2)
  if (end === 'view') viewer.write({ type: 'session.setMode', mode: 'view' })
  if (end === 'close') viewer.close()
  await vi.advanceTimersByTimeAsync(4000)
  expect(await grant).toBe(end === 'grant')
  expect(direct.read.filter((m) => m.type === 'session.takeOver')).toHaveLength(1)
  expect(direct.read.some((m) => m.type === 'session.setMode' && m.mode === 'control')).toBe(false)
  expect(vi.getTimerCount()).toBe(0)
  viewer.close()
})
