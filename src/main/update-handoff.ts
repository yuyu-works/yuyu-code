// Update handoff marker and stale running-marker suppression.
// Kept Electron-free so startup/exit logic can be verified directly in fast unit tests.

import { execFile as nodeExecFile, spawn } from 'node:child_process'
import { once } from 'node:events'
import { mkdirSync, rmSync, writeFileSync } from 'node:fs'
import { mkdir, readFile, rm, writeFile } from 'node:fs/promises'
import { homedir } from 'node:os'
import { dirname, join, posix } from 'node:path'
import { fileURLToPath } from 'node:url'
import { promisify } from 'node:util'
import { APP_ID } from '@shared/yuyu/brand'
import { compareVersions } from './update-state'

const execFileAsync = promisify(nodeExecFile)

export const UPDATE_HANDOFF_FILE = 'update-handoff.json'
export const UPDATED_ARG = '--updated'

/** Maximum age (10 minutes) for an update handoff marker. */
export const UPDATE_HANDOFF_TTL_MS = 10 * 60 * 1000

/** Shorter window (2 minutes) while actively guarding against relaunching the prior binary. */
export const ACTIVE_INSTALL_GUARD_WINDOW_MS = 2 * 60 * 1000

/** Allowed clock skew tolerance when validating a persisted handoff timestamp. */
const MAX_FUTURE_SKEW_MS = 60 * 1000

const SAFE_WINDOWS_EXE_NAME = /^[A-Za-z0-9._-]+\.exe$/i

export interface UpdateHandoffMarker {
  fromVersion: string
  toVersion: string
  startedAt: number
  /** Direct NSIS installer PID when spawned without elevate.exe; null when elevated or external. */
  installerPid: number | null
  /** Basename of the Windows NSIS installer executable (e.g. `Kettu-0.1.76-x64-setup.exe`). */
  installerName: string | null
  /** True when the installer was asked to launch the new version. */
  relaunchAfterInstall: boolean
  macRelaunch?: { bundle: string; deferred: boolean }
}

export type StaleRunningMarkerReason =
  'updated-arg' | 'handoff-marker' | 'pending-update-cache' | null

export interface StaleMarkerCheckOptions {
  markerContent: string
  currentVersion: string
  argv: readonly string[]
  handoff?: UpdateHandoffMarker | null
  pendingCacheVersion?: string | null
  now?: number
}

export type PriorVersionRelaunchDecision =
  | { action: 'continue'; clearHandoff: boolean; missedUpdate?: string }
  | {
      action: 'defer-exit'
      toVersion: string
      reason: 'installer-pid-alive' | 'installer-image-running' | 'shipit-running'
    }

export type WindowsImageRunningProbe = (imageName: string) => Promise<boolean | null>

/** Parses the app version recorded on line 2 of the running marker, or null for legacy/empty files. */
export function parseRunningMarkerVersion(content: string): string | null {
  const lines = content
    .split(/\r?\n/)
    .map((line) => line.trim())
    .filter((line) => line.length > 0)
  return lines.length >= 2 ? lines[1]! : null
}

/** Validates a Windows executable basename before using it as a process query filter. */
export function isSafeWindowsExecutableName(name: unknown): name is string {
  return (
    typeof name === 'string' &&
    name.length > 0 &&
    name.length <= 200 &&
    SAFE_WINDOWS_EXE_NAME.test(name)
  )
}

/** Parses and validates a persisted `update-handoff.json` payload. */
export function parseUpdateHandoff(raw: string): UpdateHandoffMarker | null {
  let parsed: unknown
  try {
    parsed = JSON.parse(raw)
  } catch {
    return null
  }
  if (typeof parsed !== 'object' || parsed === null || Array.isArray(parsed)) return null
  const record = parsed as Record<string, unknown>
  if (typeof record.fromVersion !== 'string' || record.fromVersion.trim().length === 0) return null
  if (typeof record.toVersion !== 'string' || record.toVersion.trim().length === 0) return null
  if (
    typeof record.startedAt !== 'number' ||
    !Number.isFinite(record.startedAt) ||
    record.startedAt <= 0
  ) {
    return null
  }
  const installerPid =
    typeof record.installerPid === 'number' &&
    Number.isInteger(record.installerPid) &&
    record.installerPid > 0
      ? record.installerPid
      : null
  const installerName = isSafeWindowsExecutableName(record.installerName)
    ? record.installerName
    : null
  const relaunchAfterInstall = record.relaunchAfterInstall === true
  const mac = record.macRelaunch
  return {
    fromVersion: record.fromVersion.trim(),
    toVersion: record.toVersion.trim(),
    startedAt: record.startedAt,
    installerPid,
    installerName,
    relaunchAfterInstall,
    ...(mac &&
    typeof mac === 'object' &&
    'bundle' in mac &&
    typeof mac.bundle === 'string' &&
    'deferred' in mac &&
    typeof mac.deferred === 'boolean'
      ? { macRelaunch: { bundle: mac.bundle, deferred: mac.deferred } }
      : {}),
  }
}

