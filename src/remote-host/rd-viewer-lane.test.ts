import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { RemoteDesktopControlDecoder } from '@shared/remote-desktop'
import { HostViewer } from './rd-viewer-lane'
import { Host, Line, RTT } from './rd-viewer-session.test-host'

beforeEach(() => {
  vi.useFakeTimers()
})
afterEach(() => {
  vi.useRealTimers()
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

it.each(['unchanged', 'timeout', 'view', 'other', 'ready', 'close'])(
  'bounds non-preemptive requests after losing a route (%s)',
  async (end) => {
    const host = new Host()
    const line = new Line(host, 'own-relay')
    const viewer = new HostViewer('relay', line, {
      control: vi.fn(),
      packet: vi.fn(),
      closed: vi.fn(),
      warn: vi.fn(),
    })
    if (end !== 'unchanged') host.controller = 'direct'
    const opened = viewer.openControl({ mode: 'control' }, new AbortController().signal)
    await vi.advanceTimersByTimeAsync(2 * RTT)
    await opened
    const relay = host.viewers.get('relay')!
    const grant = viewer.requestControl(2000, 'direct')
    const requests = () =>
      relay.read.filter((m) => m.type === 'session.setMode' && m.mode === 'control')
    await vi.advanceTimersByTimeAsync(RTT)
    if (end === 'unchanged') expect(await grant).toBe(true)
    await vi.advanceTimersByTimeAsync(500)
    expect(requests()).toHaveLength(end === 'unchanged' ? 1 : 2)
    if (end === 'view') viewer.write({ type: 'session.setMode', mode: 'view' })
    if (end === 'close') viewer.close()
    if (end === 'ready') {
      host.controller = 'other'
      host.ready(relay)
    }
    if (end === 'other')
      host.say(relay, {
        type: 'mode.changed',
        viewerId: relay.id,
        mode: 'view',
        activeController: { viewerId: 'other', deviceId: 'd', deviceName: 'Other', via: 'direct' },
      })
    await vi.advanceTimersByTimeAsync(3500)
    expect(await grant).toBe(end === 'unchanged')
    expect(requests()).toHaveLength(end === 'unchanged' ? 1 : end === 'timeout' ? 5 : 2)
    expect(relay.read.some((m) => m.type === 'session.takeOver')).toBe(false)
    viewer.close()
  },
)
