import { createHash, randomInt } from 'node:crypto'
import { readFile, stat } from 'node:fs/promises'
import { dirname, join } from 'node:path'
import { isDeepStrictEqual } from 'node:util'
import { PRODUCT_NAME } from '@shared/yuyu/brand-text'
import { noteStamp, stamped, stampOf } from '@shared/file-stamp'
import { sameComputerAppId } from '@shared/computer-use'
import {
  FIGMA_LOCAL_MCP_URL,
  FIGMA_MCP_ID,
  FIGMA_REMOTE_MCP_URL,
  type MarketServer,
} from '@shared/marketplace'
import {
  DEFAULT_SETTINGS,
  type AddedAgent,
  type OwnRelayConfig,
  type OwnRelaySettings,
  type RelayRoutingMode,
  type SettingsFile,
} from '@shared/settings'
import type { DirectListen } from '@shared/remote/listen'
import { LEGACY_DEFAULT_STARTED_LIMITS } from '@shared/started-sessions'
import { HARNESS_IDS, isHarnessId, type AgentId, type HarnessId } from '@shared/thread'
import { isRetiredHarness } from '@shared/agents'
import type { Platform } from '@shared/platform'
import { newMoves, type ProjectFolderMove } from '@shared/project-move'
import { movePath } from '../agent-host/project-move/rule'
import { marketplaceAfter } from '../agent-host/project-move/settings'
import { parseSessionsFile, parseRoutinesFile } from '../agent-host/storage'
import { withFileLock } from './atomic-write'
import {
  mergeRemovedProjects,
  readRemovedProjects,
  updateRemovedProjects,
  withRemovedProjects,
  type RemovedProjects,
} from './removed-market-projects'
import {
  JsonFileWriter,
  quarantineFile,
  readJsonFile,
  stripUtf8Bom,
  writeFileAtomic,
  type JsonFileFlushOptions,
} from './json-file'
import { createLogger } from './log'
import { t } from './i18n'
import { UNINSTALL_HOLD_MS, type MarketKeys } from './market-keys'
import { transferMcpUndo } from './yuyu/mcp-undo'
import { noteUnread } from './unread-files'
import {
  directListenFile,
  directListenPath,
  readDirectListen,
  saysWhereToListen,
} from './direct-listen-file'
import {
  isCorruptRemoteDesktopShortcuts,
  REMOTE_DESKTOP_SHORTCUTS_BACKUP,
} from './settings-schema-remote-desktop'
import {
  changedSections,
  mergeSettings,
  type MergeOptions,
  parseSettingsFile,
  SETTINGS_VERSION,
  SettingsError,
  type SettingsSection,
  validateSettingsPatch,
  withAddedAgent,
  withFirstStart,
  withUsedAgent,
  withAgentBinary,
  withAgentColor,
  withAgentSharedConfig,
  withDirectPort,
  withMovedAgent,
  withoutAgent,
  withRenamedAgent,
  withAllowedComputerApp,
  withConfirmedServer,
  withInboxDir,
  withShellPath,
  withOwnRelay,
  withAddedOwnRelay,
  withUpdatedOwnRelay,
  withoutOwnRelay,
  withRelayOrder,
  withRelayMode,
} from './settings-schema'
import { PORTABLE_SETTINGS_KEYS, PORTABLE_SETTINGS_SECTIONS } from './sync/provider'
import {
  discardInvalidChoices,
  isAwaited,
  noteLostFiles,
  noteSetAside,
  rememberSettings,
  savedChoices,
} from './sync/synced-files'

const log = createLogger('settings')

/** A port from the dynamic range, which no service registers, for direct connections. */
function randomDirectPort(): number {
  return randomInt(49152, 65536)
}

interface SettingsDiskFingerprint {
  exists: boolean
  mtimeMs: number
  size: number
  hash: string
  identity?: string
}

const MISSING_DISK_FINGERPRINT: SettingsDiskFingerprint = {
  exists: false,
  mtimeMs: 0,
  size: 0,
  hash: '',
}

type SettingsDiskRead =
  | { kind: 'missing'; fingerprint: SettingsDiskFingerprint }
  | { kind: 'ok'; value: unknown; fingerprint: SettingsDiskFingerprint }
  | { kind: 'unreadable'; reason: string; fingerprint: SettingsDiskFingerprint }
  | { kind: 'failed'; reason: string }

const DISK_READ_RETRY_MS = [50, 100, 150, 300, 400]

function hashSettingsText(text: string): string {
  return createHash('sha256').update(text, 'utf8').digest('hex')
}

function nonRetryableSettingsError(message: string): SettingsError {
  return Object.assign(new SettingsError(message), { retryable: false })
}

async function readSettingsDiskState(filePath: string): Promise<SettingsDiskRead> {
  let text: string
  let identity: string
  let mtimeMs: number
  let size: number
  for (let attempt = 0; ; attempt++) {
    try {
      const [info, content] = await Promise.all([stat(filePath), readFile(filePath, 'utf8')])
      identity = fileIdentity(info)
      text = content
      mtimeMs = info.mtimeMs
      size = info.size
      break
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code === 'ENOENT') {
        return { kind: 'missing', fingerprint: MISSING_DISK_FINGERPRINT }
      }
      const wait = DISK_READ_RETRY_MS[attempt]
      if (wait === undefined) return { kind: 'failed', reason: (error as Error).message }
      await new Promise((resolve) => setTimeout(resolve, wait))
    }
  }
  const fingerprint: SettingsDiskFingerprint = {
    exists: true,
    mtimeMs,
    size,
    hash: hashSettingsText(text),
    identity,
  }
  let value: unknown
  try {
    value = JSON.parse(stripUtf8Bom(text))
  } catch {
    return {
      kind: 'unreadable',
      reason: 'Invalid JSON',
      fingerprint,
    }
  }
  noteStamp(filePath, value)
  await keepQuickReply(filePath, value)
  return { kind: 'ok', value, fingerprint }
}

function fileIdentity(info: { dev: number; ino: number; birthtimeMs: number }): string {
  return [info.dev, info.ino, info.birthtimeMs].join('/')
}

// 0.2.17 drops unknown fields on every save, even for unrelated edits. Only carry quick reply
// across a later rewrite that kept its legacy value. Never restore other preferences this way.
async function keepQuickReply(path: string, raw: unknown): Promise<void> {
  if (!isRecord(raw) || raw.version !== 1 || !isRecord(raw.general) || !stampOf(raw)) return
  const general = raw.general
  if (general.runningSend !== 'queue' || Object.hasOwn(general, 'runningSendChoice')) return
  const saved = await readJsonFile(join(dirname(path), 'settings.preferences.json'))
  if (saved.kind !== 'ok' || !isRecord(saved.value)) return
  const { preferences } = saved.value
  const previous = stampOf(saved.value)
  if (previous <= 0 || previous >= stampOf(raw) || !isRecord(preferences)) return
  const before = preferences.general
  if (
    isRecord(before) &&
    before.runningSend === general.runningSend &&
    before.runningSendChoice === 'quickReply'
  ) {
    general.runningSendChoice = 'quickReply'
  }
}

// Only the user's portable preferences, never credentials, permissions, commands or relay keys.
// Filter again on read so a recovery file cannot supply arbitrary sections or executable paths.
function preferenceCopy(raw: unknown): Record<string, unknown> {
  const copy: Record<string, unknown> = { version: SETTINGS_VERSION }
  if (!isRecord(raw)) return copy
  for (const key of CHOICES) {
    const [section, field, extra] = key.split('.')
    if (!section || !field || extra) continue
    if (
      !['general', 'appearance', 'thread', 'terminal', 'notifications', 'usage'].includes(section)
    )
      continue
    const source = raw[section]
    if (!isRecord(source) || !Object.hasOwn(source, field)) continue
    const target = (copy[section] ??= {}) as Record<string, unknown>
    target[field] = source[field]
    if (key === 'general.runningSend' && source.runningSendChoice === 'quickReply') {
      target.runningSendChoice = 'quickReply'
    }
  }
  return copy
}

