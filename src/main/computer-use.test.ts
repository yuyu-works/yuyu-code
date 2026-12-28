import { beforeEach, describe, expect, it, vi } from 'vitest'

const electronMock = vi.hoisted(() => ({
  app: {
    isPackaged: false,
    getAppPath: vi.fn(() => '/tmp/kettu'),
    getFileIcon: vi.fn(),
  },
  desktopCapturer: {
    getSources: vi.fn<() => Promise<unknown[]>>(),
  },
  nativeImage: {
    createThumbnailFromPath: vi.fn(),
  },
  shell: {
    openExternal: vi.fn<(url: string) => Promise<void>>(),
  },
  systemPreferences: {
    getMediaAccessStatus: vi.fn<(mediaType: string) => string>(),
    isTrustedAccessibilityClient: vi.fn<(prompt: boolean) => boolean>(),
  },
}))

vi.mock('electron', () => electronMock)

const { requestComputerPermission, ScreenRecordingAccess } = await import('./computer-use')

const ACCESSIBILITY_PANE =
  'x-apple.systempreferences:com.apple.preference.security?Privacy_Accessibility'
const SCREEN_CAPTURE_PANE =
  'x-apple.systempreferences:com.apple.preference.security?Privacy_ScreenCapture'

describe('requestComputerPermission', () => {
  beforeEach(() => {
    vi.clearAllMocks()
    electronMock.desktopCapturer.getSources.mockResolvedValue([])
    electronMock.shell.openExternal.mockResolvedValue(undefined)
    electronMock.systemPreferences.getMediaAccessStatus.mockReturnValue('denied')
    electronMock.systemPreferences.isTrustedAccessibilityClient.mockReturnValue(false)
  })

  it('opens a drag target without first raising a system prompt', async () => {
    await requestComputerPermission('screen-recording', { platform: 'darwin', direct: true })
    await requestComputerPermission('accessibility', { platform: 'darwin', direct: true })
    expect(electronMock.desktopCapturer.getSources).not.toHaveBeenCalled()
    expect(electronMock.systemPreferences.isTrustedAccessibilityClient).not.toHaveBeenCalledWith(
      true,
    )
    expect(electronMock.shell.openExternal.mock.calls).toEqual([
      [SCREEN_CAPTURE_PANE],
      [ACCESSIBILITY_PANE],
    ])
  })

  it('triggers desktopCapturer before opening System Settings when macOS screen status is denied', async () => {
    const order: string[] = []
    electronMock.systemPreferences.getMediaAccessStatus.mockReturnValue('denied')
    electronMock.desktopCapturer.getSources.mockImplementation(async () => {
      order.push('getSources')
      // Electron on macOS rejects getSources() immediately when CGRequestScreenCaptureAccess()
      // returns false after registering Kettu in TCC.
      throw new Error('Failed to get sources.')
    })
    electronMock.shell.openExternal.mockImplementation(async () => {
      order.push('openExternal')
    })

    await requestComputerPermission('screen-recording', {
      platform: 'darwin',
      screen: new ScreenRecordingAccess(async () => undefined),
    })

    expect(electronMock.systemPreferences.getMediaAccessStatus).toHaveBeenCalledWith('screen')
    expect(electronMock.desktopCapturer.getSources).toHaveBeenCalledWith({
      types: ['screen'],
      thumbnailSize: { width: 0, height: 0 },
    })
    expect(electronMock.shell.openExternal).toHaveBeenCalledWith(SCREEN_CAPTURE_PANE)
    expect(order).toEqual(['getSources', 'openExternal'])
  })

  it.each(['not-determined', 'restricted', 'unknown'] as const)(
    'probes desktopCapturer and opens System Settings when macOS screen status is %s',
    async (status) => {
      electronMock.systemPreferences.getMediaAccessStatus.mockReturnValue(status)
      electronMock.desktopCapturer.getSources.mockRejectedValue(new Error('Failed to get sources.'))

      await requestComputerPermission('screen-recording', {
        platform: 'darwin',
        screen: new ScreenRecordingAccess(async () => undefined),
      })

      expect(electronMock.desktopCapturer.getSources).toHaveBeenCalledTimes(1)
      expect(electronMock.shell.openExternal).toHaveBeenCalledWith(SCREEN_CAPTURE_PANE)
    },
  )

  it('does not probe or open System Settings when Screen Recording is already granted', async () => {
    electronMock.systemPreferences.getMediaAccessStatus.mockReturnValue('granted')

    await requestComputerPermission('screen-recording', {
      platform: 'darwin',
      screen: new ScreenRecordingAccess(async () => undefined),
    })

    expect(electronMock.desktopCapturer.getSources).not.toHaveBeenCalled()
    expect(electronMock.shell.openExternal).not.toHaveBeenCalled()
  })

  it('skips opening System Settings when Screen Recording becomes granted during the probe', async () => {
    electronMock.systemPreferences.getMediaAccessStatus
      .mockReturnValueOnce('denied')
      .mockReturnValueOnce('granted')
    electronMock.desktopCapturer.getSources.mockResolvedValue([])

    await requestComputerPermission('screen-recording', {
      platform: 'darwin',
      screen: new ScreenRecordingAccess(async () => undefined),
    })

    expect(electronMock.desktopCapturer.getSources).toHaveBeenCalledTimes(1)
    expect(electronMock.shell.openExternal).not.toHaveBeenCalled()
  })

  it('propagates shell.openExternal failures after probing Screen Recording', async () => {
    electronMock.systemPreferences.getMediaAccessStatus.mockReturnValue('denied')
    electronMock.desktopCapturer.getSources.mockRejectedValue(new Error('Failed to get sources.'))
    electronMock.shell.openExternal.mockRejectedValue(new Error('Settings unavailable'))

    await expect(
      requestComputerPermission('screen-recording', {
        platform: 'darwin',
        screen: new ScreenRecordingAccess(async () => undefined),
      }),
    ).rejects.toThrow('Settings unavailable')
    expect(electronMock.desktopCapturer.getSources).toHaveBeenCalledTimes(1)
  })

  it('prompts macOS Accessibility and opens System Settings when not trusted', async () => {
    electronMock.systemPreferences.isTrustedAccessibilityClient.mockReturnValue(false)

    await requestComputerPermission('accessibility', { platform: 'darwin' })

    expect(electronMock.systemPreferences.isTrustedAccessibilityClient).toHaveBeenCalledWith(true)
    expect(electronMock.desktopCapturer.getSources).not.toHaveBeenCalled()
    expect(electronMock.shell.openExternal).toHaveBeenCalledWith(ACCESSIBILITY_PANE)
  })

  it('skips opening System Settings when Accessibility is already trusted', async () => {
    electronMock.systemPreferences.isTrustedAccessibilityClient.mockReturnValue(true)

    await requestComputerPermission('accessibility', { platform: 'darwin' })

    expect(electronMock.systemPreferences.isTrustedAccessibilityClient).toHaveBeenCalledWith(true)
    expect(electronMock.shell.openExternal).not.toHaveBeenCalled()
  })

  it.each(['win32', 'linux'] as const)(
    'is a no-op on %s for both permission kinds',
    async (platform) => {
      await requestComputerPermission('screen-recording', { platform })
      await requestComputerPermission('accessibility', { platform })

      expect(electronMock.systemPreferences.getMediaAccessStatus).not.toHaveBeenCalled()
      expect(electronMock.systemPreferences.isTrustedAccessibilityClient).not.toHaveBeenCalled()
      expect(electronMock.desktopCapturer.getSources).not.toHaveBeenCalled()
      expect(electronMock.shell.openExternal).not.toHaveBeenCalled()
    },
  )
})