export function updateHandoffPath(userDataDir: string): string {
  return join(userDataDir, UPDATE_HANDOFF_FILE)
}

export async function readUpdateHandoff(userDataDir: string): Promise<UpdateHandoffMarker | null> {
  try {
    const raw = await readFile(updateHandoffPath(userDataDir), 'utf8')
    return parseUpdateHandoff(raw)
  } catch {
    return null
  }
}

export async function writeUpdateHandoff(
  userDataDir: string,
  marker: UpdateHandoffMarker,
): Promise<void> {
  const file = updateHandoffPath(userDataDir)
  await mkdir(dirname(file), { recursive: true })
  await writeFile(file, JSON.stringify(marker), 'utf8')
}

/** Synchronous handoff write used only inside synchronous quit hooks right before process exit. */
export function writeUpdateHandoffSync(userDataDir: string, marker: UpdateHandoffMarker): void {
  const file = updateHandoffPath(userDataDir)
  try {
    mkdirSync(dirname(file), { recursive: true })
    writeFileSync(file, JSON.stringify(marker), 'utf8')
  } catch {
    // Best-effort marker write during quit; pending update cache remains as secondary signal.
  }
}

export async function clearUpdateHandoff(userDataDir: string): Promise<void> {
  await rm(updateHandoffPath(userDataDir), { force: true }).catch(() => undefined)
}

export function clearUpdateHandoffSync(userDataDir: string): void {
  try {
    rmSync(updateHandoffPath(userDataDir), { force: true, maxRetries: 3, retryDelay: 10 })
  } catch {
    // Ignore cleanup failures during shutdown.
  }
}

export function isHandoffWithinWindow(
  handoff: UpdateHandoffMarker,
  now: number,
  windowMs: number,
): boolean {
  const age = now - handoff.startedAt
  return age >= -MAX_FUTURE_SKEW_MS && age <= windowMs
}

/** Checks whether a process id currently exists without delivering a terminating signal. */
export function isProcessAlive(pid: number): boolean {
  if (!Number.isInteger(pid) || pid <= 0) return false
  try {
    process.kill(pid, 0)
    return true
  } catch (error) {
    const code =
      typeof error === 'object' && error !== null && 'code' in error
        ? (error as { code?: unknown }).code
        : undefined
    // EPERM means the process exists (e.g. elevated) even though this process cannot signal it.
    return code === 'EPERM'
  }
}

/** Parses `tasklist /FO CSV /NH` output and checks whether `imageName` is listed. */
export function parseTasklistCsvHasImage(stdout: string, imageName: string): boolean {
  const expected = `"${imageName.toLowerCase()}"`
  for (const rawLine of stdout.split(/\r?\n/)) {
    const line = rawLine.trim()
    if (!line) continue
    if (line.toLowerCase().startsWith(expected)) return true
  }
  return false
}

/**
 * Queries Windows `tasklist.exe` asynchronously (without a shell) to confirm whether the pending
 * NSIS installer image is currently running. Returns `null` when probing is unavailable.
 */
export async function isWindowsProcessImageRunning(
  imageName: string,
  execFileFn: typeof execFileAsync = execFileAsync,
): Promise<boolean | null> {
  if (!isSafeWindowsExecutableName(imageName)) return null
  try {
    const { stdout } = await execFileFn(
      'tasklist.exe',
      ['/FI', `IMAGENAME eq ${imageName}`, '/FO', 'CSV', '/NH'],
      { timeout: 2_000, windowsHide: true },
    )
    return parseTasklistCsvHasImage(String(stdout), imageName)
  } catch {
    return null
  }
}

/**
 * Decides whether a leftover `running` sentinel belongs to an older version that an NSIS update
 * installer terminated while installing `currentVersion`.
 *
 * Never suppresses a same-version (or newer-version) running marker so real crashes on the
 * current version are always reported.
 */
