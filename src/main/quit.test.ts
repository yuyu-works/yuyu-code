import { EventEmitter } from 'node:events'
import { afterEach, describe, expect, it, vi } from 'vitest'
import type { BusySession } from '@shared/host-control'
import { DEFAULT_SETTINGS } from '@shared/settings'

const mockState = {
  appEmitter: new EventEmitter(),
  quit: vi.fn(),
  relaunch: vi.fn(),
  hide: vi.fn(),
  showMessageBox: vi.fn<(...args: unknown[]) => Promise<{ response: number }>>(async () => ({
    response: 0,
  })),
  sendEvent: vi.fn(),
  windows: [] as FakeWindow[],
  currentWindow: null as FakeWindow | null,
}

class FakeContents extends EventEmitter {
  readonly id: number
  destroyed = false
  loading = false
  crashed = false

  constructor(id = 1) {
    super()
    this.id = id
  }

  isDestroyed(): boolean {
    return this.destroyed
  }

  isLoadingMainFrame(): boolean {
    return this.loading
  }

  isCrashed(): boolean {
    return this.crashed
  }
}

class FakeWindow extends EventEmitter {
  readonly webContents: FakeContents
  destroyed = false
  visible = true
  minimized = false
  fullScreen = false
  readonly show = vi.fn(() => {
    this.visible = true
  })
  readonly hide = vi.fn(() => {
    this.visible = false
  })
  readonly focus = vi.fn()
  readonly restore = vi.fn(() => {
    this.minimized = false
  })
  readonly close = vi.fn()

  constructor(id = 1) {
    super()
    this.webContents = new FakeContents(id)
  }

  isDestroyed(): boolean {
    return this.destroyed
  }

  isVisible(): boolean {
    return this.visible && !this.destroyed
  }

  isMinimized(): boolean {
    return this.minimized
  }

  isFullScreen(): boolean {
    return this.fullScreen
  }
}

vi.mock('electron', () => ({
  app: Object.assign(mockState.appEmitter, {
    name: 'Kettu',
    quit: (...args: unknown[]) => mockState.quit(...args),
    relaunch: (...args: unknown[]) => mockState.relaunch(...args),
    hide: (...args: unknown[]) => mockState.hide(...args),
  }),
  BrowserWindow: class {
    static getAllWindows() {
      return mockState.windows
    }
    static getFocusedWindow() {
      return mockState.currentWindow
    }
  },
  dialog: {
    showMessageBox: (...args: unknown[]) => mockState.showMessageBox(...args),
  },
}))

vi.mock('./events', () => ({
  sendEvent: (...args: unknown[]) => mockState.sendEvent(...args),
}))

vi.mock('./log', () => ({
  createLogger: () => ({
    debug: vi.fn(),
    info: vi.fn(),
    warn: vi.fn(),
    error: vi.fn(),
  }),
}))

vi.mock('./window', () => ({
  appWindows: () => mockState.windows,
  currentWindow: () => mockState.currentWindow,
  hideOnClose: vi.fn(),
  hidesOnClose: () => false,
  isHiddenOnClose: () => false,
}))

const { CONFIRM_ACK_TIMEOUT_MS, FLUSH_BEFORE_QUIT_TIMEOUT_MS, QuitFlow } = await import('./quit')

const BUSY_SESSION: BusySession = {
  sessionId: 'sess-1',
  agentId: 'codex',
  title: 'Long build',
  turnStartedAt: 1,
  background: null,
}

async function flushMicrotasks(): Promise<void> {
  for (let i = 0; i < 10; i++) await Promise.resolve()
}

function makeQuitFlow(overrides: Partial<ConstructorParameters<typeof QuitFlow>[0]> = {}) {
  const shutDown = vi.fn(async () => {})
  const installUpdate = vi.fn(async () => {})
  const onCleanExit = vi.fn()
  const quit = new QuitFlow({
    settings: () => DEFAULT_SETTINGS,
    busySessions: async () => [BUSY_SESSION],
    busyTerminals: async () => [],
    shutDown,
    installUpdate,
    onCleanExit,
    moveApp: async () => false,
    restartWhenIdle: vi.fn(),
    ...overrides,
  })
  return { quit, shutDown, installUpdate, onCleanExit }
}

afterEach(() => {
  vi.useRealTimers()
  mockState.appEmitter.removeAllListeners()
  mockState.quit.mockReset()
  mockState.relaunch.mockReset()
  mockState.hide.mockReset()
  mockState.showMessageBox.mockReset()
  mockState.showMessageBox.mockResolvedValue({ response: 0 })
  mockState.sendEvent.mockReset()
  mockState.windows = []
  mockState.currentWindow = null
})

