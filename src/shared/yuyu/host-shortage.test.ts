import { describe, expect, it } from 'vitest'
import {
  diskLimit,
  diskRoom,
  memoryRoom,
  shortageAnswer,
  stillDismissed,
  undismissed,
  type HostShortage,
} from './host-shortage'

const GB = 1e9
const GIB = 1024 ** 3

describe('when the disk is short', () => {
  it('counts both the space left and its share of the disk', () => {
    expect(diskLimit(2000 * GB)).toBe(10 * GB)
    expect(diskLimit(228 * GB)).toBe(10 * GB)
    // 10 GB free is usual on a small disk.
    expect(diskLimit(64 * GB)).toBeCloseTo(3.2 * GB)
    expect(diskLimit(25 * GB)).toBe(2 * GB)
    expect(diskLimit(8 * GB)).toBeCloseTo(0.8 * GB)
  })

  it('leaves a gap between short and having room again', () => {
    const disk = (free: number) => ({ name: 'Data', free: free * GB, total: 500 * GB })
    expect(diskRoom(disk(9.9))).toBe('short')
    expect(diskRoom(disk(10))).toBe('between')
    expect(diskRoom(disk(12.4))).toBe('between')
    expect(diskRoom(disk(12.5))).toBe('room')
  })

  it('does not take a disk it cannot read for a full one', () => {
    expect(diskRoom(null)).toBe('unknown')
    expect(diskRoom({ name: 'Data', free: 0, total: 0 })).toBe('unknown')
  })
})

describe('when memory is short', () => {
  const total = 16 * GIB

  it('follows the pressure macOS reports, whatever seems available', () => {
    const figures = { available: 6 * GIB, total }
    expect(memoryRoom({ state: 'plenty', pressure: 1, ...figures })).toBe('room')
    expect(memoryRoom({ state: 'tight', pressure: 1, ...figures })).toBe('room')
    expect(memoryRoom({ state: 'tight', pressure: 2, ...figures })).toBe('short')
    expect(memoryRoom({ state: 'critical', pressure: 4, ...figures })).toBe('short')
  })

  it('needs more available elsewhere to have room again than to be short', () => {
    const at = (percent: number) => ({ available: (total * percent) / 100, total })
    expect(memoryRoom({ state: 'critical', ...at(8) })).toBe('short')
    expect(memoryRoom({ state: 'tight', ...at(12) })).toBe('between')
    expect(memoryRoom({ state: 'tight', ...at(15) })).toBe('room')
  })

  it('does not take a reading that failed for no memory', () => {
    expect(memoryRoom({ state: 'unknown', available: 0, total })).toBe('unknown')
  })
})

describe('what the user sent away', () => {
  const both: HostShortage = {
    memory: { available: 1, total: 16 },
    disk: { name: 'Data', free: 1, total: 100 },
    processes: [],
  }

  it('stays away until that resource had room again', () => {
    expect(undismissed(both, ['memory', 'disk'])).toBeNull()
    expect(stillDismissed(both, ['memory'])).toEqual(['memory'])
    const { memory: _memory, ...diskOnly } = both
    expect(_memory).toBeDefined()
    expect(stillDismissed(diskOnly, ['memory', 'disk'])).toEqual(['disk'])
    expect(stillDismissed(null, ['memory', 'disk'])).toEqual([])
  })

  it('leaves the other resource showing', () => {
    expect(undismissed(both, ['memory'])).toEqual({ disk: both.disk, processes: [] })
    expect(undismissed(both)).toEqual(both)
    expect(undismissed(undefined)).toBeNull()
  })

  it('takes the programs listed for it along', () => {
    const row = { kind: 'app', count: 1, stop: 'confirm', memory: 5 } as const
    const large = { ...row, id: '1-1', name: 'Large' }
    const writer = { ...row, id: '2-1', name: 'Writer', writing: 7 }
    const listed = { ...both, processes: [large, writer] }
    expect(undismissed(listed, ['memory'])?.processes).toEqual([writer])
    expect(undismissed(listed, ['disk'])?.processes).toEqual([
      large,
      { ...row, id: '2-1', name: 'Writer' },
    ])
    expect(undismissed({ ...both, processes: null }, ['memory'])?.processes).toBeNull()
  })
})

describe('another computer’s answer', () => {
  it('shows nothing for a host too old to know the question', async () => {
    const old = Object.assign(new Error('Unknown method "host.shortage.watch"'), {
      code: 'unknown_method',
    })
    await expect(shortageAnswer(Promise.reject(old))).resolves.toEqual({ shortage: null })
  })

  it('keeps the optional app notice separate from what older clients read', async () => {
    const old = { shortage: null }
    const stalled = { ...old, app: 'unresponsive' as const }
    expect(await shortageAnswer(Promise.resolve(old))).toEqual(old)
    expect(await shortageAnswer(Promise.resolve(stalled))).toEqual(stalled)
    expect(stalled.shortage).toBeNull()
  })

  it('keeps any other failure apart from there being room', async () => {
    const lost = Object.assign(new Error('Connection lost'), { code: 'connection_lost' })
    await expect(shortageAnswer(Promise.reject(lost))).rejects.toBe(lost)
  })
})