async function readPreferenceCopy(path: string, identity?: string): Promise<unknown> {
  if (!identity) return null
  const backup = await readJsonFile(join(dirname(path), 'settings.preferences.json'))
  if (backup.kind !== 'ok' || !isRecord(backup.value) || backup.value.identity !== identity)
    return null
  const copy = preferenceCopy(backup.value.preferences)
  return parseSettingsFile(copy).problems.length === 0 ? copy : null
}

async function recordSettingsWrite(
  filePath: string,
  payload: string,
): Promise<SettingsDiskFingerprint> {
  const hash = hashSettingsText(payload)
  try {
    const info = await stat(filePath)
    const identity = fileIdentity(info)
    const raw = JSON.parse(payload)
    const preferences = preferenceCopy(raw)
    await writeFileAtomic(
      join(dirname(filePath), 'settings.preferences.json'),
      JSON.stringify({ identity, savedAt: stampOf(raw), preferences }) + '\n',
      0o600,
    ).catch((error) => log.warn('Could not save the local preference copy', error))
    return { exists: true, mtimeMs: info.mtimeMs, size: info.size, hash, identity }
  } catch {
    return { exists: true, mtimeMs: 0, size: Buffer.byteLength(payload, 'utf8'), hash }
  }
}

function isDiskUnchanged(read: SettingsDiskRead, expected: SettingsDiskFingerprint): boolean {
  if (read.kind === 'missing') return !expected.exists
  if (read.kind !== 'ok') return false
  return expected.exists && read.fingerprint.hash === expected.hash
}

/**
 * Three-way field-level merge of settings objects: fields unchanged from `base` in `local` keep
 * `disk` (preserving external edits), while fields modified in `local` overwrite only those keys.
 */
function mergeThreeWayValue(base: unknown, local: unknown, disk: unknown): unknown {
  if (isDeepStrictEqual(base, local)) return structuredClone(disk)
  if (isDeepStrictEqual(base, disk)) return structuredClone(local)
  if (isRecord(local) && isRecord(disk)) {
    const baseObj = isRecord(base) ? base : {}
    const out: Record<string, unknown> = Object.create(null)
    const keys = new Set([...Object.keys(baseObj), ...Object.keys(disk), ...Object.keys(local)])
    for (const key of keys) {
      const inBase = Object.prototype.hasOwnProperty.call(baseObj, key)
      const inLocal = Object.prototype.hasOwnProperty.call(local, key)
      const inDisk = Object.prototype.hasOwnProperty.call(disk, key)
      const bVal = inBase ? baseObj[key] : undefined
      const lVal = inLocal ? local[key] : undefined
      const dVal = inDisk ? disk[key] : undefined
      if (inBase === inLocal && isDeepStrictEqual(bVal, lVal)) {
        if (inDisk) out[key] = structuredClone(dVal)
        continue
      }
      if (inBase === inDisk && isDeepStrictEqual(bVal, dVal)) {
        if (inLocal) out[key] = structuredClone(lVal)
        continue
      }
      if (inLocal) {
        out[key] =
          inDisk && isRecord(lVal) && isRecord(dVal)
            ? mergeThreeWayValue(bVal, lVal, dVal)
            : structuredClone(lVal)
      }
    }
    return out
  }
  return structuredClone(local)
}

function mergeExternalSettings(
  base: SettingsFile,
  local: SettingsFile,
  disk: SettingsFile,
): SettingsFile {
  const raw = mergeThreeWayValue(base, local, disk)
  const parsed = parseSettingsFile(raw)
  if (parsed.readOnly || parsed.problems.length > 0) {
    throw nonRetryableSettingsError('The combined settings are invalid')
  }
  const merged = withDirectPort(parsed.settings, randomDirectPort)
  if (merged.computerUse.blockedApps.length > 0 && merged.computerUse.allowedApps.length > 0) {
    merged.computerUse.allowedApps = merged.computerUse.allowedApps.filter(
      (app) =>
        !merged.computerUse.blockedApps.some((blocked) => sameComputerAppId(blocked.id, app.id)),
    )
  }
  return merged
}

function parseValidatedExternalDisk(
  read: SettingsDiskRead,
  base: SettingsFile,
  onNewer: () => void,
): SettingsFile | null {
  if (read.kind === 'failed') throw new SettingsError(read.reason)
  if (read.kind !== 'ok') return null
  const parsed = parseSettingsFile(read.value)
  if (parsed.readOnly) {
    onNewer()
    throw nonRetryableSettingsError('settings.json comes from a newer version of the app')
  }
  if (parsed.problems.length > 0) return null
  // Keep an existing direct port when a hand-edited file omitted it instead of re-rolling it.
  if (
    parsed.settings.remote.direct.enabled &&
    parsed.settings.remote.direct.port === null &&
    base.remote.direct.port !== null
  ) {
    parsed.settings.remote.direct.port = base.remote.direct.port
  }
  return withDirectPort(parsed.settings, randomDirectPort)
}

export type SettingsListener = (
  settings: SettingsFile,
  changed: Set<SettingsSection>,
  uninstalled?: readonly MarketServer[],
) => void

export interface SettingsLoadOptions {
  /**
   * Whether the plugin that Remote Desktop came as before was in use. Left out by an app without
   * Remote Desktop, which leaves its switch to be settled by one that has it.
   */
  remoteDesktopWasOn?: () => Promise<boolean | null>
  locked?: boolean
}

export type SettingsFileInspection =
  | { kind: 'missing'; settings: SettingsFile }
  | { kind: 'ok'; settings: SettingsFile }
  | { kind: 'newer-version'; settings: SettingsFile; problems: string[] }
  | { kind: 'invalid'; settings: SettingsFile; problems: string[] }
  | { kind: 'corrupt'; settings: SettingsFile; reason: string }
  | { kind: 'failed'; settings: SettingsFile; reason: string }

/**
 * Reads and validates `settings.json` without modifying, clearing, or quarantining the file.
 * Shared by read-only CLI inspection and locked on-disk updates.
 */
export async function inspectSettingsFile(userDataPath: string): Promise<SettingsFileInspection> {
  const filePath = join(userDataPath, 'settings.json')
  const read = await readJsonFile(filePath)
  if (read.kind === 'missing') {
    return {
      kind: 'missing',
      settings: parseSettingsFile({ version: SETTINGS_VERSION }).settings,
    }
  }
  if (read.kind === 'failed') {
    return { kind: 'failed', settings: parseSettingsFile(null).settings, reason: read.reason }
  }
  if (read.kind === 'unreadable') {
    return { kind: 'corrupt', settings: parseSettingsFile(null).settings, reason: read.reason }
  }
  await keepQuickReply(filePath, read.value)
  const parsed = parseSettingsFile(read.value)
  if (parsed.readOnly) {
    return { kind: 'newer-version', settings: parsed.settings, problems: parsed.problems }
  }
  if (parsed.problems.length > 0) {
    return { kind: 'invalid', settings: parsed.settings, problems: parsed.problems }
  }
  return { kind: 'ok', settings: parsed.settings }
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
}

