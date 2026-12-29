import { EventEmitter } from 'node:events'
import { mkdtempSync, readdirSync, rmSync, writeFileSync } from 'node:fs'
import { createRequire } from 'node:module'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { CancellationToken } from 'electron-updater'
import { DEFAULT_SETTINGS, type SettingsFile } from '@shared/settings'
import { isMissedUpdate, isUpdateSilenced, shownSkippedVersion } from '@shared/updates'
import type { AppState, AppStateStore } from './app-state'
import { readUpdateHandoff } from './update-handoff'
import { GITHUB_SOURCE, SourceRun, type UpdateSource } from './update-sources'

const requireFromUpdater = createRequire(createRequire(import.meta.url).resolve('electron-updater'))
const { CancellationError } = requireFromUpdater('builder-util-runtime') as {
  CancellationError: new () => Error
}

const KETTU_SOURCE: UpdateSource = {
  id: 'kettu',
  url: 'https://download.kettu.sh',
}
const CN_MIRROR_SOURCE: UpdateSource = {
  id: 'cn-mirror',
  url: 'https://yuyu-code-download.anzhiyu.site',
}

class FakeAutoUpdater extends EventEmitter {
  logger: { info(m?: unknown): void; warn(m?: unknown): void; error(m?: unknown): void } | null =
    null
  allowPrerelease = false
  allowDowngrade = false
  autoDownload = true
  autoInstallOnAppQuit = true
  disableDifferentialDownload = false
  disableWebInstaller = false
  netSession = { setProxy: vi.fn(async () => {}) }
  downloadPromise: Promise<unknown> | null = null
  setFeedURL = vi.fn()
  checkForUpdates = vi.fn(async () => {
    this.emit('update-available', {
      version: '0.1.82',
      files: [{ url: 'Kettu-0.1.82-x64-setup.exe', sha512: 'abc', size: 1000 }],
      releaseNotes: null,
    })
    return {
      isUpdateAvailable: true,
      updateInfo: { version: '0.1.82', files: [] },
    }
  })
  downloadUpdate = vi.fn<(token?: CancellationToken) => Promise<string[]>>(async () => [])
  quitAndInstall = vi.fn()
}

const mockState = vi.hoisted(() => ({
  appEmitter: null as EventEmitter | null,
  squirrel: null as EventEmitter | null,
  autoUpdater: null as FakeAutoUpdater | null,
  checkedCallback: null as ((run: SourceRun) => void) | null,
  resumeVersion: undefined as (() => string | undefined) | undefined,
  downloadSourceCallback: null as (() => UpdateSource | null) | null,
  broadcast: vi.fn(),
  inApplications: false,
  move: vi.fn(() => true),
}))

vi.mock('electron', async () => {
  const { EventEmitter: Emitter } = await import('node:events')
  const emitter = (mockState.appEmitter ??= new Emitter())
  const squirrel = (mockState.squirrel ??= new Emitter())
  return {
    app: Object.assign(emitter, {
      name: 'Kettu',
      isPackaged: true,
      getVersion: () => '0.1.81',
      getPath: (name: string) =>
        name === 'exe'
          ? '/Applications/Yuyu Code.app/Contents/MacOS/Yuyu Code'
          : '/tmp/kettu-updater-test',
      quit: vi.fn(),
      hide: vi.fn(),
      relaunch: vi.fn(),
      commandLine: { hasSwitch: () => false, getSwitchValue: () => '' },
      isInApplicationsFolder: () => mockState.inApplications,
      moveToApplicationsFolder: () => mockState.move(),
    }),
    autoUpdater: squirrel,
    BrowserWindow: {
      getAllWindows: () => [],
      getFocusedWindow: () => null,
    },
    dialog: { showMessageBox: vi.fn(async () => ({ response: 1 })) },
    shell: { openPath: vi.fn(async () => '') },
  }
})

vi.mock('./auto-updater', () => ({
  loadAutoUpdater: async () => ({
    autoUpdater: mockState.autoUpdater!,
    CancellationToken,
    CancellationError,
    Provider: class {},
  }),
}))

vi.mock('./update-provider', () => ({
  logUpdaterError: vi.fn(),
  sourcesProvider: (
    _Provider: unknown,
    _Token: unknown,
    deps: {
      checked: (run: SourceRun) => void
      resumeVersion?: () => string | undefined
      downloadSource: () => UpdateSource | null
    },
  ) => {
    mockState.checkedCallback = deps.checked
    mockState.resumeVersion = deps.resumeVersion
    mockState.downloadSourceCallback = deps.downloadSource
    return class {}
  },
}))

vi.mock('./events', () => ({
  broadcast: (...args: unknown[]) => mockState.broadcast(...args),
}))

vi.stubEnv('MAIN_VITE_UPDATE_MODE', 'install')

const { Updater } = await import('./updater')
const { offSystemVolume } = await import('./update-state')

function makeSettings(): SettingsFile {
  return {
    ...DEFAULT_SETTINGS,
    onboarding: { done: true, step: 'welcome' },
    updates: {
      ...DEFAULT_SETTINGS.updates,
      automatic: 'notify',
    },
  }
}

function makeAppState(): AppStateStore {
  return {
    get: () => ({
      lastRunVersion: '0.1.81',
      dismissedUpdate: null,
      skippedUpdate: null,
      updateAfterMove: null,
      updateSources: null,
      notifiedUpdate: null,
      askedClients: [],
      windowsPinnedAppId: null,
      rolloutSeed: '0123456789abcdef0123456789abcdef',
      versionActiveMinutes: null,
      dismissedBetaPromptVersion: null,
    }),
    ensureRolloutSeed: () => '0123456789abcdef0123456789abcdef',
    update: vi.fn(),
  } as unknown as AppStateStore
}

async function flushMicrotasks(): Promise<void> {
  for (let i = 0; i < 12; i++) {
    await Promise.resolve()
  }
}

