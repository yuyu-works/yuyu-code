import { homedir, userInfo } from 'node:os'
import { join, resolve, sep } from 'node:path'
import type { CommandLine } from 'electron'
import { DEV_DATA_FOLDER as YUYU_DEV_DATA_FOLDER } from '@shared/yuyu/brand'

/** The folder beside the installed app's own that unpackaged runs use. */
export const DEV_DATA_FOLDER = YUYU_DEV_DATA_FOLDER

export interface UserDataInput {
  isPackaged: boolean
  /** The value of Electron's `--user-data-dir` switch; empty when it has none. */
  switchValue: string
  /** `app.getPath('appData')`. */
  appData: string
  /** The development data directory override, if set. */
  override: string | undefined
  /** Where a relative `override` is resolved from. */
  cwd: string
}

/**
 * The data folder an unpackaged run must switch to, or null to keep Electron's default. The
 * switch always wins, and a packaged build ignores the variable, so that nothing inherited from a
 * shell can move an installed app's data. A switch without a value, as in `--user-data-dir /tmp/x`
 * or `--user-data-dir=` from an unset variable, is ignored by Electron and so does not count.
 */
export function devUserDataPath(input: UserDataInput): string | null {
  if (input.isPackaged || input.switchValue.trim()) return null
  const override = input.override?.trim()
  return override ? resolve(input.cwd, override) : join(input.appData, DEV_DATA_FOLDER)
}

interface MacKeychainInput {
  isPackaged: boolean
  isolatedData: string | undefined
  userData: string
  home?: string
  systemHome?: string
}

// Both macOS storage backends in Electron 44 read this switch on first use. Strip an
// explicit switch too: Chromium's test key must never protect a real profile.
export function configureMacKeychain(
  commandLine: Pick<CommandLine, 'appendSwitch' | 'removeSwitch'>,
  input: MacKeychainInput,
): boolean {
  const option = 'use-mock-keychain'
  commandLine.removeSwitch(option)
  if (input.isPackaged) return true

  const data = resolve(input.userData)
  if (input.isolatedData) {
    if (data !== resolve(input.isolatedData)) return false
  } else {
    // Older screenshot scripts redirect HOME. Don't switch an unrelated, persistent
    // profile to a different key if the script also supplied a data directory.
    const home = resolve(input.home ?? homedir())
    if (home === resolve(input.systemHome ?? userInfo().homedir)) return true
    if (data !== home && !data.startsWith(home + sep)) return false
  }
  commandLine.appendSwitch(option)
  return true
}
