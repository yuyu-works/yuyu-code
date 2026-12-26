import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type { HostEvent } from '@shared/agent-host'
import { SHORTAGE_LEASE_MS, type ShortageProcess } from '@shared/yuyu/host-shortage'
import { CALM_READ_MS, Gauge, RELIEF_MS, ShortageMonitor, type ShortageFigures } from './monitor'

const GB = 1e9

const figures = (free: number, pressure = 1): ShortageFigures => ({
  memory: { state: 'plenty', pressure, available: 2 * GB, total: 16 * GB },
  disk: { name: 'Data', free: free * GB, total: 500 * GB },
})

const ROW: ShortageProcess = {
  id: '10-1',
  kind: 'command',
  name: 'pnpm dev',
  memory: GB,
  count: 3,
  stop: 'now',
}

describe('a gauge around its limit', () => {
  it('needs two short readings apart, so a spike is nothing', () => {
    const gauge = new Gauge()
    gauge.read('short', 0)
    expect(gauge.short).toBe(false)
    gauge.read('room', 5_000)
    gauge.read('short', 10_000)
    expect(gauge.short).toBe(false)
    gauge.read('short', 15_000)
    expect(gauge.short).toBe(true)
  })

  it('stays short until there was room for a while without a break', () => {
    const gauge = new Gauge()
    gauge.read('short', 0)
    gauge.read('short', 10_000)
    for (let at = 20_000; at < 200_000; at += 10_000) {
      gauge.read(at % 40_000 === 0 ? 'between' : 'room', at)
      expect(gauge.short).toBe(true)
    }
    gauge.read('between', 195_000)
    for (let at = 200_000; at < 260_000; at += 10_000) gauge.read('room', at)
    expect(gauge.short).toBe(true)
    gauge.read('room', 260_000)
    expect(gauge.short).toBe(false)
  })

  it('keeps what it knew over a reading that failed', () => {
    const gauge = new Gauge()
    gauge.read('short', 0)
    gauge.read('short', 10_000)
    for (let at = 20_000; at < 200_000; at += 10_000) gauge.read('unknown', at)
    expect(gauge.short).toBe(true)
  })
})

