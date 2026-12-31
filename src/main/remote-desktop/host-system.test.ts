import type { SafeIpcHandle } from '../native-plugins/ipc'
import { ownClipboard, registerPageClipboardIpc } from './clipboard'
import { afterEach, describe, expect, it, vi } from 'vitest'
import {
  buildWindowsScreenLockScript,
  isWindowsScreenLocked,
  parseWindowsScreenLockOutput,
  pollHostScreenLocked,
  resolveHostScreenLocked,
  type WindowsScreenLockExecFile,
} from './host-system'
import { LOCK_RECHECK_MS, ScreenLockNotices, type ScreenLockViewer } from './screen-lock-notices'

vi.mock('electron', () => ({
  clipboard: {},
  ClipboardItem: class {},
  nativeImage: {},
  powerMonitor: {},
  powerSaveBlocker: {},
}))

it('withdraws an IPC image before the shared clipboard queue releases it', async () => {
  const gate = Promise.withResolvers<void>()
  const entered = Promise.withResolvers<void>()
  const write = vi.fn(async () => {})
  const clipboard = {
    read: async () => [],
    has: async () => false,
    readText: async () => '',
    writeText: async () => {
      entered.resolve()
      await gate.promise
    },
    write,
  }
  const handlers = new Map<string, (caller: unknown, value: unknown) => Promise<void>>()
  registerPageClipboardIpc(
    ((channel: string, _arity: number, handler: never) => {
      handlers.set(channel, handler)
    }) as unknown as SafeIpcHandle,
    clipboard,
  )
  const page = handlers.get('remote-desktop:write-clipboard')!
  const caller = { window: {} }
  const bytes = Uint8Array.from(
    Buffer.from(
      'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNk+A8AAQUBAScY42YAAAAASUVORK5CYII=',
      'base64',
    ),
  )
  const first = ownClipboard(clipboard, 'linux').write('first')
  await entered.promise
  const image = page(caller, { bytes, expected: null, token: 'one' })
  await page(caller, { cancel: 'one' })
  gate.resolve()
  await Promise.all([first, image])
  expect(write).not.toHaveBeenCalled()
  const next = page(caller, { bytes, expected: null, token: 'two' })
  await page(caller, { cancel: 'one' })
  await next
  expect(write).toHaveBeenCalledOnce()
})

it('orders a slow page image and host text on the same native clipboard', async () => {
  const started = Promise.withResolvers<void>()
  const finish = Promise.withResolvers<void>()
  const writes: string[] = []
  const clipboard = {
    has: async () => false,
    readText: async () => '',
    read: async () => [],
    write: async () => {
      started.resolve()
      await finish.promise
      writes.push('image')
    },
    writeText: async (text: string) => {
      writes.push(text)
    },
  }
  try {
    const handlers = new Map<string, (event: never, ...args: unknown[]) => unknown>()
    registerPageClipboardIpc(
      ((channel: string, _: number, handler: never) =>
        void handlers.set(channel, handler)) as unknown as SafeIpcHandle,
      clipboard,
    )
    const bytes = Uint8Array.from(
      Buffer.from(
        'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNk+A8AAQUBAScY42YAAAAASUVORK5CYII=',
        'base64',
      ),
    )
    const image = handlers.get('remote-desktop:write-clipboard')!({ window: {} } as never, {
      bytes,
      expected: null,
      token: 'test',
    })
    await Promise.race([started.promise, image as Promise<void>])
    const text = ownClipboard(clipboard, 'linux').write('latest')
    expect.soft(writes).toEqual([])
    finish.resolve()
    await Promise.all([image, text])
    expect(writes).toEqual(['image', 'latest'])
  } finally {
    finish.resolve()
  }
})

afterEach(() => {
  vi.useRealTimers()
})

