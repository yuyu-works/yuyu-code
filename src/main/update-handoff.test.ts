import { spawn } from 'node:child_process'
import { once } from 'node:events'
import { mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { APP_ID } from '@shared/yuyu/brand'
import { readPendingUpdateVersion } from './update-cache'
import {
  ACTIVE_INSTALL_GUARD_WINDOW_MS,
  clearUpdateHandoff,
  evaluatePriorVersionRelaunchGuard,
  isShipItRunning,
  isSafeWindowsExecutableName,
  parseTasklistCsvHasImage,
  parseUpdateHandoff,
  readUpdateHandoff,
  shouldSuppressStaleRunningMarker,
  startMacReopen,
  updateHandoffPath,
  UPDATE_HANDOFF_TTL_MS,
  writeUpdateHandoff,
  writeUpdateHandoffSync,
  type UpdateHandoffMarker,
} from './update-handoff'

const tempDirs: string[] = []

async function makeTempDir(): Promise<string> {
  const dir = await mkdtemp(join(tmpdir(), 'kettu-update-handoff-test-'))
  tempDirs.push(dir)
  return dir
}

afterEach(async () => {
  await Promise.all(tempDirs.splice(0).map((dir) => rm(dir, { recursive: true, force: true })))
})

describe('shouldSuppressStaleRunningMarker', () => {
  const now = 1_800_000_000_000

  const baseHandoff: UpdateHandoffMarker = {
    fromVersion: '0.1.75',
    toVersion: '0.1.76',
    startedAt: now - 35_000,
    installerPid: 4321,
    installerName: 'Kettu-0.1.76-x64-setup.exe',
    relaunchAfterInstall: false,
  }

  it('suppresses a prior-version running marker when launched with --updated', () => {
    expect(
      shouldSuppressStaleRunningMarker({
        markerContent: '1234\n0.1.75',
        currentVersion: '0.1.76',
        argv: ['Kettu.exe', '--updated'],
        now,
      }),
    ).toEqual({ suppress: true, reason: 'updated-arg' })
  })

  it('suppresses a prior-version marker without --updated when a matching handoff marker is active', () => {
    expect(
      shouldSuppressStaleRunningMarker({
        markerContent: '9876\n0.1.75',
        currentVersion: '0.1.76',
        argv: ['Kettu.exe'],
        handoff: baseHandoff,
        now,
      }),
    ).toEqual({ suppress: true, reason: 'handoff-marker' })
  })

  it('suppresses a prior-version marker without --updated or handoff when pending update cache matches currentVersion', () => {
    expect(
      shouldSuppressStaleRunningMarker({
        markerContent: '9876\n0.1.75',
        currentVersion: '0.1.76',
        argv: ['Kettu.exe'],
        handoff: null,
        pendingCacheVersion: '0.1.76',
        now,
      }),
    ).toEqual({ suppress: true, reason: 'pending-update-cache' })
  })

  it('suppresses a truncated/legacy marker when pending update cache matches the exact newly launched version', () => {
    expect(
      shouldSuppressStaleRunningMarker({
        markerContent: '',
        currentVersion: '0.1.76',
        argv: ['Kettu.exe'],
        pendingCacheVersion: '0.1.76',
        now,
      }),
    ).toEqual({ suppress: true, reason: 'pending-update-cache' })
  })

  it('never suppresses a same-version crash even if --updated, handoff, or pending cache exist', () => {
    expect(
      shouldSuppressStaleRunningMarker({
        markerContent: '4321\n0.1.76',
        currentVersion: '0.1.76',
        argv: ['Kettu.exe', '--updated'],
        handoff: baseHandoff,
        pendingCacheVersion: '0.1.76',
        now,
      }),
    ).toEqual({ suppress: false, reason: null })
  })

  it('never suppresses when handoff is expired and no --updated or matching pending cache exists', () => {
    expect(
      shouldSuppressStaleRunningMarker({
        markerContent: '4321\n0.1.75',
        currentVersion: '0.1.76',
        argv: ['Kettu.exe'],
        handoff: { ...baseHandoff, startedAt: now - UPDATE_HANDOFF_TTL_MS - 1_000 },
        pendingCacheVersion: null,
        now,
      }),
    ).toEqual({ suppress: false, reason: null })
  })

  it('never suppresses when pending cache is an older version already equal to the crashed version', () => {
    expect(
      shouldSuppressStaleRunningMarker({
        markerContent: '4321\n0.1.75',
        currentVersion: '0.1.76',
        argv: ['Kettu.exe'],
        pendingCacheVersion: '0.1.75',
        now,
      }),
    ).toEqual({ suppress: false, reason: null })
  })

  it('reports a real crash when there is no --updated flag, handoff marker, or pending update cache', () => {
    expect(
      shouldSuppressStaleRunningMarker({
        markerContent: '4321\n0.1.75',
        currentVersion: '0.1.76',
        argv: ['Kettu.exe'],
        now,
      }),
    ).toEqual({ suppress: false, reason: null })
  })
})

describe('evaluatePriorVersionRelaunchGuard', () => {
  const now = 1_800_000_000_000

  const directHandoff: UpdateHandoffMarker = {
    fromVersion: '0.1.75',
    toVersion: '0.1.76',
    startedAt: now - 5_000,
    installerPid: 5512,
    installerName: 'Kettu-0.1.76-x64-setup.exe',
    relaunchAfterInstall: true,
  }

  it('defers prior-version relaunch on Windows when the direct NSIS installer PID is alive', async () => {
    const decision = await evaluatePriorVersionRelaunchGuard({
      platform: 'win32',
      currentVersion: '0.1.75',
      handoff: directHandoff,
      now,
      isPidAlive: (pid) => pid === 5512,
    })
    expect(decision).toEqual({
      action: 'defer-exit',
      toVersion: '0.1.76',
      reason: 'installer-pid-alive',
    })
  })

  it('clears stale handoff and allows startup when the direct NSIS installer PID already exited', async () => {
    const decision = await evaluatePriorVersionRelaunchGuard({
      platform: 'win32',
      currentVersion: '0.1.75',
      handoff: directHandoff,
      now,
      isPidAlive: () => false,
    })
    expect(decision).toEqual({ action: 'continue', clearHandoff: true })
  })

  it('defers prior-version relaunch when installerPid is null and tasklist confirms installer is running', async () => {
    const isImageRunning = vi.fn(async () => true)
    const decision = await evaluatePriorVersionRelaunchGuard({
      platform: 'win32',
      currentVersion: '0.1.75',
      handoff: { ...directHandoff, installerPid: null, relaunchAfterInstall: false },
      now,
      isImageRunning,
    })
    expect(isImageRunning).toHaveBeenCalledWith('Kettu-0.1.76-x64-setup.exe')
    expect(decision).toEqual({
      action: 'defer-exit',
      toVersion: '0.1.76',
      reason: 'installer-image-running',
    })
  })

  it('clears handoff and allows startup when tasklist confirms installer is no longer running', async () => {
    const decision = await evaluatePriorVersionRelaunchGuard({
      platform: 'win32',
      currentVersion: '0.1.75',
      handoff: { ...directHandoff, installerPid: null, relaunchAfterInstall: false },
      now,
      isImageRunning: async () => false,
    })
    expect(decision).toEqual({ action: 'continue', clearHandoff: true })
  })

  it('allows startup without clearing handoff when tasklist probe is unavailable so upgraded launch still suppresses stale markers', async () => {
    const decision = await evaluatePriorVersionRelaunchGuard({
      platform: 'win32',
      currentVersion: '0.1.75',
      handoff: { ...directHandoff, installerPid: null },
      now,
      isImageRunning: async () => null,
    })
    expect(decision).toEqual({ action: 'continue', clearHandoff: false })
  })

  it('leaves handoff intact for markRunning() when currentVersion has already reached toVersion', async () => {
    const decision = await evaluatePriorVersionRelaunchGuard({
      platform: 'win32',
      currentVersion: '0.1.76',
      handoff: directHandoff,
      now,
      isPidAlive: () => true,
    })
    expect(decision).toEqual({ action: 'continue', clearHandoff: false })
  })

  it('stops deferring once past the active install guard window and clears once TTL expires', async () => {
    const midDecision = await evaluatePriorVersionRelaunchGuard({
      platform: 'win32',
      currentVersion: '0.1.75',
      handoff: { ...directHandoff, startedAt: now - ACTIVE_INSTALL_GUARD_WINDOW_MS - 1_000 },
      now,
      isPidAlive: () => true,
    })
    expect(midDecision).toEqual({ action: 'continue', clearHandoff: false })

    const expiredDecision = await evaluatePriorVersionRelaunchGuard({
      platform: 'win32',
      currentVersion: '0.1.75',
      handoff: { ...directHandoff, startedAt: now - UPDATE_HANDOFF_TTL_MS - 1_000 },
      now,
      isPidAlive: () => true,
    })
    expect(expiredDecision).toEqual({ action: 'continue', clearHandoff: true })
  })

  it('is a no-op on non-Windows platforms', async () => {
    const decision = await evaluatePriorVersionRelaunchGuard({
      platform: 'darwin',
      currentVersion: '0.1.75',
      handoff: directHandoff,
      now,
      isPidAlive: () => true,
    })
    expect(decision).toEqual({ action: 'continue', clearHandoff: false })
  })
})

describe('macOS update restart', () => {
  const now = 1_800_000_000_000
  const bundle = '/Applications/Yuyu Code.app'
  const statePath = `/home/test/Library/Caches/${APP_ID}.ShipIt/ShipItState.plist`
  const shipIt = `${bundle}/Contents/Frameworks/Squirrel.framework/Versions/A/Resources/ShipIt`
  const pid = 4321
  const command = `  ${pid} ${shipIt} ${APP_ID}.ShipIt ${statePath}`
  const request = {
    bundleIdentifier: APP_ID,
    targetBundleURL: 'file:///Applications/Yuyu%20Code.app/',
    launchAfterInstallation: true,
  }

  it('matches only the install command and relaunch request for this copy', async () => {
    const probe = (line: string, state = request) =>
      isShipItRunning(bundle, {
        home: '/home/test',
        readState: async () => JSON.stringify(state),
        commands: async () => line,
      })
    expect(await probe(`  500 /bin/sh\n${command}`)).toBe(pid)
    expect(await probe(command.replace('4321', '0'))).toBeNull()
    expect(await probe(command.replace('4321', ''))).toBeNull()
    expect(await probe(command.replace('/Versions/A', ''))).toBe(pid)
    expect(await probe(command.replace(bundle, '/Other.app'))).toBeNull()
    expect(await probe(command.replace(APP_ID, 'other.app'))).toBeNull()
    expect(await probe(command.replace(statePath, '/tmp/ShipItState.plist'))).toBeNull()
    expect(await probe(`${pid} ${shipIt} ___launch___ ${bundle}`)).toBeNull()
    expect(await probe(command, { ...request, launchAfterInstallation: false })).toBeNull()
    expect(await probe(command, { ...request, targetBundleURL: 'file:///Other.app' })).toBeNull()
  })

  const marker: UpdateHandoffMarker = {
    fromVersion: '0.2.8',
    toVersion: '0.2.9',
    startedAt: now - 1000,
    installerPid: null,
    installerName: null,
    relaunchAfterInstall: true,
    macRelaunch: { bundle, deferred: false },
  }

  async function launch(
    userDataDir: string,
    isShipItRunning: () => Promise<number | null>,
    reopen: typeof startMacReopen = vi.fn(),
    currentVersion = marker.fromVersion,
  ) {
    return evaluatePriorVersionRelaunchGuard({
      platform: 'darwin',
      currentVersion,
      handoff: await readUpdateHandoff(userDataDir),
      now,
      userDataDir,
      macBundle: bundle,
      isShipItRunning,
      startMacReopen: reopen,
    })
  }

  it('steps aside only once for a live ShipIt install, then offers another restart', async () => {
    const dir = await makeTempDir()
    await writeUpdateHandoff(dir, marker)
    const running = vi.fn(async () => pid)
    const reopen = vi.fn()
    expect((await launch(dir, running, reopen)).action).toBe('defer-exit')
    expect(reopen).toHaveBeenCalledWith(pid, bundle, {
      path: updateHandoffPath(dir),
      startedAt: marker.startedAt,
    })
    expect(await launch(dir, running, reopen)).toEqual({
      action: 'continue',
      clearHandoff: true,
      missedUpdate: marker.toVersion,
    })
    expect(running).toHaveBeenCalledTimes(1)
    expect(reopen).toHaveBeenCalledOnce()
  })

  it.skipIf(process.platform === 'win32').each([
    ['ShipIt', 'unchanged'],
    ['the old app', 'unchanged'],
    ['ShipIt', 'cleared'],
    ['ShipIt', 'replaced'],
  ])('waits for %s and checks the %s receipt before reopening', async (last, receipt) => {
    const dir = await makeTempDir()
    const open = join(dir, 'fake open')
    const shell = join(dir, 'shell')
    const log = open + '.log'
    await writeFile(shell, '#!/bin/sh\n/bin/sh "$@"\necho done >> "$0.done"\n', { mode: 0o755 })
    await writeFile(open, '#!/bin/sh\nprintf "%s\\n" "$1" >> "$0.log"\n', { mode: 0o755 })
    const deferred = { ...marker, macRelaunch: { bundle, deferred: true } }
    await writeUpdateHandoff(dir, deferred)
    const first = spawn('/bin/sh', ['-c', 'exit'])
    await once(first, 'exit')
    const second = spawn('/bin/sh', ['-c', 'sleep 1; echo finished >> "$1"', 'last', log])
    const exited = once(second, 'exit')
    if (!first.pid || !second.pid) throw new Error('Failed to start test processes')
    const installerPid = last === 'ShipIt' ? second.pid : first.pid
    await startMacReopen(installerPid, bundle, {
      shell,
      open,
      appPid: last === 'ShipIt' ? first.pid : second.pid,
      path: updateHandoffPath(dir),
      startedAt: marker.startedAt,
    })
    if (receipt === 'cleared') await clearUpdateHandoff(dir)
    if (receipt === 'replaced') await writeUpdateHandoff(dir, { ...deferred, startedAt: now })
    await exited
    await vi.waitFor(() => readFile(shell + '.done'), { timeout: 3000 })
    expect(await readFile(log, 'utf8')).toBe(
      receipt === 'unchanged' ? `finished\n${bundle}\n` : 'finished\n',
    )
  })

  it.each(['missing', 'invalid'])(
    'keeps opening when the helper executable is %s',
    async (kind) => {
      const dir = await makeTempDir()
      await writeUpdateHandoff(dir, marker)
      const shell = kind === 'missing' ? join(dir, 'missing') : '\0'
      const decision = await launch(
        dir,
        async () => pid,
        (pid, target, receipt) =>
          startMacReopen(pid, target, { ...receipt, shell, open: join(dir, 'unused') }),
      )
      expect(decision).toEqual({
        action: 'continue',
        clearHandoff: true,
        missedUpdate: marker.toVersion,
      })
    },
  )

  it('opens and offers a retry when ShipIt has stopped', async () => {
    const dir = await makeTempDir()
    await writeUpdateHandoff(dir, marker)
    expect(await launch(dir, async () => null)).toEqual({
      action: 'continue',
      clearHandoff: true,
      missedUpdate: marker.toVersion,
    })
  })

  it('opens after the active guard expires even if ShipIt is still running', async () => {
    const dir = await makeTempDir()
    await writeUpdateHandoff(dir, {
      ...marker,
      startedAt: now - ACTIVE_INSTALL_GUARD_WINDOW_MS - 1,
    })
    const running = vi.fn(async () => pid)
    expect((await launch(dir, running)).action).toBe('continue')
    expect(running).not.toHaveBeenCalled()
  })

  it('opens if the installer probe fails', async () => {
    const dir = await makeTempDir()
    await writeUpdateHandoff(dir, marker)
    const probe = vi.fn().mockRejectedValue(new Error('unavailable'))
    expect((await launch(dir, probe)).action).toBe('continue')
    expect(probe).toHaveBeenCalledOnce()
  })

  it('opens if it cannot record that it stepped aside', async () => {
    const dir = await makeTempDir()
    await writeUpdateHandoff(dir, marker)
    const probe = async () => {
      await rm(updateHandoffPath(dir))
      await mkdir(updateHandoffPath(dir))
      return pid
    }
    expect((await launch(dir, probe)).action).toBe('continue')
  })

  it('opens without probing when the marker is missing or unreadable', async () => {
    const dir = await makeTempDir()
    const running = vi.fn(async () => pid)
    expect((await launch(dir, running)).action).toBe('continue')
    await writeFile(updateHandoffPath(dir), '{')
    expect((await launch(dir, running)).action).toBe('continue')
    expect(running).not.toHaveBeenCalled()
  })

  it.each([
    ['expired', { startedAt: now - UPDATE_HANDOFF_TTL_MS - 1 }],
    ['from the future', { startedAt: now + 1000 }],
    ['for another bundle', { macRelaunch: { bundle: '/Other.app', deferred: false } }],
    ['for another version', { fromVersion: '0.2.7' }],
    ['invalid target', { toVersion: 'invalid' }],
    ['without a relaunch request', { relaunchAfterInstall: false }],
  ] as const)('opens without probing when the marker is %s', async (_, change) => {
    const dir = await makeTempDir()
    await writeUpdateHandoff(dir, { ...marker, ...change })
    const running = vi.fn(async () => pid)
    expect(await launch(dir, running)).toEqual({ action: 'continue', clearHandoff: true })
    expect(running).not.toHaveBeenCalled()
  })

  it.each(['0.2.9', '0.2.10'])('opens %s without a retry notice', async (version) => {
    const dir = await makeTempDir()
    await writeUpdateHandoff(dir, marker)
    const running = vi.fn(async () => pid)
    const decision = await launch(dir, running, undefined, version)
    expect(decision).toEqual({ action: 'continue', clearHandoff: false })
    expect(running).not.toHaveBeenCalled()
  })
})

describe('Windows executable validation, tasklist parsing, and persistence', () => {
  it('validates safe Windows installer executable names', () => {
    expect(isSafeWindowsExecutableName('Kettu-0.1.76-x64-setup.exe')).toBe(true)
    expect(isSafeWindowsExecutableName('Kettu-0.1.76-beta.1-arm64-setup.exe')).toBe(true)
    expect(isSafeWindowsExecutableName('..\\Kettu.exe')).toBe(false)
    expect(isSafeWindowsExecutableName('Kettu.exe & calc.exe')).toBe(false)
    expect(isSafeWindowsExecutableName('Kettu.bat')).toBe(false)
  })

  it('matches installer image names case-insensitively in tasklist CSV output', () => {
    const stdout = [
      '"Kettu-0.1.76-x64-setup.exe","8124","Console","1","45,120 K"',
      '"explorer.exe","1024","Console","1","80,000 K"',
    ].join('\r\n')
    expect(parseTasklistCsvHasImage(stdout, 'kettu-0.1.76-x64-setup.exe')).toBe(true)
    expect(parseTasklistCsvHasImage(stdout, 'Kettu-0.1.77-x64-setup.exe')).toBe(false)
    expect(
      parseTasklistCsvHasImage(
        'INFO: No tasks are running which match the specified criteria.\r\n',
        'Kettu-0.1.76-x64-setup.exe',
      ),
    ).toBe(false)
  })

  it('round-trips update-handoff.json asynchronously and synchronously and reads pending update cache', async () => {
    const dir = await makeTempDir()
    const marker: UpdateHandoffMarker = {
      fromVersion: '0.1.75',
      toVersion: '0.1.76',
      startedAt: 1_800_000_000_000,
      installerPid: 2222,
      installerName: 'Kettu-0.1.76-x64-setup.exe',
      relaunchAfterInstall: true,
    }

    await writeUpdateHandoff(dir, marker)
    expect(await readUpdateHandoff(dir)).toEqual(marker)

    await clearUpdateHandoff(dir)
    expect(await readUpdateHandoff(dir)).toBeNull()

    writeUpdateHandoffSync(dir, { ...marker, installerPid: null, relaunchAfterInstall: false })
    expect(await readUpdateHandoff(dir)).toEqual({
      ...marker,
      installerPid: null,
      relaunchAfterInstall: false,
    })

    expect(parseUpdateHandoff('not json')).toBeNull()
    expect(parseUpdateHandoff(JSON.stringify({ fromVersion: '0.1.75' }))).toBeNull()

    const cacheDir = join(dir, 'kettu-updater')
    await mkdir(join(cacheDir, 'pending'), { recursive: true })
    await writeFile(
      join(cacheDir, 'pending', 'update-info.json'),
      JSON.stringify({ fileName: 'Kettu-0.1.76-x64-setup.exe' }),
      'utf8',
    )
    expect(await readPendingUpdateVersion(cacheDir)).toBe('0.1.76')

    await writeFile(
      join(cacheDir, 'pending', 'update-info.json'),
      JSON.stringify({ fileName: 'Kettu-0.1.76-beta.2-x64-setup.exe' }),
      'utf8',
    )
    expect(await readPendingUpdateVersion(cacheDir)).toBe('0.1.76-beta.2')

    expect(await readPendingUpdateVersion(join(dir, 'missing'))).toBeNull()
  })
})
