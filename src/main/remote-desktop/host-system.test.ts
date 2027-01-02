import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { pathToFileURL } from 'node:url'
import { ClipTransfer, clipFrame } from '@shared/remote-desktop-clip'
import { FileShelf, HostClipboardFiles, PageFiles, URI_LIST } from './clipboard-files'
import { reportClipboardTransfer } from './clipboard-transfers'
import { fileShelf } from './file-clipboard-system'
import { clipboardSequence } from './clipboard-sequence'
import type { SafeIpcHandle } from '../native-plugins/ipc'
import { ClipboardShare, ownClipboard, registerPageClipboardIpc } from './clipboard'
import { afterEach, describe, expect, it, onTestFinished, vi } from 'vitest'
import {
  buildWindowsScreenLockScript,
  isWindowsScreenLocked,
  parseWindowsScreenLockOutput,
  pollHostScreenLocked,
  resolveHostScreenLocked,
  type WindowsScreenLockExecFile,
} from './host-system'
import { LOCK_RECHECK_MS, ScreenLockNotices, type ScreenLockViewer } from './screen-lock-notices'

/** A click whose change number is not known. */
const operation = { at: Promise.resolve(null), from: Promise.resolve(null) }

vi.mock('../events', () => ({ sendEvent: vi.fn() }))
vi.mock('../../agent-host/plugins/mac-app', () => ({ markDownloaded: vi.fn() }))
vi.mock('./clipboard-sequence', () => ({ clipboardSequence: vi.fn(async () => 7) }))
vi.mock('electron', () => ({
  clipboard: {
    has: vi.fn(async (type: string) => type === 'text/uri-list'),
    read: vi.fn(),
    readText: vi.fn(async () => ''),
    write: vi.fn(async () => {}),
    writeText: vi.fn(async () => {}),
  },
  ClipboardItem: class {},
  nativeImage: {},
  powerMonitor: {},
  powerSaveBlocker: {},
}))

function clipboardPage(clipboard: Parameters<typeof registerPageClipboardIpc>[1]) {
  const handlers = new Map<string, (caller: unknown, value: unknown) => Promise<void>>()
  registerPageClipboardIpc(
    ((channel: string, _arity: number, handler: never) => {
      handlers.set(channel, handler)
    }) as unknown as SafeIpcHandle,
    clipboard,
  )
  return handlers.get('remote-desktop:write-clipboard')!
}

it.each([
  'smb',
  'cifs',
  'scp',
  'sftp',
  'ftp',
  'nfs',
  'afp',
  'dav',
  'davs',
  'webdav',
  'file',
  'mixed',
  'incomplete',
  'http',
  'https',
  'myapp',
  'busy',
])('handles %s URI lists at the system clipboard before granting a file', async (mode) => {
  const { clipboard } = await import('electron')
  const dir = await mkdtemp(join(tmpdir(), 'rd-uri-'))
  onTestFinished(() => rm(dir, { recursive: true, force: true }))
  const a = join(dir, 'a.txt'),
    b = join(dir, 'b.txt')
  await Promise.all([writeFile(a, 'a'), writeFile(b, 'b')])
  let stamp = 1,
    list = ''
  const sequence = async () => stamp
  const getType = vi.fn<(type: string) => Promise<Blob>>(async () => new Blob([list]))
  vi.mocked(clipboard.readText).mockResolvedValue('')
  vi.mocked(clipboard.read).mockResolvedValue([
    { types: [URI_LIST], getType },
  ] as unknown as Electron.ClipboardItem[])
  const status = vi.fn(),
    grant = vi.fn(),
    send = vi.fn()
  const files = new HostClipboardFiles(fileShelf, {
    active: () => true,
    sequence,
    grant,
    status,
    deliver: vi.fn(),
  })
  const frames: number[] = []
  const link = new ClipTransfer({
    files,
    image: async () => {},
    write: async (data) => {
      frames.push(data[1]!)
    },
  })
  const clip = { link, files, aim() {}, start() {}, close() {}, picture() {}, blur() {} }
  const share = new ClipboardShare({ ...ownClipboard(clipboard), sequence }, vi.fn())
  const peer = { viewerId: 'v', clip: () => clip, send }
  const poll = () => share['look'](peer, operation)
  onTestFinished(() => {
    share.follow(null)
    link.close()
    vi.mocked(clipboard.read).mockReset()
    vi.mocked(clipboard.readText).mockReset()
  })
  share.follow(peer)
  await poll()
  stamp++
  list = '# first\r\n\r\n' + pathToFileURL(a).href
  await poll()
  expect(frames).toEqual([1])
  expect(getType).toHaveBeenCalledWith(URI_LIST)
  stamp++
  const local = pathToFileURL(b).href
  if (mode === 'busy') {
    list = local
    getType.mockRejectedValueOnce(new Error('busy'))
    await poll()
    expect(frames).toEqual([1])
    expect(status).not.toHaveBeenCalled()
  } else if (mode === 'http' || mode === 'https' || mode === 'myapp') {
    list = mode + '://example.test/news'
    vi.mocked(clipboard.readText).mockResolvedValue(list)
    await poll()
    expect(send).toHaveBeenCalledWith(expect.objectContaining({ type: 'clipboard', text: list }))
    expect(status).not.toHaveBeenCalled()
    vi.mocked(clipboard.readText).mockResolvedValue('')
    stamp++
  } else {
    list =
      mode === 'mixed'
        ? local + '\r\nsmb://server/share/c.txt'
        : mode === 'incomplete'
          ? local + '\nbad entry'
          : mode + '://server/share/c.txt'
    for (let n = 0; n < 4; n++) await poll()
    link.read(clipFrame(2, 2))
    expect.soft(frames).toEqual([1, 4])
    expect.soft(status).toHaveBeenCalledTimes(1)
    expect.soft(status).toHaveBeenCalledWith(expect.objectContaining({ id: 0, status: 'failed' }))
    expect(grant).not.toHaveBeenCalledWith(expect.objectContaining({ paths: [a] }))
    stamp++
  }
  list = '# smb://ignored\r\n\r\n' + local + '\r\n'
  await poll()
  expect(frames).toEqual([1, 4, 1])
  link.read(clipFrame(2, 4))
  expect(grant).toHaveBeenCalledWith(expect.objectContaining({ paths: [b] }))
})