/** Reads only Kettu's indexes; a failed read must never erase evidence of an agent's use. */
async function migrateAgentRegistration(
  settings: SettingsFile,
  userDataPath: string,
): Promise<void> {
  const used = new Set<HarnessId>()
  const keep = (id: AgentId | null): void => {
    if (isHarnessId(id) && !isRetiredHarness(id)) used.add(id)
  }
  keep(settings.general.defaultAgent)
  settings.mcp.kettu.off.forEach(keep)
  for (const id of HARNESS_IDS) {
    if (!isRetiredHarness(id) && settings.agents[id]?.configDir) used.add(id)
  }
  const readIndex = async (name: string): Promise<Record<string, unknown> | null> => {
    const file = join(userDataPath, 'state', name)
    const read = await readJsonFile(file)
    if (read.kind === 'missing') return null
    if (read.kind !== 'ok')
      throw new Error(`Cannot migrate agent registration: ${file}: ${read.reason}`)
    if (!isRecord(read.value) || read.value.version !== 1) {
      throw new Error(`Cannot migrate agent registration: ${file}: unsupported or malformed index`)
    }
    return read.value
  }
  for (const [name, parse] of [
    ['sessions.json', parseSessionsFile],
    ['routines.json', parseRoutinesFile],
  ] as const) {
    const raw = await readIndex(name)
    if (!raw) continue
    const parsed = parse(raw)
    if (typeof parsed === 'string')
      throw new Error(`Cannot migrate agent registration: ${name}: ${parsed}`)
    const records = 'sessions' in parsed ? parsed.sessions : parsed.routines
    records.forEach((record) => keep(record.agentId))
  }
  const options = await readIndex('agent-options.json')
  if (options) {
    if (!isRecord(options.agents))
      throw new Error(
        'Cannot migrate agent registration: agent-options.json: agents is not an object',
      )
    for (const [id, entry] of Object.entries(options.agents)) {
      if (!isRecord(entry))
        throw new Error(
          `Cannot migrate agent registration: agent-options.json: malformed entry ${id}`,
        )
      if (entry.remembered !== undefined && !isRecord(entry.remembered)) {
        throw new Error(
          `Cannot migrate agent registration: agent-options.json: malformed remembered options ${id}`,
        )
      }
      if (
        isHarnessId(id) &&
        !isRetiredHarness(id) &&
        isRecord(entry.remembered) &&
        Object.keys(entry.remembered).length > 0
      )
        used.add(id)
    }
  }
  for (const id of HARNESS_IDS) {
    const entry = settings.agents[id]
    if (entry?.enabled !== undefined) continue
    // Hiding belonged to the old always-registered default; an agent is now removed instead.
    if (entry) delete entry.hidden
    if (used.has(id)) settings.agents[id] = { ...entry, enabled: true }
    else if (entry && Object.keys(entry).length === 0) delete settings.agents[id]
  }
  settings.agentRegistrationVersion = 1
}

/** The value at `key`, which is a section or `section.field`. */
function valueAt(settings: object, key: string): unknown {
  let value: unknown = settings
  for (const part of key.split('.')) value = isRecord(value) ? value[part] : undefined
  return value
}

/** Every synced setting, a section by each of its fields, so that one added later is told apart. */
const CHOICES: readonly string[] = PORTABLE_SETTINGS_KEYS.flatMap((key) =>
  PORTABLE_SETTINGS_SECTIONS.has(key)
    ? Object.keys(valueAt(DEFAULT_SETTINGS, key) as object).map((field) => `${key}.${field}`)
    : [key],
)

// The remaining sync preferences are stored as collection items. Never copy an entire
// remote, marketplace or MCP section: they also hold machine-specific and private data.
const RECOVERABLE = [
  ...CHOICES.filter((key) => key !== 'memory.providers'),
  'marketplace.disabledBuiltinSkills',
  'mcp.kettu.off',
  'mcp.kettu.disabledGroups',
  'mcp.kettu.disabledTools',
  'remote.relayRegions',
  'remote.relayMode',
  'remote.officialRelay',
  'remote.communityRelay',
  'remote.relayOrder',
  'remote.webhookRelayId',
  'remote.allowUserForwards',
  'remote.allowLanForwards',
  'remote.inbox.requireConfirm',
  'remote.inbox.minFreeBytes',
]

/**
 * The synced settings `raw` has no value for, such as those a newer version added. A value read
 * from an older place of the file is not the default and so counts as one. In a damaged file, a
 * value that was not taken over is none either.
 */
function unsetIn(raw: object, settings: SettingsFile, isDamaged = false): Set<string> {
  const isDefault = (key: string): boolean =>
    isDeepStrictEqual(valueAt(settings, key), valueAt(DEFAULT_SETTINGS, key))
  const isMissing = (key: string): boolean => {
    const value = valueAt(raw, key)
    return value === undefined || (isDamaged && !isDeepStrictEqual(value, valueAt(settings, key)))
  }
  return new Set(
    CHOICES.filter(
      (key) => isMissing(key) && valueAt(settings, key) !== undefined && isDefault(key),
    ),
  )
}

/** `settings` without the values at `keys`. */
function without(settings: SettingsFile, keys: ReadonlySet<string>): Record<string, unknown> {
  const rest: Record<string, unknown> = { ...settings }
  // An unset default must stay out of sync without looking like an old opt-in on reload.
  if (settings.idleSessions.compact && keys.has('idleSessions.compactShortCache')) {
    rest.idleCompactVersion = 1
  }
  for (const key of keys) {
    const [section = '', field] = key.split('.')
    if (field === undefined) {
      delete rest[section]
      continue
    }
    const fields = { ...(rest[section] as Record<string, unknown>) }
    delete fields[field]
    rest[section] = fields
  }
  // Older readers quarantine the whole version 1 file on an unfamiliar runningSend value.
  const general = rest.general
  if (isRecord(general) && general.runningSend !== undefined) {
    const choice = general.runningSend
    rest.general = {
      ...general,
      runningSend: choice === 'quickReply' ? 'queue' : choice,
      runningSendChoice: choice,
    }
  }
  return rest
}

type SettingsChange = 'edit' | 'refresh'

/** One settings publication, including the input write requested by that edit. */
export interface McpEditWrite {
  uninstalled?: readonly MarketServer[]
  inputs?: Promise<void>
}

/** Owns settings.json: read once at startup, validated on every change, written atomically. */
export class SettingsStore {
  private readonly listeners = new Set<SettingsListener>()
  private marketKeys?: Pick<MarketKeys, 'prune'>
  private writer: JsonFileWriter | null
  private listenWriter: JsonFileWriter | null
  private retrying: Promise<boolean> | null = null
  private projectWrites = Promise.resolve()
  private saveRevision = 0
  private diskFingerprint: SettingsDiskFingerprint
  private diskSnapshot: SettingsFile
  private removedProjects: RemovedProjects = new Map()
  private diskRemovedProjects = this.removedProjects
  private mergedWrite?: { savedAt: number; choices: Record<string, unknown> }
  private shortcutsBackupChecked = false

  /**
   * `unset` has the synced settings whose value here is a default nobody chose. The file leaves
   * them out, so that this outlives a restart.
   */
  private constructor(
    private readonly path: string,
    private current: SettingsFile,
    writable: boolean,
    private unset: Set<string>,
    readonly dataPath: string,
    /** What direct-listen.json holds; undefined while there is no such file. */
    private savedListen: DirectListen | undefined,
    private recovery?: Record<string, unknown>,
    /** What loading asked, for a file that could not be read and is read again. */
    private readonly loadOptions?: SettingsLoadOptions,
    private readOnlyFile = false,
    private readonly locked = false,
    diskFingerprint: SettingsDiskFingerprint = MISSING_DISK_FINGERPRINT,
    diskSnapshot: SettingsFile = structuredClone(current),
  ) {
    this.diskFingerprint = diskFingerprint
    this.diskSnapshot = diskSnapshot
    this.writer = writable ? this.createWriter(locked) : null
    this.listenWriter = writable ? new JsonFileWriter(directListenPath(dataPath), log) : null
    this.saveListen()
  }

  private createWriter(locked: boolean): JsonFileWriter {
    const filePath = join(this.dataPath, 'settings.json')
    const write = (targetPath: string, data: string) =>
      locked
        ? this.writeSettingsFile(targetPath, data)
        : withFileLock(targetPath, () => this.writeSettingsFile(targetPath, data))
    return new JsonFileWriter(filePath, log, 500, 5_000, write)
  }