export function shouldSuppressStaleRunningMarker(options: StaleMarkerCheckOptions): {
  suppress: boolean
  reason: StaleRunningMarkerReason
} {
  const previousVersion = parseRunningMarkerVersion(options.markerContent)
  if (previousVersion !== null) {
    const cmp = compareVersions(previousVersion, options.currentVersion)
    if (!(cmp < 0)) {
      return { suppress: false, reason: null }
    }
  }

  if (options.argv.includes(UPDATED_ARG)) {
    return { suppress: true, reason: 'updated-arg' }
  }

  const now = options.now ?? Date.now()
  const handoff = options.handoff ?? null
  if (handoff && isHandoffWithinWindow(handoff, now, UPDATE_HANDOFF_TTL_MS)) {
    const fromOlder = compareVersions(handoff.fromVersion, options.currentVersion) < 0
    const targetReached = compareVersions(handoff.toVersion, options.currentVersion) <= 0
    const prevOlderThanTarget =
      previousVersion === null || compareVersions(previousVersion, handoff.toVersion) < 0
    if (fromOlder && targetReached && prevOlderThanTarget) {
      return { suppress: true, reason: 'handoff-marker' }
    }
  }

  const pendingVersion = options.pendingCacheVersion ?? null
  if (pendingVersion) {
    const pendingCmpCurrent = compareVersions(pendingVersion, options.currentVersion)
    if (previousVersion !== null) {
      const prevOlderThanPending = compareVersions(previousVersion, pendingVersion) < 0
      if (prevOlderThanPending && pendingCmpCurrent <= 0) {
        return { suppress: true, reason: 'pending-update-cache' }
      }
    } else if (pendingCmpCurrent === 0) {
      // A truncated/legacy running sentinel paired with a matching pending update for this exact
      // version only exists on the first launch after installing that update.
      return { suppress: true, reason: 'pending-update-cache' }
    }
  }

  return { suppress: false, reason: null }
}

export function macAppBundle(exe: string): string | null {
  const bundle = posix.resolve(exe, '..', '..', '..')
  return bundle.endsWith('.app') && posix.dirname(exe) === posix.join(bundle, 'Contents', 'MacOS')
    ? bundle
    : null
}

/** ShipIt also runs while waiting for a normal quit and as a launcher. Neither should block startup. */
export async function isShipItRunning(
  bundle: string,
  probe?: {
    home: string
    readState(path: string): Promise<string>
    commands(): Promise<string>
  },
): Promise<number | null> {
  const label = `${APP_ID}.ShipIt`
  const statePath = posix.join(
    probe?.home ?? homedir(),
    'Library',
    'Caches',
    label,
    'ShipItState.plist',
  )
  // Despite the extension, SQRLShipItRequest serializes the request as JSON.
  const raw = probe ? await probe.readState(statePath) : await readFile(statePath, 'utf8')
  const state = JSON.parse(raw) as Record<string, unknown>
  if (
    state.bundleIdentifier !== APP_ID ||
    state.launchAfterInstallation !== true ||
    typeof state.targetBundleURL !== 'string' ||
    posix.resolve(fileURLToPath(state.targetBundleURL, { windows: false })) !== bundle
  ) {
    return null
  }

  const commands = probe
    ? await probe.commands()
    : (
        await execFileAsync('/bin/ps', ['-axww', '-o', 'pid=', '-o', 'command='], {
          timeout: 500,
          maxBuffer: 8 * 1024 * 1024,
        })
      ).stdout
  const framework = posix.join(bundle, 'Contents', 'Frameworks', 'Squirrel.framework')
  const suffix = `/Resources/ShipIt ${label} ${statePath}`
  for (const line of commands.split('\n')) {
    const match = /^(\d+)\s+(.+)$/.exec(line.trim())
    if (!match) continue
    const pid = Number(match[1])
    const command = match[2]
    if (
      Number.isSafeInteger(pid) &&
      pid > 0 &&
      command &&
      command.startsWith(framework + '/') &&
      command.endsWith(suffix) &&
      /^(?:\/Versions\/[^/]+)?$/.test(command.slice(framework.length, -suffix.length))
    ) {
      return pid
    }
  }
  return null
}

// ShipIt can see this instance and cancel without launching anything. Wait for both
// processes so Launch Services cannot send the reopen to the instance that is quitting.
const MAC_REOPEN_SCRIPT = `
deadline=$(( $(/bin/date +%s) + 120 ))
while /bin/ps -p "$1,$2" >/dev/null 2>&1 && [ "$(/bin/date +%s)" -lt "$deadline" ]; do
  /bin/sleep 0.2
done
/usr/bin/grep -Fq "$6" "$5" || exit 0
exec "$3" "$4"
`

export async function startMacReopen(
  shipItPid: number,
  bundle: string,
  receipt: { path: string; startedAt: number; shell?: string; open?: string; appPid?: number },
): Promise<void> {
  const { shell = '/bin/sh', open = '/usr/bin/open', appPid = process.pid } = receipt
  // writeUpdateHandoff writes compact JSON. An intervening launch consumes this receipt.
  const stamp = `"startedAt":${receipt.startedAt},`
  const args = [String(shipItPid), String(appPid), open, bundle, receipt.path, stamp]
  const child = spawn(shell, ['-c', MAC_REOPEN_SCRIPT, 'reopen', ...args], {
    detached: true,
    stdio: 'ignore',
  })
  // once rejects on an asynchronous spawn error (e.g. ENOENT).
  await once(child, 'spawn')
  child.unref()
}

