// Loads and validates `sync/config.json`, quarantining corrupt or incompatible files and falling
// back to fail-safe security policies so damaged configuration never relaxes sync protections.

import { constants } from 'node:fs'
import { lstat, open, readdir, rename, rm } from 'node:fs/promises'
import { basename, dirname, join } from 'node:path'
import {
  CONFIG_SYNC_CORE_DOMAINS,
  CONFIG_SYNC_OPTIONAL_KEYS,
  OFFICIAL_SYNC_BACKEND_ID,
  type ConfigSyncCoreDomain,
  type SyncOptionalDomains,
} from '@shared/config-sync'
import { writeFileAtomic } from '../json-file'

export const CONFIG_FILE_VERSION = 1
export const CONFIG_FILE_MODE = 0o600

export const DEFAULT_CORE_DOMAINS: Record<ConfigSyncCoreDomain, boolean> = {
  settings: true,
  themes: true,
  skills: true,
  mcp: true,
  workflows: true,
  'commands-roles': true,
  plugins: true,
  memory: true,
  secrets: false,
  'hosts-network': true,
  'tasks-board': true,
  'client-prefs': true,
}

export const DEFAULT_SERVICE_OPTIONAL_DOMAINS: SyncOptionalDomains = {
  botPersonas: true,
  routines: true,
  sshBookmarks: true,
  modelProviders: true,
}

export interface PersistedSyncConfig {
  version: 1
  enabled: boolean
  resumeAfterReset?: boolean
  coreDomains: Record<ConfigSyncCoreDomain, boolean>
  optionalDomains: SyncOptionalDomains
  botPersonasBackupOnly: boolean
  relayPushEnabled: boolean
  autoTrustPairedKeyHandoff: boolean
  requireExecutableGate: boolean
  backendId: string
  lastKeyVerifiedAt: number | null
}

export interface SyncConfigLog {
  warn(message: string): void
  error(message: string, error?: unknown): void
}

export type SyncConfigLoadResult =
  | { kind: 'missing'; config: PersistedSyncConfig }
  | { kind: 'ok'; config: PersistedSyncConfig; source: string }
  | { kind: 'failed'; reason: string }
  | {
      kind: 'quarantined'
      config: PersistedSyncConfig
      backupPath: string
      reason: string
      notice: string
    }
  | {
      kind: 'corrupt-unquarantined'
      config: PersistedSyncConfig
      reason: string
      notice: string
    }

export function defaultPersistedConfig(): PersistedSyncConfig {
  return {
    version: CONFIG_FILE_VERSION,
    enabled: false,
    coreDomains: { ...DEFAULT_CORE_DOMAINS },
    optionalDomains: { ...DEFAULT_SERVICE_OPTIONAL_DOMAINS },
    botPersonasBackupOnly: false,
    relayPushEnabled: true,
    autoTrustPairedKeyHandoff: true,
    requireExecutableGate: false,
    backendId: OFFICIAL_SYNC_BACKEND_ID,
    lastKeyVerifiedAt: null,
  }
}

/**
 * Fail-closed security posture used whenever `sync/config.json` is corrupt, has an unsupported
 * schema version, or still awaits reconfiguration after a quarantine backup.
 */
export function failSafePersistedConfig(): PersistedSyncConfig {
  return {
    version: CONFIG_FILE_VERSION,
    enabled: false,
    coreDomains: {
      settings: false,
      themes: false,
      skills: false,
      mcp: false,
      workflows: false,
      'commands-roles': false,
      plugins: false,
      memory: false,
      secrets: false,
      'hosts-network': false,
      'tasks-board': false,
      'client-prefs': false,
    },
    optionalDomains: {
      botPersonas: false,
      routines: false,
      sshBookmarks: false,
      modelProviders: false,
    },
    botPersonasBackupOnly: true,
    relayPushEnabled: false,
    autoTrustPairedKeyHandoff: false,
    requireExecutableGate: true,
    backendId: OFFICIAL_SYNC_BACKEND_ID,
    lastKeyVerifiedAt: null,
  }
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
}

function parseCoreDomains(raw: unknown): Record<ConfigSyncCoreDomain, boolean> {
  const out = { ...DEFAULT_CORE_DOMAINS }
  if (!isRecord(raw)) return out
  for (const domain of CONFIG_SYNC_CORE_DOMAINS) {
    if (typeof raw[domain] === 'boolean') out[domain] = raw[domain]
  }
  return out
}