  static async load(
    userDataPath: string,
    options: SettingsLoadOptions = {},
  ): Promise<SettingsStore> {
    // Every process that writes synced files loads the settings first.
    await noteLostFiles(userDataPath)
    const path = join(userDataPath, 'settings.json')
    const locked = options?.locked === true
    const read = await readSettingsDiskState(path)
    const savedListen = await readDirectListen(userDataPath)
    if (read.kind === 'missing') {
      const { settings } = parseSettingsFile({ version: SETTINGS_VERSION })
      if (savedListen !== undefined) settings.remote.direct.listen = savedListen
      // A lost file belongs to someone who may have had this off.
      if (await isAwaited(userDataPath, 'settings.json')) settings.usage.fromComputer = false
      return new SettingsStore(
        path,
        settings,
        true,
        unsetIn({}, settings),
        userDataPath,
        savedListen,
        await savedChoices(userDataPath),
        options,
        false,
        locked,
      )
    }
    const backup =
      read.kind === 'unreadable' || (read.kind === 'ok' && !isRecord(read.value))
        ? await readPreferenceCopy(path, read.fingerprint.identity)
        : null
    const loaded = parseSettingsFile(backup ?? (read.kind === 'ok' ? read.value : null))
    if (read.kind !== 'ok') loaded.problems = [read.reason]
    else if (backup) loaded.problems = ['Invalid settings object']
    const preMigrationSnapshot = structuredClone(loaded.settings)
    if (read.kind === 'failed') loaded.settings.unread = true
    if (savedListen !== undefined && !(read.kind === 'ok' && saysWhereToListen(read.value))) {
      loaded.settings.remote.direct.listen = savedListen
      if (savedListen) log.warn('Kept where direct connections may listen from its own copy')
    }
    // A file saved before the first start was recorded belongs to a host already set up by hand.
    const recorded = read.kind === 'ok' && isRecord(read.value) && 'initialSetup' in read.value
    if (!recorded) {
      loaded.settings.initialSetup = { done: true }
    }
    // Likewise a file from before the onboarding belongs to someone who already uses Kettu.
    if (!(read.kind === 'ok' && isRecord(read.value) && 'onboarding' in read.value)) {
      loaded.settings.onboarding = { done: true, step: 'welcome' }
    }
    // Only the local choice saves the agents step with cloud explicitly off.
    const resetUnfinishedOnboarding =
      !loaded.settings.onboarding.done &&
      (loaded.settings.onboarding.step === 'sign-in' ||
        (loaded.settings.onboarding.step === 'agents' && loaded.settings.cloud.enabled))
    if (resetUnfinishedOnboarding) {
      loaded.settings.onboarding = { done: false, step: 'choose' }
    }
    // Direct connections now come on with remote access, so the same network is not routed through
    // the relay. Off was the old default, so a file from before turns them on once, whether remote
    // access is on now or later; the owner may turn them off again.
    const needsDirect = !(
      read.kind === 'ok' &&
      isRecord(read.value) &&
      read.value.remoteDirectVersion === 1
    )
    if (needsDirect) {
      if (!loaded.settings.remote.direct.enabled) {
        loaded.settings.remote.direct.enabled = true
        log.info('Turned direct connections on, which now come with remote access')
      }
      loaded.settings.remoteDirectVersion = 1
    }
    // Usage on this computer comes on for a new install only. Off was the old default, so with a
    // file from before it is on only where the owner turned it on.
    const needsUsageLogs = !(
      read.kind === 'ok' &&
      isRecord(read.value) &&
      read.value.usageLogsVersion === 1
    )
    if (needsUsageLogs) {
      const usage = read.kind === 'ok' && isRecord(read.value) ? read.value.usage : undefined
      loaded.settings.usage.fromComputer = isRecord(usage) && usage.fromComputer === true
      loaded.settings.usageLogsVersion = 1
    }
    // Remote Desktop came as a plugin, whose own switch kept the computer from being controlled
    // whatever this one said. A file from then keeps it on only where the plugin was in use. That is
    // settled once, in one save with the note of it, so what the user chooses afterwards stays. The
    // stand-ins for a file that could not be read settle nothing; `retry` does, with the file.
    const needsRemoteDesktop = !(
      read.kind === 'ok' &&
      isRecord(read.value) &&
      read.value.remoteDesktopVersion === 1
    )
    if (needsRemoteDesktop) delete loaded.settings.remoteDesktopVersion
    const { remoteDesktopWasOn } = options
    const settlesRemoteDesktop =
      needsRemoteDesktop && read.kind !== 'failed' && remoteDesktopWasOn !== undefined
    let remoteDesktopNotice = false
    if (settlesRemoteDesktop) {
      const { remoteDesktop } = loaded.settings
      const wasOn = remoteDesktop.enabled && (await remoteDesktopWasOn())
      if (remoteDesktop.enabled && !wasOn) {
        remoteDesktopNotice = wasOn === null
        remoteDesktop.enabled = false
        log.info('Turned Remote Desktop off because previous use could not be confirmed')
      }
      loaded.settings.remoteDesktopVersion = 1
    }
    // A file that turns direct connections on by hand gets its port as a change would.
    const settings = withDirectPort(loaded.settings, randomDirectPort)
    if (loaded.readOnly) {
      log.warn('settings.json comes from a newer version; changes this run are not saved')
      return new SettingsStore(
        path,
        settings,
        false,
        new Set(),
        userDataPath,
        savedListen,
        undefined,
        options,
        true,
      )
    }
    const savedMarker =
      read.kind === 'ok' && isRecord(read.value) ? read.value.agentRegistrationVersion : undefined
    // An unreadable file still has history to go on; one from a newer build is never rewritten.
    const needsRegistration = !loaded.readOnly && savedMarker === undefined
    if (needsRegistration) {
      try {
        await migrateAgentRegistration(settings, userDataPath)
      } catch (error) {
        // Keeping every harness is the safe side: an unreadable index must not drop a used agent.
        log.error('Could not read the history to register agents; keeping all harnesses', error)
        for (const id of HARNESS_IDS) {
          if (isRetiredHarness(id)) continue
          settings.agents[id] = { ...settings.agents[id], enabled: true }
        }
        settings.agentRegistrationVersion = 1
      }
    }
    // The Agents page no longer has a control for this, so a stored true would keep the account,
    // sharing and git names masked with no way to show them.
    const clearedHide = settings.privacy.hideAccount
    if (clearedHide) settings.privacy.hideAccount = false
    // 远程访问已取消单独的终端开关，旧配置中遗留的 false 在加载时统一迁移为 true
    const migratedTerminal = !settings.remote.terminal
    if (migratedTerminal) settings.remote.terminal = true
    // One-time migration: old default startedSessions limits (working: 3, reports: 10) become
    // unlimited (null) while preserving any user-customized values.
    const needsStartedSessionsMigration = !(
      read.kind === 'ok' &&
      isRecord(read.value) &&
      read.value.startedSessionsLimitsVersion === 1
    )
    if (needsStartedSessionsMigration) {
      if (settings.startedSessions.working === LEGACY_DEFAULT_STARTED_LIMITS.working) {
        settings.startedSessions.working = null
      }
      if (settings.startedSessions.reports === LEGACY_DEFAULT_STARTED_LIMITS.reports) {
        settings.startedSessions.reports = null
      }
      settings.startedSessionsLimitsVersion = 1
    }
    // Migrate previously installed curated Figma remote OAuth entries to Figma Desktop's local MCP
    // endpoint, because Figma's hosted DCR endpoint rejects non-allowlisted clients with HTTP 403.
    let migratedFigmaMcp = false
    for (const server of settings.marketplace.mcp) {
      if (
        server.id === FIGMA_MCP_ID &&
        server.source === 'registry' &&
        server.spec.type === 'http' &&
        server.spec.url === FIGMA_REMOTE_MCP_URL &&
        server.spec.oauth?.flow === 'browser' &&
        server.spec.headers.length === 0
      ) {
        server.spec = {
          type: 'http',
          transport: 'streamable-http',
          url: FIGMA_LOCAL_MCP_URL,
          headers: [],
        }
        migratedFigmaMcp = true
      }
    }
    const clearedRetiredDefault =
      settings.general.defaultAgent !== null && isRetiredHarness(settings.general.defaultAgent)
    if (clearedRetiredDefault) settings.general.defaultAgent = null
    const raw =
      read.kind === 'ok' && isRecord(read.value) ? read.value : isRecord(backup) ? backup : {}
    const unset = unsetIn(raw, settings, loaded.problems.length > 0)
    // Persist legacy named/offset text and code sizes after migration to numeric pixel values.
    const rawAppearance =
      read.kind === 'ok' && isRecord(read.value) && isRecord(read.value.appearance)
        ? read.value.appearance
        : null
    const migratedSizes =
      rawAppearance !== null &&
      ((rawAppearance.textSize !== undefined &&
        rawAppearance.textSize !== settings.appearance.textSize) ||
        (rawAppearance.codeSize !== undefined &&
          rawAppearance.codeSize !== settings.appearance.codeSize))
    if (read.kind === 'failed') {
      log.error(
        `Could not read ${path}: ${read.reason}; it stays as it is, and Kettu runs with the ` +
          'default settings and saves no change of them until it reads',
      )
      const store = new SettingsStore(
        path,
        settings,
        false,
        unset,
        userDataPath,
        savedListen,
        undefined,
        options,
      )
      noteUnread(path, () => store.retry())
      return store
    }
    if (loaded.problems.length > 0) {
      log.warn(`settings.json is invalid: ${loaded.problems.join('; ')}`)
      const setAside = async (): Promise<void> => {
        const latest = await readSettingsDiskState(path)
        if (
          latest.kind === 'failed' ||
          latest.fingerprint.hash !== read.fingerprint.hash ||
          latest.fingerprint.identity !== read.fingerprint.identity
        ) {
          throw new Error('Settings changed while loading')
        }
        await noteSetAside(userDataPath, 'settings.json')
        log.warn(`Moved the invalid file to ${await quarantineFile(path)}`)
      }
      try {
        if (locked) await setAside()
        else await withFileLock(path, setAside)
      } catch (error) {
        log.error('Could not move the invalid settings.json aside', error)
        return new SettingsStore(path, settings, false, unset, userDataPath, savedListen)
      }
    }
    // Quarantine also marks the file as lost. Read the recovery copy only once that is
    // known, before a migration or a restart can record defaults as new choices.
    const store = new SettingsStore(
      path,
      settings,
      true,
      unset,
      userDataPath,
      savedListen,
      await savedChoices(userDataPath),
      options,
      false,
      locked,
      loaded.problems.length > 0 ? MISSING_DISK_FINGERPRINT : read.fingerprint,
      preMigrationSnapshot,
    )
    store.removedProjects = readRemovedProjects(raw)
    store.diskRemovedProjects = store.removedProjects
    store.remoteDesktopNotice = remoteDesktopNotice
    if (
      loaded.problems.length > 0 ||
      settings !== loaded.settings ||
      stampOf(raw) === 0 ||
      (isRecord(raw.general) && raw.general.runningSend === 'quickReply') ||
      needsRegistration ||
      needsDirect ||
      needsUsageLogs ||
      settlesRemoteDesktop ||
      clearedHide ||
      migratedTerminal ||
      needsStartedSessionsMigration ||
      migratedFigmaMcp ||
      clearedRetiredDefault ||
      migratedSizes ||
      resetUnfinishedOnboarding
    ) {
      store.save()
    }
    if (needsRegistration) {
      try {
        await store.flush()
      } catch {
        // JsonFileWriter already logged the failure and scheduled a retry; do not abort startup.
      }
    }
    return store
  }