/** Only defer when the installer for this app is positively confirmed alive. */
export async function evaluatePriorVersionRelaunchGuard(options: {
  platform: NodeJS.Platform
  currentVersion: string
  handoff: UpdateHandoffMarker | null
  now?: number
  isPidAlive?: (pid: number) => boolean
  isImageRunning?: WindowsImageRunningProbe
  userDataDir?: string
  macBundle?: string | null
  isShipItRunning?: (bundle: string) => Promise<number | null>
  startMacReopen?: typeof startMacReopen
}): Promise<PriorVersionRelaunchDecision> {
  const { platform, currentVersion, handoff } = options
  if (platform === 'darwin' && handoff?.macRelaunch) {
    const { macRelaunch, fromVersion, toVersion, startedAt } = handoff
    const age = (options.now ?? Date.now()) - startedAt
    const targetCmp = compareVersions(currentVersion, toVersion)
    if (targetCmp >= 0) {
      return { action: 'continue', clearHandoff: false }
    }
    if (
      !handoff.relaunchAfterInstall ||
      macRelaunch.bundle !== options.macBundle ||
      fromVersion !== currentVersion ||
      !Number.isFinite(targetCmp) ||
      age < 0 ||
      age > UPDATE_HANDOFF_TTL_MS
    ) {
      return { action: 'continue', clearHandoff: true }
    }

    if (!macRelaunch.deferred && age <= ACTIVE_INSTALL_GUARD_WINDOW_MS && options.userDataDir) {
      try {
        const pid = await (options.isShipItRunning ?? isShipItRunning)(macRelaunch.bundle)
        if (pid !== null) {
          // The single-instance lock is held. Leave the receipt for a failed install, but never
          // exit a second time, even if ShipIt is stuck or launches the old copy itself.
          await writeUpdateHandoff(options.userDataDir, {
            ...handoff,
            macRelaunch: { ...macRelaunch, deferred: true },
          })
          await (options.startMacReopen ?? startMacReopen)(pid, macRelaunch.bundle, {
            path: updateHandoffPath(options.userDataDir),
            startedAt,
          })
          return { action: 'defer-exit', toVersion, reason: 'shipit-running' }
        }
      } catch {
        // If the probe, receipt write or helper launch fails, keep this instance open.
      }
    }
    return { action: 'continue', clearHandoff: true, missedUpdate: toVersion }
  }
  if (platform !== 'win32' || !handoff) {
    return { action: 'continue', clearHandoff: false }
  }

  const now = options.now ?? Date.now()
  const targetCmp = compareVersions(currentVersion, handoff.toVersion)
  if (!(targetCmp < 0)) {
    // Current process is already the target version (or newer); keep the handoff file intact for
    // `markRunning()` to consume when suppressing any stale prior-version running marker.
    return { action: 'continue', clearHandoff: false }
  }

  if (!isHandoffWithinWindow(handoff, now, ACTIVE_INSTALL_GUARD_WINDOW_MS)) {
    const expired = !isHandoffWithinWindow(handoff, now, UPDATE_HANDOFF_TTL_MS)
    return { action: 'continue', clearHandoff: expired }
  }

  const checkPid = options.isPidAlive ?? isProcessAlive
  if (handoff.installerPid !== null) {
    if (checkPid(handoff.installerPid)) {
      return {
        action: 'defer-exit',
        toVersion: handoff.toVersion,
        reason: 'installer-pid-alive',
      }
    }
    // Direct installer PID already exited; do not block reopening the app.
    return { action: 'continue', clearHandoff: true }
  }

  if (handoff.installerName) {
    const probeImage = options.isImageRunning ?? isWindowsProcessImageRunning
    const running = await probeImage(handoff.installerName).catch(() => null)
    if (running === true) {
      return {
        action: 'defer-exit',
        toVersion: handoff.toVersion,
        reason: 'installer-image-running',
      }
    }
    if (running === false) {
      // Confirmed installer is no longer running (cancelled or failed); clear stale handoff.
      return { action: 'continue', clearHandoff: true }
    }
    // Probe unavailable: keep handoff intact so the upgraded version still suppresses any stale
    // sentinel if NSIS kills this process, without locking out startup.
    return { action: 'continue', clearHandoff: false }
  }

  return { action: 'continue', clearHandoff: false }
}