describe('the shortage monitor', () => {
  beforeEach(() => void vi.useFakeTimers())
  afterEach(() => void vi.useRealTimers())

  function setup(first: ShortageFigures, desktop?: 'darwin' | 'win32', pressure = false) {
    const state = { figures: first }
    const read = vi.fn(async () => state.figures)
    const list = vi.fn(async () => [ROW])
    const stop = vi.fn(async () => ({ outcome: 'stopped' as const }))
    const sent: { ports: string[]; event: HostEvent }[] = []
    const ping = vi.fn()
    const log = vi.fn()
    const monitor = new ShortageMonitor({
      main: {
        desktop: desktop !== undefined,
        platform: desktop ?? 'linux',
        ping,
        underPressure: () => pressure,
        devices: () => ['phone', 'remote'],
      },
      read,
      list,
      stop,
      listMs: 20_000,
      send: (ports, event) => void sent.push({ ports, event }),
      log,
    })
    return { state, read, list, stop, sent, monitor, ping, log }
  }

  it('only probes until main first answers, however long startup takes', () => {
    const { monitor, ping, log, sent } = setup(figures(100), 'darwin', true)
    vi.advanceTimersByTime(180_000)
    expect(ping.mock.calls.length).toBeGreaterThan(1)
    expect(log).not.toHaveBeenCalled()
    expect(sent).toEqual([])
    monitor.stop()
  })

  it('warns once after a minute and reports the whole silence once on recovery', () => {
    const { monitor, ping, log, read, sent } = setup(figures(100), 'darwin', true)
    monitor.mainAnswered()
    vi.advanceTimersByTime(59_999)
    expect(log).not.toHaveBeenCalled()
    vi.advanceTimersByTime(30_001)
    expect(log.mock.calls).toEqual([['warn', expect.stringMatching(/macOS.*suspended/)]])
    expect(monitor.state()).toEqual({ shortage: null })
    expect(sent).toEqual([
      { ports: ['phone', 'remote'], event: { type: 'host.app', issue: 'suspended' } },
    ])
    monitor.mainAnswered()
    monitor.mainAnswered()
    expect(log.mock.calls.slice(1)).toEqual([['info', expect.stringContaining('90 s')]])
    expect(sent.at(-1)).toEqual({
      ports: ['phone', 'remote'],
      event: { type: 'host.app', issue: null },
    })
    expect(read).not.toHaveBeenCalled()
    monitor.stop()
    ping.mockClear()
    vi.advanceTimersByTime(90_000)
    expect(ping).not.toHaveBeenCalled()
  })

  it('does not count changes to the system time towards silence', () => {
    const { monitor, log } = setup(figures(100), 'darwin')
    monitor.mainAnswered()
    for (let i = 0; i < 4; i++) {
      vi.setSystemTime(Date.now() + 9_000)
      vi.advanceTimersByTime(10_000)
    }
    expect(log).not.toHaveBeenCalled()
    vi.advanceTimersByTime(20_000)
    expect(monitor.app).toBe('unresponsive')
    monitor.stop()
  })

  it('starts a fresh minute after a long gap in its own ticks or an answer', () => {
    const { monitor, log } = setup(figures(100), 'darwin')
    monitor.mainAnswered()
    vi.advanceTimersByTime(50_000)
    const now = performance.now.bind(performance)
    const clock = vi.spyOn(performance, 'now').mockImplementation(() => now() + 3_600_000)
    vi.advanceTimersByTime(50_000)
    expect(log).not.toHaveBeenCalled()
    monitor.mainAnswered()
    vi.advanceTimersByTime(59_999)
    expect(log).not.toHaveBeenCalled()
    vi.advanceTimersByTime(1)
    expect(monitor.app).toBe('unresponsive')
    expect(log.mock.calls).toEqual([['warn', expect.not.stringContaining('macOS')]])
    clock.mockRestore()
    monitor.stop()
  })

  it('does not probe or warn without a desktop main process', () => {
    const { monitor, log, ping, sent } = setup(figures(100))
    vi.advanceTimersByTime(180_000)
    expect(ping).not.toHaveBeenCalled()
    expect(log).not.toHaveBeenCalled()
    expect(sent).toEqual([])
    monitor.stop()
  })

  it('tells a late device about a stall without blaming macOS on another platform', () => {
    const { monitor, sent } = setup(figures(100), 'win32', true)
    monitor.mainAnswered()
    vi.advanceTimersByTime(60_000)
    monitor.deviceConnected('late')
    expect(sent.at(-1)).toEqual({
      ports: ['late'],
      event: { type: 'host.app', issue: 'unresponsive' },
    })
    monitor.stop()
  })

  it('answers only paired devices with the current app state, including recovery', async () => {
    const { monitor } = setup(figures(100), 'darwin', true)
    monitor.mainAnswered()
    vi.advanceTimersByTime(60_000)
    expect.soft(await monitor.watch('remote', false)).toEqual({ shortage: null, app: 'suspended' })
    expect(await monitor.watch('local', false)).not.toHaveProperty('app')
    monitor.mainAnswered()
    expect(await monitor.watch('remote', false)).toEqual({ shortage: null, app: null })
    monitor.stop()
  })

  it('never reports resource relief for app changes, even after a watch expires', async () => {
    const { monitor, sent } = setup(figures(4), 'darwin')
    await monitor.watch('remote', true)
    monitor.mainAnswered()
    await vi.advanceTimersByTimeAsync(65_000)
    expect(sent.filter(({ ports }) => ports.includes('phone'))).toEqual([
      { ports: ['phone', 'remote'], event: { type: 'host.app', issue: 'unresponsive' } },
    ])
    expect(await monitor.watch('remote', true)).toEqual({
      shortage: monitor.state().shortage,
      app: 'unresponsive',
    })
    expect(monitor.state().shortage?.processes).toEqual([ROW])
    await vi.advanceTimersByTimeAsync(SHORTAGE_LEASE_MS + 1)
    sent.length = 0
    monitor.mainAnswered()
    expect(sent).toEqual([{ ports: ['phone', 'remote'], event: { type: 'host.app', issue: null } }])
    monitor.stop()
  })

  it('reads nothing until a client watches, and lists no process while there is room', async () => {
    const { read, list, sent, monitor } = setup(figures(100))
    await vi.advanceTimersByTimeAsync(300_000)
    expect(read).not.toHaveBeenCalled()

    expect(await monitor.watch('a', true)).toEqual({ shortage: null })
    await vi.advanceTimersByTimeAsync(CALM_READ_MS * 2)
    expect(read).toHaveBeenCalledTimes(3)
    expect(list).not.toHaveBeenCalled()
    expect(sent).toEqual([])
    monitor.stop()
  })

  it('says what is short and who uses it, then that there is room again', async () => {
    const { state, sent, monitor } = setup(figures(4))
    expect(await monitor.watch('a', true)).toEqual({ shortage: null })
    await vi.advanceTimersByTimeAsync(5_000)
    expect(sent.at(-1)).toEqual({
      ports: ['a'],
      event: {
        type: 'host.shortage',
        shortage: { disk: { name: 'Data', free: 4 * GB, total: 500 * GB }, processes: [ROW] },
      },
    })

    state.figures = figures(50)
    await vi.advanceTimersByTimeAsync(RELIEF_MS)
    expect(monitor.state().shortage).not.toBeNull()
    await monitor.watch('a', true)
    await vi.advanceTimersByTimeAsync(20_000)
    expect(sent.at(-1)?.event).toEqual({ type: 'host.shortage', shortage: null })
    monitor.stop()
  })

  it('drops the list made for the disk once memory runs short too', async () => {
    const { state, list, monitor } = setup(figures(4))
    await monitor.watch('a', true)
    await vi.advanceTimersByTimeAsync(5_000)
    expect(monitor.state().shortage?.processes).toEqual([ROW])
    list.mockReturnValue(new Promise(() => {}))
    state.figures = figures(4, 2)
    await vi.advanceTimersByTimeAsync(20_000)
    const { shortage } = monitor.state()
    expect(shortage).toMatchObject({ memory: { total: 16 * GB }, processes: null })
    expect(list).toHaveBeenLastCalledWith({ memory: true, disk: true })
    monitor.stop()
  })

  it('lists nothing for clients that sent the notice away', async () => {
    const { list, sent, monitor } = setup(figures(100, 2))
    await monitor.watch('a', false)
    await vi.advanceTimersByTimeAsync(60_000)
    expect(sent.length).toBeGreaterThan(0)
    expect(list).not.toHaveBeenCalled()
    await monitor.watch('a', true)
    expect(list).toHaveBeenCalledTimes(1)
    monitor.stop()
  })

  it('stops reading once the last watch ran out', async () => {
    const { read, monitor } = setup(figures(100))
    await monitor.watch('a', true)
    await vi.advanceTimersByTimeAsync(SHORTAGE_LEASE_MS)
    const before = read.mock.calls.length
    await vi.advanceTimersByTimeAsync(600_000)
    expect(read.mock.calls.length).toBe(before)
    monitor.stop()
  })

  it('tells a list that failed apart from one with nothing in it', async () => {
    const { list, monitor } = setup(figures(100, 2))
    list.mockRejectedValue(new Error('ps timed out'))
    await monitor.watch('a', true)
    await vi.advanceTimersByTimeAsync(5_000)
    expect(monitor.state().shortage).toMatchObject({ processes: null, unlisted: true })
    monitor.stop()
  })

  it('lists again at once after a row stopped', async () => {
    const { list, stop, monitor } = setup(figures(100, 2))
    await monitor.watch('a', true)
    await vi.advanceTimersByTimeAsync(5_000)
    expect(list).toHaveBeenCalledTimes(1)
    expect(await monitor.stopProcess('10-1', false)).toEqual({ outcome: 'stopped' })
    expect(stop).toHaveBeenCalledWith('10-1', false)
    expect(list).toHaveBeenCalledTimes(2)
    monitor.stop()
  })
})