  /**
   * Applies a validated settings patch directly to `settings.json` on disk under a cross-process
   * file lock so concurrent CLI or host processes never lose each other's changes.
   *
   * Refuses without modifying, clearing, or quarantining `settings.json` when the file is
   * unreadable, corrupt, invalid, or written by a newer version of the app.
   */
  static async updateOnDisk(userDataPath: string, patch: unknown): Promise<SettingsFile> {
    validateSettingsPatch(patch)
    const filePath = join(userDataPath, 'settings.json')
    return withFileLock(filePath, async () => {
      const inspected = await inspectSettingsFile(userDataPath)
      if (inspected.kind === 'failed') {
        throw new SettingsError(
          `Could not read settings.json (${inspected.reason}); changes were not saved.`,
        )
      }
      if (inspected.kind === 'corrupt') {
        throw new SettingsError(
          `settings.json is corrupt (${inspected.reason}); changes were not saved.`,
        )
      }
      if (inspected.kind === 'newer-version') {
        throw new SettingsError(
          `settings.json is read-only (newer version of ${PRODUCT_NAME}); changes were not saved.`,
        )
      }
      if (inspected.kind === 'invalid') {
        throw new SettingsError(
          `settings.json is invalid (${inspected.problems.join('; ')}); changes were not saved.`,
        )
      }
      const store = await SettingsStore.load(userDataPath, { locked: true })
      if (store.cannotSaveReason) throw new SettingsError(store.cannotSaveReason)
      store.update(patch)
      await store.flush()
      return store.get()
    })
  }

  get(): SettingsFile {
    return this.current
  }

  private remoteDesktopNotice = false

  /** Only the first local window needs to explain why the upgrade turned the switch off. */
  takeRemoteDesktopNotice(): boolean {
    const show = this.remoteDesktopNotice && !this.current.remoteDesktop.enabled
    this.remoteDesktopNotice = false
    return show
  }

  /** The last saved choices, including edits made after the loss and before rejoining. */
  syncChoices(settings = this.current, unset = this.unset): Record<string, unknown> {
    const choices: Record<string, unknown> = {}
    for (const key of RECOVERABLE) {
      if (this.recovery && Object.hasOwn(this.recovery, key)) {
        choices[key] = this.recovery[key]
      } else if (!unset.has(key)) {
        const value = valueAt(settings, key)
        if (value !== undefined) choices[key] = value
        else if (key === 'terminal.fontFamily') choices[key] = null
        else if (
          key === 'marketplace.disabledBuiltinSkills' ||
          key === 'mcp.kettu.disabledGroups' ||
          key === 'mcp.kettu.disabledTools'
        ) {
          // These lists are omitted on disk when the user clears them.
          choices[key] = []
        }
      }
    }
    return choices
  }

  /** Restore only when sync rejoins, so an older file is still usable with sync switched off. */
  async recoverSyncedSettings(): Promise<boolean> {
    if (!this.recovery) return false
    const patch: Record<string, unknown> = {}
    const rejected: Record<string, unknown> = {}
    for (const key of RECOVERABLE) {
      if (!Object.hasOwn(this.recovery, key)) continue
      const parts = key.split('.')
      const value = this.recovery[key]
      // Different versions can disagree about a single setting. Let only that setting
      // fall back to the cloud, without treating the old file as a new local edit.
      try {
        validateSettingsPatch(
          parts.reduceRight<unknown>((field, name) => ({ [name]: field }), value),
        )
      } catch (error) {
        if (!(error instanceof SettingsError)) throw error
        rejected[key] = value
        delete this.recovery[key]
        if (CHOICES.includes(key)) this.unset.add(key)
        continue
      }
      const field = parts.pop()!
      let target = patch
      for (const name of parts) {
        target[name] ??= {}
        target = target[name] as Record<string, unknown>
      }
      target[field] = structuredClone(value)
    }
    // Per-agent patches merge entries. Explicitly clear any left only in the old file.
    for (const key of ['startModes', 'atLimit'] as const) {
      const entries = patch[key]
      if (!isRecord(entries)) continue
      for (const id of Object.keys(this.current[key])) {
        if (!Object.hasOwn(entries, id)) entries[id] = null
      }
    }
    const remote = patch.remote as
      { relayOrder?: string[]; webhookRelayId?: string | null } | undefined
    this.update(patch)
    // A failed pull retries the loss with the same store. Keep the fact that we restored it.
    this.recovery = {}
    // A file without the relays cannot represent their order or webhook choice yet.
    if (remote?.relayOrder && !isDeepStrictEqual(remote.relayOrder, this.current.remote.relayOrder))
      this.recovery['remote.relayOrder'] = remote.relayOrder
    if (remote?.webhookRelayId && remote.webhookRelayId !== this.current.remote.webhookRelayId)
      this.recovery['remote.webhookRelayId'] = remote.webhookRelayId
    if (Object.keys(this.recovery).length > 0) this.save()
    if (Object.keys(rejected).length > 0) await discardInvalidChoices(dirname(this.path), rejected)
    return true
  }

