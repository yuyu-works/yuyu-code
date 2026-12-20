import { afterEach, describe, expect, it, vi } from 'vitest'
import { randomUUID } from 'node:crypto'
import type { FromComputerLive } from '@shared/remote/computer-live-port'
import { ComputerLive } from './live'

const bounds = { x: 0, y: 0, width: 500, height: 400 }
const frame = { bounds, visible: true, title: null }
const shot = { width: 500, height: 400, jpeg: Uint8Array.of(255, 216, 255, 217), scale: 2 }
function setup() {
  vi.useFakeTimers()
  const target = {
    pid: 12,
    windowId: 123,
    appId: 'example',
    since: Date.now(),
    epoch: randomUUID(),
  }
  let change!: (sessionId: string, change: 'refresh' | 'invalidate' | 'end' | 'forbidden') => void
  const capture = vi.fn(async () => shot)
  const source = {
    liveTarget: vi.fn(() => target),
    frame: vi.fn(async () => frame),
    onLiveChange(listener: typeof change) {
      change = listener
      return () => {}
    },
  }
  const result: FromComputerLive[] = []
  const receive = vi.fn()
  const port = {
    send: (msg: FromComputerLive) => result.push(msg),
    onMessage: receive,
    onClose: vi.fn(),
    close: vi.fn(),
  }
  const live = new ComputerLive(source, capture)
  live.connect('session', port, () => true)
  const command = (value: unknown) => receive.mock.calls[0]![0](value)
  return { result, capture, source, change, command, port, live }
}
afterEach(() => {
  vi.useRealTimers()
})
describe('live computer capture', () => {
  it('captures only on an attached stream and waits for display acknowledgement', async () => {
    const { capture, result, command, change } = setup()
    expect(capture).not.toHaveBeenCalled()
    command({ type: 'start' })
    await vi.advanceTimersByTimeAsync(0)
    expect(capture).toHaveBeenCalledTimes(1)
    expect(result.at(-1)?.type).toBe('packet')
    change('session', 'refresh')
    await vi.advanceTimersByTimeAsync(1000)
    expect(capture).toHaveBeenCalledTimes(1)
    await vi.advanceTimersByTimeAsync(4001)
    expect(result.at(-1)).toMatchObject({ type: 'status', state: { reason: 'frame_timeout' } })
  })
})

function header(result: FromComputerLive[]) {
  const last = result.at(-1)
  if (last?.type !== 'packet') throw new Error('Missing frame')
  const size = new DataView(last.data.buffer).getUint32(0)
  return JSON.parse(new TextDecoder().decode(last.data.slice(4, 4 + size))) as {
    seq: number
    epoch: string
    rev: number
  }
}

it('merges bursts and waits 500 ms both between captures and between writes', async () => {
  const { capture, command, result, change } = setup()
  command({ type: 'start' })
  await vi.advanceTimersByTimeAsync(0)
  const one = header(result)
  command({ type: 'ack', epoch: one.epoch, seq: one.seq })
  for (let i = 0; i < 10; i++) change('session', 'refresh')
  await vi.advanceTimersByTimeAsync(499)
  expect(capture).toHaveBeenCalledTimes(1)
  await vi.advanceTimersByTimeAsync(1)
  expect(capture).toHaveBeenCalledTimes(2)
  const two = header(result)
  expect(two).toMatchObject({ seq: 2, epoch: one.epoch, rev: one.rev })
  command({ type: 'ack', epoch: two.epoch, seq: two.seq })
  await vi.advanceTimersByTimeAsync(20000)
  expect(capture).toHaveBeenCalledTimes(2)
})

it('keeps the 500 ms capture interval per session after the last viewer disconnects', async () => {
  const { live, capture, command, port } = setup()
  command({ type: 'start' })
  await vi.advanceTimersByTimeAsync(120)
  expect(capture).toHaveBeenCalledTimes(1)
  port.onClose.mock.calls[0]![0]()

  const start = (id: string) => {
    const next = { send: vi.fn(), onMessage: vi.fn(), onClose: vi.fn(), close: vi.fn() }
    live.connect(id, next, () => true)
    next.onMessage.mock.calls[0]![0]({ type: 'start' })
    return next
  }
  const replacement = start('session')
  const other = start('other')
  await vi.advanceTimersByTimeAsync(379)
  expect(capture).toHaveBeenCalledTimes(2)
  expect(other.send).toHaveBeenCalledWith(expect.objectContaining({ type: 'packet' }))
  await vi.advanceTimersByTimeAsync(1)
  expect(capture).toHaveBeenCalledTimes(3)
  expect(replacement.send).toHaveBeenCalledWith(expect.objectContaining({ type: 'packet' }))
  live.revoke('idle')
  await vi.advanceTimersByTimeAsync(500)
  expect(vi.getTimerCount()).toBe(0)
})