describe('Windows direct desktop/session screen lock probe (#11632)', () => {
  it('combines WTS session and input desktop signals cleanly', () => {
    expect(parseWindowsScreenLockOutput('{"session":"unlocked","desktop":"unlocked"}\n')).toBe(
      false,
    )
    // Windows 10/11 LockApp curtain can render on Default while WTS reports the session locked.
    expect(parseWindowsScreenLockOutput('{"session":"locked","desktop":"unlocked"}\n')).toBe(true)
    // Screen saver or secure desktop blocks capture even when WTS reports session unlocked.
    expect(parseWindowsScreenLockOutput('{"session":"unlocked","desktop":"locked"}\n')).toBe(true)
    expect(parseWindowsScreenLockOutput('{"session":"locked","desktop":"locked"}\n')).toBe(true)
    // Fresh boot before any lock event can yield WTS unknown while Default desktop is active.
    expect(parseWindowsScreenLockOutput('{"session":"unknown","desktop":"unlocked"}\n')).toBe(false)
    expect(parseWindowsScreenLockOutput('{"session":"unknown","desktop":"locked"}\n')).toBe(true)
    expect(parseWindowsScreenLockOutput('{"session":"unknown","desktop":"unknown"}\n')).toBeNull()
    expect(parseWindowsScreenLockOutput('')).toBeNull()
    expect(parseWindowsScreenLockOutput('not json')).toBeNull()
    expect(
      parseWindowsScreenLockOutput(
        'warning line\n{"session":"unlocked","desktop":"unlocked"}\ntrailing info\n',
      ),
    ).toBe(false)
  })

  it('invokes Windows PowerShell with plain -Command (no -EncodedCommand) and hidden window', async () => {
    const calls: Array<{
      file: string
      args: readonly string[]
      windowsHide?: boolean
      timeout?: number
    }> = []
    const execFile: WindowsScreenLockExecFile = async (file, args, options) => {
      calls.push({
        file,
        args,
        windowsHide: options.windowsHide,
        timeout: options.timeout,
      })
      return { stdout: '{"session":"unlocked","desktop":"unlocked"}\n', stderr: '' }
    }

    const result = await isWindowsScreenLocked({
      env: { SystemRoot: 'C:\\Windows' },
      timeoutMs: 3_000,
      execFile,
    })

    expect(result).toBe(false)
    expect(calls).toHaveLength(1)
    expect(calls[0]!.file).toBe('C:\\Windows\\System32\\WindowsPowerShell\\v1.0\\powershell.exe')
    expect(calls[0]!.args).toContain('-Command')
    expect(calls[0]!.args.some((arg) => /encodedcommand/i.test(arg))).toBe(false)
    expect(calls[0]!.windowsHide).toBe(true)
    expect(calls[0]!.timeout).toBe(3_000)

    const script = buildWindowsScreenLockScript()
    expect(script).toContain('WTSQuerySessionInformationW')
    expect(script).toContain('OpenInputDesktop')
    expect(script).toContain('GetUserObjectInformationW')
    expect(script).toContain('CloseDesktop')
    expect(script).toContain('WTSFreeMemory')
  })

  it('returns null when the PowerShell probe fails or times out', async () => {
    const failingExec: WindowsScreenLockExecFile = async () => {
      throw new Error('spawn ETIMEDOUT')
    }
    await expect(isWindowsScreenLocked({ execFile: failingExec })).resolves.toBeNull()
  })

  it('skips the probe while unlocked and reuses it for fifteen seconds while locked', async () => {
    vi.useFakeTimers()
    const probe = vi.fn(async () => true)
    const options = { platform: 'win32' as const, isWindowsScreenLocked: probe }
    expect(await pollHostScreenLocked({ ...options, getSystemIdleState: () => 'active' })).toBe(
      false,
    )
    expect(probe).not.toHaveBeenCalled()
    const check = () => pollHostScreenLocked({ ...options, getSystemIdleState: () => 'locked' })
    expect(await Promise.all([check(), check()])).toEqual([true, true])
    // A cached lock must not outlive an active desktop.
    expect(await pollHostScreenLocked({ ...options, getSystemIdleState: () => 'active' })).toBe(
      false,
    )
    await vi.advanceTimersByTimeAsync(14_999)
    expect(await check()).toBe(true)
    expect(probe).toHaveBeenCalledTimes(1)
    await vi.advanceTimersByTimeAsync(1)
    expect(await check()).toBe(true)
    expect(probe).toHaveBeenCalledTimes(2)
  })

  it('trusts the direct Windows probe over stale powerMonitor.getSystemIdleState after Modern Standby wake', async () => {
    const getSystemIdleState = vi.fn(() => 'locked' as const)
    const directUnlocked = vi.fn(async () => false)

    await expect(
      resolveHostScreenLocked({
        platform: 'win32',
        isWindowsScreenLocked: directUnlocked,
        getSystemIdleState,
      }),
    ).resolves.toBe(false)
    expect(directUnlocked).toHaveBeenCalledTimes(1)
    expect(getSystemIdleState).not.toHaveBeenCalled()

    // Falls back to powerMonitor.getSystemIdleState only when the direct probe returns null.
    await expect(
      resolveHostScreenLocked({
        platform: 'win32',
        isWindowsScreenLocked: async () => null,
        getSystemIdleState,
      }),
    ).resolves.toBe(true)
    expect(getSystemIdleState).toHaveBeenCalledWith(1)

    await expect(
      resolveHostScreenLocked({
        platform: 'win32',
        isWindowsScreenLocked: async () => null,
        getSystemIdleState: () => 'unknown',
      }),
    ).resolves.toBeNull()

    // macOS and Linux paths remain unchanged.
    await expect(
      resolveHostScreenLocked({
        platform: 'darwin',
        isMacScreenLocked: async () => true,
        getSystemIdleState,
      }),
    ).resolves.toBe(true)
    await expect(
      resolveHostScreenLocked({
        platform: 'linux',
        getSystemIdleState: () => 'active',
      }),
    ).resolves.toBe(false)
  })

  it('checks idle state first when polling and trusts the direct Windows probe over stale powerMonitor.getSystemIdleState after Modern Standby wake', async () => {
    const getSystemIdleState = vi.fn(() => 'locked' as const)
    const directUnlocked = vi.fn(async () => false)

    await expect(
      pollHostScreenLocked({
        platform: 'win32',
        isWindowsScreenLocked: directUnlocked,
        getSystemIdleState,
      }),
    ).resolves.toBe(false)
    expect(directUnlocked).toHaveBeenCalledTimes(1)
    expect(getSystemIdleState).toHaveBeenCalledWith(1)

    // A failed probe leaves the reported lock in effect.
    await expect(
      pollHostScreenLocked({
        platform: 'win32',
        isWindowsScreenLocked: async () => null,
        getSystemIdleState,
      }),
    ).resolves.toBe(true)
    expect(getSystemIdleState).toHaveBeenCalledWith(1)

    await expect(
      pollHostScreenLocked({
        platform: 'win32',
        isWindowsScreenLocked: async () => null,
        getSystemIdleState: () => 'unknown',
      }),
    ).resolves.toBeNull()

    // macOS and Linux paths remain unchanged.
    await expect(
      pollHostScreenLocked({
        platform: 'darwin',
        isMacScreenLocked: async () => true,
        getSystemIdleState,
      }),
    ).resolves.toBe(true)
    await expect(
      pollHostScreenLocked({
        platform: 'linux',
        getSystemIdleState: () => 'active',
      }),
    ).resolves.toBe(false)
  })

  it('lets ScreenLockNotices.recheck() clear a stale screen_locked banner after Modern Standby wake', async () => {
    vi.useFakeTimers()
    let directLocked = true
    const viewers: ScreenLockViewer[] = [{ viewerId: 'ubuntu-1', closing: false }]
    const events: string[] = []

    const notices = new ScreenLockNotices<ScreenLockViewer>({
      isScreenLocked: () =>
        pollHostScreenLocked({
          platform: 'win32',
          isWindowsScreenLocked: async () => directLocked,
          // Simulates Chromium's cached SessionLockedObserver remaining stuck at `'locked'`.
          getSystemIdleState: () => 'locked',
        }),
      viewers: () => viewers,
      notice: (viewer, code) => events.push(`${viewer.viewerId}:${code}`),
      rejectFrameWaiters: () => {},
    })

    notices.changed(true)
    expect(events).toEqual(['ubuntu-1:screen_locked'])

    // Still locked during first recheck.
    await vi.advanceTimersByTimeAsync(LOCK_RECHECK_MS)
    expect(events).toEqual(['ubuntu-1:screen_locked'])

    // System woke from Modern Standby and is unlocked, even though powerMonitor still says locked.
    directLocked = false
    await vi.advanceTimersByTimeAsync(LOCK_RECHECK_MS)
    expect(events).toEqual(['ubuntu-1:screen_locked', 'ubuntu-1:screen_unlocked'])
  })
})