describe('Updater download cancellation and zombie-attempt isolation (#6780)', () => {
  beforeEach(() => {
    vi.useFakeTimers()
    mockState.appEmitter?.removeAllListeners()
    mockState.squirrel?.removeAllListeners()
    mockState.autoUpdater = new FakeAutoUpdater()
    mockState.checkedCallback = null
    mockState.downloadSourceCallback = null
    mockState.broadcast.mockReset()
  })

  afterEach(() => {
    vi.useRealTimers()
  })

  function createUpdater(options?: {
    platform?: 'win32' | 'darwin' | 'linux'
    userDataDir?: string
    requestRestart?: () => boolean
    source?: 'auto' | 'github'
    cacheDir?: string
  }) {
    const requestRestart = vi.fn(options?.requestRestart ?? (() => true))
    const updater = new Updater({
      appState: makeAppState(),
      settings: () => {
        const base = makeSettings()
        return {
          ...base,
          updates: {
            ...base.updates,
            ...(options?.source ? { source: options.source } : {}),
          },
        }
      },
      platform: options?.platform ?? 'win32',
      userDataDir: options?.userDataDir,
      cacheDir: options?.cacheDir,
      requestRestart,
      waitableSessions: async () => 0,
      requestMove: () => false,
    })
    return { updater, requestRestart }
  }

  it('tries the same source again on a stall that settles with CancellationError without dispatching error', async () => {
    const { updater, requestRestart } = createUpdater()
    const auto = mockState.autoUpdater!

    auto.checkForUpdates.mockImplementationOnce(async () => {
      mockState.checkedCallback?.(new SourceRun([KETTU_SOURCE, GITHUB_SOURCE], 0, 15_000))
      auto.emit('update-available', {
        version: '0.1.82',
        files: [{ url: 'Kettu-0.1.82-x64-setup.exe', sha512: 'abc', size: 1000 }],
        releaseNotes: null,
      })
      return { isUpdateAvailable: true, updateInfo: { version: '0.1.82', files: [] } }
    })

    const sourcesTried: string[] = []
    auto.downloadUpdate
      .mockImplementationOnce((token?: CancellationToken) => {
        sourcesTried.push(mockState.downloadSourceCallback?.()?.id ?? 'none')
        return new Promise<string[]>((_resolve, reject) => {
          token?.once('cancel', () => reject(new CancellationError()))
        })
      })
      .mockImplementationOnce(async () => {
        sourcesTried.push(mockState.downloadSourceCallback?.()?.id ?? 'none')
        auto.emit('download-progress', {
          total: 1000,
          transferred: 1000,
          delta: 1000,
          percent: 100,
        })
        auto.emit('update-downloaded', { version: '0.1.82', releaseNotes: null })
        return ['pending/Kettu-0.1.82-x64-setup.exe']
      })

    await updater.check()
    const download = updater.download()
    await flushMicrotasks()
    expect(sourcesTried).toEqual(['kettu'])

    // Advance past the 15 s stall threshold (well below the 5 s cancel-settle grace timeout) and the
    // 3 s before the next try.
    await vi.advanceTimersByTimeAsync(18_100)
    await download

    expect(sourcesTried).toEqual(['kettu', 'kettu'])
    expect(updater.getStatus().state).toEqual({ kind: 'ready', version: '0.1.82' })
    expect(requestRestart).toHaveBeenCalledTimes(1)
  })

  it('never uses primary or second mirror when updates.source is github', async () => {
    const { updater } = createUpdater({ source: 'github' })
    const auto = mockState.autoUpdater!

    auto.checkForUpdates.mockImplementationOnce(async () => {
      mockState.checkedCallback?.(
        new SourceRun([KETTU_SOURCE, CN_MIRROR_SOURCE, GITHUB_SOURCE], 0, 15_000),
      )
      auto.emit('update-available', {
        version: '0.1.84',
        files: [{ url: 'Kettu-0.1.84-x64-setup.exe', sha512: 'abc', size: 1000 }],
        releaseNotes: null,
      })
      return { isUpdateAvailable: true, updateInfo: { version: '0.1.84', files: [] } }
    })

    const sourcesTried: string[] = []
    auto.downloadUpdate.mockImplementationOnce(async () => {
      sourcesTried.push(mockState.downloadSourceCallback?.()?.id ?? 'none')
      auto.emit('download-progress', { total: 1000, transferred: 1000, delta: 1000, percent: 100 })
      auto.emit('update-downloaded', { version: '0.1.84', releaseNotes: null })
      return ['pending/Kettu-0.1.84-x64-setup.exe']
    })

    await updater.check()
    await updater.download()
    expect(sourcesTried).toEqual(['github'])
  })

  it('starts without the block map of the last download, which installer.exe need not match', async () => {
    const cacheDir = mkdtempSync(join(tmpdir(), 'yuyu-updater-cache-'))
    try {
      for (const name of ['installer.exe', 'current.blockmap']) {
        writeFileSync(join(cacheDir, name), name)
      }
      const { updater } = createUpdater({ cacheDir })
      const auto = mockState.autoUpdater!
      let found: string[] = []
      auto.downloadUpdate.mockImplementationOnce(async () => {
        found = readdirSync(cacheDir)
        auto.emit('update-downloaded', { version: '0.1.82', releaseNotes: null })
        return ['pending/Kettu-0.1.82-x64-setup.exe']
      })
      await updater.check()
      await updater.download()
      expect(found).toEqual(['installer.exe'])
    } finally {
      rmSync(cacheDir, { recursive: true, force: true })
    }
  })

  describe('moving between the sources of a download', () => {
    const MB = 1024 * 1024
    const TOTAL = 200 * MB

    /** What a source gives in one second: bytes, none while it hangs, or what breaks the attempt. */
    type Line = (second: number) => number | Error

    const down = new Error('net::ERR_CONNECTION_RESET')
    const hangs: Line = () => 0
    const gives =
      (bytes: number): Line =>
      () =>
        bytes

    /** Downloads an update from sources that behave as told, second by second. */
    async function play(lines: Record<string, Line>, source: 'auto' | 'github' = 'auto') {
      const auto = mockState.autoUpdater!
      const settings = makeSettings()
      settings.updates.source = source
      const states: ReturnType<InstanceType<typeof Updater>['getStatus']>['state'][] = []
      const updater = new Updater({
        appState: makeAppState(),
        settings: () => settings,
        platform: 'win32',
        arch: 'x64',
        requestRestart: () => true,
        waitableSessions: async () => 0,
        requestMove: () => false,
        changed: ({ state }) => states.push(state),
      })
      auto.checkForUpdates.mockImplementationOnce(async () => {
        const sources = [KETTU_SOURCE, CN_MIRROR_SOURCE, GITHUB_SOURCE]
        mockState.checkedCallback?.(
          new SourceRun(
            sources.filter(({ id }) => lines[id]),
            0,
            15_000,
          ),
        )
        auto.emit('update-available', {
          version: '0.1.82',
          files: [
            { url: 'Kettu-0.1.82-arm64-setup.exe', sha512: 'abc', size: TOTAL },
            { url: 'Kettu-0.1.82-x64-setup.exe', sha512: 'def', size: TOTAL },
          ],
          releaseNotes: null,
        })
        return { isUpdateAvailable: true, updateInfo: { version: '0.1.82', files: [] } }
      })

      const tried: string[] = []
      const whole: boolean[] = []
      // Kept between attempts, as the half-written file is.
      let have = 0
      let started = 0
      auto.downloadUpdate.mockImplementation((token) => {
        const { id } = mockState.downloadSourceCallback!()!
        tried.push(id)
        whole.push(auto.disableDifferentialDownload)
        return new Promise<string[]>((resolve, reject) => {
          const timer = setInterval(() => {
            const given = lines[id]!((Date.now() - started) / 1000)
            if (typeof given !== 'number') {
              clearInterval(timer)
              reject(given)
              return
            }
            if (given === 0) return
            const delta = Math.min(given, TOTAL - have)
            have += delta
            auto.emit('download-progress', {
              total: TOTAL,
              delta,
              transferred: have,
              percent: (have / TOTAL) * 100,
              bytesPerSecond: given,
            })
            if (have < TOTAL) return
            clearInterval(timer)
            auto.emit('update-downloaded', { version: '0.1.82', releaseNotes: null })
            resolve(['pending/Kettu-0.1.82-x64-setup.exe'])
          }, 1000)
          token?.once('cancel', () => {
            clearInterval(timer)
            reject(new CancellationError())
          })
        })
      })

      const asked = vi.fn<(url: string, init: RequestInit) => Promise<Response>>(async () => {
        throw down
      })
      Object.assign(auto.netSession, { fetch: asked })

      await updater.check()
      started = Date.now()
      states.length = 0
      let ended = false
      const download = updater.download().finally(() => {
        ended = true
      })
      await flushMicrotasks()
      return {
        updater,
        tried,
        whole,
        asked,
        states,
        download,
        seconds: () => (Date.now() - started) / 1000,
        async toTheEnd() {
          while (!ended) await vi.advanceTimersByTimeAsync(1000)
          await download
        },
        async untilAsked() {
          for (let i = 0; i < 300 && asked.mock.calls.length === 0; i++) {
            await vi.advanceTimersByTimeAsync(1000)
          }
          expect(asked).toHaveBeenCalledTimes(1)
        },
        async chooseGitHub() {
          settings.updates.source = 'github'
          updater.settingsChanged(settings, new Set(['updates']))
          await flushMicrotasks()
        },
      }
    }

    it('stays on a source that hangs for 20 s, without the user seeing any of it', async () => {
      const { tried, states, toTheEnd } = await play({
        kettu: (second) => (second >= 10 && second < 30 ? 0 : 10 * MB),
        github: gives(10 * MB),
      })
      await toTheEnd()

      expect(tried).toEqual(['kettu', 'kettu'])
      const kinds = states.map(({ kind }) => kind)
      expect(kinds.filter((kind, i) => kind !== kinds[i - 1])).toEqual([
        'available',
        'downloading',
        'ready',
      ])
      const percents = states.flatMap((state) =>
        state.kind === 'downloading' ? [state.percent] : [],
      )
      expect(percents).toEqual([...percents].sort((a, b) => a - b))
    })

    it('moves on once three more tries brought nothing, through every source to GitHub', async () => {
      const { updater, tried, toTheEnd } = await play({
        kettu: hangs,
        'cn-mirror': () => down,
        github: gives(10 * MB),
      })
      await toTheEnd()

      expect(tried).toEqual([
        ...Array<string>(4).fill('kettu'),
        ...Array<string>(4).fill('cn-mirror'),
        'github',
      ])
      expect(updater.getStatus().state).toEqual({ kind: 'ready', version: '0.1.82' })
    })

    it('asks each source for the changed parts once, and after that for the whole installer', async () => {
      // A download of the parts starts over each time, and one of the whole goes on where it stopped.
      const { tried, whole, toTheEnd } = await play({
        kettu: hangs,
        github: (second) => (second > 80 && second < 100 ? down : 2 * MB),
      })
      await toTheEnd()

      expect(tried.slice(0, 6)).toEqual([...Array<string>(4).fill('kettu'), 'github', 'github'])
      expect(whole.slice(0, 6)).toEqual([false, true, true, true, false, true])
      expect(whole.slice(6)).not.toContain(false)
    })

    it('goes back from a slow source once an earlier one answers for the same package', async () => {
      const { tried, asked, seconds, toTheEnd } = await play({
        kettu: (second) => (second > 10 && second < 160 ? down : 10 * MB),
        // Fast enough for its first minute.
        github: (second) => (second < 90 ? MB : 20 * 1024),
      })
      asked.mockImplementation(async () => {
        if (seconds() < 160) throw down
        return new Response('PK', { status: 206 })
      })
      await toTheEnd()

      expect(tried).toEqual([...Array<string>(4).fill('kettu'), 'github', 'kettu'])
      // After the first slow minute, and again a minute later.
      expect(asked).toHaveBeenCalledTimes(2)
      const [url, init] = asked.mock.calls[0]!
      expect(url).toBe('https://download.kettu.sh/download/v0.1.82/Kettu-0.1.82-x64-setup.exe')
      expect(new Headers(init.headers).get('range')).toBe('bytes=0-1')
    })

    it('stays on a slow source while the earlier one gives no bytes of the package', async () => {
      const { updater, tried, asked } = await play({
        kettu: () => down,
        github: gives(20 * 1024),
      })
      // A sign-in page of the network answers with a page of its own, not with a part of the file.
      asked.mockResolvedValueOnce(new Response('<html>', { status: 200 }))
      await vi.advanceTimersByTimeAsync(10 * 60_000)

      expect(tried).toEqual([...Array<string>(4).fill('kettu'), 'github'])
      expect(asked.mock.calls.length).toBeGreaterThan(5)
      expect(asked.mock.calls.length).toBeLessThan(10)
      expect(updater.getStatus().state.kind).toBe('downloading')
      updater.cancel('local')
      await flushMicrotasks()
    })

    it('stops at once and for good when cancelled between two tries', async () => {
      const { updater, tried, download } = await play({ kettu: hangs, github: gives(10 * MB) })
      await vi.advanceTimersByTimeAsync(16_000)
      expect(tried).toEqual(['kettu'])

      updater.cancel('local')
      await download
      expect(updater.getStatus().state.kind).toBe('available')
      await vi.advanceTimersByTimeAsync(5 * 60_000)
      expect(tried).toEqual(['kettu'])
    })

    it('stops at once and for good when cancelled while an earlier source is asked', async () => {
      const { updater, tried, asked, untilAsked, download } = await play({
        kettu: () => down,
        github: gives(20 * 1024),
      })
      asked.mockImplementation(() => new Promise(() => {}))
      await untilAsked()

      updater.cancel('local')
      await download
      expect(asked.mock.calls[0]![1].signal?.aborted).toBe(true)
      expect(updater.getStatus().state.kind).toBe('available')
      const before = [...tried]
      await vi.advanceTimersByTimeAsync(5 * 60_000)
      expect(tried).toEqual(before)
      expect(asked).toHaveBeenCalledTimes(1)
    })

    it('goes on from GitHub at once when it is chosen between two tries', async () => {
      const { updater, tried, asked, chooseGitHub } = await play({
        kettu: hangs,
        'cn-mirror': gives(10 * MB),
        github: gives(20 * 1024),
      })
      await vi.advanceTimersByTimeAsync(16_000)
      expect(tried).toEqual(['kettu'])

      await chooseGitHub()
      expect(tried).toEqual(['kettu', 'github'])
      await vi.advanceTimersByTimeAsync(5 * 60_000)
      expect(tried).toEqual(['kettu', 'github'])
      expect(asked).not.toHaveBeenCalled()
      updater.cancel('local')
      await flushMicrotasks()
    })

    it('does not go back once GitHub is chosen while an earlier source is asked', async () => {
      const { updater, tried, asked, untilAsked, chooseGitHub } = await play({
        kettu: () => down,
        github: gives(20 * 1024),
      })
      let answer: (response: Response) => void = () => {}
      asked.mockImplementation(() => new Promise((resolve) => (answer = resolve)))
      await untilAsked()

      await chooseGitHub()
      expect(asked.mock.calls[0]![1].signal?.aborted).toBe(true)
      answer(new Response('PK', { status: 206 }))
      await vi.advanceTimersByTimeAsync(5 * 60_000)
      expect(tried.at(-1)).toBe('github')
      expect(tried.filter((id) => id === 'github')).toHaveLength(1)
      expect(asked).toHaveBeenCalledTimes(1)
      updater.cancel('local')
      await flushMicrotasks()
    })

    it('asks no other source for anything while only GitHub is chosen, however slow it is', async () => {
      const { updater, tried, asked } = await play(
        { kettu: gives(10 * MB), 'cn-mirror': gives(10 * MB), github: gives(20 * 1024) },
        'github',
      )
      await vi.advanceTimersByTimeAsync(10 * 60_000)

      expect(tried).toEqual(['github'])
      expect(asked).not.toHaveBeenCalled()
      updater.cancel('local')
      await flushMicrotasks()
    })
  })

  it('ignores late errors and late update-downloaded from an abandoned attempt after fallback source completes', async () => {
    const { updater, requestRestart } = createUpdater()
    const auto = mockState.autoUpdater!

    auto.checkForUpdates.mockImplementationOnce(async () => {
      mockState.checkedCallback?.(new SourceRun([KETTU_SOURCE, GITHUB_SOURCE], 0, 15_000))
      auto.emit('update-available', {
        version: '0.1.82',
        files: [{ url: 'Kettu-0.1.82-x64-setup.exe', sha512: 'abc', size: 1000 }],
        releaseNotes: null,
      })
      return { isUpdateAvailable: true, updateInfo: { version: '0.1.82', files: [] } }
    })

    let rejectZombie!: (err: Error) => void
    let resolveFallback!: (result: { updateFile: string }) => void

    // Mirrors electron-updater >= 6.8.11 where `downloadPromise` holds the raw
    // DownloadExecutorResult promise while `downloadUpdate()` returns a derived string[] promise.
    auto.downloadUpdate
      .mockImplementationOnce(() => {
        const inner = new Promise<{ updateFile: string }>((_resolve, reject) => {
          rejectZombie = reject
        }).finally(() => {
          auto.downloadPromise = null
        })
        auto.downloadPromise = inner
        return inner.then(({ updateFile }) => [updateFile])
      })
      .mockImplementationOnce(() => {
        const inner = new Promise<{ updateFile: string }>((resolve) => {
          resolveFallback = resolve
        }).finally(() => {
          auto.downloadPromise = null
        })
        auto.downloadPromise = inner
        return inner.then(({ updateFile }) => [updateFile])
      })

    await updater.check()
    const download = updater.download()
    await flushMicrotasks()

    // Stall at 15 s + cancel-settle grace timeout at +5 s abandons attempt 1, and attempt 2 follows
    // 3 s later.
    await vi.advanceTimersByTimeAsync(23_100)
    await flushMicrotasks()
    expect(auto.downloadUpdate).toHaveBeenCalledTimes(2)
    const fallbackPromise = auto.downloadPromise
    expect(fallbackPromise).not.toBeNull()

    // Zombie attempt settles with a late QUIC error while fallback is in flight: fallback's
    // downloadPromise must be preserved and fallback must still complete cleanly.
    rejectZombie(new Error('net::ERR_QUIC_PROTOCOL_ERROR'))
    await flushMicrotasks()
    expect(auto.downloadPromise).toBe(fallbackPromise)

    // Fallback finishes and transitions to ready.
    auto.emit('update-downloaded', { version: '0.1.82', releaseNotes: null })
    resolveFallback({ updateFile: 'pending/Kettu-0.1.82-x64-setup.exe' })
    await download

    expect(updater.getStatus().state).toEqual({ kind: 'ready', version: '0.1.82' })
    expect(requestRestart).toHaveBeenCalledTimes(1)

    // Late QUIC error emitted on autoUpdater after ready must NOT overwrite ready state.
    auto.emit('error', new Error('net::ERR_QUIC_PROTOCOL_ERROR'))
    expect(updater.getStatus().state).toEqual({ kind: 'ready', version: '0.1.82' })

    // Late duplicate update-downloaded emitted by a zombie attempt must NOT re-trigger restart.
    auto.emit('update-downloaded', { version: '0.1.82', releaseNotes: null })
    expect(updater.getStatus().state).toEqual({ kind: 'ready', version: '0.1.82' })
    expect(requestRestart).toHaveBeenCalledTimes(1)
  })

  it('ignores late progress, update-downloaded, and error events after a user-cancelled download times out its settle grace', async () => {
    const { updater, requestRestart } = createUpdater()
    const auto = mockState.autoUpdater!

    auto.downloadUpdate.mockImplementationOnce(
      () =>
        // Hung attempt that ignores cancellation token.
        new Promise<string[]>(() => {}),
    )

    await updater.check()
    const download = updater.download()
    await flushMicrotasks()
    expect(updater.getStatus().state.kind).toBe('downloading')

    updater.cancel('local')
    await vi.advanceTimersByTimeAsync(5_100)
    await download

    expect(updater.getStatus().state).toEqual({
      kind: 'available',
      version: '0.1.82',
      mode: 'install',
    })
    expect(updater.getStatus().outcome?.kind).toBe('cancelled')

    // Late events from the abandoned zombie attempt must all be ignored.
    auto.emit('download-progress', { percent: 80 })
    auto.emit('update-downloaded', { version: '0.1.82', releaseNotes: null })
    auto.emit('error', new Error('net::ERR_HTTP2_PING_FAILED'))

    expect(updater.getStatus().state).toEqual({
      kind: 'available',
      version: '0.1.82',
      mode: 'install',
    })
    expect(requestRestart).not.toHaveBeenCalled()
  })

  it('offers the update again when cancelled while the whole package is still being checked', async () => {
    const { updater, requestRestart } = createUpdater()
    const auto = mockState.autoUpdater!

    // electron-updater no longer heeds a cancel here and goes on to report the update.
    let checked!: () => void
    auto.downloadUpdate.mockImplementationOnce(async () => {
      auto.emit('download-progress', { total: 1000, transferred: 1000, delta: 1000, percent: 100 })
      await new Promise<void>((resolve) => (checked = resolve))
      auto.emit('update-downloaded', { version: '0.1.82', releaseNotes: null })
      return ['pending/Kettu-0.1.82-x64-setup.exe']
    })

    await updater.check()
    const download = updater.download()
    await flushMicrotasks()
    updater.cancel('local')
    checked()
    await download

    expect(updater.getStatus().state.kind).toBe('available')
    expect(updater.getStatus().outcome?.kind).toBe('cancelled')
    expect(requestRestart).not.toHaveBeenCalled()
  })

  it('records a Mac restart before handing off and clears it if quitAndInstall throws', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'mac-update-'))
    try {
      const { updater } = createUpdater({ platform: 'darwin', userDataDir: dir })
      const auto = mockState.autoUpdater
      if (!auto) throw new Error('Missing test updater')
      await updater.check()
      auto.emit('update-downloaded', { version: '0.1.82', releaseNotes: null })
      mockState.squirrel?.emit('update-downloaded')
      updater.recordPendingQuitInstall()
      expect(await readUpdateHandoff(dir)).toBeNull()
      await updater.installNow()
      expect(auto.quitAndInstall).toHaveBeenCalledWith(true, true)
      expect(await readUpdateHandoff(dir)).toMatchObject({
        fromVersion: '0.1.81',
        toVersion: '0.1.82',
        relaunchAfterInstall: true,
        macRelaunch: { bundle: '/Applications/Yuyu Code.app', deferred: false },
      })
      auto.quitAndInstall.mockImplementationOnce(() => {
        throw new Error('cancelled')
      })
      await expect(updater.installNow()).rejects.toThrow('cancelled')
      expect(await readUpdateHandoff(dir)).toBeNull()
    } finally {
      rmSync(dir, { recursive: true, force: true })
    }
  })

  it('still reports genuine Squirrel.Mac errors while preparing a ready macOS update', async () => {
    const { updater } = createUpdater({ platform: 'darwin' })
    const auto = mockState.autoUpdater!

    auto.downloadUpdate.mockImplementationOnce(async () => {
      auto.emit('update-downloaded', { version: '0.1.82', releaseNotes: null })
      return ['pending/Kettu-0.1.82-arm64-mac.zip']
    })

    await updater.check()
    await updater.download()
    expect(updater.getStatus().state).toEqual({ kind: 'ready', version: '0.1.82' })

    // Squirrel.Mac has not finished preparing yet (squirrelPreparing is active), so a Squirrel error
    // must still transition ready -> error.
    auto.emit('error', new Error('Could not verify code signature'))
    expect(updater.getStatus().state).toMatchObject({
      kind: 'error',
      message: 'Could not verify code signature',
    })
  })

  it('settles abandoned executeDownload promises and drains abandonedDownloads (#6879)', async () => {
    const { updater } = createUpdater()
    const auto = mockState.autoUpdater!

    let removeCalled = 0
    let renameCalled = 0
    let dispatchErrorCalled = 0
    let dispatchDownloadedCalled = 0
    const pendingReleases: Array<(action: 'resolve' | 'reject') => void> = []

    const guardableAuto = auto as unknown as FakeAutoUpdater & {
      httpExecutor: {
        createRequest: () => EventEmitter
        addErrorAndTimeoutHandlers: () => void
      }
      dispatchError: (error: Error) => void
      dispatchUpdateDownloaded: (event: unknown) => void
      executeDownload: (taskOptions: {
        task: (
          destinationFile: string,
          downloadOptions: { onProgress?: (progress: unknown) => void },
          packageFile: string | null,
          removeTempDirIfAny: () => Promise<void>,
        ) => Promise<void>
        done?: (event: unknown) => Promise<void>
      }) => Promise<{ updateFile: string }>
    }

    guardableAuto.httpExecutor = {
      createRequest: () => new EventEmitter(),
      addErrorAndTimeoutHandlers: () => {},
    }
    guardableAuto.dispatchError = (error: Error) => {
      dispatchErrorCalled += 1
      auto.emit('error', error)
    }
    guardableAuto.dispatchUpdateDownloaded = (event: unknown) => {
      dispatchDownloadedCalled += 1
      auto.emit('update-downloaded', event)
    }
    // Mirrors AppUpdater.executeDownload: rename on task success, removeFileIfAny on task throw.
    guardableAuto.executeDownload = async (taskOptions) => {
      const tempFile = `/tmp/kettu-nonexistent-temp-${pendingReleases.length}`
      const removeFileIfAny = async (): Promise<void> => {
        removeCalled += 1
      }
      try {
        await taskOptions.task(tempFile, {}, null, removeFileIfAny)
        renameCalled += 1
      } catch (error) {
        await removeFileIfAny()
        throw error
      }
      await taskOptions.done?.({ version: '0.1.82', releaseNotes: null })
      return { updateFile: 'pending/Kettu-0.1.82-x64-setup.exe' }
    }

    let attemptIndex = 0
    auto.downloadUpdate.mockImplementation(() => {
      const idx = ++attemptIndex
      const inner = guardableAuto
        .executeDownload({
          task: async () => {
            if (idx <= 2) {
              await new Promise<void>((resolve, reject) => {
                pendingReleases.push((action) => {
                  if (action === 'reject') reject(new Error('net::ERR_QUIC_PROTOCOL_ERROR'))
                  else resolve()
                })
              })
            }
          },
          done: async (event) => {
            guardableAuto.dispatchUpdateDownloaded(event)
          },
        })
        .catch((error: unknown) => {
          if (!(error instanceof CancellationError)) {
            guardableAuto.dispatchError(error instanceof Error ? error : new Error(String(error)))
          }
          throw error
        })
        .finally(() => {
          auto.downloadPromise = null
        })
      auto.downloadPromise = inner
      return inner.then(({ updateFile }) => [updateFile])
    })

    auto.checkForUpdates.mockImplementationOnce(async () => {
      mockState.checkedCallback?.(
        new SourceRun(
          [KETTU_SOURCE, { id: 'mirror', url: 'https://mirror.kettu.sh' }, GITHUB_SOURCE],
          0,
          15_000,
        ),
      )
      auto.emit('update-available', {
        version: '0.1.82',
        files: [{ url: 'Kettu-0.1.82-x64-setup.exe', sha512: 'abc', size: 1000 }],
        releaseNotes: null,
      })
      return { isUpdateAvailable: true, updateInfo: { version: '0.1.82', files: [] } }
    })

    const internals = updater as unknown as {
      abandonedDownloads: Set<Promise<string[]>>
      ignoreLateDownloadEvents: boolean
    }

    await updater.check()
    const download = updater.download()
    await flushMicrotasks()

    // Stall + cancel grace abandons attempt 1, then 3 s later attempt 2, then 6 s later attempt 3
    // completes cleanly.
    await vi.advanceTimersByTimeAsync(23_100)
    await flushMicrotasks()
    await vi.advanceTimersByTimeAsync(26_100)
    await flushMicrotasks()
    await download

    expect(pendingReleases).toHaveLength(2)
    expect(internals.abandonedDownloads.size).toBe(2)
    expect(renameCalled).toBe(1)
    expect(removeCalled).toBe(0)
    expect(dispatchDownloadedCalled).toBe(1)
    expect(dispatchErrorCalled).toBe(0)

    // Release attempt 1 with an error and attempt 2 with a late resolve; both promises must
    // settle and drain abandonedDownloads without touching rename, removeFileIfAny, or events.
    vi.useRealTimers()
    pendingReleases[0]!('reject')
    pendingReleases[1]!('resolve')
    await vi.waitFor(() => expect(internals.abandonedDownloads.size).toBe(0), { timeout: 10_000 })
    expect(internals.ignoreLateDownloadEvents).toBe(false)
    expect(renameCalled).toBe(1)
    expect(removeCalled).toBe(0)
    expect(dispatchDownloadedCalled).toBe(1)
    expect(dispatchErrorCalled).toBe(0)
  })

  it('makes zero public update or release-notes requests when publicUpdatesAllowed returns false', async () => {
    let allowPublic = true
    const fetchReleaseNotes = vi.fn<(url: string, init: RequestInit) => Promise<Response>>(
      async () => new Response('[]', { status: 200 }),
    )
    const updater = new Updater({
      settings: makeSettings,
      appState: makeAppState(),
      platform: 'win32',
      requestRestart: () => true,
      waitableSessions: async () => 0,
      requestMove: () => false,
      fetchReleaseNotes,
      publicUpdatesAllowed: () => allowPublic,
    })

    // First discover an available update while public updates are allowed, then disallow them
    // (simulating switching into a private company server after an update was already discovered).
    await updater.check()
    expect(updater.getStatus().state.kind).toBe('available')
    allowPublic = false
    mockState.autoUpdater!.checkForUpdates.mockClear()
    mockState.autoUpdater!.downloadUpdate.mockClear()
    fetchReleaseNotes.mockClear()

    await updater.check()
    await expect(updater.releaseNotes('0.1.82')).rejects.toThrow(/instance policy/i)
    await expect(updater.releaseNotesRange('0.1.82', { fromVersion: '0.1.80' })).rejects.toThrow(
      /instance policy/i,
    )
    expect(await updater.releaseNotesHighlight('0.1.82', { lang: 'en', theme: 'light' })).toBeNull()
    await expect(updater.download()).rejects.toThrow(/instance policy/i)
    updater.startRemoteDownload({ kind: 'remote', deviceId: 'dev-1', deviceName: 'Phone' })

    expect(mockState.autoUpdater!.checkForUpdates).not.toHaveBeenCalled()
    expect(mockState.autoUpdater!.downloadUpdate).not.toHaveBeenCalled()
    expect(fetchReleaseNotes).not.toHaveBeenCalled()
  })
})