function parseOptionalDomains(raw: unknown): SyncOptionalDomains {
  const out = { ...DEFAULT_SERVICE_OPTIONAL_DOMAINS }
  if (!isRecord(raw)) return out
  for (const key of CONFIG_SYNC_OPTIONAL_KEYS) {
    if (typeof raw[key] === 'boolean') out[key] = raw[key]
  }
  return out
}

/** Validates a parsed JSON value from `sync/config.json` against the supported schema version. */
export function parsePersistedSyncConfig(
  raw: unknown,
): { ok: true; config: PersistedSyncConfig } | { ok: false; reason: string } {
  if (!isRecord(raw)) {
    return { ok: false, reason: 'expected a JSON object' }
  }
  if (raw.version !== CONFIG_FILE_VERSION) {
    const found =
      raw.version === undefined
        ? 'missing'
        : typeof raw.version === 'number'
          ? String(raw.version)
          : typeof raw.version
    return {
      ok: false,
      reason: `unsupported schema version ${found} (expected ${CONFIG_FILE_VERSION})`,
    }
  }
  for (const key of [
    'enabled',
    'autoTrustPairedKeyHandoff',
    'relayPushEnabled',
    'requireExecutableGate',
    'botPersonasBackupOnly',
  ]) {
    if (key in raw && typeof raw[key] !== 'boolean')
      return { ok: false, reason: 'invalid sync policy' }
  }
  for (const key of ['coreDomains', 'optionalDomains']) {
    if (
      key in raw &&
      (!isRecord(raw[key]) || Object.values(raw[key]).some((value) => typeof value !== 'boolean'))
    ) {
      return { ok: false, reason: 'invalid sync domains' }
    }
  }
  return {
    ok: true,
    config: {
      version: CONFIG_FILE_VERSION,
      enabled: raw.enabled === true,
      ...(raw.resumeAfterReset === true && raw.enabled === false ? { resumeAfterReset: true } : {}),
      coreDomains: parseCoreDomains(raw.coreDomains),
      optionalDomains: parseOptionalDomains(raw.optionalDomains),
      botPersonasBackupOnly: raw.botPersonasBackupOnly === true,
      relayPushEnabled: raw.relayPushEnabled !== false,
      autoTrustPairedKeyHandoff: raw.autoTrustPairedKeyHandoff !== false,
      requireExecutableGate: raw.requireExecutableGate === true,
      backendId:
        typeof raw.backendId === 'string' && raw.backendId.length > 0
          ? raw.backendId
          : OFFICIAL_SYNC_BACKEND_ID,
      lastKeyVerifiedAt:
        typeof raw.lastKeyVerifiedAt === 'number' && Number.isFinite(raw.lastKeyVerifiedAt)
          ? raw.lastKeyVerifiedAt
          : null,
    },
  }
}

async function latestQuarantinedConfig(configPath: string): Promise<string | null> {
  const dir = dirname(configPath)
  try {
    const names = await readdir(dir)
    const backups = names
      .filter((name) => name.startsWith('config.corrupt-') && name.endsWith('.json'))
      .sort()
    const latest = backups.at(-1)
    return latest ? join(dir, latest) : null
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === 'ENOENT') return null
    throw error
  }
}

// Only the per-account preferences use this limit. Synced content has its own storage.
const MAX_CONFIG_BYTES = 1024 * 1024

async function readConfigText(file: string): Promise<string | null> {
  for (const dir of [dirname(dirname(file)), dirname(file)]) {
    const info = await lstat(dir).catch(missing)
    if (!info) return null
    if (!info.isDirectory()) throw new Error('Expected a sync directory')
  }
  const before = await lstat(file).catch(missing)
  if (!before) return null
  if (!before.isFile() || before.nlink !== 1 || before.size > MAX_CONFIG_BYTES) {
    throw new Error('Expected a regular sync configuration file within the size limit')
  }
  const handle = await open(
    file,
    constants.O_RDONLY | (constants.O_NOFOLLOW ?? 0) | (constants.O_NONBLOCK ?? 0),
  )
  try {
    const current = await handle.stat()
    if (!current.isFile() || current.dev !== before.dev || current.ino !== before.ino) {
      throw new Error('Sync configuration changed while opening')
    }
    const bytes = Buffer.alloc(before.size + 1)
    let count = 0
    while (count < bytes.length) {
      const { bytesRead } = await handle.read(bytes, count, bytes.length - count, count)
      if (!bytesRead) break
      count += bytesRead
    }
    const after = await handle.stat()
    if (
      count !== before.size ||
      after.mtimeMs !== before.mtimeMs ||
      after.ctimeMs !== before.ctimeMs
    ) {
      throw new Error('Sync configuration changed while reading')
    }
    return new TextDecoder('utf-8', { fatal: true, ignoreBOM: true }).decode(
      bytes.subarray(0, count),
    )
  } finally {
    await handle.close()
  }
}