describe('QuitFlow unresponsive page fallback and shutdown handling', () => {
  it('falls back to a native dialog when the page does not acknowledge confirm-quit in time', async () => {
    vi.useFakeTimers()
    const win = new FakeWindow(1)
    mockState.windows = [win]
    mockState.currentWindow = win
    mockState.showMessageBox.mockResolvedValueOnce({ response: 1 })

    const { quit, shutDown } = makeQuitFlow()
    expect(quit.request('quit')).toBe(true)
    await flushMicrotasks()

    const prompt = mockState.sendEvent.mock.calls.find(
      ([, channel]) => channel === 'app:confirm-quit',
    )?.[2] as { id: number } | undefined
    expect(prompt).toBeDefined()
    expect(mockState.showMessageBox).not.toHaveBeenCalled()

    await vi.advanceTimersByTimeAsync(CONFIRM_ACK_TIMEOUT_MS)
    await flushMicrotasks()

    expect(mockState.sendEvent).toHaveBeenCalledWith(
      win.webContents,
      'app:confirm-quit-resolved',
      prompt!.id,
    )
    expect(mockState.showMessageBox).toHaveBeenCalledTimes(1)
    expect(shutDown).toHaveBeenCalledTimes(1)
    expect(mockState.quit).toHaveBeenCalledTimes(1)
  })

  it('keeps the renderer confirmation open without a duplicate native dialog once acknowledged', async () => {
    vi.useFakeTimers()
    const win = new FakeWindow(2)
    mockState.windows = [win]
    mockState.currentWindow = win

    const { quit, shutDown } = makeQuitFlow()
    expect(quit.request('quit')).toBe(true)
    await flushMicrotasks()

    const prompt = mockState.sendEvent.mock.calls.find(
      ([, channel]) => channel === 'app:confirm-quit',
    )?.[2] as { id: number }
    quit.acknowledged(prompt.id, win.webContents as never)

    await vi.advanceTimersByTimeAsync(CONFIRM_ACK_TIMEOUT_MS * 5)
    await flushMicrotasks()

    expect(mockState.showMessageBox).not.toHaveBeenCalled()

    // Repeating quit while the acknowledged dialog is already shown focuses the window without opening a duplicate.
    win.focus.mockClear()
    expect(quit.request('quit')).toBe(false)
    expect(mockState.showMessageBox).not.toHaveBeenCalled()
    expect(win.focus).toHaveBeenCalledTimes(1)

    quit.respond(prompt.id, true)
    await flushMicrotasks()
    expect(shutDown).toHaveBeenCalledTimes(1)
    expect(mockState.quit).toHaveBeenCalledTimes(1)
  })

  it('falls back once to a native dialog when the window becomes unresponsive and never duplicates it', async () => {
    vi.useFakeTimers()
    const win = new FakeWindow(3)
    mockState.windows = [win]
    mockState.currentWindow = win

    let resolveBox!: (value: { response: number }) => void
    mockState.showMessageBox.mockImplementationOnce(
      () =>
        new Promise((resolve) => {
          resolveBox = resolve
        }),
    )

    const { quit, shutDown } = makeQuitFlow()
    quit.watchWindow(win as never)
    expect(quit.request('quit')).toBe(true)
    await flushMicrotasks()

    const prompt = mockState.sendEvent.mock.calls.find(
      ([, channel]) => channel === 'app:confirm-quit',
    )?.[2] as { id: number }

    // Even after ack, becoming unresponsive switches to the native dialog once.
    quit.acknowledged(prompt.id, win.webContents as never)
    win.emit('unresponsive')
    await flushMicrotasks()

    expect(mockState.showMessageBox).toHaveBeenCalledTimes(1)
    expect(mockState.sendEvent).toHaveBeenCalledWith(
      win.webContents,
      'app:confirm-quit-resolved',
      prompt.id,
    )

    // Further unresponsive events, quit retries, or timeout advances must not open a second dialog.
    win.emit('unresponsive')
    mockState.appEmitter.emit('before-quit', { preventDefault: vi.fn() })
    await vi.advanceTimersByTimeAsync(10_000)
    expect(mockState.showMessageBox).toHaveBeenCalledTimes(1)

    resolveBox({ response: 1 })
    await flushMicrotasks()
    expect(shutDown).toHaveBeenCalledTimes(1)
    expect(mockState.quit).toHaveBeenCalledTimes(1)
  })

  it('uses the native dialog immediately when the window was already unresponsive before quit', async () => {
    const win = new FakeWindow(4)
    mockState.windows = [win]
    mockState.currentWindow = win
    mockState.showMessageBox.mockResolvedValueOnce({ response: 1 })

    const { quit, shutDown } = makeQuitFlow()
    quit.watchWindow(win as never)
    win.emit('unresponsive')

    expect(quit.request('quit')).toBe(true)
    await flushMicrotasks()

    expect(mockState.sendEvent).not.toHaveBeenCalled()
    expect(mockState.showMessageBox).toHaveBeenCalledTimes(1)
    expect(shutDown).toHaveBeenCalledTimes(1)
  })

  it('escalates a repeated quit request to the native dialog instead of dropping it while unacknowledged', async () => {
    vi.useFakeTimers()
    const win = new FakeWindow(5)
    mockState.windows = [win]
    mockState.currentWindow = win
    mockState.showMessageBox.mockResolvedValueOnce({ response: 1 })

    const { quit, shutDown } = makeQuitFlow()
    expect(quit.request('quit')).toBe(true)
    await flushMicrotasks()
    expect(mockState.showMessageBox).not.toHaveBeenCalled()

    // Second quit before the timeout fires escalates immediately instead of being dropped.
    expect(quit.request('quit')).toBe(true)
    await flushMicrotasks()

    expect(mockState.showMessageBox).toHaveBeenCalledTimes(1)
    expect(shutDown).toHaveBeenCalledTimes(1)
    expect(mockState.quit).toHaveBeenCalledTimes(1)
  })

  it('settles a pending quit confirmation immediately on system shutdown without blocking', async () => {
    vi.useFakeTimers()
    const win = new FakeWindow(6)
    mockState.windows = [win]
    mockState.currentWindow = win

    const { quit, shutDown, onCleanExit } = makeQuitFlow()
    expect(quit.request('quit')).toBe(true)
    await flushMicrotasks()

    const prompt = mockState.sendEvent.mock.calls.find(
      ([, channel]) => channel === 'app:confirm-quit',
    )?.[2] as { id: number }
    expect(shutDown).not.toHaveBeenCalled()

    quit.systemShutdown()
    await flushMicrotasks()

    expect(mockState.sendEvent).toHaveBeenCalledWith(
      win.webContents,
      'app:confirm-quit-resolved',
      prompt.id,
    )
    expect(mockState.showMessageBox).not.toHaveBeenCalled()
    expect(shutDown).toHaveBeenCalledTimes(1)
    expect(onCleanExit).toHaveBeenCalledWith('quit')
    expect(mockState.quit).toHaveBeenCalledTimes(1)
  })

  it('forgets a cancelled file access restart before the next ordinary restart', async () => {
    const win = new FakeWindow(7)
    mockState.windows = [win]
    mockState.currentWindow = win
    const { quit } = makeQuitFlow()
    const save = vi.fn(async () => {})
    quit.setUnsavedGuards(win.webContents as never, ['Editor'])
    expect(quit.restart(() => ({}), true, save)).toBe(true)
    await flushMicrotasks()
    const prompt = mockState.sendEvent.mock.calls.find(
      ([, channel]) => channel === 'app:confirm-quit',
    )?.[2] as { id: number }
    quit.respond(prompt.id, false)
    await flushMicrotasks()
    quit.setUnsavedGuards(win.webContents as never, [])
    expect(quit.restart(() => ({}), true)).toBe(true)
    await flushMicrotasks()
    expect(mockState.relaunch).toHaveBeenCalledTimes(1)
    expect(save).not.toHaveBeenCalled()
  })

  it('records the requested file access card after shutdown only if relaunch succeeds', async () => {
    const { quit, shutDown } = makeQuitFlow()
    const save = vi.fn(async () => {})
    expect(quit.restart(() => ({}), true, save)).toBe(true)
    await flushMicrotasks()
    expect(save).toHaveBeenCalledTimes(1)
    expect(shutDown).toHaveBeenCalledBefore(save)
    expect(mockState.relaunch).toHaveBeenCalledBefore(save)
    expect(save).toHaveBeenCalledBefore(mockState.quit)
  })

  it('leaves no requested card to resume if relaunch fails', async () => {
    const { quit } = makeQuitFlow()
    const save = vi.fn(async () => {})
    mockState.relaunch.mockImplementationOnce(() => {
      throw new Error('Relaunch failed')
    })
    expect(quit.restart(() => ({}), true, save)).toBe(true)
    await flushMicrotasks()
    expect(mockState.quit).toHaveBeenCalledTimes(1)
    expect(save).not.toHaveBeenCalled()
  })

  it('settles a pending restart or update confirmation as a clean quit on system shutdown', async () => {
    const win = new FakeWindow(7)
    mockState.windows = [win]
    mockState.currentWindow = win

    const { quit, shutDown, installUpdate, onCleanExit } = makeQuitFlow()
    expect(quit.restart(() => ({ args: ['--relaunch'] }))).toBe(true)
    await flushMicrotasks()

    quit.systemShutdown()
    await flushMicrotasks()

    expect(shutDown).toHaveBeenCalledTimes(1)
    expect(installUpdate).not.toHaveBeenCalled()
    expect(mockState.relaunch).not.toHaveBeenCalled()
    expect(onCleanExit).toHaveBeenCalledWith('quit')
    expect(mockState.quit).toHaveBeenCalledTimes(1)
  })

  it('does not block system shutdown while a native quit confirmation dialog is open', async () => {
    vi.useFakeTimers()
    const win = new FakeWindow(8)
    mockState.windows = [win]
    mockState.currentWindow = win
    mockState.showMessageBox.mockImplementationOnce(() => new Promise(() => {}))

    const { quit, shutDown, onCleanExit } = makeQuitFlow()
    expect(quit.request('quit')).toBe(true)
    await flushMicrotasks()

    await vi.advanceTimersByTimeAsync(CONFIRM_ACK_TIMEOUT_MS)
    await flushMicrotasks()
    expect(mockState.showMessageBox).toHaveBeenCalledTimes(1)
    expect(shutDown).not.toHaveBeenCalled()

    quit.systemShutdown()
    await flushMicrotasks()

    expect(shutDown).toHaveBeenCalledTimes(1)
    expect(onCleanExit).toHaveBeenCalledWith('quit')
    expect(mockState.quit).toHaveBeenCalledTimes(1)
  })

  it('cancels a pending unacknowledged restart confirmation when the user chooses quit', async () => {
    vi.useFakeTimers()
    const win = new FakeWindow(9)
    mockState.windows = [win]
    mockState.currentWindow = win
    mockState.showMessageBox.mockResolvedValueOnce({ response: 1 })

    const { quit, shutDown, onCleanExit } = makeQuitFlow()
    expect(quit.restart(() => ({ args: ['--relaunch'] }))).toBe(true)
    await flushMicrotasks()

    // Requesting quit cancels the stuck restart prompt and proceeds to ask for quit.
    expect(quit.request('quit')).toBe(true)
    await flushMicrotasks()

    await vi.advanceTimersByTimeAsync(CONFIRM_ACK_TIMEOUT_MS)
    await flushMicrotasks()

    expect(mockState.showMessageBox).toHaveBeenCalledTimes(1)
    expect(shutDown).toHaveBeenCalledTimes(1)
    expect(mockState.relaunch).not.toHaveBeenCalled()
    expect(onCleanExit).toHaveBeenCalledWith('quit')
    expect(mockState.quit).toHaveBeenCalledTimes(1)
  })

  it('opens only one native dialog across repeated navigations, page destruction, and unhandled signals (#11870)', async () => {
    const win = new FakeWindow(10)
    mockState.windows = [win]
    mockState.currentWindow = win

    let resolveBox!: (value: { response: number }) => void
    mockState.showMessageBox.mockImplementationOnce(
      () =>
        new Promise((resolve) => {
          resolveBox = resolve
        }),
    )

    const { quit, shutDown } = makeQuitFlow()
    expect(quit.request('quit')).toBe(true)
    await flushMicrotasks()

    const prompt = mockState.sendEvent.mock.calls.find(
      ([, channel]) => channel === 'app:confirm-quit',
    )?.[2] as { id: number }

    // Two main-frame navigations, page destruction, unhandled IPC, and another quit request must
    // still open only a single native dialog whose result all quit callers share.
    win.webContents.emit('did-start-navigation', { isMainFrame: true, isSameDocument: false })
    win.webContents.emit('did-start-navigation', { isMainFrame: true, isSameDocument: false })
    win.webContents.destroyed = true
    win.webContents.emit('destroyed')
    quit.unhandled(prompt.id, win.webContents as never)
    expect(quit.request('quit')).toBe(false)
    await flushMicrotasks()

    expect(mockState.showMessageBox).toHaveBeenCalledTimes(1)

    // Cancelling the native dialog resets QuitFlow so a subsequent quit prompts again cleanly.
    resolveBox({ response: 0 })
    await flushMicrotasks()
    expect(shutDown).not.toHaveBeenCalled()
    expect(mockState.quit).not.toHaveBeenCalled()

    const win2 = new FakeWindow(11)
    mockState.windows = [win2]
    mockState.currentWindow = win2
    mockState.showMessageBox.mockResolvedValueOnce({ response: 1 })
    expect(quit.request('quit')).toBe(true)
    await flushMicrotasks()
    const prompt2 = mockState.sendEvent.mock.calls.findLast(
      ([, channel]) => channel === 'app:confirm-quit',
    )?.[2] as { id: number }
    quit.unhandled(prompt2.id, win2.webContents as never)
    win2.webContents.emit('did-start-navigation', { isMainFrame: true, isSameDocument: false })
    await flushMicrotasks()

    expect(mockState.showMessageBox).toHaveBeenCalledTimes(2)
    expect(shutDown).toHaveBeenCalledTimes(1)
    expect(mockState.quit).toHaveBeenCalledTimes(1)
  })

  it('never stacks a second native dialog while an earlier externally settled native dialog is still open (#11870)', async () => {
    const win = new FakeWindow(12)
    win.webContents.loading = true
    mockState.windows = [win]
    mockState.currentWindow = win

    let resolveFirst!: (value: { response: number }) => void
    let resolveSecond!: (value: { response: number }) => void
    mockState.showMessageBox
      .mockImplementationOnce(
        () =>
          new Promise((resolve) => {
            resolveFirst = resolve
          }),
      )
      .mockImplementationOnce(
        () =>
          new Promise((resolve) => {
            resolveSecond = resolve
          }),
      )

    const { quit, shutDown } = makeQuitFlow()
    expect(quit.request('update', false, true, { requestId: 'upd-1' })).toBe(true)
    await flushMicrotasks()
    expect(mockState.showMessageBox).toHaveBeenCalledTimes(1)

    // Queue a local quit while the native update dialog is still open, then settle the update
    // externally (e.g. remote cancellation or idle expiry) while the first native box is on screen.
    expect(quit.request('quit')).toBe(true)
    expect(quit.clearPendingUpdate('upd-1')).toBe(true)
    await flushMicrotasks()

    // Must NOT open a second native dialog on top of the still-open first one.
    expect(mockState.showMessageBox).toHaveBeenCalledTimes(1)

    // A further quit request shares the waiting prompt rather than opening another box.
    expect(quit.request('quit')).toBe(false)
    expect(mockState.showMessageBox).toHaveBeenCalledTimes(1)

    // Once the user dismisses the first native dialog, the queued quit confirmation opens cleanly.
    resolveFirst({ response: 0 })
    await flushMicrotasks()
    expect(mockState.showMessageBox).toHaveBeenCalledTimes(2)

    resolveSecond({ response: 1 })
    await flushMicrotasks()
    expect(shutDown).toHaveBeenCalledTimes(1)
    expect(mockState.quit).toHaveBeenCalledTimes(1)
  })

  it('skips a waiting native dialog if system shutdown arrives before the previous native box closes (#11870)', async () => {
    const win = new FakeWindow(13)
    win.webContents.loading = true
    mockState.windows = [win]
    mockState.currentWindow = win

    let resolveFirst!: (value: { response: number }) => void
    mockState.showMessageBox.mockImplementationOnce(
      () =>
        new Promise((resolve) => {
          resolveFirst = resolve
        }),
    )

    const { quit, shutDown, onCleanExit } = makeQuitFlow()
    expect(quit.request('update', false, true, { requestId: 'upd-2' })).toBe(true)
    await flushMicrotasks()
    expect(mockState.showMessageBox).toHaveBeenCalledTimes(1)

    expect(quit.request('quit')).toBe(true)
    expect(quit.cancelPendingUpdate('upd-2')).toBe(true)
    await flushMicrotasks()
    expect(mockState.showMessageBox).toHaveBeenCalledTimes(1)

    quit.systemShutdown()
    await flushMicrotasks()
    expect(shutDown).toHaveBeenCalledTimes(1)
    expect(onCleanExit).toHaveBeenCalledWith('quit')
    expect(mockState.quit).toHaveBeenCalledTimes(1)

    resolveFirst({ response: 0 })
    await flushMicrotasks()
    expect(mockState.showMessageBox).toHaveBeenCalledTimes(1)
  })
})