describe('how often updates are checked by themselves', () => {
  const HOUR = 60 * 60_000

  beforeEach(() => {
    vi.useFakeTimers()
    vi.setSystemTime(new Date(2026, 11, 22, 9, 0))
    mockState.appEmitter?.removeAllListeners()
    mockState.squirrel?.removeAllListeners()
    mockState.autoUpdater = new FakeAutoUpdater()
  })

  afterEach(() => {
    vi.useRealTimers()
  })

  async function launch(
    channel: 'stable' | 'beta',
    stableCheck: AppState['stableCheck'] = null,
    automatic: SettingsFile['updates']['automatic'] = 'notify',
    skippedUpdate: string | null = null,
    missedUpdate?: string,
  ) {
    const settings = makeSettings()
    const dismissedUpdate = missedUpdate ?? null
    let state = { ...makeAppState().get(), stableCheck, skippedUpdate, dismissedUpdate }
    const appState = {
      get: () => state,
      update: (changes: Partial<AppState>) => {
        state = { ...state, ...changes }
      },
    } as unknown as AppStateStore
    const updater = new Updater({
      appState,
      settings: () => ({ ...settings, updates: { ...settings.updates, channel, automatic } }),
      platform: missedUpdate ? 'darwin' : 'win32',
      missedUpdate,
      checkBundleWritable: async () => {},
      deviceOf: async () => 1,
      requestRestart: () => true,
      waitableSessions: async () => 0,
      requestMove: () => false,
    })
    updater.start()
    await vi.advanceTimersByTimeAsync(missedUpdate ? 0 : 30_000)
    return {
      updater,
      appState,
      checks: () => mockState.autoUpdater!.checkForUpdates.mock.calls.length,
    }
  }

  const missed = '0.1.82'

  it('resumes a dismissed update once with updates off and waits for Restart', async () => {
    const auto = mockState.autoUpdater
    if (!auto) throw new Error('Missing test updater')
    auto.downloadUpdate.mockImplementationOnce(async () => {
      auto.emit('update-downloaded', { version: missed, releaseNotes: null })
      mockState.squirrel?.emit('update-downloaded')
      return []
    })
    const { updater, appState, checks } = await launch('stable', null, 'off', null, missed)
    await vi.waitFor(() => expect(updater.getStatus().phase).toBe('ready'))
    expect(updater.getStatus().missedUpdate).toBe(missed)
    expect(appState.get().dismissedUpdate).toBeNull()
    expect(isUpdateSilenced(updater.getStatus(), missed)).toBe(false)
    auto.emit('update-not-available', { version: '0.1.81' })
    expect(isMissedUpdate(updater.getStatus())).toBe(true)
    await launch('stable', null, 'off')
    expect(checks()).toBe(1)
    expect(auto.downloadUpdate).toHaveBeenCalledOnce()
  })

  it.each(['newer', 'withdrawn'])('does not resume a %s release', async (result) => {
    const found = result === 'newer'
    let requested: string | undefined
    mockState.autoUpdater?.checkForUpdates.mockImplementationOnce(async () => {
      requested = mockState.resumeVersion?.()
      const updateInfo = { version: found ? '0.1.83' : '0.1.81', files: [] }
      mockState.autoUpdater?.emit(found ? 'update-available' : 'update-not-available', updateInfo)
      return { isUpdateAvailable: found, updateInfo }
    })
    const { updater, checks } = await launch('stable', null, 'off', null, missed)
    await vi.waitFor(() => expect(checks()).toBe(1))
    expect(updater.getStatus().state.kind).toBe(found ? 'available' : 'idle')
    expect(updater.getStatus().missedUpdate).toBe(missed)
    expect(isMissedUpdate(updater.getStatus())).toBe(false)
    expect(requested).toBe(missed)
    expect(mockState.resumeVersion?.()).toBeUndefined()
    expect(mockState.autoUpdater?.downloadUpdate).not.toHaveBeenCalled()
  })

  it('leaves a skipped update alone even after a missed restart', async () => {
    const { checks } = await launch('stable', null, 'off', missed, missed)
    expect(checks()).toBe(0)
  })

  it('checks once a day on Stable, and whenever the user asks', async () => {
    const { updater, checks } = await launch('stable')
    expect(checks()).toBe(1)
    await vi.advanceTimersByTimeAsync(14 * HOUR)
    expect(checks()).toBe(1)
    await updater.check()
    expect(checks()).toBe(2)
    await vi.advanceTimersByTimeAsync(2 * HOUR)
    expect(checks()).toBe(3)
  })

  it('tries again within the day when a check on Stable failed', async () => {
    mockState.autoUpdater!.checkForUpdates.mockRejectedValueOnce(new Error('offline'))
    const { checks } = await launch('stable')
    expect(checks()).toBe(1)
    await vi.advanceTimersByTimeAsync(3 * HOUR)
    expect(checks()).toBe(2)
  })

  it('tries again within the day when the download by itself failed', async () => {
    mockState.autoUpdater!.downloadUpdate.mockRejectedValue(new Error('offline'))
    const { updater, checks } = await launch('stable', null, 'download')
    expect(updater.getStatus().state.kind).toBe('available')
    expect(checks()).toBe(1)
    await vi.advanceTimersByTimeAsync(HOUR)
    expect(checks()).toBe(2)
  })

  it('does not check again at a launch that day, unless the update found is not installed', async () => {
    const at = new Date(2026, 11, 22, 8, 0).getTime()
    const installed = await launch('stable', { at, latest: '0.1.81' })
    expect(installed.checks()).toBe(0)
    expect(installed.updater.getStatus().state).toEqual({ kind: 'idle', checkedAt: at })

    const waiting = await launch('stable', { at, latest: '0.1.82' })
    expect(waiting.checks()).toBe(1)
  })

  function release(version: string): void {
    mockState.autoUpdater!.checkForUpdates.mockImplementation(async () => {
      mockState.autoUpdater!.emit('update-available', { version, files: [], releaseNotes: null })
      return { isUpdateAvailable: true, updateInfo: { version, files: [] } }
    })
  }

  it('neither offers nor downloads a skipped version by itself, but still says it is there', async () => {
    const { updater } = await launch('stable', null, 'notify', '0.1.82')
    const status = updater.getStatus()
    expect(status.state).toMatchObject({ kind: 'available', version: '0.1.82' })
    expect(isUpdateSilenced(status, '0.1.82')).toBe(true)
    expect(shownSkippedVersion(status)).toBe('0.1.82')

    const downloading = await launch('stable', null, 'download', '0.1.82')
    expect(mockState.autoUpdater!.downloadUpdate).not.toHaveBeenCalled()
    downloading.updater.skip(null)
    await vi.advanceTimersByTimeAsync(0)
    expect(mockState.autoUpdater!.downloadUpdate).toHaveBeenCalledOnce()
  })

  it('reminds of a higher version the same day, as the skipped one was not the reminder', async () => {
    const { updater, checks } = await launch('stable')
    updater.skip('0.1.82')
    release('0.1.83')
    await vi.advanceTimersByTimeAsync(HOUR)
    expect(checks()).toBe(2)
    const status = updater.getStatus()
    expect(status.state).toMatchObject({ kind: 'available', version: '0.1.83' })
    expect(isUpdateSilenced(status, '0.1.83')).toBe(false)
    expect(shownSkippedVersion(status)).toBeNull()
  })

  it('does not take the version of another channel as skipped', async () => {
    const { updater } = await launch('stable', null, 'notify', '0.1.82')
    release('0.1.82-beta.1')
    await updater.check()
    expect(isUpdateSilenced(updater.getStatus(), '0.1.82-beta.1')).toBe(false)
  })

  it('stops skipping when asked to, and when the user updates to that version', async () => {
    const { updater, appState } = await launch('stable')
    updater.dismiss()
    updater.skip('0.1.82')
    expect(appState.get().skippedUpdate).toBe('0.1.82')
    expect(isUpdateSilenced(updater.skip(null), '0.1.82')).toBe(false)

    updater.skip('0.1.82')
    void updater.download()
    await vi.advanceTimersByTimeAsync(0)
    expect(appState.get().skippedUpdate).toBeNull()
  })

  it('forgets a skipped version once it runs that one or a later one', async () => {
    const { appState } = await launch('stable', null, 'notify', '0.1.81')
    expect(appState.get().skippedUpdate).toBeNull()
  })

  it('checks every ten minutes on Early access', async () => {
    const { checks } = await launch('beta')
    await vi.advanceTimersByTimeAsync(HOUR)
    expect(checks()).toBe(7)
  })
})