it('discards an in-flight capture after the window identity changes', async () => {
  const { source, capture, command, result, change } = setup()
  const pending = Promise.withResolvers<typeof shot>()
  capture.mockReturnValueOnce(pending.promise)
  command({ type: 'start' })
  await vi.advanceTimersByTimeAsync(0)
  const previous = source.liveTarget()
  source.liveTarget.mockReturnValue({ ...previous, windowId: 456, epoch: randomUUID() })
  change('session', 'invalidate')
  pending.resolve(shot)
  await vi.advanceTimersByTimeAsync(499)
  expect(result.some((m) => m.type === 'packet')).toBe(false)
  await vi.advanceTimersByTimeAsync(1)
  expect(capture).toHaveBeenCalledTimes(2)
  expect(header(result).seq).toBe(1)
})

it('shares a capture without queuing the next image for a slow viewer', async () => {
  const { live, capture, command, result, change } = setup()
  const slow: FromComputerLive[] = []
  let receive!: (value: unknown) => void
  live.connect(
    'session',
    {
      send: (m) => slow.push(m),
      onMessage: (l) => {
        receive = l
      },
      onClose: vi.fn(),
      close: vi.fn(),
    },
    () => true,
  )
  command({ type: 'start' })
  receive({ type: 'start' })
  await vi.advanceTimersByTimeAsync(0)
  const one = header(result)
  const old = header(slow)
  expect(capture).toHaveBeenCalledTimes(1)
  command({ type: 'ack', epoch: one.epoch, seq: one.seq })
  change('session', 'refresh')
  await vi.advanceTimersByTimeAsync(500)
  expect(header(result).seq).toBe(2)
  expect(header(slow).seq).toBe(1)
  receive({ type: 'ack', epoch: old.epoch, seq: old.seq })
  await vi.advanceTimersByTimeAsync(500)
  expect(header(slow).seq).toBe(2)
  expect(capture).toHaveBeenCalledTimes(3)
})

it('drops a pending image on lock and reports only the safe reason', async () => {
  const { live, capture, command, result, port } = setup()
  const pending = Promise.withResolvers<typeof shot>()
  capture.mockReturnValueOnce(pending.promise)
  command({ type: 'start' })
  await vi.advanceTimersByTimeAsync(0)
  live.revoke('locked')
  pending.resolve(shot)
  await vi.advanceTimersByTimeAsync(10000)
  expect(port.close).toHaveBeenCalledOnce()
  expect(result.at(-1)).toMatchObject({ type: 'status', state: { reason: 'locked' } })
  expect(result.some((m) => m.type === 'packet')).toBe(false)
})

it('refuses hidden or unverified windows and ignores title text', async () => {
  const { source, capture, command, result } = setup()
  source.frame.mockResolvedValue({ ...frame, visible: false })
  command({ type: 'start' })
  await vi.advanceTimersByTimeAsync(0)
  expect(capture).not.toHaveBeenCalled()
  expect(result.at(-1)).toMatchObject({ type: 'status', state: { reason: 'not_visible' } })
})

it('rechecks the original port after asynchronous work and cancels an unobserved capture', async () => {
  const { live, port, capture } = setup()
  live.revoke('idle')
  expect(port.close).toHaveBeenCalledOnce()
  let visible = true
  let input!: (v: unknown) => void
  const result: FromComputerLive[] = []
  live.connect(
    'session',
    {
      send: (m) => result.push(m),
      onMessage: (fn) => {
        input = fn
      },
      onClose: vi.fn(),
      close: vi.fn(),
    },
    () => visible,
  )
  const pending = Promise.withResolvers<typeof shot>()
  capture.mockReturnValueOnce(pending.promise)
  input({ type: 'start' })
  await vi.advanceTimersByTimeAsync(0)
  visible = false
  pending.resolve(shot)
  await vi.advanceTimersByTimeAsync(0)
  expect(result.some((m) => m.type === 'packet')).toBe(false)
  expect(result.at(-1)).toMatchObject({ type: 'status', state: { reason: 'forbidden' } })
})

it('resets the epoch when the window size changes and never replays the old frame', async () => {
  const { capture, command, source, change, result } = setup()
  command({ type: 'start' })
  await vi.advanceTimersByTimeAsync(0)
  const first = header(result)
  command({ type: 'ack', epoch: first.epoch, seq: first.seq })
  source.frame.mockResolvedValue({ ...frame, bounds: { ...bounds, width: 680 } })
  change('session', 'refresh')
  await vi.advanceTimersByTimeAsync(502)
  expect(capture).toHaveBeenCalledTimes(2)
  const next = header(result)
  expect(next.epoch).not.toBe(first.epoch)
  expect(next.rev).toBeGreaterThan(first.rev)
  command({ type: 'ack', epoch: first.epoch, seq: first.seq })
  change('session', 'refresh')
  await vi.advanceTimersByTimeAsync(500)
  expect(capture).toHaveBeenCalledTimes(2)
})