describe('QuitFlow pre-shutdown window flush', () => {
  it.each(['saved', 'failed', 'silent', 'dirty', 'shutdown', 'discard'])(
    'requires each file owner to acknowledge save before quit (%s)',
    async (outcome) => {
      vi.useFakeTimers()
      const a = new FakeWindow()
      const b = new FakeWindow(2)
      mockState.windows = [a, b]
      mockState.currentWindow = a
      const { quit, shutDown } = makeQuitFlow({ busySessions: async () => [] })
      const local = { projectPath: '/a', path: 'one.ts' }
      const other = { projectPath: '/b', path: 'other.ts' }
      quit.setUnsaved(a.webContents as never, [local])
      quit.setUnsaved(b.webContents as never, [other])
      quit.request('quit')
      await flushMicrotasks()
      const prompt = mockState.sendEvent.mock.lastCall![2] as { id: number; unsaved: unknown[] }
      expect(prompt.unsaved).toEqual([local, other])
      quit.respond(prompt.id, outcome === 'discard' ? true : 'save', a.webContents as never)
      await flushMicrotasks()
      if (outcome === 'discard') {
        expect(shutDown).toHaveBeenCalledOnce()
        expect(mockState.sendEvent).toHaveBeenCalledOnce()
        return
      }
      expect(shutDown).not.toHaveBeenCalled()
      const saves = mockState.sendEvent.mock.calls.slice(1)
      expect(saves).toHaveLength(2)
      for (const [page, , request] of saves) {
        expect(request).toMatchObject({
          saveOnly: true,
          unsaved: [page === a.webContents ? local : other],
        })
      }
      const first = saves[0]![2] as { id: number }
      const second = saves[1]![2] as { id: number }
      quit.setUnsaved(a.webContents as never, [])
      quit.respond(first.id, true, a.webContents as never)
      if (outcome === 'saved') quit.setUnsaved(b.webContents as never, [])
      quit.respond(second.id, true, a.webContents as never)
      await flushMicrotasks()
      expect(shutDown).not.toHaveBeenCalled()
      if (outcome === 'silent') await vi.runAllTimersAsync()
      else if (outcome === 'shutdown') quit.systemShutdown()
      else quit.respond(second.id, outcome !== 'failed', b.webContents as never)
      await flushMicrotasks()
      if (outcome === 'saved' || outcome === 'shutdown') {
        expect(shutDown).toHaveBeenCalledOnce()
        expect(mockState.showMessageBox).not.toHaveBeenCalled()
      } else {
        expect(shutDown).not.toHaveBeenCalled()
        const detail = (mockState.showMessageBox.mock.lastCall![1] as { detail: string }).detail
        expect(detail).toContain('other.ts')
        expect(detail).not.toContain('one.ts')
      }
    },
  )

  it.each(['quit', 'close'])(
    'warns about the Inbox reply before asking once about files on %s',
    async (action) => {
      const win = new FakeWindow()
      mockState.windows = [win, new FakeWindow(2)]
      mockState.currentWindow = win
      const page = win.webContents as never
      const { quit, shutDown } = makeQuitFlow({ busySessions: async () => [] })
      quit.watchWindow(win as never)
      quit.setUnsaved(page, [{ projectPath: '/a', path: 'one.ts' }])
      quit.setPendingFlush(page, 'inbox')
      const request = async () => {
        if (action === 'quit') quit.request('quit')
        else win.emit('close', { preventDefault: vi.fn() })
        await flushMicrotasks()
      }
      await request()
      expect(mockState.sendEvent.mock.lastCall![1]).toBe('app:flush-before-quit')
      quit.flushedBeforeQuit(mockState.sendEvent.mock.lastCall![2] as number, page, false)
      await flushMicrotasks()
      expect(mockState.showMessageBox).toHaveBeenCalledExactlyOnceWith(
        win,
        expect.objectContaining({ message: expect.stringMatching(/Inbox/) }),
      )
      expect(
        mockState.sendEvent.mock.calls.filter(([, ch]) => ch === 'app:confirm-quit'),
      ).toHaveLength(0)
      await request()
      const [, channel, prompt] = mockState.sendEvent.mock.lastCall!
      expect(channel).toBe('app:confirm-quit')
      quit.respond((prompt as { id: number }).id, true)
      await flushMicrotasks()
      if (mockState.sendEvent.mock.lastCall![1] === 'app:flush-before-quit') {
        quit.flushedBeforeQuit(mockState.sendEvent.mock.lastCall![2] as number, page, false)
        await flushMicrotasks()
      }
      expect(mockState.showMessageBox).toHaveBeenCalledOnce()
      expect(
        mockState.sendEvent.mock.calls.filter(([, ch]) => ch === 'app:confirm-quit'),
      ).toHaveLength(1)
      expect(action === 'quit' ? shutDown : win.close).toHaveBeenCalledOnce()
    },
  )

  it.each(['quit', 'close'])(
    'asks only about files still dirty after the reply is sent on %s',
    async (action) => {
      const win = new FakeWindow()
      mockState.windows = [win, new FakeWindow(2)]
      mockState.currentWindow = win
      const page = win.webContents as never
      const { quit, shutDown } = makeQuitFlow({ busySessions: async () => [] })
      quit.watchWindow(win as never)
      quit.setUnsaved(page, [{ projectPath: '/a', path: 'old.ts' }])
      quit.setPendingFlush(page, 'inbox')
      if (action === 'quit') quit.request('quit')
      else win.emit('close', { preventDefault: vi.fn() })
      await flushMicrotasks()
      expect(mockState.sendEvent.mock.lastCall![1]).toBe('app:flush-before-quit')
      quit.setUnsaved(page, [])
      quit.setPendingFlush(page, false)
      quit.flushedBeforeQuit(mockState.sendEvent.mock.lastCall![2] as number, page)
      await flushMicrotasks()
      expect(mockState.showMessageBox).not.toHaveBeenCalled()
      expect(
        mockState.sendEvent.mock.calls.filter(([, ch]) => ch === 'app:confirm-quit'),
      ).toHaveLength(0)
      expect(action === 'quit' ? shutDown : win.close).toHaveBeenCalledOnce()
    },
  )

  it.each(['quit', 'close'])('flushes a slow snooze without warning on %s', async (action) => {
    vi.useFakeTimers()
    const win = new FakeWindow()
    const page = win.webContents as never
    mockState.windows = [win, new FakeWindow(2)]
    const { quit, shutDown } = makeQuitFlow({ busySessions: async () => [] })
    quit.watchWindow(win as never)
    quit.setPendingFlush(page, 'background')
    if (action === 'quit') quit.request('quit')
    else win.emit('close', { preventDefault: vi.fn() })
    await flushMicrotasks()
    expect(mockState.sendEvent.mock.lastCall![1]).toBe('app:flush-before-quit')
    quit.flushStarted(mockState.sendEvent.mock.lastCall![2] as number, page)
    await vi.advanceTimersByTimeAsync(FLUSH_BEFORE_QUIT_TIMEOUT_MS)
    expect(mockState.showMessageBox).not.toHaveBeenCalled()
    expect(action === 'quit' ? shutDown : win.close).toHaveBeenCalledOnce()
  })

  it.each(['quit', 'close'] as const)(
    'honors %s when a page repeats the confirmed files and editors',
    async (action) => {
      const win = new FakeWindow()
      const page = win.webContents as never
      mockState.windows = [win, new FakeWindow(2)]
      mockState.currentWindow = win
      const { quit, shutDown } = makeQuitFlow({ busySessions: async () => [] })
      quit.watchWindow(win as never)
      quit.setUnsaved(page, [{ projectPath: '/one', path: 'index.ts' }])
      quit.setUnsavedGuards(page, ['Notes', 'Settings'])
      quit.setPendingFlush(page, true)
      if (action === 'quit') quit.request('quit')
      else win.emit('close', { preventDefault: vi.fn() })
      for (let i = 0; i < 2; i++) {
        await flushMicrotasks()
        const [, channel, prompt] = mockState.sendEvent.mock.lastCall!
        expect(channel).toBe('app:confirm-quit')
        quit.respond((prompt as { id: number }).id, true)
      }
      await flushMicrotasks()
      const [, channel, id] = mockState.sendEvent.mock.lastCall!
      expect(channel).toBe('app:flush-before-quit')
      quit.setUnsaved(page, [{ path: 'index.ts', projectPath: '/one' }])
      quit.setUnsavedGuards(page, ['Settings', 'Notes'])
      quit.setPendingFlush(page, false)
      quit.flushedBeforeQuit(id as number, page)
      await flushMicrotasks()
      expect(action === 'quit' ? shutDown : win.close).toHaveBeenCalledOnce()
      expect(mockState.showMessageBox).not.toHaveBeenCalled()
    },
  )

  it.each([false, true])(
    'asks only about a new file in another window before flushing (pending: %s)',
    async (pending) => {
      const a = new FakeWindow()
      const b = new FakeWindow(2)
      mockState.windows = [a, b]
      mockState.currentWindow = a
      const { quit, shutDown } = makeQuitFlow({ busySessions: async () => [] })
      const first = { projectPath: '/one', path: 'first.ts' }
      const second = { projectPath: '/two', path: 'second.ts' }
      quit.setUnsaved(a.webContents as never, [first])
      if (pending) quit.setPendingFlush(a.webContents as never, true)
      quit.request('quit')
      await flushMicrotasks()
      const prompt = mockState.sendEvent.mock.lastCall![2] as { id: number; unsaved: unknown[] }
      expect(prompt.unsaved).toEqual([first])
      quit.setUnsaved(b.webContents as never, [second])
      mockState.showMessageBox.mockResolvedValueOnce({ response: 1 })
      quit.respond(prompt.id, true)
      await flushMicrotasks()
      expect(mockState.showMessageBox).toHaveBeenCalledExactlyOnceWith(
        b,
        expect.objectContaining({ detail: expect.stringContaining('second.ts') }),
      )
      expect(
        (mockState.showMessageBox.mock.lastCall![1] as { detail: string }).detail,
      ).not.toContain('first.ts')
      if (pending) {
        expect(shutDown).not.toHaveBeenCalled()
        const [, channel, id] = mockState.sendEvent.mock.lastCall!
        expect(channel).toBe('app:flush-before-quit')
        quit.setUnsaved(b.webContents as never, [second, { ...second, path: 'third.ts' }])
        quit.setPendingFlush(a.webContents as never, false)
        mockState.showMessageBox.mockResolvedValueOnce({ response: 1 })
        quit.flushedBeforeQuit(id as number, a.webContents as never)
        await flushMicrotasks()
        const detail = (mockState.showMessageBox.mock.lastCall![1] as { detail: string }).detail
        expect(detail).toContain('third.ts')
        expect(detail).not.toContain('second.ts')
      }
      expect(shutDown).toHaveBeenCalledOnce()
    },
  )

  it('counts repeated editor names per window and honors cancelling the additional prompt', async () => {
    const a = new FakeWindow()
    const b = new FakeWindow(2)
    mockState.windows = [a, b]
    mockState.currentWindow = a
    const { quit, shutDown } = makeQuitFlow({ busySessions: async () => [] })
    quit.setUnsavedGuards(a.webContents as never, ['Notes', 'Settings'])
    quit.setUnsavedGuards(b.webContents as never, ['Settings', 'Notes'])
    quit.request('quit')
    await flushMicrotasks()
    quit.respond((mockState.sendEvent.mock.lastCall![2] as { id: number }).id, true)
    await flushMicrotasks()
    quit.setUnsavedGuards(a.webContents as never, ['Settings', 'Notes', 'Notes'])
    quit.setUnsavedGuards(b.webContents as never, ['Settings'])
    quit.respond((mockState.sendEvent.mock.lastCall![2] as { id: number }).id, true)
    await flushMicrotasks()
    expect(shutDown).not.toHaveBeenCalled()
    expect(mockState.showMessageBox).toHaveBeenCalledExactlyOnceWith(
      a,
      expect.objectContaining({ detail: expect.stringContaining('Notes') }),
    )
    const detail = (mockState.showMessageBox.mock.lastCall![1] as { detail: string }).detail
    expect(detail.match(/Notes/g)).toHaveLength(1)
    expect(detail).not.toContain('Settings')
  })

  it('does not repeat reordered or saved files during confirmation', async () => {
    const win = new FakeWindow()
    mockState.windows = [win]
    mockState.currentWindow = win
    const { quit, shutDown } = makeQuitFlow({ busySessions: async () => [] })
    const files = ['one', 'two', 'three'].map((path) => ({ projectPath: '/project', path }))
    quit.setUnsaved(win.webContents as never, files)
    quit.request('quit')
    await flushMicrotasks()
    quit.setUnsaved(win.webContents as never, files.slice(1).reverse())
    quit.respond((mockState.sendEvent.mock.lastCall![2] as { id: number }).id, true)
    await flushMicrotasks()
    expect(mockState.showMessageBox).not.toHaveBeenCalled()
    expect(shutDown).toHaveBeenCalledOnce()
  })

  it('warns about a new file with the same relative path in another project', async () => {
    const win = new FakeWindow()
    const page = win.webContents as never
    mockState.windows = [win]
    const { quit, shutDown } = makeQuitFlow({ busySessions: async () => [] })
    mockState.currentWindow = win
    quit.setUnsaved(page, [{ projectPath: '/one', path: 'notes' }])
    quit.setPendingFlush(page, true)
    quit.request('quit')
    await flushMicrotasks()
    quit.respond((mockState.sendEvent.mock.lastCall![2] as { id: number }).id, true)
    await flushMicrotasks()
    quit.setUnsaved(page, [{ projectPath: '/two', path: 'notes' }])
    quit.setPendingFlush(page, false)
    quit.flushedBeforeQuit(mockState.sendEvent.mock.lastCall![2] as number, page)
    await flushMicrotasks()
    expect(shutDown).not.toHaveBeenCalled()
    expect(mockState.showMessageBox).toHaveBeenCalledOnce()
  })

  it.each(['during', 'after'])(
    'requires a warning before abandoning a failed flush (%s)',
    async (when) => {
      const win = new FakeWindow()
      win.visible = false
      win.minimized = true
      mockState.windows = [win]
      const page = win.webContents as never
      const { quit, shutDown } = makeQuitFlow({ busySessions: async () => [] })
      quit.setPendingFlush(page, true)
      const request = () => mockState.appEmitter.emit('before-quit', { preventDefault: vi.fn() })
      request()
      await flushMicrotasks()
      if (when === 'during') request()
      quit.flushedBeforeQuit(mockState.sendEvent.mock.lastCall![2] as number, page, false)
      await flushMicrotasks()
      expect(shutDown).not.toHaveBeenCalled()
      expect(win.visible).toBe(true)
      expect(win.minimized).toBe(false)
      expect(win.focus).toHaveBeenCalled()
      expect(mockState.showMessageBox).toHaveBeenCalledWith(
        win,
        expect.objectContaining({ type: 'warning', message: expect.stringMatching(/draft/i) }),
      )
      request()
      await flushMicrotasks()
      quit.flushedBeforeQuit(mockState.sendEvent.mock.lastCall![2] as number, page, false)
      await flushMicrotasks()
      expect(shutDown).toHaveBeenCalledOnce()
      expect(mockState.quit).toHaveBeenCalledOnce()
    },
  )

  it.each(['update', 'shutdown', 'during restart'] as const)(
    'does not block %s on a failed flush',
    async (action) => {
      const win = new FakeWindow()
      mockState.windows = [win]
      const { quit, shutDown, installUpdate } = makeQuitFlow({ busySessions: async () => [] })
      quit.setPendingFlush(win.webContents as never, true)
      if (action === 'shutdown') quit.systemShutdown()
      quit.request(action === 'update' ? 'update' : 'restart')
      await flushMicrotasks()
      if (action === 'during restart') quit.systemShutdown()
      quit.flushedBeforeQuit(
        mockState.sendEvent.mock.lastCall![2] as number,
        win.webContents as never,
        false,
      )
      await flushMicrotasks()
      expect(shutDown).toHaveBeenCalledOnce()
      expect(action === 'update' ? installUpdate : mockState.quit).toHaveBeenCalledOnce()
      expect(mockState.relaunch).not.toHaveBeenCalled()
      expect(mockState.showMessageBox).not.toHaveBeenCalled()
    },
  )

  it('preserves a new pending draft when the original page disappears', async () => {
    const first = new FakeWindow()
    const other = new FakeWindow(2)
    mockState.windows = [first, other]
    const { quit, shutDown } = makeQuitFlow({ busySessions: async () => [] })
    quit.setPendingFlush(first.webContents as never, true)
    quit.request('quit')
    await flushMicrotasks()
    quit.setPendingFlush(other.webContents as never, true)
    first.webContents.destroyed = true
    first.webContents.emit('destroyed')
    await flushMicrotasks()
    expect(shutDown).not.toHaveBeenCalled()
    expect(other.focus).toHaveBeenCalled()
  })

  it.each(['draft', 'editor'])('keeps a new %s during a flush on another page', async (kind) => {
    const first = new FakeWindow(43)
    const other = new FakeWindow(44)
    mockState.windows = [first, other]
    mockState.currentWindow = first
    const { quit, shutDown } = makeQuitFlow({ busySessions: async () => [] })
    quit.setPendingFlush(first.webContents as never, true)
    expect(quit.request('quit')).toBe(true)
    await flushMicrotasks()
    const flush = mockState.sendEvent.mock.calls.find(
      ([, channel]) => channel === 'app:flush-before-quit',
    )
    if (kind === 'draft') quit.setPendingFlush(other.webContents as never, true)
    else quit.setUnsavedGuards(other.webContents as never, ['Editor'])
    quit.setPendingFlush(first.webContents as never, false)
    quit.flushedBeforeQuit(flush![2] as number, first.webContents as never)
    await flushMicrotasks()
    expect(shutDown).not.toHaveBeenCalled()
    expect(other.hide).not.toHaveBeenCalled()
  })

  it('keeps a restored reply visible if a flush fails during a normal quit', async () => {
    const win = new FakeWindow(42)
    mockState.windows = [win]
    mockState.currentWindow = win
    const { quit, shutDown } = makeQuitFlow({ busySessions: async () => [] })
    quit.setPendingFlush(win.webContents as never, true)
    expect(quit.request('quit')).toBe(true)
    await flushMicrotasks()
    const flush = mockState.sendEvent.mock.calls.find(
      ([, channel]) => channel === 'app:flush-before-quit',
    )
    quit.flushedBeforeQuit(flush![2] as number, win.webContents as never, false)
    await flushMicrotasks()
    expect(win.hide).not.toHaveBeenCalled()
    expect(shutDown).not.toHaveBeenCalled()
    quit.setPendingFlush(win.webContents as never, false)
    expect(quit.request('quit')).toBe(true)
    await flushMicrotasks()
    expect(shutDown).toHaveBeenCalledOnce()
  })

  it('releases page cleanup handlers after each draft save', () => {
    const { quit } = makeQuitFlow()
    const page = new FakeContents(41)
    for (let i = 0; i < 3; i++) {
      quit.setPendingFlush(page as never, true)
      quit.setPendingFlush(page as never, false)
      expect(page.listenerCount('destroyed')).toBe(0)
    }
  })

  it('keeps restored drafts when a closing page reports a failed commit', async () => {
    const win = new FakeWindow(37)
    mockState.windows = [win, new FakeWindow(38)]
    mockState.currentWindow = win
    const { quit } = makeQuitFlow()
    quit.watchWindow(win as never)
    quit.setPendingFlush(win.webContents as never, true)
    win.emit('close', { preventDefault: vi.fn() })
    const flush = mockState.sendEvent.mock.calls.find(
      ([, channel]) => channel === 'app:flush-before-quit',
    )
    quit.flushedBeforeQuit(flush![2] as number, win.webContents as never, false)
    await flushMicrotasks()
    expect(win.close).not.toHaveBeenCalled()
  })

  it('keeps pending replies while a closing page is temporarily unresponsive', async () => {
    const win = new FakeWindow(39)
    mockState.windows = [win, new FakeWindow(40)]
    mockState.currentWindow = win
    const { quit } = makeQuitFlow()
    quit.watchWindow(win as never)
    quit.setPendingFlush(win.webContents as never, true)
    win.emit('unresponsive')
    win.emit('close', { preventDefault: vi.fn() })
    await flushMicrotasks()
    expect(win.close).not.toHaveBeenCalled()
    win.emit('responsive')
    win.emit('close', { preventDefault: vi.fn() })
    const flush = mockState.sendEvent.mock.calls.find(
      ([, channel]) => channel === 'app:flush-before-quit',
    )
    expect(flush).toBeDefined()
    quit.setPendingFlush(win.webContents as never, false)
    quit.flushedBeforeQuit(flush![2] as number, win.webContents as never)
    await flushMicrotasks()
    expect(win.close).toHaveBeenCalledOnce()
  })

  it('flushes only the closing window before destroying its queued replies', async () => {
    const first = new FakeWindow(31)
    const other = new FakeWindow(32)
    mockState.windows = [first, other]
    mockState.currentWindow = first
    const { quit, shutDown } = makeQuitFlow()
    quit.watchWindow(first as never)
    quit.setPendingFlush(first.webContents as never, true)
    quit.setPendingFlush(other.webContents as never, true)
    const preventDefault = vi.fn()
    first.emit('close', { preventDefault })
    first.emit('close', { preventDefault })
    await flushMicrotasks()
    expect(preventDefault).toHaveBeenCalledTimes(2)
    const calls = mockState.sendEvent.mock.calls.filter(
      ([, channel]) => channel === 'app:flush-before-quit',
    )
    expect(calls).toHaveLength(1)
    expect(calls[0]![0]).toBe(first.webContents)
    const id = calls[0]![2] as number
    quit.flushedBeforeQuit(id, other.webContents as never)
    await flushMicrotasks()
    expect(first.close).not.toHaveBeenCalled()
    quit.setPendingFlush(first.webContents as never, false)
    quit.flushedBeforeQuit(id, first.webContents as never)
    await flushMicrotasks()
    expect(first.close).toHaveBeenCalledOnce()
    expect(other.close).not.toHaveBeenCalled()
    expect(shutDown).not.toHaveBeenCalled()
  })

  it('keeps the closing window open if its replies are still pending at timeout', async () => {
    vi.useFakeTimers()
    const win = new FakeWindow(33)
    mockState.windows = [win, new FakeWindow(34)]
    mockState.currentWindow = win
    const { quit } = makeQuitFlow()
    quit.watchWindow(win as never)
    quit.setPendingFlush(win.webContents as never, true)
    const preventDefault = vi.fn()
    win.emit('close', { preventDefault })
    expect(preventDefault).toHaveBeenCalledOnce()
    await vi.advanceTimersByTimeAsync(FLUSH_BEFORE_QUIT_TIMEOUT_MS)
    expect(win.close).not.toHaveBeenCalled()
    quit.setPendingFlush(win.webContents as never, false)
    win.emit('close', { preventDefault })
    expect(preventDefault).toHaveBeenCalledOnce()
  })

  it('preserves newly unsaved edits when a closing window finishes flushing', async () => {
    const win = new FakeWindow(35)
    mockState.windows = [win, new FakeWindow(36)]
    mockState.currentWindow = win
    const { quit } = makeQuitFlow()
    quit.watchWindow(win as never)
    quit.setPendingFlush(win.webContents as never, true)
    win.emit('close', { preventDefault: vi.fn() })
    const flush = mockState.sendEvent.mock.calls.find(
      ([, channel]) => channel === 'app:flush-before-quit',
    )
    expect(flush).toBeDefined()
    quit.setUnsavedGuards(win.webContents as never, ['Editor'])
    quit.setPendingFlush(win.webContents as never, false)
    quit.flushedBeforeQuit(flush![2] as number, win.webContents as never)
    await flushMicrotasks()
    expect(win.close).not.toHaveBeenCalled()
  })

  it('flushes windows with pending work and waits for acknowledgement before stopping hosts', async () => {
    const win1 = new FakeWindow(21)
    const win2 = new FakeWindow(22)
    mockState.windows = [win1, win2]
    mockState.currentWindow = win1

    const events: string[] = []
    const shutDown = vi.fn(async () => {
      events.push('shutDown')
    })
    const { quit } = makeQuitFlow({
      busySessions: async () => [],
      shutDown,
    })
    quit.setPendingFlush(win1.webContents as never, true)
    quit.setPendingFlush(win2.webContents as never, true)

    expect(quit.request('quit')).toBe(true)
    await flushMicrotasks()

    const flushCalls = mockState.sendEvent.mock.calls.filter(
      ([, channel]) => channel === 'app:flush-before-quit',
    )
    expect(flushCalls).toHaveLength(2)
    const flushId = flushCalls[0]![2] as number
    expect(flushCalls[1]![2]).toBe(flushId)
    expect(shutDown).not.toHaveBeenCalled()
    expect(mockState.quit).not.toHaveBeenCalled()

    // First window finishes; QuitFlow still waits for the second window before stopping hosts.
    events.push('flush-win1')
    quit.setPendingFlush(win1.webContents as never, false)
    quit.flushedBeforeQuit(flushId, win1.webContents as never)
    await flushMicrotasks()
    expect(shutDown).not.toHaveBeenCalled()

    // Second window finishes; hosts stop only now.
    events.push('flush-win2')
    quit.setPendingFlush(win2.webContents as never, false)
    quit.flushedBeforeQuit(flushId, win2.webContents as never)
    await flushMicrotasks()
    expect(events).toEqual(['flush-win1', 'flush-win2', 'shutDown'])
    expect(shutDown).toHaveBeenCalledTimes(1)
    expect(mockState.quit).toHaveBeenCalledTimes(1)
  })

  it('does not count a quit while the warning is opening as consent', async () => {
    const win = new FakeWindow()
    mockState.windows = [win]
    const page = win.webContents as never
    const { quit, shutDown } = makeQuitFlow({ busySessions: async () => [] })
    const warning = Promise.withResolvers<{ response: number }>()
    mockState.showMessageBox.mockReturnValueOnce(warning.promise)
    quit.setPendingFlush(page, true)
    quit.request('quit')
    await flushMicrotasks()
    quit.flushedBeforeQuit(mockState.sendEvent.mock.lastCall![2] as number, page, false)
    await flushMicrotasks()
    expect(quit.request('quit')).toBe(false)
    expect(shutDown).not.toHaveBeenCalled()
    warning.resolve({ response: 0 })
    await flushMicrotasks()
    expect(quit.request('quit')).toBe(true)
    await flushMicrotasks()
    quit.flushedBeforeQuit(mockState.sendEvent.mock.lastCall![2] as number, page, false)
    await flushMicrotasks()
    expect(shutDown).toHaveBeenCalledOnce()
  })

  it.each(['quit', 'close'])('warns for newer work on the same page before %s', async (action) => {
    const win = new FakeWindow()
    const page = win.webContents as never
    mockState.windows = [win, new FakeWindow(2)]
    const { quit, shutDown } = makeQuitFlow({ busySessions: async () => [] })
    quit.watchWindow(win as never)
    const close = async () => {
      if (action === 'quit') quit.request('quit')
      else win.emit('close', { preventDefault: vi.fn() })
      await flushMicrotasks()
      quit.flushedBeforeQuit(mockState.sendEvent.mock.lastCall![2] as number, page, false)
      await flushMicrotasks()
    }
    quit.setPendingFlush(page, true)
    await close()
    quit.setPendingFlush(page, true)
    await close()
    expect(mockState.showMessageBox).toHaveBeenCalledTimes(2)
    expect(win.close).not.toHaveBeenCalled()
    expect(shutDown).not.toHaveBeenCalled()
    await close()
    expect(action === 'quit' ? shutDown : win.close).toHaveBeenCalledOnce()
  })

  it.each(['quit', 'close'])(
    'warns separately for each waiting window before %s',
    async (action) => {
      vi.useFakeTimers()
      const win = new FakeWindow()
      const other = new FakeWindow(2)
      mockState.windows = [win, other]
      const { quit, shutDown } = makeQuitFlow({ busySessions: async () => [] })
      quit.watchWindow(other as never)
      for (const window of mockState.windows)
        quit.setPendingFlush(window.webContents as never, true)
      for (let i = 0; i < 2; i++) {
        if (i === 1 && action === 'close') other.emit('close', { preventDefault: vi.fn() })
        else quit.request('quit')
        await flushMicrotasks()
        for (const window of mockState.windows) {
          quit.flushStarted(
            mockState.sendEvent.mock.lastCall![2] as number,
            window.webContents as never,
          )
        }
        await vi.advanceTimersByTimeAsync(FLUSH_BEFORE_QUIT_TIMEOUT_MS)
        expect(shutDown).not.toHaveBeenCalled()
        expect(other.close).not.toHaveBeenCalled()
        expect(mockState.showMessageBox).toHaveBeenNthCalledWith(
          i + 1,
          i ? other : win,
          expect.anything(),
        )
      }
      quit.request('quit')
      await flushMicrotasks()
      for (const window of mockState.windows) {
        quit.flushStarted(
          mockState.sendEvent.mock.lastCall![2] as number,
          window.webContents as never,
        )
      }
      await vi.advanceTimersByTimeAsync(FLUSH_BEFORE_QUIT_TIMEOUT_MS)
      expect(shutDown).toHaveBeenCalledOnce()
    },
  )

  it.each(['silent', 'unresponsive'])(
    'warns once at the deadline for a %s page that never starts saving',
    async (state) => {
      vi.useFakeTimers()
      const win = new FakeWindow(23)
      mockState.windows = [win]
      mockState.currentWindow = win

      const { quit, shutDown } = makeQuitFlow({
        busySessions: async () => [],
      })
      quit.watchWindow(win as never)
      if (state === 'unresponsive') win.emit('unresponsive')
      quit.setPendingFlush(win.webContents as never, true)

      expect(quit.request('quit')).toBe(true)
      await flushMicrotasks()

      expect(
        mockState.sendEvent.mock.calls.filter(([, channel]) => channel === 'app:flush-before-quit'),
      ).toHaveLength(1)
      expect(shutDown).not.toHaveBeenCalled()

      await vi.advanceTimersByTimeAsync(FLUSH_BEFORE_QUIT_TIMEOUT_MS - 1)
      await flushMicrotasks()
      expect(mockState.showMessageBox).not.toHaveBeenCalled()
      expect(shutDown).not.toHaveBeenCalled()

      await vi.advanceTimersByTimeAsync(1)
      await flushMicrotasks()
      expect(shutDown).not.toHaveBeenCalled()
      expect(mockState.showMessageBox).toHaveBeenCalledExactlyOnceWith(
        win,
        expect.objectContaining({ type: 'warning' }),
      )
      expect(quit.request('quit')).toBe(true)
      await vi.advanceTimersByTimeAsync(FLUSH_BEFORE_QUIT_TIMEOUT_MS)
      expect(mockState.showMessageBox).toHaveBeenCalledOnce()
      expect(shutDown).toHaveBeenCalledTimes(1)
      expect(mockState.quit).toHaveBeenCalledTimes(1)
    },
  )

  it.each(['cleared', 'closed', 'shutdown', 'update'])(
    'does not warn for a silent page on %s',
    async (state) => {
      vi.useFakeTimers()
      const win = new FakeWindow()
      mockState.windows = [win]
      const { quit, shutDown } = makeQuitFlow({ busySessions: async () => [] })
      const page = win.webContents as never
      quit.setPendingFlush(page, true)
      quit.request(state === 'update' ? 'update' : 'quit')
      await flushMicrotasks()
      if (state === 'shutdown') quit.systemShutdown()
      if (state === 'cleared') quit.setPendingFlush(page, false)
      if (state === 'closed') {
        win.webContents.destroyed = true
        win.webContents.emit('destroyed')
        win.destroyed = true
      }
      await vi.advanceTimersByTimeAsync(FLUSH_BEFORE_QUIT_TIMEOUT_MS)
      expect(mockState.showMessageBox).not.toHaveBeenCalled()
      expect(shutDown).toHaveBeenCalledOnce()
    },
  )

  it.each(['quit', 'close'])(
    'ignores a stale failure after the page cleared its last draft on %s',
    async (action) => {
      const win = new FakeWindow()
      mockState.windows = [win, new FakeWindow(2)]
      const { quit, shutDown } = makeQuitFlow({ busySessions: async () => [] })
      const page = win.webContents as never
      quit.watchWindow(win as never)
      quit.setPendingFlush(page, true)
      if (action === 'quit') quit.request('quit')
      else win.emit('close', { preventDefault: vi.fn() })
      await flushMicrotasks()
      quit.setPendingFlush(page, false)
      quit.flushedBeforeQuit(mockState.sendEvent.mock.lastCall![2] as number, page, false)
      await flushMicrotasks()
      expect(mockState.showMessageBox).not.toHaveBeenCalled()
      expect(action === 'quit' ? shutDown : win.close).toHaveBeenCalledOnce()
    },
  )

  it('does not flush when the user cancels quit or when no window reported pending work', async () => {
    const win = new FakeWindow(24)
    mockState.windows = [win]
    mockState.currentWindow = win

    const { quit, shutDown } = makeQuitFlow()
    quit.setPendingFlush(win.webContents as never, true)

    expect(quit.request('quit')).toBe(true)
    await flushMicrotasks()

    const prompt = mockState.sendEvent.mock.calls.find(
      ([, channel]) => channel === 'app:confirm-quit',
    )?.[2] as { id: number }
    expect(prompt).toBeDefined()
    expect(
      mockState.sendEvent.mock.calls.filter(([, channel]) => channel === 'app:flush-before-quit'),
    ).toHaveLength(0)

    // User cancels quit: must NOT flush pending answers early.
    quit.respond(prompt.id, false)
    await flushMicrotasks()
    expect(
      mockState.sendEvent.mock.calls.filter(([, channel]) => channel === 'app:flush-before-quit'),
    ).toHaveLength(0)
    expect(shutDown).not.toHaveBeenCalled()

    // Once pending work is cleared, quitting skips the flush round-trip entirely.
    quit.setPendingFlush(win.webContents as never, false)
    const { quit: idleQuit, shutDown: idleShutDown } = makeQuitFlow({
      busySessions: async () => [],
    })
    expect(idleQuit.request('quit')).toBe(true)
    await flushMicrotasks()
    expect(
      mockState.sendEvent.mock.calls.filter(([, channel]) => channel === 'app:flush-before-quit'),
    ).toHaveLength(0)
    expect(idleShutDown).toHaveBeenCalledTimes(1)
  })
})