function missing(error: NodeJS.ErrnoException): null {
  if (error.code === 'ENOENT') return null
  throw error
}

export async function writeSyncConfigFile(
  file: string,
  text: string,
  source: string | null,
): Promise<void> {
  if (Buffer.byteLength(text) > MAX_CONFIG_BYTES || (await readConfigText(file)) !== source) {
    throw new Error('Sync configuration changed or exceeded the size limit')
  }
  await writeFileAtomic(file, text, CONFIG_FILE_MODE)
}

async function quarantineConfig(file: string, now = Date.now()): Promise<string> {
  const target = join(dirname(file), 'config.corrupt-' + now + '.json')
  const reservation = await open(target, 'wx', CONFIG_FILE_MODE)
  await reservation.close()
  try {
    await rename(file, target)
    return target
  } catch (error) {
    await rm(target, { force: true })
    throw error
  }
}

/**
 * Loads `sync/config.json`. Corrupt JSON or unsupported schema versions are logged, moved aside
 * to `config.corrupt-<timestamp>.json`, and replaced in memory with fail-safe policies without
 * creating or overwriting `sync/config.json`.
 */
export async function loadSyncConfigFile(
  configPath: string,
  options: {
    now: () => number
    log: SyncConfigLog
    quarantine?: (path: string, now?: number) => Promise<string>
  },
): Promise<SyncConfigLoadResult> {
  let source: string | null
  let existingBackup: string | null = null
  for (let attempt = 0; ; attempt++) {
    try {
      source = await readConfigText(configPath)
      if (source === null) existingBackup = await latestQuarantinedConfig(configPath)
      break
    } catch (error) {
      if (attempt === 5) return { kind: 'failed', reason: (error as Error).message }
      await new Promise((resolve) => setTimeout(resolve, 50 * (attempt + 1)))
    }
  }
  if (source === null) {
    if (existingBackup) {
      const backupName = basename(existingBackup)
      const notice =
        `sync/config.json was previously quarantined to ${backupName}; ` +
        'sync remains paused with fail-safe security policies until reconfigured.'
      options.log.warn(notice)
      return {
        kind: 'quarantined',
        config: failSafePersistedConfig(),
        backupPath: existingBackup,
        reason: 'previous config quarantined',
        notice,
      }
    }
    return { kind: 'missing', config: defaultPersistedConfig() }
  }

  let problemReason: string
  try {
    const parsed = parsePersistedSyncConfig(JSON.parse(source))
    if (parsed.ok) return { kind: 'ok', config: parsed.config, source }
    problemReason = parsed.reason
  } catch {
    problemReason = 'Invalid JSON'
  }

  options.log.warn(
    `sync/config.json is invalid (${problemReason}); pausing sync with fail-safe security policies`,
  )
  const quarantine = options.quarantine ?? quarantineConfig
  try {
    if ((await readConfigText(configPath)) !== source) throw new Error('Sync configuration changed')
    const backupPath = await quarantine(configPath, options.now())
    options.log.warn(`Moved invalid sync/config.json to ${backupPath}`)
    return {
      kind: 'quarantined',
      config: failSafePersistedConfig(),
      backupPath,
      reason: problemReason,
      notice:
        `sync/config.json was invalid (${problemReason}) and moved to ${basename(backupPath)}; ` +
        'sync was paused with fail-safe security policies until reconfigured.',
    }
  } catch (error) {
    options.log.error('Could not move invalid sync/config.json aside', error)
    return {
      kind: 'corrupt-unquarantined',
      config: failSafePersistedConfig(),
      reason: problemReason,
      notice:
        `sync/config.json is invalid (${problemReason}) and could not be backed up; ` +
        'sync is paused with fail-safe security policies and changes cannot be saved.',
    }
  }
}
