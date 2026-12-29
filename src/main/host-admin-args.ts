import { stat } from 'node:fs/promises'
import path from 'node:path'
import type { AgentStatus } from '@shared/agent-host'
import type { Platform } from '@shared/platform'
import type { PortErrorCode } from '@shared/port-rpc'
import { DEVICE_ID, normalizeDeviceName } from '@shared/remote/device'
import type { HarnessId } from '@shared/thread'
import { isDesktopAppBinary } from '../agent-host/desktop-app-binary'
import { isAbsolutePath } from '../agent-host/paths'
import { isExecutableFile, type ExecutableFileOptions } from './executable'
import { t } from './i18n'

// Windows extended-length paths go up to 32,767 characters.
const PATH_CHARS = 32_767

/** A call refused with the code its caller is answered, such as `invalid_params`. */
export class AdminError extends Error {
  constructor(
    readonly code: PortErrorCode,
    message: string,
  ) {
    super(message)
    this.name = 'AdminError'
  }
}

export const invalid = (message: string): AdminError => new AdminError('invalid_params', message)

/** A paired device's id: untrusted input from a window or a device. */
export function deviceIdArg(value: unknown): string {
  if (typeof value !== 'string' || !DEVICE_ID.test(value)) throw invalid('Not a device id')
  return value
}

/** A device's name as the owner typed it, cleaned up as the remote host keeps it. */
export function deviceName(value: unknown): string {
  const name = normalizeDeviceName(value)
  if (!name) throw invalid(t('hostAdmin.deviceNeedsName'))
  return name
}

export function pairingCode(value: unknown): number {
  if (!Number.isSafeInteger(value)) throw invalid('A pairing code id must be an integer')
  return value as number
}

/** A program the host may run, as a dialog picked it or a device typed it; refused otherwise. */
export async function runnableProgram(
  file: string,
  platform: Platform,
  options?: ExecutableFileOptions,
): Promise<string> {
  if (!(await isExecutableFile(file, platform, options))) {
    throw invalid(t('hostAdmin.notProgram', { path: file }))
  }
  if (await isDesktopAppBinary(file, platform)) {
    throw invalid(t('hostAdmin.desktopAppProgram', { path: file }))
  }
  return file
}

/** The program the agent host found on PATH for a harness whose picked one is gone, if any. */
export function foundProgram(
  statuses: readonly Pick<AgentStatus, 'harnessId' | 'reason'>[],
  harnessId: HarnessId,
): string | null {
  const reason = statuses.find((status) => status.harnessId === harnessId)?.reason
  return (reason?.kind === 'cannot-run' && reason.missing?.found) || null
}

/** An absolute path on the host as a device typed it, normalized. */
export function typedPath(value: unknown, key: string, platform: Platform): string {
  if (typeof value !== 'string' || value.length === 0 || value.length > PATH_CHARS) {
    throw invalid(`${key} must be a path of 1 to ${PATH_CHARS} characters`)
  }
  if (value.includes('\0')) throw invalid(`${key} must not contain a NUL character`)
  if (!isAbsolutePath(value, platform)) throw invalid(`${key} must be an absolute path`)
  return (platform === 'win32' ? path.win32 : path.posix).resolve(value)
}

export async function isDirectory(folder: string): Promise<boolean> {
  try {
    return (await stat(folder)).isDirectory()
  } catch {
    return false
  }
}

export function fields(params: unknown): Record<string, unknown> {
  if (typeof params !== 'object' || params === null || Array.isArray(params)) {
    throw invalid('params must be an object')
  }
  return params as Record<string, unknown>
}

export function updateRequestId(value: unknown): string {
  if (typeof value !== 'string' || !value.trim() || value.length > 128) {
    throw invalid('"requestId" must be a non-empty string')
  }
  return value
}
