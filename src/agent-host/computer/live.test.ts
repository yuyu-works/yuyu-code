import { afterEach, describe, expect, it, vi } from 'vitest'
import { randomUUID } from 'node:crypto'
import type { ComputerLiveReason } from '@shared/remote/computer-live'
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
  const gate = {
    check: vi.fn(async (): Promise<ComputerLiveReason | null> => null),
    release: vi.fn(),
    close: vi.fn(),
  }
  const input = vi.fn(async (): Promise<ComputerLiveReason | null> => null)
  const writable = vi.fn()
  const source = {
    takeLive: vi.fn(async () => true),
    liveControlled: vi.fn(() => true),
    releaseLive: vi.fn(),
    withLiveInput: vi.fn(
      (_id: string, _epoch: string, run: () => Promise<ComputerLiveReason | null>) => run(),
    ),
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
  const visibility = vi.fn(async (): Promise<ComputerLiveReason> => 'not_visible')
  const live = new ComputerLive(source, { capture, input, visibility, assertWritable: writable })
  live.connect('session', port, () => true, gate)
  const command = (value: unknown) => receive.mock.calls[0]![0](value)
  return { result, capture, source, change, command, port, live, gate, input, writable, visibility }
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
    controlId?: string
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
    live.connect(id, next, () => true, {
      check: async () => null,
      release: vi.fn(),
      close: vi.fn(),
    })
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
    { check: async () => null, release: vi.fn(), close: vi.fn() },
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
    { check: async () => null, release: vi.fn(), close: vi.fn() },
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

it('rejects takeover based on an image that has not been acknowledged', async () => {
  const { command, result } = setup()
  command({ type: 'start' })
  await vi.advanceTimersByTimeAsync(0)
  const { epoch, seq } = header(result)
  command({ type: 'takeOver', id: 1, epoch, seq })
  await vi.advanceTimersByTimeAsync(0)
  expect(header(result)).toMatchObject({ type: 'result', id: 1, ok: false, reason: 'stale_frame' })
})

async function viewing() {
  const env = setup()
  const { result, command } = env
  command({ type: 'start' })
  await vi.advanceTimersByTimeAsync(0)
  const ack = () => {
    const { epoch, seq } = header(result)
    command({ type: 'ack', epoch, seq })
    return { epoch, seq }
  }
  const first = ack()
  return { ...env, first, ack }
}

async function controlling() {
  const env = await viewing()
  const { result, command, first, ack } = env
  command({ type: 'takeOver', id: 1, ...first })
  await vi.advanceTimersByTimeAsync(0)
  const reply = header(result)
  expect(reply).toMatchObject({ type: 'result', ok: true, id: 1, controlId: expect.any(String) })
  await vi.advanceTimersByTimeAsync(500)
  expect(header(result).rev).toBe(reply.rev)
  return { ...env, controlId: reply.controlId!, frame: ack() }
}

it('only targets acknowledged post-takeover pixels and requires a fresh frame for text', async () => {
  const { first, frame, command, result, input, controlId, ack } = await controlling()
  const click = { type: 'click', controlId, u: 0.7507, v: 0.5004 }
  command({ ...click, id: 2, ...first })
  expect(header(result)).toMatchObject({ reason: 'stale_frame' })
  command({ ...click, id: 3, ...frame })
  await vi.advanceTimersByTimeAsync(0)
  expect(input).toHaveBeenCalledWith(
    expect.objectContaining({ windowId: 123 }),
    bounds,
    2,
    { op: 'click', x: 375, y: 200 },
    expect.any(AbortSignal),
  )
  const type = { type: 'type', text: '你好', controlId }
  command({ ...type, id: 4, ...frame })
  expect(header(result)).toMatchObject({ reason: 'stale_frame' })
  await vi.advanceTimersByTimeAsync(500)
  const now = ack()
  command({ ...type, id: 5, ...now })
  await vi.advanceTimersByTimeAsync(0)
  command({ ...type, id: 5, ...now })
  expect(input).toHaveBeenCalledTimes(2)
  expect(input).toHaveBeenLastCalledWith(
    expect.anything(),
    bounds,
    2,
    { op: 'type', text: '你好' },
    expect.any(AbortSignal),
  )
})

it('denies a second viewer and never sends a control id on the status channel', async () => {
  const { live, controlId, source, result } = await controlling()
  let command!: (v: unknown) => void
  const second: FromComputerLive[] = []
  live.connect(
    'session',
    {
      send: (m) => second.push(m),
      onMessage: (f) => {
        command = f
      },
      onClose: vi.fn(),
      close: vi.fn(),
    },
    () => true,
    { check: async () => null, close: vi.fn(), release: vi.fn() },
  )
  command({ type: 'start' })
  await vi.advanceTimersByTimeAsync(500)
  const { epoch, seq } = header(second)
  command({ type: 'ack', epoch, seq })
  command({ type: 'takeOver', id: 1, epoch, seq })
  expect(header(second)).toMatchObject({ reason: 'control_busy' })
  command({ type: 'type', id: 2, controlId, text: 'private', epoch, seq })
  expect(header(second)).toMatchObject({ reason: 'not_controller' })
  expect(source.takeLive).toHaveBeenCalledOnce()
  expect(JSON.stringify(result.filter((m) => m.type === 'status'))).not.toContain(controlId)
})

it('never replays input after ten seconds, a handback or a geometry change', async () => {
  const { controlId, frame, command, result, source, gate, change, input, ack } =
    await controlling()
  const click = { type: 'click', controlId, u: 0.5, v: 0.5 }
  await vi.advanceTimersByTimeAsync(10001)
  command({ ...click, id: 2, ...frame })
  expect(header(result)).toMatchObject({ reason: 'stale_frame' })
  await vi.advanceTimersByTimeAsync(1)
  const fresh = ack()
  source.frame.mockResolvedValue({ ...frameForMove() })
  command({ ...click, id: 3, ...fresh })
  await vi.advanceTimersByTimeAsync(0)
  expect(gate.release).toHaveBeenCalledOnce()
  source.liveControlled.mockReturnValue(false)
  change('session', 'refresh')
  await vi.advanceTimersByTimeAsync(500)
  command({ ...click, id: 4, ...ack() })
  expect(header(result)).toMatchObject({ reason: 'not_controller' })
  expect(input).not.toHaveBeenCalled()
})
function frameForMove() {
  return { ...frame, bounds: { ...bounds, x: 100 } }
}

it('checks writability and the local desktop grant before pausing', async () => {
  const { first, command, source, result, gate, writable } = await viewing()
  gate.check.mockResolvedValueOnce('control_busy')
  command({ type: 'takeOver', id: 1, ...first })
  await vi.advanceTimersByTimeAsync(0)
  expect(header(result)).toMatchObject({ reason: 'control_busy' })
  writable.mockImplementation(() => {
    throw new Error('private')
  })
  command({ type: 'takeOver', id: 2, ...first })
  expect(header(result)).toMatchObject({ reason: 'forbidden' })
  expect(source.takeLive).not.toHaveBeenCalled()
})

it('cancels pending input on disconnect without handing the surface back', async () => {
  const { controlId, frame, command, source, gate, input, port } = await controlling()
  const verify = Promise.withResolvers<null>()
  gate.check.mockReturnValueOnce(verify.promise)
  command({ type: 'type', id: 2, controlId, text: 'private', ...frame })
  port.onClose.mock.calls[0]![0]()
  verify.resolve(null)
  await vi.advanceTimersByTimeAsync(0)
  expect(source.releaseLive).toHaveBeenCalledOnce()
  expect(gate.close).toHaveBeenCalledOnce()
  expect(input).not.toHaveBeenCalled()
})

it('rechecks local viewing consent before delivery and keeps accessibility optional for viewing', async () => {
  const { gate, capture, result, command } = setup()
  gate.check.mockResolvedValueOnce(null).mockResolvedValueOnce('remote_disabled')
  command({ type: 'start' })
  await vi.advanceTimersByTimeAsync(0)
  expect(capture).toHaveBeenCalledOnce()
  expect(result.some((m) => m.type === 'packet')).toBe(false)
  expect(result.at(-1)).toMatchObject({ type: 'status', state: { reason: 'remote_disabled' } })
  const second = setup()
  second.gate.check.mockResolvedValue('accessibility')
  second.command({ type: 'start' })
  await vi.advanceTimersByTimeAsync(0)
  expect(second.result.at(-2)).toMatchObject({
    type: 'status',
    state: { state: 'streaming', reason: 'accessibility' },
  })
  const { epoch, seq } = header(second.result)
  second.command({ type: 'ack', epoch, seq })
  second.command({ type: 'takeOver', id: 1, epoch, seq })
  expect(header(second.result)).toMatchObject({ reason: 'accessibility' })
  expect(second.source.takeLive).not.toHaveBeenCalled()
})

it('only reports minimization from an explicit visibility check with no screenshot', async () => {
  const { visibility, source, command, capture, result } = setup()
  source.frame.mockResolvedValue({ ...frame, visible: false })
  visibility.mockResolvedValue('minimized')
  command({ type: 'start' })
  await vi.advanceTimersByTimeAsync(0)
  expect(capture).not.toHaveBeenCalled()
  expect(visibility).toHaveBeenCalledOnce()
  expect(result.at(-1)).toMatchObject({ type: 'status', state: { reason: 'minimized' } })
})

it('delivers a first frame even when same-window reads continue during capture', async () => {
  const { change, capture, result, command } = setup()
  capture.mockImplementation(async () => {
    change('session', 'refresh')
    return shot
  })
  command({ type: 'start' })
  await vi.advanceTimersByTimeAsync(100)
  const { epoch, seq } = header(result)
  command({ type: 'ack', epoch, seq })
  command({ type: 'takeOver', id: 1, epoch, seq })
  expect(header(result)).toMatchObject({ reason: 'stale_frame' })
  await vi.advanceTimersByTimeAsync(400)
  expect(header(result).seq).toBe(2)
})

it('drops control on an idle permission change and stops viewing when access is revoked', async () => {
  const { result, capture, gate, source } = await controlling()
  gate.check.mockResolvedValue('accessibility')
  await vi.advanceTimersByTimeAsync(1000)
  expect(source.releaseLive).toHaveBeenCalledOnce()
  expect(result.at(-1)).toMatchObject({
    type: 'status',
    state: { state: 'streaming', reason: 'accessibility' },
  })
  expect(capture).toHaveBeenCalledTimes(2)
  gate.check.mockResolvedValue('screen_recording')
  await vi.advanceTimersByTimeAsync(1000)
  expect(result.at(-1)).toMatchObject({
    type: 'status',
    state: { state: 'unavailable', reason: 'screen_recording' },
  })
  expect(gate.close).toHaveBeenCalledOnce()
})

it('ignores an outstanding idle check when the last viewer leaves', async () => {
  const { source, port, visibility } = await viewing()
  const pending = Promise.withResolvers<typeof frame>()
  source.frame.mockReturnValueOnce(pending.promise)
  await vi.advanceTimersByTimeAsync(1000)
  port.onClose.mock.calls[0]![0]()
  pending.resolve({ ...frame, visible: false })
  await vi.advanceTimersByTimeAsync(0)
  expect(visibility).not.toHaveBeenCalled()
})
