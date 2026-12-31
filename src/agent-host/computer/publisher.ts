// Reads verified Windows Authenticode publisher identities for Computer use approval binding.
// Runs only on Windows hosts, passes target paths via environment variables (never interpolated),
// caches results by file stat signature, and distinguishes an unavailable probe from an unsigned file.

import { execFile as nodeExecFile, type ExecFileOptions } from 'node:child_process'
import { stat } from 'node:fs/promises'
import {
  matchesComputerAppGrant,
  normalizeComputerAppPublisher,
  type ComputerApp,
} from '@shared/computer-use'
import type { Platform } from '@shared/platform'
import { powerShellScriptArgs } from '@shared/windows-shell'
import { resolveWindowsPowerShellPath } from '../load/windows-network'

const SIGNATURE_PROBE_TIMEOUT_MS = 8_000
const PUBLISHER_CACHE_LIMIT = 128
const MAX_BUFFER_BYTES = 64 * 1024
const SIGNATURE_TARGET_ENV = 'YUYU_AUTHENTICODE_TARGET'

const WINDOWS_AUTHENTICODE_SCRIPT = [
  "$ProgressPreference = 'SilentlyContinue'",
  "$ErrorActionPreference = 'Stop'",
  `$target = $env:${SIGNATURE_TARGET_ENV}`,
  'if (-not $target) { exit 0 }',
  '$sig = Get-AuthenticodeSignature -LiteralPath $target',
  "if (-not $sig -or $sig.Status -eq 'UnknownError') { exit 1 }",
  "if ($sig -and $sig.Status -eq 'Valid' -and $sig.SignerCertificate -and $sig.SignerCertificate.Subject) {",
  '  [Console]::WriteLine($sig.SignerCertificate.Subject)',
  '}',
].join('\n')

export type PublisherExecFile = (
  file: string,
  args: readonly string[],
  options: ExecFileOptions,
) => Promise<{ stdout: string; stderr: string }>

export interface ReadPublisherOptions {
  env?: NodeJS.ProcessEnv
  timeoutMs?: number
  hostPlatform?: NodeJS.Platform
  execFile?: PublisherExecFile
}

function defaultExecFile(
  file: string,
  args: readonly string[],
  options: ExecFileOptions,
): Promise<{ stdout: string; stderr: string }> {
  return new Promise((resolve, reject) => {
    nodeExecFile(file, args, options, (error, stdout, stderr) => {
      if (error) {
        reject(error)
        return
      }
      resolve({ stdout: String(stdout ?? ''), stderr: String(stderr ?? '') })
    })
  })
}

/** Parses and normalizes the subject line returned by `Get-AuthenticodeSignature`. */
export function parseAuthenticodePublisher(stdout: string): string | null {
  const line = stdout
    .split(/\r?\n/)
    .map((part) => part.trim())
    .find((part) => part.length > 0)
  if (!line) return null
  const normalized = normalizeComputerAppPublisher(line)
  return normalized ? `authenticode:${normalized}` : null
}

// Only a local probe may record an unavailable result. Keep it out of persisted grants.
const unavailable = new WeakSet<ComputerApp>()
export type Publisher = string | null | undefined

export function noteUnavailablePublisher(app: ComputerApp): void {
  unavailable.add(app)
}

export function matchesInstalledApp(grant: ComputerApp, app: ComputerApp): boolean {
  if (grant.publisher && grant.installRoot && app.installRoot && unavailable.has(app)) {
    return matchesComputerAppGrant({ id: grant.id, installRoot: grant.installRoot }, app)
  }
  return matchesComputerAppGrant(grant, app)
}

/** A verified signer, null for an unsigned or invalid signature, undefined for a failed probe. */
export async function readWindowsAuthenticodePublisher(
  launchPath: string,
  platform: Platform = process.platform as Platform,
  options: ReadPublisherOptions = {},
): Promise<Publisher> {
  const target = launchPath.trim()
  if (!target || platform !== 'win32') return null
  const hostPlatform = options.hostPlatform ?? process.platform
  if (!options.execFile && hostPlatform !== 'win32') return undefined

  const env = options.env ?? process.env
  const execFileFn = options.execFile ?? defaultExecFile
  const timeout = options.timeoutMs ?? SIGNATURE_PROBE_TIMEOUT_MS
  const execOptions: ExecFileOptions = {
    timeout,
    windowsHide: true,
    maxBuffer: MAX_BUFFER_BYTES,
    env: { ...env, [SIGNATURE_TARGET_ENV]: target },
  }
  try {
    const { stdout } = await execFileFn(
      resolveWindowsPowerShellPath(env),
      powerShellScriptArgs(WINDOWS_AUTHENTICODE_SCRIPT),
      execOptions,
    )
    return parseAuthenticodePublisher(stdout)
  } catch {
    return undefined
  }
}

/** Builds a stat-versioned cache around publisher signature probes. */
export function createPublisherCache(
  probe: (launchPath: string, platform: Platform) => Promise<Publisher> = (p, platform) =>
    readWindowsAuthenticodePublisher(p, platform),
  statFile: (path: string) => Promise<{ mtimeMs: number; size: number }> = (p) => stat(p),
): (launchPath: string, platform: Platform) => Promise<Publisher> {
  const cache = new Map<string, { version: string; result: Promise<Publisher> }>()
  return async (launchPath, platform) => {
    const trimmed = launchPath.trim()
    if (!trimmed || platform !== 'win32') return null
    const key = trimmed.toLowerCase()
    let version = ''
    try {
      const info = await statFile(trimmed)
      version = [info.mtimeMs, info.size].join('/')
    } catch {
      // Reuse the path's first result while metadata is unavailable.
    }
    const known = cache.get(key)
    if (known) cache.delete(key)
    if (known && (!version || known.version === version)) {
      cache.set(key, known)
      return known.result
    }
    const result = Promise.resolve()
      .then(() => probe(trimmed, platform))
      .catch(() => undefined)
    cache.set(key, { version, result })
    if (cache.size > PUBLISHER_CACHE_LIMIT) {
      const oldest = cache.keys().next().value
      if (oldest !== undefined) cache.delete(oldest)
    }
    return result
  }
}