  /** A later loss must not mistake this recovery for one of its own. */
  finishSyncRecovery(): void {
    if (this.recovery && Object.keys(this.recovery).length === 0) this.recovery = undefined
  }

  pendingRelayChoices(): { relayOrder?: string[]; webhookRelayId?: string } {
    const order = this.recovery?.['remote.relayOrder']
    const id = this.recovery?.['remote.webhookRelayId']
    return {
      ...(Array.isArray(order) && order.every((slot) => typeof slot === 'string')
        ? { relayOrder: order as string[] }
        : {}),
      ...(typeof id === 'string' ? { webhookRelayId: id } : {}),
    }
  }

  /** The file is from a newer version, so what `get` returns may lack what it holds. */
  get readOnly(): boolean {
    return this.writer === null
  }

  get newerVersion(): boolean {
    return this.readOnlyFile
  }

  private readonly markNewer = (): void => {
    if (this.readOnlyFile) return
    this.readOnlyFile = true
    this.writer = null
    this.listenWriter = null
    this.tell(this.current, new Set())
  }

  /** The synced settings whose value is a default that was never chosen or synced here. */
  unsetKeys(): string[] {
    return [...this.unset]
  }

  /** Whether these are stand-ins, as settings.json is there but could not be read. */
  get unread(): boolean {
    return this.current.unread === true
  }

  /** Why changes in this store cannot be saved to settings.json, or null when writes are active. */
  get cannotSaveReason(): string | null {
    if (this.unread) return 'Could not read settings.json; changes were not saved.'
    if (this.readOnlyFile) {
      return `settings.json is read-only (newer version of ${PRODUCT_NAME}); changes were not saved.`
    }
    if (!this.writer) return 'settings.json cannot be written; changes were not saved.'
    return null
  }

  /**
   * The installed MCP servers, or null while the settings are stand-ins: what is kept for a server
   * must not go because they do not name it.
   */
  marketServers(): readonly MarketServer[] | null {
    return this.unread ? null : this.current.marketplace.mcp
  }

  bindMarketKeys(keys: Pick<MarketKeys, 'prune'>): void {
    this.marketKeys = keys
  }

  /**
   * Reads settings.json again after it could not be read. Once it does, its settings replace the
   * stand-ins, with what was changed of them, and changes are saved again.
   */
  retry(): Promise<boolean> {
    if (!this.unread) return Promise.resolve(true)
    this.retrying ??= SettingsStore.load(this.dataPath, this.loadOptions)
      .then((read) => {
        if (read.unread) return false
        const before = this.current
        this.setCurrent(read.current, 'refresh')
        this.remoteDesktopNotice = read.remoteDesktopNotice
        this.unset = read.unset
        this.diskFingerprint = read.diskFingerprint
        this.diskSnapshot = read.diskSnapshot
        this.removedProjects = read.removedProjects
        this.diskRemovedProjects = read.diskRemovedProjects
        this.writer = read.writer ? this.createWriter(this.locked) : null
        this.listenWriter = read.listenWriter
        this.savedListen = read.savedListen
        this.recovery = read.recovery
        this.readOnlyFile = read.readOnlyFile
        if (read.hasPendingWrite && this.writer) this.save()
        log.info('Read settings.json again; its settings are used from now on')
        // The host is told even when they equal the stand-ins, as it holds back clean-ups for them,
        // and so is Remote Desktop, which counts as off until now.
        this.tell(
          this.current,
          new Set([
            ...changedSections(before, this.current),
            'general',
            'marketplace',
            'remoteDesktop',
          ] as const),
        )
        return true
      })
      .finally(() => {
        this.retrying = null
      })
    return this.retrying
  }

  /**
   * Applies a patch from the renderer; throws a `SettingsError` and changes nothing if invalid.
   * Only the plugin service's own patch (`plugins`) may remove an item a plugin brought.
   */
  update(patch: unknown, options: MergeOptions = {}, write: McpEditWrite = {}): SettingsFile {
    const checked = validateSettingsPatch(patch)
    if (checked.marketplace?.mcpProjects) {
      throw new SettingsError('Project scope edits need write confirmation')
    }
    const merged = mergeSettings(this.current, checked, options)
    let edited = false
    if (this.recovery) {
      for (const key of Object.keys(this.recovery)) {
        const input = valueAt(checked, key)
        if (input === undefined) continue
        edited = true
        const saved = this.recovery[key]
        // These settings are patched one entry at a time. Even a choice equal to
        // the old file is intentional, while its untouched siblings are still stale.
        if (
          (key === 'startModes' || key === 'atLimit' || key === 'notifications.sounds') &&
          isRecord(input) &&
          isRecord(saved)
        ) {
          // An earlier save can still be holding the previous object.
          const updated = { ...saved }
          for (const [id, value] of Object.entries(input)) {
            if (value === null) delete updated[id]
            else updated[id] = value
          }
          this.recovery[key] = updated
        } else delete this.recovery[key]
      }
    }
    const before = this.current
    // Choosing the default is a choice too, though nothing changes by it.
    const chosen = [...this.unset].filter((key) => valueAt(checked, key) !== undefined)
    for (const key of chosen) this.unset.delete(key)
    if (checked.marketplace) {
      this.removedProjects = updateRemovedProjects(
        this.removedProjects,
        before.marketplace,
        merged.marketplace,
        options.synced === true,
      )
    }
    // A partial list during recovery proves no uninstall. Only count an explicit removal
    // of a server that was here and did not survive the edit.
    const edit = !this.readOnly && !options.synced && checked.marketplace?.mcpEdit
    const remove = edit && edit.remove
    if (remove) {
      write.uninstalled = before.marketplace.mcp.filter(
        ({ id }) => remove.includes(id) && !merged.marketplace.mcp.some((s) => s.id === id),
      )
    }
    const next = this.replace(
      withDirectPort(merged, randomDirectPort),
      'edit',
      edit ? write : undefined,
    )
    // A retry can leave the already published server list unchanged.
    if (edit && !write.inputs && this.marketKeys) {
      write.inputs = this.marketKeys.prune(write.uninstalled)
    }
    if (next === before && (edited || chosen.length > 0)) this.save()
    return next
  }

  /** Scope changes publish after their disk write. Let an in-flight choice reach the live list. */
  async waitForMcpProjects(): Promise<void> {
    for (;;) {
      const pending = this.projectWrites
      await pending
      if (pending === this.projectWrites) break
    }
    if (this.cannotSaveReason) throw new SettingsError(this.cannotSaveReason)
  }

