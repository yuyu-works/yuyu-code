import { execFile } from 'node:child_process'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { isMacScreenLocked, lockHostScreen } from './screen-lock'

vi.mock('node:child_process', () => ({ execFile: vi.fn() }))
const warn = vi.hoisted(() => vi.fn())
vi.mock('../log', () => ({ createLogger: () => ({ warn }) }))

it.each([
  ['<key>IOConsoleLocked</key>\n\t<true/>', true],
  ['<key>IOConsoleLocked</key>\n\t<false/>', false],
  // No word on the lock is not a word that there is none.
  ['<key>IOConsoleUsers</key>\n\t<array/>', null],
  ['', null],
])('reads from %j that the Mac is locked: %s', async (stdout, locked) => {
  vi.mocked(execFile).mockImplementationOnce(((
    _file: string,
    _args: string[],
    _options: object,
    done: (error: null, result: { stdout: string }) => void,
  ) => done(null, { stdout })) as never)
  await expect(isMacScreenLocked()).resolves.toBe(locked)
})

describe('lockHostScreen on macOS', () => {
  const script = '/usr/bin/osascript'
  const sleep = '/usr/bin/pmset'
  const query = '/usr/sbin/ioreg'

  beforeEach(() => {
    vi.useFakeTimers()
    vi.mocked(execFile).mockReset()
    warn.mockClear()
  })

  afterEach(() => {
    vi.useRealTimers()
  })

  function mockMac(
    read: (afterSleep: boolean) => boolean | null,
    scriptResult: 'ok' | 'error' | 'timeout' = 'ok',
  ) {
    let afterSleep = false
    vi.mocked(execFile).mockImplementation(((
      file: string,
      _args: string[],
      options: { timeout: number },
      done: (error: Error | null, result?: { stdout: string }) => void,
    ) => {
      if (file === query) {
        const locked = read(afterSleep)
        const stdout = locked === null ? '' : `<key>IOConsoleLocked</key><${locked}/>`
        return done(null, { stdout })
      }
      if (file === script && scriptResult === 'timeout') {
        return setTimeout(() => done(new Error('timed out')), options.timeout)
      }
      if (file === sleep) afterSleep = true
      else if (file !== script || scriptResult === 'error') return done(new Error('unavailable'))
      done(null, { stdout: '' })
    }) as never)
  }

  function commands() {
    return vi.mocked(execFile).mock.calls.map(([file]) => file)
  }

  it('confirms an immediate lock without putting the display to sleep', async () => {
    mockMac(() => true)
    await expect(lockHostScreen('darwin')).resolves.toBe(true)
    expect(commands()).toEqual([script, query])
    expect(vi.mocked(execFile).mock.calls[0][1]).toEqual([
      '-l',
      'JavaScript',
      '-e',
      expect.stringContaining('$.SACLockScreenImmediate()'),
    ])
  })

  it('waits for a delayed lock before considering display sleep', async () => {
    mockMac(() => performance.now() >= 500)
    const result = lockHostScreen('darwin')
    await vi.advanceTimersByTimeAsync(3_000)
    await expect(result).resolves.toBe(true)
    expect(commands().filter((file) => file === query).length).toBeGreaterThan(1)
    expect(commands()).not.toContain(sleep)
  })

  it('confirms the fallback lock after a script error', async () => {
    mockMac((afterSleep) => afterSleep, 'error')
    await expect(lockHostScreen('darwin')).resolves.toBe(true)
    expect(commands()).toEqual([script, sleep, query])
  })

  it('tries display sleep when the script succeeds but the screen stays unlocked', async () => {
    mockMac((afterSleep) => afterSleep)
    const result = lockHostScreen('darwin')
    await vi.advanceTimersByTimeAsync(2_000)
    expect(commands()).not.toContain(sleep)
    await vi.advanceTimersByTimeAsync(1_000)
    await expect(result).resolves.toBe(true)
    expect(commands().slice(-2)).toEqual([sleep, query])
    expect(execFile).toHaveBeenCalledWith(
      sleep,
      ['displaysleepnow'],
      expect.any(Object),
      expect.any(Function),
    )
  })

  it.each([
    [false, 'unlocked'],
    [null, 'unknown'],
  ] as const)('logs both attempts and fails for state %s', async (state, reason) => {
    mockMac(() => state)
    const result = lockHostScreen('darwin')
    await vi.advanceTimersByTimeAsync(6_000)
    await expect(result).resolves.toBe(false)
    expect(commands()).toContain(sleep)
    expect(warn).toHaveBeenCalledTimes(1)
    expect(warn).toHaveBeenCalledWith(expect.any(String), { osascript: reason, pmset: reason })
  })

  it('falls back when the lock script times out', async () => {
    mockMac((afterSleep) => afterSleep, 'timeout')
    const result = lockHostScreen('darwin')
    await vi.advanceTimersByTimeAsync(4_999)
    expect(commands()).toEqual([script])
    await vi.advanceTimersByTimeAsync(1)
    await expect(result).resolves.toBe(true)
    expect(commands()).toEqual([script, sleep, query])
  })
})
