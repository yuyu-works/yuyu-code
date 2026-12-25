// Locks the OS screen when `remoteDesktop.autoLockOnDisconnect` is enabled, and reads whether it is
// locked.

import { execFile } from 'node:child_process'
import { promisify } from 'node:util'

const execFileAsync = promisify(execFile)

export type ScreenLocker = () => Promise<boolean> | boolean

const MACOS_CG_SESSION =
  '/System/Library/CoreServices/Menu Extras/User.menu/Contents/Resources/CGSession'

/**
 * Whether the Mac's screen is locked now. Electron's `getSystemIdleState` only knows of a lock that
 * happened while it was watching, and the computer is often locked long before a viewer connects.
 * Null when the system gives no answer.
 */
export async function isMacScreenLocked(): Promise<boolean | null> {
  try {
    const { stdout } = await execFileAsync('/usr/sbin/ioreg', ['-n', 'Root', '-d1', '-a'], {
      timeout: 2_000,
      maxBuffer: 8 * 1024 * 1024,
    })
    const locked = /<key>IOConsoleLocked<\/key>\s*<(true|false)\/>/.exec(stdout)?.[1]
    return locked === undefined ? null : locked === 'true'
  } catch {
    return null
  }
}

/** Locks the local operating system screen; never throws on unsupported or headless environments. */
export async function lockHostScreen(
  platform: NodeJS.Platform = process.platform,
): Promise<boolean> {
  if (platform === 'darwin') {
    try {
      await execFileAsync(MACOS_CG_SESSION, ['-suspend'], { timeout: 5_000 })
      return true
    } catch {
      try {
        await execFileAsync('/usr/bin/pmset', ['displaysleepnow'], { timeout: 5_000 })
        return true
      } catch {
        return false
      }
    }
  }
  if (platform === 'win32') {
    try {
      await execFileAsync('rundll32.exe', ['user32.dll,LockWorkStation'], { timeout: 5_000 })
      return true
    } catch {
      return false
    }
  }
  if (platform === 'linux') {
    try {
      await execFileAsync('loginctl', ['lock-session'], { timeout: 5_000 })
      return true
    } catch {
      return false
    }
  }
  return false
}

export interface ScreenLockFlags {
  screenLocked: boolean
  suspended: boolean
  /** When the OS said that it locks, by `performance.now()`. */
  lockedAt?: number
}

/** How long after the OS said that it locks its answers may still be from before that. */
export const LOCK_SETTLE_MS = 5_000

/**
 * Combines local power-monitor flags with a live OS lock check. While suspended, and just after the
 * OS said that it locks, the machine is always treated as locked; otherwise a live OS answer
 * overrides a stale `screenLocked` flag, and the flag is only used as a fallback when the OS cannot
 * answer.
 */
export async function resolveScreenLocked(
  flags: ScreenLockFlags,
  querySystem: () => Promise<boolean | null>,
): Promise<boolean | null> {
  const { screenLocked, suspended, lockedAt = -Infinity } = flags
  if (suspended || (screenLocked && performance.now() - lockedAt < LOCK_SETTLE_MS)) return true
  const locked = await querySystem().catch(() => null)
  return locked ?? (screenLocked ? true : null)
}