  /** Serialize scope edits only. Other settings still take effect immediately. */
  saveMcpProjects(
    patch: unknown,
    publish: (apply: () => void) => void,
    beforeWrite?: () => void,
  ): Promise<SettingsFile> {
    const checked = validateSettingsPatch(patch)
    if (!checked.marketplace?.mcpProjects) throw new SettingsError('Expected a project scope')
    const result = this.projectWrites.then(async () => {
      if (this.readOnly) throw new SettingsError(t('settings.mcpProjectsReadOnly'))
      for (;;) {
        beforeWrite?.()
        const next = mergeSettings(this.current, checked)
        const changed = changedSections(this.current, next)
        this.save(next)
        const revision = this.saveRevision
        if (!(await this.flushWritten())) {
          // The writer retries failures. Replace the rejected snapshot before a retry can land.
          this.save()
          throw new Error(t('settings.mcpProjectsSaveFailed'))
        }
        // A regular edit superseded this snapshot. Recheck the server against the latest file.
        if (revision !== this.saveRevision) continue
        if (changed.size > 0) {
          publish(() => {
            this.setCurrent(next, 'edit')
            this.tell(next, changed)
          })
        }
        return this.current
      }
    })
    this.projectWrites = result.then(
      () => {},
      () => {},
    )
    return result
  }

  /** The user of this computer lets the keys in a server's settings go to what it is now. */
  confirmMcpKeys(serverId: string, target: string): SettingsFile {
    return this.replace(withConfirmedServer(this.current, serverId, target))
  }

  setAgentBinary(harnessId: HarnessId, binaryPath: string): SettingsFile {
    return this.replace(withAgentBinary(this.current, harnessId, binaryPath))
  }

  /** Only the native folder picker can add a directory that programs may run from. */
  setAgentInstallLocation(location: string | null): SettingsFile {
    const old = this.current.agentInstall
    const previous = [old.location, ...old.previous].filter(
      (dir): dir is string => dir !== null && dir !== location,
    )
    return this.replace({ ...this.current, agentInstall: { location, previous } })
  }

  addAgent(agent: AddedAgent): SettingsFile {
    return this.replace(withAddedAgent(this.current, agent))
  }

  /** The agent host's first start found the programs of these harnesses. */
  firstStart(found: unknown): SettingsFile {
    return this.replace(withFirstStart(this.current, found))
  }

  /** The user started a session with this agent, or switched one to it. */
  agentUsed(agentId: unknown): SettingsFile {
    return this.replace(withUsedAgent(this.current, agentId))
  }

  renameAgent(agentId: AgentId, name: string): SettingsFile {
    return this.replace(withRenamedAgent(this.current, agentId, name))
  }

  colorAgent(agentId: unknown, color: unknown): SettingsFile {
    return this.replace(withAgentColor(this.current, agentId, color))
  }

  setAgentSharedConfig(agentId: unknown, sharedConfig: unknown): SettingsFile {
    return this.replace(withAgentSharedConfig(this.current, agentId, sharedConfig))
  }

  removeAgent(agentId: AgentId): SettingsFile {
    const next = withoutAgent(this.current, agentId)
    for (const key of ['startModes', 'atLimit'] as const) {
      const saved = this.recovery?.[key]
      if (!this.recovery || !isRecord(saved)) continue
      const entries = { ...saved }
      delete entries[agentId]
      this.recovery[key] = entries
    }
    return this.replace(next)
  }

  moveAgent(agentId: AgentId, configDir: string): SettingsFile {
    return this.replace(withMovedAgent(this.current, agentId, configDir))
  }

  /** The owner's own relay passed its check: save it and enable own relay independently. */
  useOwnRelay(own: OwnRelaySettings): SettingsFile {
    return this.replace(withOwnRelay(this.current, own))
  }

  /** Appends a verified self-hosted relay entry and inserts its slot into `relayOrder`. */
  addOwnRelay(entry: {
    id?: string
    name?: string | null
    url: string
    pin: string | null
    enabled?: boolean
  }): OwnRelayConfig {
    const { settings, added } = withAddedOwnRelay(this.current, entry)
    this.replace(settings)
    return added
  }

  /** Updates an existing self-hosted relay entry by ID. */
  updateOwnRelay(patch: {
    id: string
    name?: string | null
    url?: string
    pin?: string | null
    enabled?: boolean
  }): OwnRelayConfig {
    const { settings, updated } = withUpdatedOwnRelay(this.current, patch)
    this.replace(settings)
    return updated
  }

  /** Removes a self-hosted relay entry by ID; returns the removed entry or null. */
  removeOwnRelay(id: string): OwnRelayConfig | null {
    const { settings, removed } = withoutOwnRelay(this.current, id)
    if (removed) this.replace(settings)
    return removed
  }

  /** Updates the host relay slot order (`'official'`, `'community'`, `'own:<id>'`). */
  reorderRelays(order: readonly string[]): SettingsFile {
    return this.replace(withRelayOrder(this.current, order))
  }

  /** Updates the host relay routing mode (`'priority'` or `'auto'`). */
  setRelayMode(mode: RelayRoutingMode): SettingsFile {
    return this.replace(withRelayMode(this.current, mode))
  }

  setShellPath(shellPath: string): SettingsFile {
    return this.replace(withShellPath(this.current, shellPath))
  }

  setInboxDir(dir: string | null): SettingsFile {
    return this.replace(withInboxDir(this.current, dir))
  }

  /** A session's card allowed an app always. */
  allowComputerApp(app: unknown): SettingsFile {
    return this.replace(withAllowedComputerApp(this.current, app))
  }

  /** Projects got another folder: what the settings hold by the old one follows, once for each. */
  followMoves(moves: readonly ProjectFolderMove[], platform: Platform): void {
    const followed = this.current.projectMoves ?? []
    const fresh = newMoves(moves, followed)
    if (fresh.length === 0) return
    const removed = new Map(this.removedProjects)
    for (const [key, scope] of removed) {
      if (!scope) continue
      let paths = scope.paths
      for (const move of fresh) {
        paths = paths.map((path) => movePath(path, { ...move, platform }) ?? path)
      }
      removed.set(key, { ...scope, paths: [...new Set(paths)] })
    }
    this.removedProjects = removed
    const next: SettingsFile = {
      ...this.current,
      projectMoves: [...followed, ...fresh.map(({ id }) => id)],
      marketplace: marketplaceAfter(this.current.marketplace, fresh, platform),
    }
    if (changedSections(this.current, next).size > 0) {
      this.replace(next, 'refresh')
      return
    }
    this.setCurrent(next, 'refresh')
    this.save()
  }

  onChange(listener: SettingsListener): () => void {
    this.listeners.add(listener)
    return () => this.listeners.delete(listener)
  }

  get hasPendingWrite(): boolean {
    return (this.writer?.hasPending ?? false) || (this.listenWriter?.hasPending ?? false)
  }

  async flush(options?: JsonFileFlushOptions): Promise<void> {
    await Promise.all([this.writer?.flush(options), this.listenWriter?.flush(options)])
  }

  /** `flush`, resolving to whether the last write reached the disk. */
  flushWritten(): Promise<boolean> {
    return this.writer?.flushWritten() ?? Promise.resolve(true)
  }

  /** Keep live settings across removal or damage. Strict callers also need to know about I/O errors. */
  async syncFromDisk(options: { strict?: boolean } = {}): Promise<boolean> {
    if (!this.writer) return false
    if (this.writer.hasPending) {
      await this.flush()
      return false
    }
    const filePath = join(this.dataPath, 'settings.json')
    const run = async (): Promise<boolean> => {
      if (this.writer?.hasPending) return false
      const read = await readSettingsDiskState(filePath)
      if (this.writer?.hasPending || isDiskUnchanged(read, this.diskFingerprint)) return false
      if (read.kind === 'missing') return false
      let external: SettingsFile | null
      try {
        external = parseValidatedExternalDisk(read, this.diskSnapshot, this.markNewer)
      } catch (error) {
        log.warn(
          `External edit to settings.json cannot be applied: ${error instanceof Error ? error.message : String(error)}`,
        )
        if (options.strict) throw error
        return false
      }
      if (!external) {
        // Let the writer recheck the disk under lock before moving anything aside.
        this.save()
        return false
      }
      log.info('Reloaded external edits from settings.json')
      const previous = this.current
      this.diskFingerprint = read.kind === 'ok' ? read.fingerprint : MISSING_DISK_FINGERPRINT
      this.diskSnapshot = structuredClone(external)
      this.removedProjects = readRemovedProjects(read.kind === 'ok' ? read.value : null)
      this.diskRemovedProjects = this.removedProjects
      this.unset = unsetIn(read.kind === 'ok' && isRecord(read.value) ? read.value : {}, external)
      this.setCurrent(external, 'refresh')
      this.saveListen()
      const changed = changedSections(previous, external)
      if (changed.size > 0) this.tell(external, changed)
      return true
    }
    return this.locked ? run() : withFileLock(filePath, run)
  }