describe('macOS updates off the system volume (#8782)', () => {
  const APP = '/Volumes/External/Kettu.app'
  const devices =
    (byPath: Record<string, number>) =>
    async (path: string): Promise<number> => {
      const device = byPath[path]
      if (device === undefined) throw Object.assign(new Error('no such file'), { code: 'ENOENT' })
      return device
    }

  beforeEach(() => {
    mockState.appEmitter?.removeAllListeners()
    mockState.squirrel?.removeAllListeners()
    mockState.autoUpdater = new FakeAutoUpdater()
    mockState.inApplications = false
    mockState.move.mockClear()
  })

  it('tells the system volume, its Data volume included, from any other', async () => {
    const split = { '/': 1, '/System/Volumes/Data': 2 }
    const installed = '/Applications/Kettu.app'
    const inHome = '/Users/me/Applications/Kettu.app'
    expect(await offSystemVolume(installed, devices({ ...split, [installed]: 2 }))).toBe(false)
    expect(await offSystemVolume(inHome, devices({ ...split, [inHome]: 2 }))).toBe(false)
    expect(await offSystemVolume(installed, devices({ ...split, [installed]: 1 }))).toBe(false)
    // Before macOS 10.15 there is no Data volume.
    expect(await offSystemVolume(installed, devices({ '/': 1, [installed]: 1 }))).toBe(false)
    expect(await offSystemVolume(APP, devices({ '/': 1, [APP]: 3 }))).toBe(true)
    expect(await offSystemVolume(APP, devices({ ...split, [APP]: 3 }))).toBe(true)
  })

  function externalUpdater(automatic: SettingsFile['updates']['automatic']) {
    const settings = makeSettings()
    const requestMove = vi.fn(() => true)
    const updater = new Updater({
      appState: makeAppState(),
      settings: () => ({ ...settings, updates: { ...settings.updates, automatic } }),
      platform: 'darwin',
      checkBundleWritable: async () => {},
      deviceOf: async (path) => (path === '/' || path === '/System/Volumes/Data' ? 1 : 2),
      requestRestart: () => true,
      waitableSessions: async () => 0,
      requestMove,
    })
    return { updater, requestMove }
  }

  it.each(['download', 'restart'] as const)(
    'offers a move instead of installing on quit when updates are set to %s',
    async (automatic) => {
      const { updater, requestMove } = externalUpdater(automatic)
      const auto = mockState.autoUpdater!
      await updater.check()

      expect(updater.getStatus()).toMatchObject({
        state: { kind: 'available', version: '0.1.82', mode: 'install' },
        readOnly: true,
        offSystemVolume: true,
      })
      expect(auto.autoDownload).toBe(false)
      expect(auto.autoInstallOnAppQuit).toBe(false)

      await expect(updater.downloadOnly()).rejects.toThrow()
      expect(requestMove).not.toHaveBeenCalled()
      await updater.download()
      expect(requestMove).toHaveBeenCalledTimes(1)
      expect(auto.downloadUpdate).not.toHaveBeenCalled()
      expect(auto.quitAndInstall).not.toHaveBeenCalled()
    },
  )

  it('asks for a move by hand from an Applications folder of another disk', async () => {
    mockState.inApplications = true
    const { updater } = externalUpdater('download')
    await updater.check()
    expect(await updater.moveNow()).toBe(false)
    expect(mockState.move).not.toHaveBeenCalled()
    expect(updater.getStatus().state).toMatchObject({ kind: 'error', move: true })
  })

  it('skipInstallOnQuit disables autoInstallOnAppQuit for plain app restarts when an update is ready', async () => {
    const settings = makeSettings()
    const updater = new Updater({
      appState: makeAppState(),
      settings: () => ({ ...settings, updates: { ...settings.updates, automatic: 'download' } }),
      platform: 'win32',
      requestRestart: () => true,
      waitableSessions: async () => 0,
      requestMove: () => true,
    })
    await updater.check()
    const auto = mockState.autoUpdater!
    expect(auto.autoInstallOnAppQuit).toBe(true)

    updater.skipInstallOnQuit()
    expect(auto.autoInstallOnAppQuit).toBe(false)
  })
})