it.each(['none', 'changed', 'stable'])(
  'delivers the download independently of the native clipboard (%s)',
  async (mode) => {
    const { clipboard } = await import('electron')
    const dir = await mkdtemp(join(tmpdir(), 'rd-download-'))
    const dest = join(dir, 'out')
    const shelf = new FileShelf({
      ...fileShelf.system,
      data: () => dir,
      downloads: () => dest,
      mark: async () => {},
    })
    const saved = vi.fn()
    const page = new PageFiles(shelf, {
      startFileTransfer({ op, transferId }) {
        if (op.kind !== 'pull-file') throw Error('Unexpected operation')
        void writeFile(op.destPath, 'x').then(() =>
          reportClipboardTransfer({ id: transferId, state: 'done' }, saved),
        )
        return true
      },
      cancelFileTransfer() {},
    })
    vi.mocked(clipboard.write).mockClear()
    vi.mocked(clipboardSequence).mockResolvedValueOnce(mode === 'none' ? null : 7)
    if (mode === 'changed') vi.mocked(clipboardSequence).mockResolvedValueOnce(8)
    try {
      const result = await page.request(1, {
        op: 'transfer',
        hostId: 'host',
        token: 'e'.repeat(32),
        offer: { kind: 'files', count: 1, names: ['asset'], total: 1 },
      })
      expect(result).toBe(mode === 'stable' ? 'done' : 'downloaded')
      expect(clipboard.write).toHaveBeenCalledTimes(mode === 'stable' ? 1 : 0)
      expect(saved).toHaveBeenCalledWith(join(dest, 'asset'), undefined)
      expect(await readFile(join(dest, 'asset'), 'utf8')).toBe('x')
    } finally {
      await rm(dir, { recursive: true, force: true })
    }
  },
)
it.each(['copy', 'cancel', 'normal'])(
  'rechecks a queued file write behind text on %s',
  async (why) => {
    const { clipboard } = await import('electron')
    const gate = Promise.withResolvers<void>()
    const started = Promise.withResolvers<void>()
    vi.mocked(clipboard.writeText).mockImplementationOnce(async () => {
      started.resolve()
      await gate.promise
    })
    vi.mocked(clipboard.write).mockClear()
    const first = ownClipboard(clipboard, 'linux').write('first')
    await started.promise
    let current = true
    const file = fileShelf.system.write(['/fake/asset'], () => current, 7)
    await new Promise((resolve) => setImmediate(resolve))
    expect.soft(clipboard.write).not.toHaveBeenCalled()
    if (why === 'copy') vi.mocked(clipboardSequence).mockResolvedValueOnce(8)
    if (why === 'cancel') current = false
    gate.resolve()
    const result = await Promise.allSettled([first, file])
    expect(result[1]?.status).toBe(why === 'normal' ? 'fulfilled' : 'rejected')
    expect(clipboard.write).toHaveBeenCalledTimes(why === 'normal' ? 1 : 0)
  },
)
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
  const page = clipboardPage(clipboard)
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

it('accepts a locally expanded Linux PNG only within its pixel budget', async () => {
  vi.stubGlobal('process', Object.create(process, { platform: { value: 'linux' } }))
  try {
    const write = vi.fn(async () => {})
    const clipboard = {
      read: async () => [],
      write,
      has: async () => false,
      readText: async () => '',
      writeText: async () => {},
    }
    const page = clipboardPage(clipboard)
    const bytes = new Uint8Array(20 * 1024 * 1024 + 1)
    bytes.set([137, 80, 78, 71, 13, 10, 26, 10, 0, 0, 0, 13, 73, 72, 68, 82])
    const header = new DataView(bytes.buffer)
    header.setUint32(16, 3600)
    header.setUint32(20, 2600)
    const request = { bytes, expected: null, token: 'expanded' }
    await page({ window: {} }, request)
    header.setUint32(16, 1)
    await expect(page({ window: {} }, request)).rejects.toThrow()
    expect(write).toHaveBeenCalledOnce()
  } finally {
    vi.unstubAllGlobals()
  }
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
    const page = clipboardPage(clipboard)
    const bytes = Uint8Array.from(
      Buffer.from(
        'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNk+A8AAQUBAScY42YAAAAASUVORK5CYII=',
        'base64',
      ),
    )
    const image = page(
      { window: {} },
      {
        bytes,
        expected: null,
        token: 'test',
      },
    )
    await Promise.race([started.promise, image])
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