  /** Saves a corrupt on-disk remoteDesktop.shortcuts value once beside settings.json before overwriting it. */
  private async backupCorruptShortcutsOnce(
    filePath: string,
    read: SettingsDiskRead,
  ): Promise<void> {
    if (this.shortcutsBackupChecked || read.kind !== 'ok') return
    if (!isRecord(read.value) || !isRecord(read.value.remoteDesktop)) return
    if (!Object.hasOwn(read.value.remoteDesktop, 'shortcuts')) return
    const rawShortcuts = read.value.remoteDesktop.shortcuts
    if (!isCorruptRemoteDesktopShortcuts(rawShortcuts)) return
    const backupPath = join(dirname(filePath), REMOTE_DESKTOP_SHORTCUTS_BACKUP)
    try {
      await stat(backupPath)
      this.shortcutsBackupChecked = true
      return
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code !== 'ENOENT') throw error
    }
    await writeFileAtomic(backupPath, JSON.stringify(rawShortcuts, null, 2) + '\n', 0o600)
    this.shortcutsBackupChecked = true
    log.warn(`Saved corrupted remoteDesktop.shortcuts to ${backupPath}`)
  }

  private async writeSettingsFile(filePath: string, serializedLocal: string): Promise<void> {
    const rawLocal = JSON.parse(serializedLocal) as Record<string, unknown>
    const local = parseSettingsFile(rawLocal).settings
    const localRemoved = readRemovedProjects(rawLocal)
    const read = await readSettingsDiskState(filePath)
    const writeLocal = async (): Promise<void> => {
      await writeFileAtomic(filePath, serializedLocal, 0o600)
      this.diskFingerprint = await recordSettingsWrite(filePath, serializedLocal)
      this.diskSnapshot = local
      this.diskRemovedProjects = localRemoved
    }
    if (this.readOnlyFile) throw nonRetryableSettingsError(this.cannotSaveReason!)
    if (read.kind === 'missing' || isDiskUnchanged(read, this.diskFingerprint)) {
      await this.backupCorruptShortcutsOnce(filePath, read)
      return writeLocal()
    }
    const external = parseValidatedExternalDisk(read, this.diskSnapshot, this.markNewer)
    let merged: SettingsFile | undefined
    if (external) {
      try {
        merged = mergeExternalSettings(this.diskSnapshot, local, external)
      } catch (error) {
        if (!(error instanceof SettingsError)) throw error
      }
    }
    if (!external || !merged) {
      const latest = await readSettingsDiskState(filePath)
      if (
        read.kind === 'failed' ||
        latest.kind === 'failed' ||
        latest.fingerprint.hash !== read.fingerprint.hash ||
        latest.fingerprint.identity !== read.fingerprint.identity
      ) {
        throw new SettingsError('Settings changed during recovery')
      }
      log.warn('Kept the previous settings file at ' + (await quarantineFile(filePath)))
      return writeLocal()
    }
    const rawDisk = read.kind === 'ok' && isRecord(read.value) ? read.value : {}
    const unset = unsetIn(rawDisk, external)
    const localUnset = unsetIn(rawLocal, local)
    for (const key of CHOICES) {
      if (!isDeepStrictEqual(valueAt(this.diskSnapshot, key), valueAt(local, key))) {
        if (localUnset.has(key)) unset.add(key)
        else unset.delete(key)
      }
    }
    const removed = mergeRemovedProjects(
      this.diskRemovedProjects,
      localRemoved,
      readRemovedProjects(rawDisk),
      this.diskSnapshot.marketplace,
      external.marketplace,
      merged.marketplace,
    )
    const file = stamped(filePath, withRemovedProjects(without(merged, unset), removed))
    const payload = JSON.stringify(file, null, 2) + '\n'
    await this.backupCorruptShortcutsOnce(filePath, read)
    await writeFileAtomic(filePath, payload, 0o600)
    this.diskFingerprint = await recordSettingsWrite(filePath, payload)
    this.diskSnapshot = merged
    this.diskRemovedProjects = removed
    this.mergedWrite = { savedAt: stampOf(file), choices: this.syncChoices(merged, unset) }

    const previous = this.current
    const combined = mergeExternalSettings(local, previous, merged)
    for (const key of unset) {
      if (!isDeepStrictEqual(valueAt(merged, key), valueAt(combined, key))) unset.delete(key)
    }
    this.unset = unset
    this.removedProjects = mergeRemovedProjects(
      localRemoved,
      this.removedProjects,
      removed,
      local.marketplace,
      merged.marketplace,
      combined.marketplace,
    )
    this.setCurrent(combined, 'refresh')
    this.saveListen()
    if (!isDeepStrictEqual(combined, merged)) this.save()
    const changed = changedSections(previous, combined)
    if (changed.size > 0) this.tell(combined, changed)
  }

  /** Use the snapshot current at publication, including edits made while a write was pending. */
  private setCurrent(next: SettingsFile, change: SettingsChange): void {
    transferMcpUndo(this.current, next, change === 'edit' ? UNINSTALL_HOLD_MS : null)
    this.current = next
  }

  private replace(
    next: SettingsFile,
    change: SettingsChange = 'edit',
    write?: McpEditWrite,
  ): SettingsFile {
    const changed = changedSections(this.current, next)
    if (changed.size === 0) return this.current
    for (const key of this.unset) {
      if (!isDeepStrictEqual(valueAt(this.current, key), valueAt(next, key))) this.unset.delete(key)
    }
    if (this.recovery) {
      // Relay operations also write outside update(). The automatic agent picked by
      // firstStart is not an edit.
      for (const key of Object.keys(this.recovery)) {
        if (
          key.startsWith('remote.') &&
          !isDeepStrictEqual(valueAt(this.current, key), valueAt(next, key))
        )
          delete this.recovery[key]
      }
    }
    this.setCurrent(next, change)
    this.save()
    this.tell(next, changed, write)
    return next
  }

  private tell(settings: SettingsFile, changed: Set<SettingsSection>, write?: McpEditWrite): void {
    const uninstalled = write?.uninstalled
    if (changed.has('marketplace') && this.marketKeys) {
      const inputs = this.marketKeys.prune(uninstalled)
      if (write) write.inputs = inputs
    }
    for (const listener of this.listeners) {
      try {
        listener(settings, changed, uninstalled)
      } catch (error) {
        log.error('A settings listener failed', error)
      }
    }
  }

  private save(snapshot = this.current): void {
    this.saveRevision++
    const raw = withRemovedProjects(without(snapshot, this.unset), this.removedProjects)
    const file = stamped(this.path, raw)
    const choices = this.syncChoices()
    const recovering = this.recovery !== undefined
    this.writer?.schedule(file, () => {
      const written = this.mergedWrite ?? { savedAt: stampOf(file), choices }
      this.mergedWrite = undefined
      return rememberSettings(dirname(this.path), written, recovering)
    })
    this.saveListen()
  }

  /** Keeps the copy of where direct connections may listen, once something was picked. */
  private saveListen(): void {
    const listen = this.current.remote.direct.listen ?? null
    if (listen === null && !this.savedListen) return
    if (JSON.stringify(listen) === JSON.stringify(this.savedListen)) return
    this.savedListen = listen
    this.listenWriter?.schedule(directListenFile(listen))
  }
}