describe('fresh screen recording decisions', () => {
  it('overrides a stale grant both before and after requesting and reuses the panel answer', async () => {
    electronMock.shell.openExternal.mockReset().mockResolvedValue(undefined)
    electronMock.systemPreferences.getMediaAccessStatus.mockReturnValue('granted')
    const probe = vi.fn(async () => false)
    const screen = new ScreenRecordingAccess(probe)
    expect(await screen.allowed()).toBe(false)
    await requestComputerPermission('screen-recording', {
      platform: 'darwin',
      screen,
      checked: false,
    })
    expect(probe).toHaveBeenCalledTimes(2)
    expect(electronMock.shell.openExternal).toHaveBeenCalledWith(SCREEN_CAPTURE_PANE)
  })

  it('uses only positive answers for ten seconds and shares active checks with the guide', async () => {
    vi.useFakeTimers()
    try {
      const probe = vi.fn(async () => true)
      const screen = new ScreenRecordingAccess(probe)
      await Promise.all([screen.allowed(), screen.fresh(), screen.allowed()])
      await vi.advanceTimersByTimeAsync(9999)
      expect(await screen.allowed()).toBe(true)
      expect(probe).toHaveBeenCalledOnce()
      await vi.advanceTimersByTimeAsync(1)
      await screen.allowed()
      expect(probe).toHaveBeenCalledTimes(2)
      probe.mockResolvedValue(false)
      expect(await screen.fresh()).toBe(false)
      expect(await screen.allowed()).toBe(false)
      expect(probe).toHaveBeenCalledTimes(4)
    } finally {
      vi.useRealTimers()
    }
  })

  it.each([
    ['granted', 300],
    ['denied', 1500],
  ] as const)('bounds %s waits and remembers a late answer', async (status, ms) => {
    vi.useFakeTimers()
    try {
      electronMock.systemPreferences.getMediaAccessStatus.mockReturnValue(status)
      const answer = Promise.withResolvers<boolean>()
      const probe = vi.fn(() => answer.promise)
      const screen = new ScreenRecordingAccess(probe)
      const result = vi.fn()
      const check = screen.allowed().then(result)
      const panel = screen.fresh()
      await vi.advanceTimersByTimeAsync(ms - 1)
      expect(result).not.toHaveBeenCalled()
      await vi.advanceTimersByTimeAsync(1)
      expect(result).toHaveBeenCalledWith(status === 'granted')
      answer.resolve(true)
      await check
      expect(await panel).toBe(true)
      expect(await screen.allowed()).toBe(true)
      expect(probe).toHaveBeenCalledOnce()
    } finally {
      vi.useRealTimers()
    }
  })

  it('leaves failures unknown for the panel and falls back only for callers checking access', async () => {
    electronMock.systemPreferences.getMediaAccessStatus.mockReturnValue('granted')
    const screen = new ScreenRecordingAccess(async () => {
      throw new Error('busy')
    })
    expect(await screen.fresh()).toBeUndefined()
    expect(await screen.allowed()).toBe(true)
  })

  it('never opens settings after cancellation during a system request', async () => {
    let active = true
    const openExternal = vi.fn()
    await requestComputerPermission('screen-recording', {
      platform: 'darwin',
      checked: false,
      active: () => active,
      screen: new ScreenRecordingAccess(async () => false),
      requestScreenSources: async () => {
        active = false
      },
      openExternal,
    })
    expect(openExternal).not.toHaveBeenCalled()
  })
})
