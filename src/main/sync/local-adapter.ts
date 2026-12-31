// 本机工作区同步数据读写适配器：
// - 主进程侧：读写便携设置（SettingsStore）、自定义主题（ThemeStore）、脱敏 MCP/Skill 索引、
//   斜杠命令、智能体角色、Workflow 定义与 SSH 书签元数据（SshVault）；
// - agent-host 桥接侧：读写已安装非开发插件、自建纯文本 Skill 目录、Bot 人设模板、
//   Routines 定时任务模板与无 Key 模型服务商结构，保证内存态与 UI 实时刷新；
// - 全程严格遵守白名单边界，绝不泄露或覆盖任何本机密钥、渠道凭据、主机归属或 Routine 暂停态。

import { lstat, mkdir, readdir, readFile } from 'node:fs/promises'
import { join } from 'node:path'
import { isDeepStrictEqual } from 'node:util'
import { botSyncMode, isBlankBotClone } from '@shared/bots'
import {
  CONFIG_SYNC_COLLECTION_DOMAINS,
  CONFIG_SYNC_DOMAINS,
  decodeSyncItemId,
  type ConfigSyncDomain,
  type SyncOptionalDomains,
} from '@shared/config-sync'
import {
  isPortableAgent,
  memorySyncFingerprint,
  normalizeLocalCustomSkillId,
  withLocalAgentIds,
  withLocalAgents,
  type HostConfigSyncBridge,
  type HostSyncApplyRequest,
  type HostSyncBotPersonaItem,
  type HostSyncBotPersonaSnapshot,
  type HostSyncCustomSkillItem,
  type HostSyncModelProviderItem,
  type HostSyncPluginItem,
  type HostSyncProjectMetaItem,
  type HostSyncRoutineItem,
  type SyncUnavailableItem,
  type SyncUnavailableScope,
} from '@shared/config-sync-bridge'
import { HOSTS_FILE, parseKnownHost, type HostRelayRoute } from '@shared/remote/hosts'
import { isRelayRoutingMode } from '@shared/remote/relay'
import { isPortableSshAuthType } from '@shared/ssh-vault'
import { encodeProviderModelChoice, moveProviderRefs } from '@shared/agent-providers'
import { normalizeMemoryProvidersConfig } from '@shared/plugin-memory'
import { keepSpecSecrets } from '@shared/left-out-values'
import type { MarketServer, MarketSkill } from '@shared/marketplace'
import {
  DEFAULT_SETTINGS,
  type OwnRelayConfig,
  type SettingsFile,
  type SettingsPatch,
} from '@shared/settings'
import { THEME_ID } from '@shared/themes'
import {
  carriedKeyTargets,
  givenKeys,
  isShownByCommand,
  mcpTargetOf,
  targetsOfKeys,
  withConfirmedKeys,
  type KeyTargets,
} from '@shared/yuyu/mcp-key-targets'
import { USER_COMMANDS_DIR } from '../../agent-host/commands/service'
import { USER_ROLES_DIR } from '../../agent-host/roles/service'
import type { MarketKeys, MarketKeyValues } from '../market-keys'
import { DamagedRecords } from '../../agent-host/damaged-records'
import { HOSTS_VERSION } from '../../remote-host/hosts'
import { readJsonFile } from '../json-file'
import { unreadFiles } from '../unread-files'
import type { SettingsStore } from '../settings'
import {
  mergeSettings,
  normalizeLenientSettingField,
  SettingsError,
  validateSettingsPatch,
} from '../settings-schema'
import type { SshSecretsStore } from '../ssh-secrets'
import { SshCredentialSourceConflictError, type SshVault } from '../ssh-vault'
import type { ThemeStore } from '../themes'
import { folderScope, optionalDomainKeyOf, SyncGaps } from './availability'
import { canCopyConflictValue } from './conflict-copy'
import { planCommandUndo } from './command-rollback'
import { canonicalJson, computeSyncChecksum } from './merge'
import { matchesSecretSource } from './plugin-ids'
import { hasPlaces, placeNameOf, SyncRanges } from './read-ranges'
import { SyncBackendError, syncErrorKind } from './cloud-backend'
import {
  lossesOf,
  noteRestoredFolder,
  noteReturned,
  type FolderIssue,
  rememberFiles,
  writeForSync,
  type SyncedFilesLoss,
} from './synced-files'
import {
  assertSyncRollbackSucceeded,
  type LocalSyncAdapter,
  type SyncApplyBatch,
  type SyncApplyItemOutcome,
  type SyncApplyResult,
  type SyncRestoreContext,
  type SyncRollbackOperation,
} from './manager'
import { isLocalBundleItem, portableVault } from './local-bundles'
import {
  applySyncedCustomSkillUpserts,
  mergeMarketChanges,
  upsertMarketEntryById,
  applySyncedSkillRefUpserts,
  type MarketConflict,
  type PendingSkillRefUpsert,
} from './market-apply'
import {
  CLIENT_PREFS_KEYS,
  exportPortableWorkspace,
  isAddedAgentEnv,
  isClearedSetting,
  memoryItemId,
  sanitizeSshBookmark,
  THEME_TWEAK_SYNC_PREFIX,
  type ExportedSyncItems,
  type LocalOriginals,
  type LocalBotOwnerIdentity,
  type LocalCommandRoleInput,
  type LocalHostsNetworkInput,
  type LocalSecretsVaultInput,
  type LocalSyncInput,
  type LocalThemeInput,
  type LocalThemeTweakInput,
  type LocalWorkflowInput,
  type PortableBotPersonaItem,
  type PortableClientPrefsItem,
  type PortableCommandRoleItem,
  type PortableHostsNetworkItem,
  type PortableMcpItem,
  type PortableMemoryItem,
  type PortableOptionalItem,
  type PortableOwnRelayItem,
  type PortablePluginItem,
  type PortableSecretItem,
  type PortableSkillItem,
  type PortableSshBookmarkItem,
  type PortableSshCredentialItem,
  type PortableTasksBoardItem,
  type PortableThemeItem,
  type PortableWorkflowItem,
} from './provider'
import { mergeSyncedRelayOrder, portableRelayOrder } from './relay-order'
import { SPLIT_SETTINGS, portableAtLimit, splitSetting } from './split-settings'
import { keepsLocalLogin, resolveSyncedBookmarkCredential } from './ssh-bookmarks'
import { applySyncFileOps, sanitizeSyncFileStem } from './file-apply'
import { withoutLocalChoices } from './local-agents'
import {
  applyIsolatedSettingsPatch,
  mergeValidatedClientPrefsPatch,
  preparePortableSettingsPatch,
} from './settings-apply'

const FILE_MODE = 0o600
// Reject dot-prefixed filenames (matching CommandsService and RolesService) so hidden files are
// never exported, renamed by sanitizeSyncFileStem, or resurrected across devices.
const SAFE_NAME_RE = /^[a-zA-Z0-9_-][a-zA-Z0-9._-]*$/

/** 由 agent-host 托管的全部同步子域，未就绪时统一标记为暂不可用。 */
const ALL_HOST_SYNC_SCOPES: readonly SyncUnavailableScope[] = [
  'plugins',
  'skills.custom',
  'optional.botPersonas',
  'optional.routines',
  'optional.modelProviders',
  'memory',
  'tasksBoard',
]

export interface DesktopLocalSyncLogger {
  info(message: string): void
  warn(message: string): void
  error(message: string, error?: unknown): void
}

export interface SyncDirFsOps {
  readdir?: (dirPath: string) => Promise<string[]>
  readFile?: (filePath: string, encoding: 'utf8') => Promise<string>
}

export interface DesktopLocalSyncAdapterDeps {
  syncDirFs?: SyncDirFsOps
  userDataPath: string
  settings: SettingsStore
  themes?: ThemeStore
  sshVault?: SshVault
  /** 可选：本机市场/模型服务商/MCP/Bot/插件凭据存储（用于 `secrets` E2EE 凭据库域）。 */
  marketKeys?: Pick<MarketKeys, 'contentsForHost' | 'isReadOnly' | 'applySyncSecrets'> &
    Partial<
      Pick<
        MarketKeys,
        | 'approve'
        | 'serversReturned'
        | 'pluginSecretsForSync'
        | 'capturePluginVersions'
        | 'pluginClearState'
        | 'pluginConflictPreview'
      >
    >
  /** 可选：本机 SSH 凭据密钥库（用于 `secrets` E2EE 凭据库域）。 */
  sshSecrets?: Pick<SshSecretsStore, 'pushPayload' | 'set' | 'delete' | 'flushWritten' | 'readOnly'>
  /** Legacy single self-hosted relay access key reader/writer (kept for older callers). */
  ownRelayKey?: {
    read(): Promise<string | null>
    write(key: string | null): Promise<void>
  }
  /** Per-ID self-hosted relay access keys reader/writer (for `service:own-relay-key:<id>`). */
  ownRelayKeys?: {
    read(): Promise<Record<string, string>>
    set(id: string, key: string): Promise<void>
    delete(id: string): Promise<void>
  }
  /** 可选：读写 Cloudflare 分享 API Token（用于 `secrets` 域）。 */
  cloudflareToken?: {
    read(): Promise<string | null>
    write(token: string | null): Promise<void>
  }
  /** 可选：读写已配对远端主机的自定义显示名与中继路由偏好（用于 `hosts-network` 域 `host_alias`）。 */
  hostAliases?: {
    /** 返回 null 表示远端主机列表尚未就绪，本轮跳过读写与删除判定。 */
    list(): Array<{
      hostId: string
      displayName?: string | null
      relayRoute?: HostRelayRoute
    }> | null
    apply(alias: {
      hostId: string
      displayName?: string | null
      relayRoute?: HostRelayRoute
    }): Promise<void> | void
    remove?(hostId: string): Promise<void> | void
    /** Whether what `list` gave is on the disk; null when nobody can tell now. */
    flushWritten?(): Promise<boolean | null>
  }
  /** Optional local host identity for attributing single-host Bots during config sync. */
  hostIdentity?: {
    getSelf(): Promise<LocalBotOwnerIdentity> | LocalBotOwnerIdentity
  }
  /** Optional policy flag disabling auto-instantiation of synced Bots (backup-only mode). */
  isBotPersonasBackupOnly?: () => boolean
  /** 可选：通往 agent-host 的同步读写桥接；未注入或未就绪时优雅降级。 */
  agentHost?: HostConfigSyncBridge
  log?: DesktopLocalSyncLogger
}

/** Optional runtime sync context injected by `ConfigSyncService` when adapter deps omit it. */
export interface DesktopBotSyncContext {
  getSelf: () => Promise<LocalBotOwnerIdentity> | LocalBotOwnerIdentity
  isBackupOnly: () => boolean
}

function isBotPersonaOwnedBySelf(
  persona: PortableBotPersonaItem,
  self: LocalBotOwnerIdentity | null,
): boolean {
  if (!self) return false
  if (persona.homeHostId && self.hostId) {
    return persona.homeHostId === self.hostId
  }
  if (persona.homeDeviceId && self.deviceId) {
    return persona.homeDeviceId === self.deviceId
  }
  return false
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
}

/** Only the written list includes paired hosts whose last alias was deliberately cleared.
 * A newer file gives the store an empty view, so the entire scope is unavailable (undefined). */
async function unreadHostIds(dir: string, hasNames: boolean): Promise<string[] | null | undefined> {
  const ids = await DamagedRecords.hostIds(dir)
  if (hasNames && !ids?.length) return ids
  const file = await readJsonFile(join(dir, ...HOSTS_FILE))
  if (file.kind === 'missing') return ids
  if (
    file.kind !== 'ok' ||
    !isRecord(file.value) ||
    file.value.version !== HOSTS_VERSION ||
    !Array.isArray(file.value.hosts)
  ) {
    return undefined
  }
  if (!ids?.length) return ids
  const paired = new Set(file.value.hosts.map((host) => parseKnownHost(host)?.id))
  return ids.filter((id) => !paired.has(id))
}

function errorMessage(error: unknown): string {
  return error instanceof Error ? error.message : String(error)
}

/** What became of reading a folder; a missing one may be a first start or lost content. */
type FolderState = 'ok' | 'missing' | 'unreadable'

async function listFolder(
  dir: string,
  fs?: SyncDirFsOps,
): Promise<{ state: FolderState; names: string[] }> {
  try {
    return { state: 'ok', names: await (fs?.readdir ?? readdir)(dir) }
  } catch (error) {
    const missing = (error as NodeJS.ErrnoException).code === 'ENOENT'
    return { state: missing ? 'missing' : 'unreadable', names: [] }
  }
}

/** Reads a file; null when it is gone by now, which is a deletion, unlike one that fails. */
async function readListedFile(file: string, fs?: SyncDirFsOps): Promise<string | null> {
  try {
    return await (fs?.readFile ?? readFile)(file, 'utf8')
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code !== 'ENOENT') throw error
    // A link whose target is gone still stands in the folder.
    try {
      await lstat(file)
    } catch (statError) {
      if ((statError as NodeJS.ErrnoException).code === 'ENOENT') return null
    }
    throw error
  }
}

/** 读取指定目录下的纯文本 Markdown 文件作为命令或角色条目。 */
export async function readMarkdownDir(
  dir: string,
  kind: 'command' | 'role',
  fs?: SyncDirFsOps,
): Promise<{
  state: FolderState
  entries: LocalCommandRoleInput[]
  unreadable: SyncUnavailableItem[]
}> {
  const { state, names } = await listFolder(dir, fs)
  const entries: LocalCommandRoleInput[] = []
  const unreadable: SyncUnavailableItem[] = []
  for (const name of names) {
    if (!name.endsWith('.md') || !SAFE_NAME_RE.test(name)) continue
    const stem = name.slice(0, -3)
    try {
      const content = await readListedFile(join(dir, name), fs)
      if (content !== null) entries.push({ id: stem, kind, name: stem, content })
    } catch {
      unreadable.push({
        domain: 'commands-roles',
        itemId: `${kind}:${stem}`,
        title: stem,
        reason: 'read_failed',
      })
    }
  }
  return { state, entries, unreadable }
}

/** 从 `state/workflows.json` 解析插件自带的只读工作流 ID 集合，防止裸扫目录时误导出。 */
async function readPluginWorkflowIdsFromState(
  stateFile: string,
  extraIds?: readonly string[],
): Promise<Set<string>> {
  const pluginIds = new Set<string>()
  for (const id of extraIds ?? []) {
    if (!id) continue
    pluginIds.add(id)
    pluginIds.add(id.toLowerCase())
  }
  try {
    const raw = await readFile(stateFile, 'utf8')
    const parsed: unknown = JSON.parse(raw)
    if (isRecord(parsed) && isRecord(parsed.entries)) {
      for (const [id, entry] of Object.entries(parsed.entries)) {
        if (!isRecord(entry)) continue
        const isPlugin =
          entry.source === 'plugin' || (isRecord(entry.origin) && entry.origin.kind === 'plugin')
        if (isPlugin) {
          pluginIds.add(id)
          pluginIds.add(id.toLowerCase())
        }
      }
    }
  } catch {
    // 状态文件缺失或损坏时回退为 extraIds，不阻断用户工作流同步
  }
  return pluginIds
}

function workflowExtRank(name: string): number {
  if (name.endsWith('.yaml')) return 0
  if (name.endsWith('.yml')) return 1
  return 2
}

/** 读取用户自建 Workflow 定义文件（YAML/Markdown），严格排除插件自带的只读工作流并按后缀优先级去重。 */
export async function readWorkflowsDir(
  dir: string,
  pluginWorkflowIds: ReadonlySet<string>,
  fs?: SyncDirFsOps,
  wanted?: ReadonlySet<string>,
): Promise<{
  state: FolderState
  entries: LocalWorkflowInput[]
  unreadable: SyncUnavailableItem[]
}> {
  const { state, names } = await listFolder(dir, fs)
  const candidates = names
    .filter(
      (name) =>
        (name.endsWith('.yaml') || name.endsWith('.yml') || name.endsWith('.md')) &&
        SAFE_NAME_RE.test(name),
    )
    .sort((a, b) => workflowExtRank(a) - workflowExtRank(b) || a.localeCompare(b))
  const seenStems = new Set<string>()
  const entries: LocalWorkflowInput[] = []
  const unreadable: SyncUnavailableItem[] = []
  for (const name of candidates) {
    const stem = name.replace(/\.(?:ya?ml|md)$/, '')
    const lowerStem = stem.toLowerCase()
    if (pluginWorkflowIds.has(stem) || pluginWorkflowIds.has(lowerStem)) continue
    if (seenStems.has(lowerStem)) continue
    if (wanted && !wanted.has(stem)) continue
    try {
      const content = await readListedFile(join(dir, name), fs)
      if (content === null) continue
      entries.push({ id: stem, name: stem, content, source: { kind: 'custom' } })
    } catch {
      unreadable.push({ domain: 'workflows', itemId: stem, title: stem, reason: 'read_failed' })
    }
    // Only a vanished file lets a lower priority extension take its place.
    seenStems.add(lowerStem)
  }
  return { state, entries, unreadable }
}

/** The settings nobody chose, with the parts of them that sync under a key of their own. */
function withSplitParts(unset: readonly string[]): string[] {
  const parts = Object.entries(SPLIT_SETTINGS).filter(([, { parent }]) => unset.includes(parent))
  return [...unset, ...parts.map(([key]) => key)]
}

function withoutUndefined(value: object): object {
  return Object.fromEntries(Object.entries(value).filter(([, field]) => field !== undefined))
}

/** Whether this version would take `patch`; one value it refuses fails the whole change. */
function isAccepted(patch: unknown): boolean {
  try {
    validateSettingsPatch(patch)
    return true
  } catch (error) {
    if (error instanceof SettingsError) return false
    throw error
  }
}

/** 将 `PortablePluginItem` 映射为发往 `agent-host` 的结构化同步项。 */
function toHostPluginItem(item: PortablePluginItem): HostSyncPluginItem {
  return {
    id: item.id,
    source: structuredClone(item.source),
    name: item.name,
    title: item.title,
    version: item.version,
    revision: item.revision,
    origin: item.origin,
    enabled: Boolean(item.enabled),
    values: structuredClone(item.values),
    ...(item.toolAgents !== undefined
      ? { toolAgents: item.toolAgents === 'all' ? 'all' : [...item.toolAgents] }
      : {}),
    ...(item.channelKinds !== undefined
      ? { channelKinds: structuredClone(item.channelKinds) }
      : {}),
    hasScript: Boolean(item.hasScript),
    ...(item.hasNativeBinary ? { hasNativeBinary: true } : {}),
    ...(item.agreedAccess ? { agreedAccess: [...item.agreedAccess] } : {}),
    permissions: [...item.permissions],
    needsCredentials: Boolean(item.needsCredentials),
  }
}

/** The files whose contents sync takes from the stores that hold them, which cannot tell. */
const SYNCED_FILES = new Set([
  'settings.json',
  'ssh-servers.json',
  'published-artifacts.json',
  'theme-sources.json',
])

/**
 * 桌面端工作区同步适配器：打通全部 7 个核心域 + 4 个可选扩展域的本机读写、删除与安全回滚。
 */
export class DesktopLocalSyncAdapter implements LocalSyncAdapter {
  private readonly commandsDir: string
  private readonly rolesDir: string
  private readonly workflowsDir: string
  private readonly workflowsStateFile: string
  private botSyncContext: DesktopBotSyncContext | null = null
  private readonly unstampedFolders = new Set<string>()
  private themeDigests = new Map<
    string,
    { item: LocalThemeInput | LocalThemeTweakInput; checksum: string }
  >()
  private loggedFailedThemes = ''

  constructor(private readonly deps: DesktopLocalSyncAdapterDeps) {
    this.commandsDir = join(deps.userDataPath, USER_COMMANDS_DIR)
    this.rolesDir = join(deps.userDataPath, USER_ROLES_DIR)
    this.workflowsDir = join(deps.userDataPath, 'workflows')
    this.workflowsStateFile = join(deps.userDataPath, 'state', 'workflows.json')
  }

  /** Supplies host identity and backup-only policy from ConfigSyncService when not wired directly. */
  setBotSyncContext(context: DesktopBotSyncContext): void {
    this.botSyncContext = context
  }

  private async resolveHostIdentity(): Promise<LocalBotOwnerIdentity | null> {
    if (this.deps.hostIdentity) {
      return await this.deps.hostIdentity.getSelf()
    }
    if (this.botSyncContext) {
      return await this.botSyncContext.getSelf()
    }
    return null
  }

  private isBackupOnly(): boolean {
    if (this.deps.isBotPersonasBackupOnly) return this.deps.isBotPersonasBackupOnly()
    return this.botSyncContext?.isBackupOnly() ?? false
  }

  /** The host's warnings name items, so the log gets only how many there were. */
  private logHostWarnings(warnings: readonly string[]): void {
    if (warnings.length > 0) {
      this.deps.log?.warn(`agent-host reported ${warnings.length} sync warning(s)`)
    }
  }

  /** Exports have fresh objects on every read, including base64 for each package asset.
   * Compare their contents and retain only the most recent set of packages. */
  private themeChecksums(themes: LocalThemeInput[], tweaks: LocalThemeTweakInput[]) {
    const previous = this.themeDigests
    this.themeDigests = new Map()
    const digest = (item: LocalThemeInput | LocalThemeTweakInput): string => {
      const id = 'themeId' in item ? `tweak:${item.themeId}` : item.id
      const cached = previous.get(id)
      const entry =
        cached && isDeepStrictEqual(cached.item, item)
          ? cached
          : { item, checksum: computeSyncChecksum(item) }
      this.themeDigests.set(id, entry)
      return entry.checksum
    }
    return {
      themes: computeSyncChecksum(themes.map(digest)),
      'theme-tweaks': computeSyncChecksum(tweaks.map(digest)),
    }
  }

  private async reloadFolder(name: string): Promise<boolean> {
    if (name === 'bots') {
      const result = await this.deps.agentHost?.applyChanges({ restoreBotPersonas: true })
      return result?.botPersonasRestored === true
    }
    if (!this.deps.themes || (name !== 'themes' && name !== 'theme-tweaks')) return false
    await this.deps.themes.reloadSyncedFolder(name)
    return true
  }

  /** Keep the affected folders paused for this round. Only the next pull can forget old metadata
   * before comparing the newly read contents, including after a failed pull. */
  async resumeRestoredFolders(issues: readonly FolderIssue[]): Promise<boolean> {
    let resumed = false
    for (const issue of issues) {
      if (issue.reason !== 'folder_restored') continue
      try {
        if (!(await this.reloadFolder(issue.name))) continue
        if (await noteRestoredFolder(this.deps.userDataPath, issue.name, issue.stamp))
          resumed = true
      } catch (error) {
        // Keep the old marker as evidence and retry just this folder next round.
        this.deps.log?.warn(`Could not reload ${issue.name}: ${syncErrorKind(error)}`)
      }
    }
    return resumed
  }

  capturePluginVersions() {
    return this.deps.marketKeys?.capturePluginVersions?.() ?? null
  }

  pluginClearState(id: string) {
    return this.deps.marketKeys?.pluginClearState?.(id)
  }

  pluginConflictPreview(id: string) {
    return this.deps.marketKeys?.pluginConflictPreview?.(id)
  }

  providerKeyForMasking(id: string): string | undefined {
    return this.deps.marketKeys?.contentsForHost().providerKeys?.[id]
  }

  async moveModelProvider(fromId: string, toId: string): Promise<void> {
    // With the key store unreadable, the key would stay behind for whichever provider comes next.
    if (!this.deps.marketKeys || this.deps.marketKeys.isReadOnly()) {
      throw new Error('market_keys_unavailable')
    }
    const result = await this.deps.agentHost?.applyChanges({ providerMoves: [{ fromId, toId }] })
    const outcome = result?.outcomes?.providerMoves?.[0]
    if (outcome?.status !== 'applied') {
      throw new Error(outcome?.reason ?? 'agent_host_unavailable')
    }
    this.moveSettingsProvider(fromId, toId)
    if (await this.moveWorkflowsProvider(fromId, toId)) {
      await this.deps.agentHost?.applyChanges({ refreshWorkflows: true })
    }
  }

  private moveSettingsProvider(fromId: string, toId: string): void {
    for (const [section, value] of Object.entries(this.deps.settings.get())) {
      if (!isRecord(value)) continue
      for (const [key, before] of Object.entries(value)) {
        const after = moveProviderRefs(before, fromId, toId)
        if (after === before) continue
        try {
          this.deps.settings.update({ [section]: { [key]: after } })
        } catch (error) {
          this.deps.log?.warn(
            `Could not point ${section}.${key} at the moved provider: ${syncErrorKind(error)}`,
          )
        }
      }
    }
  }

  private async moveWorkflowsProvider(fromId: string, toId: string): Promise<boolean> {
    const from = encodeProviderModelChoice(fromId, '')
    let moved = false
    for (const name of await readdir(this.workflowsDir).catch((): string[] => [])) {
      if (!/\.(?:ya?ml|md)$/.test(name) || !SAFE_NAME_RE.test(name)) continue
      const file = join(this.workflowsDir, name)
      try {
        const content = await readFile(file, 'utf8')
        if (!content.includes(from)) continue
        const next = content.replaceAll(from, encodeProviderModelChoice(toId, ''))
        await writeForSync(file, next, FILE_MODE)
        moved = true
      } catch (error) {
        this.deps.log?.warn(
          `Could not point a workflow at the moved provider: ${syncErrorKind(error)}`,
        )
      }
    }
    return moved
  }

  /** The names of the workflows plugins brought, as given and in lower case. */
  private async pluginWorkflowIds(): Promise<ReadonlySet<string>> {
    const host = await this.deps.agentHost?.readSnapshot().catch(() => null)
    return readPluginWorkflowIdsFromState(this.workflowsStateFile, host?.pluginWorkflowIds)
  }

  async readConflictWorkflows(ids: ReadonlySet<string>): Promise<LocalSyncInput> {
    if (this.deps.settings.readOnly) return {}
    const host = await this.deps.agentHost?.readSnapshot().catch(() => null)
    const plugins = await readPluginWorkflowIdsFromState(
      this.workflowsStateFile,
      host?.pluginWorkflowIds,
    )
    const workflows = await readWorkflowsDir(this.workflowsDir, plugins, this.deps.syncDirFs, ids)
    return {
      workflows: workflows.entries,
      unavailableScopes: host?.unavailableScopes ?? [],
      unavailableItems: [...workflows.unreadable, ...(host?.unavailableItems ?? [])],
    }
  }

  async readLocalInput(canReloadFolder?: (name: string) => boolean): Promise<LocalSyncInput> {
    // What stands in for a file that could not be read would go to the other computers as changes.
    const unread = unreadFiles().filter((name) => SYNCED_FILES.has(name))
    if (unread.length > 0) throw new Error(`Could not read ${unread.join(', ')}`)
    if (this.deps.settings.readOnly) {
      throw new Error('settings.json is from a newer version, so this computer does not sync')
    }
    // A backup can replace the folder without changing its stamp while a write is
    // pending. Do not certify cached contents as the contents of that backup.
    for (const name of this.unstampedFolders) {
      if (!canReloadFolder?.(name)) continue
      try {
        if (await this.reloadFolder(name)) this.unstampedFolders.delete(name)
      } catch (error) {
        this.deps.log?.warn(`Could not reload ${name}: ${syncErrorKind(error)}`)
      }
    }
    const file = this.deps.settings.get()
    const themes: LocalThemeInput[] = this.deps.themes ? await this.deps.themes.syncInputs() : []
    const themeTweaks: LocalThemeTweakInput[] = this.deps.themes
      ? await this.deps.themes.syncTweakInputs()
      : []
    const failedThemeIds = this.deps.themes?.failedThemeIds?.() ?? []
    const failedThemes = failedThemeIds.join(', ')
    const loggedBefore = failedThemes === this.loggedFailedThemes
    this.loggedFailedThemes = failedThemes
    if (failedThemeIds.length > 0 && !loggedBefore) {
      this.deps.log?.warn(
        `Skipping deletion check for ${failedThemeIds.length} theme(s) that failed to load`,
      )
    }

    let hostUnwritten = false
    const [commands, roles, hostSnapshot] = await Promise.all([
      readMarkdownDir(this.commandsDir, 'command', this.deps.syncDirFs),
      readMarkdownDir(this.rolesDir, 'role', this.deps.syncDirFs),
      this.deps.agentHost
        ? this.deps.agentHost.readSnapshot().catch((error: unknown) => {
            hostUnwritten = syncErrorKind(error) === 'write_failed'
            this.deps.log?.warn(
              `Failed to read agent-host sync snapshot, degrading gracefully: ${syncErrorKind(error)}`,
            )
            return null
          })
        : Promise.resolve(null),
    ])
    const pluginWorkflowIds = await readPluginWorkflowIdsFromState(
      this.workflowsStateFile,
      hostSnapshot?.pluginWorkflowIds,
    )
    const workflows = await readWorkflowsDir(
      this.workflowsDir,
      pluginWorkflowIds,
      this.deps.syncDirFs,
    )

    const sshSnapshot = this.deps.sshVault ? this.deps.sshVault.snapshot() : null
    const sshBookmarks = sshSnapshot ? sshSnapshot.servers : []
    const sshCredentials = sshSnapshot ? sshSnapshot.credentials : []
    const skillRefs = file.marketplace.skills.filter(
      (skill) => skill.source !== 'local' && skill.source !== 'plugin',
    )

    const unavailableScopes: SyncUnavailableScope[] =
      hostSnapshot === null ? [...ALL_HOST_SYNC_SCOPES] : [...hostSnapshot.unavailableScopes]
    const missingScopes: SyncUnavailableScope[] = []
    for (const [scope, folder] of [
      ['commandsRoles.commands', commands],
      ['commandsRoles.roles', roles],
      ['workflows', workflows],
    ] as const) {
      if (folder.state === 'unreadable') unavailableScopes.push(scope)
      else if (folder.state === 'missing') missingScopes.push(scope)
    }
    const unavailableItems: SyncUnavailableItem[] = [
      ...commands.unreadable,
      ...roles.unreadable,
      ...workflows.unreadable,
      ...(hostSnapshot?.unavailableItems ?? []),
    ]
    if (hostSnapshot === null) {
      if (this.deps.agentHost) {
        this.deps.log?.warn(
          'agent-host sync snapshot unavailable; skipping plugins, custom skills, Bots, Routines, model providers, memory and project metadata in this cycle',
        )
      }
    } else {
      this.logHostWarnings(hostSnapshot.warnings)
    }

    // 读取 E2EE 凭据库输入（严格故障隔离：钥匙串不可读时标记 unavailableScopes 绝不发删除墓碑）
    let secretsVault: LocalSecretsVaultInput | undefined
    if (
      this.deps.marketKeys ||
      this.deps.sshSecrets ||
      this.deps.ownRelayKeys ||
      this.deps.ownRelayKey ||
      this.deps.cloudflareToken
    ) {
      const vault: LocalSecretsVaultInput = {}
      if (this.deps.marketKeys) {
        if (this.deps.marketKeys.isReadOnly()) {
          unavailableScopes.push('secrets.marketKeys')
        } else {
          const push = this.deps.marketKeys.contentsForHost()
          if (push.providerKeys) vault.providerKeys = push.providerKeys
          vault.mcpValues = push.values
          vault.mcpTargets = Object.fromEntries(
            Object.entries(push.keyTargets ?? {}).map(([id, targets]) => [
              id,
              targetsOfKeys(push.values[id] ?? {}, targets),
            ]),
          )
          vault.mcpOauth = push.oauth
          vault.agentEnv = push.agentEnv
          vault.pluginSecrets = this.deps.marketKeys.pluginSecretsForSync?.() ?? push.pluginSecrets
          if (push.botWebhookSecrets) vault.botWebhookSecrets = push.botWebhookSecrets
          if (push.botChannelSecrets) vault.botChannelSecrets = push.botChannelSecrets
        }
      }
      if (this.deps.sshSecrets?.readOnly) {
        unavailableScopes.push('secrets.ssh')
      } else if (this.deps.sshSecrets) {
        try {
          vault.sshSecrets = this.deps.sshSecrets.pushPayload().byId
        } catch {
          unavailableScopes.push('secrets.ssh')
        }
      }
      if (this.deps.ownRelayKeys) {
        try {
          vault.ownRelayKeys = await this.deps.ownRelayKeys.read()
        } catch {
          unavailableScopes.push('secrets.ownRelayKeys')
        }
      } else if (this.deps.ownRelayKey) {
        try {
          vault.ownRelayKey = await this.deps.ownRelayKey.read()
        } catch {
          unavailableScopes.push('secrets.ownRelayKeys')
        }
      }
      if (this.deps.cloudflareToken) {
        try {
          vault.cloudflareToken = await this.deps.cloudflareToken.read()
        } catch {
          unavailableScopes.push('secrets.cloudflare')
        }
      }
      secretsVault = portableVault(vault, (item) => unavailableItems.push(item))
    }

    // 主机/网络/中继偏好输入（无私钥元数据）
    let hostAliases: LocalHostsNetworkInput['hostAliases']
    let damagedHostAliases: string[] | null | undefined
    if (this.deps.hostAliases) {
      try {
        const listed = this.deps.hostAliases.list()
        const written = listed === null ? null : await this.deps.hostAliases.flushWritten?.()
        if (written === false) {
          throw new SyncBackendError('write_failed', 'remote/hosts.json could not be written')
        }
        if (listed === null || written === null) {
          unavailableScopes.push('hostsNetwork.hostAliases')
        } else {
          damagedHostAliases = await unreadHostIds(this.deps.userDataPath, listed.length > 0)
          if (damagedHostAliases === undefined) unavailableScopes.push('hostsNetwork.hostAliases')
          else if (listed.length > 0) hostAliases = listed
        }
      } catch (error) {
        if (syncErrorKind(error) === 'write_failed') throw error
        unavailableScopes.push('hostsNetwork.hostAliases')
      }
    }
    const pending = this.deps.settings.pendingRelayChoices()
    const hostsNetwork: LocalHostsNetworkInput = {
      sshBookmarks,
      sshCredentials,
      ownRelays: file.remote.ownRelays.map((entry) => ({ ...entry })),
      relayPrefs: {
        relayRegions: file.remote.relayRegions ? [...file.remote.relayRegions] : null,
        relayMode: file.remote.relayMode,
        officialRelay: file.remote.officialRelay,
        communityRelay: file.remote.communityRelay,
        relayOrder:
          pending.relayOrder ?? portableRelayOrder(file.remote.relayOrder, file.remote.ownRelays),
        webhookRelayId: pending.webhookRelayId ?? file.remote.webhookRelayId,
        allowUserForwards: file.remote.allowUserForwards,
        allowLanForwards: file.remote.allowLanForwards,
        inboxRequireConfirm: file.remote.inbox.requireConfirm,
        inboxMinFreeBytes: file.remote.inbox.minFreeBytes,
      },
      ...(hostAliases ? { hostAliases } : {}),
    }

    const botOwner = await this.resolveHostIdentity()
    await this.settle()
    const folderIssues = await rememberFiles(
      this.deps.userDataPath,
      this.deps.settings.syncChoices(),
      {
        ...(this.deps.themes ? this.themeChecksums(themes, themeTweaks) : {}),
        ...(hostSnapshot && !unavailableScopes.includes('optional.botPersonas')
          ? { bots: computeSyncChecksum(hostSnapshot.botPersonas) }
          : {}),
      },
      this.unstampedFolders,
    ).catch((error: unknown) => {
      throw new SyncBackendError('write_failed', `sync/files.json: ${errorMessage(error)}`)
    })
    for (const { name, reason } of folderIssues) {
      if (reason === 'write_failed' && (name === 'bots' ? hostSnapshot : this.deps.themes))
        this.unstampedFolders.add(name)
      const scope = folderScope(name)
      if (scope) unavailableScopes.push(scope)
    }

    return {
      settings: file,
      unsetSettings: [
        ...withSplitParts(this.deps.settings.unsetKeys()),
        ...(hostSnapshot?.memoryProvidersUnset ? ['memory.providers'] : []),
      ],
      themes,
      ...(themeTweaks.length > 0 ? { themeTweaks } : {}),
      ...(failedThemeIds.length > 0 ? { failedThemeIds } : {}),
      skills: {
        disabledBuiltinSkills: file.marketplace.disabledBuiltinSkills ?? [],
        refs: skillRefs,
        customRefs: file.marketplace.skills.filter((skill) => skill.source === 'local'),
        ...(hostSnapshot ? { custom: hostSnapshot.customSkills } : {}),
      },
      mcp: {
        kettuBuiltin: {
          off: file.mcp.kettu.off,
          disabledGroups: file.mcp.kettu.disabledGroups,
          disabledTools: file.mcp.kettu.disabledTools,
        },
        servers: file.marketplace.mcp,
      },
      workflows: workflows.entries,
      commandsRoles: [...commands.entries, ...roles.entries],
      ...(hostSnapshot ? { plugins: hostSnapshot.plugins } : {}),
      optional: {
        sshBookmarks,
        sshCredentials,
        ...(botOwner ? { botOwner } : {}),
        ...(hostSnapshot
          ? {
              botPersonas: hostSnapshot.botPersonas,
              routines: hostSnapshot.routines,
              modelProviders: hostSnapshot.modelProviders,
            }
          : {}),
      },
      ...(hostSnapshot?.memories ? { memories: hostSnapshot.memories } : {}),
      ...(hostSnapshot?.deletedMemories ? { deletedMemories: hostSnapshot.deletedMemories } : {}),
      ...(hostSnapshot?.uninstalledPlugins
        ? { uninstalledPlugins: hostSnapshot.uninstalledPlugins }
        : {}),
      ...(hostSnapshot?.memoryProjects ? { memoryProjects: hostSnapshot.memoryProjects } : {}),
      ...(hostSnapshot?.memoryProviders ? { memoryProviders: hostSnapshot.memoryProviders } : {}),
      ...(secretsVault ? { secretsVault } : {}),
      hostsNetwork,
      damagedRoutines: hostSnapshot?.damagedRoutines,
      damagedHostAliases,
      ...(hostSnapshot?.projectMetas ? { tasksBoard: hostSnapshot.projectMetas } : {}),
      ...(unavailableScopes.length > 0 ? { unavailableScopes } : {}),
      ...(folderIssues.length ? { folderIssues } : {}),
      ...(hostUnwritten ? { unwrittenScopes: ALL_HOST_SYNC_SCOPES } : {}),
      ...(missingScopes.length > 0 ? { missingScopes } : {}),
      ...(unavailableItems.length > 0 ? { unavailableItems } : {}),
      ...(hostSnapshot?.readRanges ? { readRanges: hostSnapshot.readRanges } : {}),
    }
  }

  settingHere(key: string, value: unknown): unknown {
    if (key === 'atLimit' && isRecord(value)) return portableAtLimit(value)
    if (key === 'memory.providers') {
      const here = normalizeMemoryProvidersConfig(value)
      // Only what it does not know was left out, so the rest alone would not be the choice made.
      return canonicalJson(here) === canonicalJson(value) ? here : undefined
    }
    // It reads back as a missing value, which is what a clear leaves.
    if (isClearedSetting(key, value)) return value
    const split = splitSetting(key)
    const [section = '', field] = (split?.parent ?? key).split('.')
    const settingIn = (settings: SettingsFile): unknown => {
      const next = (settings as unknown as Record<string, unknown>)[section]
      return field === undefined ? next : isRecord(next) ? next[field] : undefined
    }
    const rest = settingIn(split?.dependsOnRest ? this.deps.settings.get() : DEFAULT_SETTINGS)
    const adjusted = field && !split ? normalizeLenientSettingField(section, field, value) : null
    const given = split ? split.with(rest, value) : adjusted?.handled ? adjusted.value : value
    const patch = { [section]: field === undefined ? given : { [field]: given } }
    if (!isAccepted(patch)) return undefined
    const here = settingIn(mergeSettings(DEFAULT_SETTINGS, patch as SettingsPatch))
    if (!split) return here
    const part = split.read(here)
    // yuyu: What an item comes after may not be here, and the place it gets instead is no choice.
    if (split.dependsOnRest) return part
    // One it cannot hold would read back as left out, which is another choice.
    return canonicalJson(part) === canonicalJson(value) ? value : undefined
  }

  recoverSyncedSettings(): Promise<boolean> {
    return this.deps.settings.recoverSyncedSettings()
  }

  losses(): Promise<SyncedFilesLoss[]> {
    return lossesOf(this.deps.userDataPath)
  }

  async lostContentReturned(): Promise<void> {
    await noteReturned(this.deps.userDataPath)
    this.deps.settings.finishSyncRecovery()
    this.deps.marketKeys?.serversReturned?.()
  }

  /** What sync read or wrote counts as here from now on, so a crash must not lose it. */
  private async settle(): Promise<void> {
    const { settings, sshVault, sshSecrets } = this.deps
    for (const [name, store] of [
      ['settings.json', settings],
      ['ssh-servers.json', sshVault],
      ['ssh-secrets.json', sshSecrets],
    ] as const) {
      if (store && !(await store.flushWritten())) {
        throw new SyncBackendError('write_failed', `${name} could not be written`)
      }
    }
  }

  /** `restored`: the snapshot the user restores, with what it held of the parts that never upload. */
  async applyRemoteChanges(
    batch: SyncApplyBatch,
    restored?: { originals?: LocalOriginals },
  ): Promise<SyncApplyResult> {
    const originals = restored?.originals
    const upsertOutcomes: SyncApplyItemOutcome[] = []
    const deleteOutcomes: SyncApplyItemOutcome[] = []
    const current = this.deps.settings.get()
    const local = current as unknown as Record<string, unknown>
    // Validate and leniently normalize incoming settings before touching any files on disk.
    const preparedSettings = preparePortableSettingsPatch(
      current,
      restored ? batch.settings : withoutLocalChoices(local, batch.settings),
      this.deps.log,
    )
    const settingsPatch = preparedSettings.patch
    const settingOutcomes = preparedSettings.outcomes

    let nextMcpServers: MarketServer[] | null = null
    let nextSkillRefs: MarketSkill[] | null = null
    const marketIds = { mcp: new Map<string, string>(), skills: new Map<string, string>() }
    let mcpServersMutated = false
    let skillRefsMutated = false
    let nextDisabledBuiltinSkills: string[] | null = null
    let disabledBuiltinSkillsItemId: string | null = null
    let nextKettuMcp: SettingsPatch['mcp'] | null = null
    let kettuBuiltinItemId: string | null = null
    let relayPrefsItemId: string | null = null
    const mcpServerUpserts: Array<{
      upsert: SyncApplyBatch['upserts'][number]
      item: Extract<PortableMcpItem, { kind: 'server' }>
    }> = []
    const skillRefUpserts: PendingSkillRefUpsert[] = []
    const commandRoleUpserts: Array<{ itemId: string; item: PortableCommandRoleItem }> = []
    const workflowUpserts: Array<{
      itemId: string
      item: PortableWorkflowItem
      stem: string
      rawStem: string
    }> = []
    const commandRoleDeletes: Array<{
      itemId: string
      kind: string
      stem: string
      rawStem: string
    }> = []
    const workflowFileDeletes: Array<{ itemId: string; stem: string; rawStem: string }> = []
    const themeUpserts: Array<{
      itemId: string
      item: Exclude<PortableThemeItem, { kind: 'tweak' }>
    }> = []
    const themeTweakUpserts: Array<{
      itemId: string
      item: Extract<PortableThemeItem, { kind: 'tweak' }>
    }> = []
    const themeDeletes: Array<{ itemId: string; themeId: string }> = []
    const themeTweakDeletes: Array<{ itemId: string; themeId: string }> = []
    const workflowDeletes: string[] = []
    const hostAliasUpserts: Array<{
      hostId: string
      displayName?: string | null
      relayRoute?: HostRelayRoute
    }> = []
    const hostAliasDeletes: Array<{ itemId: string; hostId: string }> = []
    const hasWorkflowBatchOps =
      batch.upserts.some((u) => u.domain === 'workflows') ||
      batch.deletes.some((d) => d.domain === 'workflows')
    const pluginWorkflowIds = hasWorkflowBatchOps
      ? await readPluginWorkflowIdsFromState(this.workflowsStateFile)
      : new Set<string>()

    const customSkillUpserts: HostSyncCustomSkillItem[] = []
    const customSkillUpsertIds: string[] = []
    const customSkillDeletes: string[] = []
    const customSkillDeleteIds: string[] = []
    const pluginUpserts: HostSyncPluginItem[] = []
    const pluginUpsertIds: string[] = []
    const pluginDeletes: string[] = []
    const pluginDeleteIds: string[] = []
    const botPersonaUpserts: HostSyncBotPersonaItem[] = []
    const botPersonaUpsertIds: string[] = []
    const relocatedBotUpsertIndices = new Set<number>()
    const botPersonaDeletes: string[] = []
    const botPersonaDeleteIds: string[] = []
    const hasIncomingBotPersona = batch.upserts.some(
      (u) => u.domain === 'optional' && isRecord(u.value) && u.value.kind === 'bot_persona',
    )
    const hasIncomingBotDelete = batch.deletes.some(
      (d) =>
        d.domain === 'optional' &&
        (decodeSyncItemId(d.itemId) ?? d.itemId).startsWith('bot-persona:'),
    )
    const selfIdentity = hasIncomingBotPersona ? await this.resolveHostIdentity() : null
    const backupOnly = hasIncomingBotPersona ? this.isBackupOnly() : false
    let localBotMap: Map<string, HostSyncBotPersonaSnapshot> | null = null
    if ((hasIncomingBotPersona || hasIncomingBotDelete) && this.deps.agentHost) {
      const snap = await this.deps.agentHost.readSnapshot().catch(() => null)
      if (snap && !snap.unavailableScopes.includes('optional.botPersonas')) {
        localBotMap = new Map(snap.botPersonas.map((entry) => [entry.bot.id, entry]))
      }
    }
    const routineUpserts: HostSyncRoutineItem[] = []
    const routineUpsertIds: string[] = []
    const routineDeletes: string[] = []
    const routineDeleteIds: string[] = []
    const modelProviderUpserts: HostSyncModelProviderItem[] = []
    const modelProviderUpsertIds: string[] = []
    const modelProviderDeletes: string[] = []
    const modelProviderDeleteIds: string[] = []
    const memoryUpserts: NonNullable<HostSyncApplyRequest['memoryUpserts']> = []
    const memoryUpsertIds: string[] = []
    const memoryDeletes: NonNullable<HostSyncApplyRequest['memoryDeletes']> = []
    const memoryDeleteIds: string[] = []
    const projectMetaUpserts: HostSyncProjectMetaItem[] = []
    const projectMetaUpsertIds: string[] = []
    const sshCredentialUpserts: Array<{
      domain: 'optional' | 'hosts-network'
      itemId: string
      item: PortableSshCredentialItem
    }> = []
    const sshBookmarkUpserts: Array<{
      domain: 'optional' | 'hosts-network'
      itemId: string
      item: PortableSshBookmarkItem
      replaces?: boolean
    }> = []
    type SshDelete = { domain: 'optional' | 'hosts-network'; itemId: string; id: string }
    const sshCredentialDeletes: SshDelete[] = []
    const sshBookmarkDeletes: SshDelete[] = []
    const marketSecretsPatch: {
      providerKeys: Record<string, string | null>
      mcpValues: Record<string, Record<string, string> | null>
      mcpTargets: Record<string, KeyTargets>
      mcpOauth: Record<string, string | null>
      agentEnv: Record<string, Record<string, string> | null>
      pluginSecrets: Record<string, Record<string, string> | null>
      botWebhookSecrets: Record<string, string | null>
      botChannelSecrets: Record<string, Record<string, string> | null>
    } = {
      providerKeys: {},
      mcpValues: {},
      mcpTargets: {},
      mcpOauth: {},
      agentEnv: {},
      pluginSecrets: {},
      botWebhookSecrets: {},
      botChannelSecrets: {},
    }
    const approvedServers: { id: string; from: string; target: string }[] = []
    let hasMarketSecretsChange = false
    const marketSecretUpsertIds: string[] = []
    const marketSecretDeleteIds: string[] = []
    let secretPlugins: LocalSyncInput['plugins']
    const pluginSecretItems = new Map<string, string>()
    const providerKeyUpserts: Array<{
      itemId: string
      id: string
      key: string
      addresses?: string[]
    }> = []
    const sshSecretsUpserts: Array<{
      itemId: string
      id: string
      secret: import('@shared/ssh-vault').SshCredentialSecret
    }> = []
    const sshSecretsDeletes: Array<{ itemId: string; id: string }> = []
    const ownRelayUpserts: Array<{ itemId: string; item: PortableOwnRelayItem }> = []
    const ownRelayDeletes: Array<{ itemId: string; relayId: string }> = []
    const pending = this.deps.settings.pendingRelayChoices()
    let incomingRelayOrder: string[] | undefined = undefined
    let legacySingleOwnRelay: { url: string; pin: string | null } | undefined = undefined
    let legacySingleOwnRelayEnabled: boolean | undefined = undefined
    let legacyOwnRelays: OwnRelayConfig[] | undefined = undefined
    const ownRelayKeyUpserts = new Map<string, { itemId: string; key: string }>()
    const ownRelayKeyDeletes = new Map<string, string[]>()
    let nextCloudflareToken: string | null | undefined = undefined
    let cloudflareTokenItemId: string | null = null

    /** Makes one deletion and reports whether it was made, so that one that was not is tried again. */
    const remove = async (
      what: string,
      items: ReadonlyArray<{ domain: Exclude<ConfigSyncDomain, 'settings'>; itemId: string }>,
      run: (() => unknown) | undefined,
      unavailable = 'unavailable',
    ): Promise<string | null> => {
      let reason = run ? null : unavailable
      try {
        await run?.()
      } catch (error: unknown) {
        reason = syncErrorKind(error)
      }
      if (reason !== null) this.deps.log?.warn(`Failed to delete synced ${what}: ${reason}`)
      for (const { domain, itemId } of items) {
        deleteOutcomes.push({
          domain,
          itemId,
          ...(reason === null ? { status: 'applied' } : { status: 'failed', reason }),
        })
      }
      return reason
    }

    const ensureMcpServers = (): MarketServer[] => {
      if (!nextMcpServers) nextMcpServers = [...current.marketplace.mcp]
      return nextMcpServers
    }
    const ensureSkillRefs = (): MarketSkill[] => {
      if (!nextSkillRefs) nextSkillRefs = [...current.marketplace.skills]
      return nextSkillRefs
    }

    // Only a newer version can hold it, so it stays in the cloud as it is and is tried again.
    const refuse = ({ domain, itemId }: (typeof batch.upserts)[number]): void => {
      upsertOutcomes.push({ domain, itemId, status: 'failed', reason: 'unsupported_value' })
    }

    for (const upsert of batch.upserts) {
      if (isLocalBundleItem(upsert.domain, upsert.itemId, upsert.value)) continue
      if (upsert.domain === 'themes') {
        const themeItem = upsert.value as PortableThemeItem
        if (themeItem && themeItem.kind === 'tweak' && THEME_ID.test(themeItem.themeId)) {
          themeTweakUpserts.push({ itemId: upsert.itemId, item: themeItem })
        } else if (themeItem && themeItem.kind !== 'tweak' && THEME_ID.test(themeItem.id)) {
          themeUpserts.push({ itemId: upsert.itemId, item: themeItem })
        } else {
          upsertOutcomes.push({
            domain: 'themes',
            itemId: upsert.itemId,
            status: 'failed',
            reason: 'invalid_payload',
          })
        }
        continue
      }

      if (upsert.domain === 'commands-roles') {
        commandRoleUpserts.push({
          itemId: upsert.itemId,
          item: upsert.value as PortableCommandRoleItem,
        })
        continue
      }

      if (upsert.domain === 'workflows') {
        const wf = upsert.value as PortableWorkflowItem
        const rawStem = wf.id || wf.name
        const stem = sanitizeSyncFileStem(rawStem)
        if (pluginWorkflowIds.has(stem) || pluginWorkflowIds.has(stem.toLowerCase())) {
          this.deps.log?.warn(`Skipped synced workflow because it is owned by an installed plugin`)
          upsertOutcomes.push({
            domain: 'workflows',
            itemId: upsert.itemId,
            status: 'deferred',
            reason: 'owned_by_plugin',
          })
          continue
        }
        workflowUpserts.push({ itemId: upsert.itemId, item: wf, stem, rawStem })
        continue
      }

      if (upsert.domain === 'mcp') {
        const mcpItem = upsert.value as PortableMcpItem
        if (mcpItem.kind === 'kettu_builtin') {
          kettuBuiltinItemId = upsert.itemId
          const kettuMcp = {
            kettu: {
              off: withLocalAgentIds(mcpItem.off, current.mcp.kettu.off),
              disabledGroups: [...mcpItem.disabledGroups],
              disabledTools: [...mcpItem.disabledTools],
            },
          }
          if (isAccepted({ mcp: kettuMcp })) nextKettuMcp = kettuMcp
          else refuse(upsert)
        } else if (mcpItem.kind === 'server') {
          marketIds.mcp.set(mcpItem.id, upsert.itemId)
          mcpServerUpserts.push({ upsert, item: mcpItem })
        }
        continue
      }

      if (upsert.domain === 'skills') {
        const skillItem = upsert.value as PortableSkillItem
        if (skillItem.kind === 'builtin_disabled') {
          disabledBuiltinSkillsItemId = upsert.itemId
          const disabledBuiltinSkills = [...skillItem.disabledBuiltinSkills]
          if (isAccepted({ marketplace: { disabledBuiltinSkills } })) {
            nextDisabledBuiltinSkills = disabledBuiltinSkills
          } else refuse(upsert)
        } else if (skillItem.kind === 'ref') {
          marketIds.skills.set(skillItem.id, upsert.itemId)
          skillRefUpserts.push({ itemId: upsert.itemId, item: skillItem })
        } else if (skillItem.kind === 'custom') {
          marketIds.skills.set(normalizeLocalCustomSkillId(skillItem.id), upsert.itemId)
          customSkillUpserts.push({
            kind: 'custom',
            id: skillItem.id,
            ...(upsert.expectedSkillDigest && { expectedSkillDigest: upsert.expectedSkillDigest }),
            name: skillItem.name,
            description: skillItem.description,
            agents: skillItem.agents === 'all' ? 'all' : [...skillItem.agents],
            on: Boolean(skillItem.on),
            files: skillItem.files.map((file) => ({
              relativePath: file.relativePath,
              content: file.content,
            })),
          })
          customSkillUpsertIds.push(upsert.itemId)
        }
        continue
      }

      if (upsert.domain === 'plugins') {
        const pluginItem = upsert.value as PortablePluginItem
        if (pluginItem && pluginItem.source) {
          pluginUpserts.push(toHostPluginItem(pluginItem))
          pluginUpsertIds.push(upsert.itemId)
        } else {
          upsertOutcomes.push({
            domain: 'plugins',
            itemId: upsert.itemId,
            status: 'failed',
            reason: 'invalid_payload',
          })
        }
        continue
      }

      if (upsert.domain === 'optional') {
        const opt = upsert.value as PortableOptionalItem
        if (opt.kind === 'ssh_credential') {
          sshCredentialUpserts.push({ domain: 'optional', itemId: upsert.itemId, item: opt })
        } else if (opt.kind === 'ssh_bookmark') {
          sshBookmarkUpserts.push({ ...upsert, domain: 'optional', item: opt })
        } else if (opt.kind === 'bot_persona') {
          const item = structuredClone(opt) as HostSyncBotPersonaItem
          const localMatch = localBotMap?.get(item.id)
          if (item.forceInstantiate) {
            botPersonaUpserts.push(item)
            botPersonaUpsertIds.push(upsert.itemId)
          } else if (item.syncMode === 'replica') {
            if (backupOnly && !localMatch) {
              upsertOutcomes.push({
                domain: 'optional',
                itemId: upsert.itemId,
                status: 'deferred',
                reason: 'backup_only',
              })
            } else {
              botPersonaUpserts.push(item)
              botPersonaUpsertIds.push(upsert.itemId)
            }
          } else if (isBotPersonaOwnedBySelf(opt, selfIdentity)) {
            botPersonaUpserts.push(item)
            botPersonaUpsertIds.push(upsert.itemId)
          } else if (!localMatch) {
            // Single-host Bot owned by another computer: keep encrypted backup without cloning locally.
            upsertOutcomes.push({
              domain: 'optional',
              itemId: upsert.itemId,
              status: 'deferred',
              reason: 'single_host_remote_owner',
            })
          } else {
            const remoteClaimedAt =
              typeof item.homeClaimedAt === 'number' && Number.isFinite(item.homeClaimedAt)
                ? item.homeClaimedAt
                : 0
            const localClaimedAt = localMatch.bot.homeClaimedAt ?? 0
            const takenOverByRemote = remoteClaimedAt > localClaimedAt
            const legacyBlankClone = isBlankBotClone(localMatch.bot)
            if (takenOverByRemote || legacyBlankClone) {
              relocatedBotUpsertIndices.add(botPersonaUpserts.length)
              botPersonaUpserts.push({
                ...item,
                relocatedTo: {
                  hostId: item.homeHostId ?? null,
                  hostName: item.homeHostName ?? null,
                  at: remoteClaimedAt || Date.now(),
                },
              })
              botPersonaUpsertIds.push(upsert.itemId)
            } else {
              upsertOutcomes.push({
                domain: 'optional',
                itemId: upsert.itemId,
                status: 'deferred',
                reason: 'single_host_remote_owner',
              })
            }
          }
        } else if (opt.kind === 'routine') {
          // 无论上游载荷如何，适配器写入前再次兜底：本机新建恒为暂停态（不自动激活）。
          routineUpserts.push({ ...structuredClone(opt), enabled: false })
          routineUpsertIds.push(upsert.itemId)
        } else if (opt.kind === 'model_provider') {
          const original = originals?.modelProviders.find((provider) => provider.id === opt.id)
          modelProviderUpserts.push({
            ...structuredClone(opt),
            ...(original ? { original } : {}),
            replaces: upsert.replaces === true,
          })
          modelProviderUpsertIds.push(upsert.itemId)
        }
        continue
      }

      if (upsert.domain === 'memory') {
        const mem = upsert.value as PortableMemoryItem
        if (mem && mem.kind === 'memory') {
          memoryUpserts.push(structuredClone(mem))
          memoryUpsertIds.push(upsert.itemId)
        } else {
          upsertOutcomes.push({
            domain: 'memory',
            itemId: upsert.itemId,
            status: 'failed',
            reason: 'invalid_payload',
          })
        }
        continue
      }

      if (upsert.domain === 'secrets') {
        const sec = upsert.value as PortableSecretItem
        if (!sec || typeof sec !== 'object') continue
        const isMarketSecret = !['ssh_secret', 'own_relay_key', 'cloudflare_token'].includes(
          sec.kind,
        )
        if (isMarketSecret && sec.kind !== 'provider_key' && sec.kind !== 'plugin_secret') {
          marketSecretUpsertIds.push(upsert.itemId)
        }
        if (sec.kind === 'provider_key') {
          providerKeyUpserts.push({
            itemId: upsert.itemId,
            id: sec.providerId,
            key: sec.apiKey,
            ...(Array.isArray(sec.addresses) ? { addresses: sec.addresses } : {}),
          })
        } else if (sec.kind === 'mcp_values') {
          marketSecretsPatch.mcpValues[sec.serverId] = { ...sec.values }
          if (sec.targets) marketSecretsPatch.mcpTargets[sec.serverId] = sec.targets
          hasMarketSecretsChange = true
        } else if (sec.kind === 'mcp_oauth') {
          marketSecretsPatch.mcpOauth[sec.serverId] = sec.state
          hasMarketSecretsChange = true
        } else if (sec.kind === 'agent_env') {
          if (!isPortableAgent(sec.agentId)) continue
          marketSecretsPatch.agentEnv[sec.agentId] = { ...sec.env }
          hasMarketSecretsChange = true
        } else if (sec.kind === 'plugin_secret') {
          secretPlugins ??=
            (await this.deps.agentHost?.readSnapshot().catch(() => null))?.plugins ?? []
          const plugin = secretPlugins.find(({ id }) => id === sec.pluginId)
          if (!plugin?.source || !matchesSecretSource(plugin.source, sec.sourceId)) {
            upsertOutcomes.push({ domain: 'secrets', itemId: upsert.itemId, status: 'deferred' })
            continue
          }
          pluginSecretItems.set(sec.pluginId, upsert.itemId)
          marketSecretsPatch.pluginSecrets[sec.pluginId] = { ...sec.values }
          hasMarketSecretsChange = true
        } else if (sec.kind === 'bot_webhook_secret') {
          marketSecretsPatch.botWebhookSecrets[sec.entryId] = sec.secret
          hasMarketSecretsChange = true
        } else if (sec.kind === 'bot_channel_secret') {
          marketSecretsPatch.botChannelSecrets[sec.connectionId] = { ...sec.values }
          hasMarketSecretsChange = true
        } else if (sec.kind === 'ssh_secret') {
          sshSecretsUpserts.push({
            itemId: upsert.itemId,
            id: sec.credentialId,
            secret: { ...sec.secret },
          })
        } else if (sec.kind === 'own_relay_key') {
          const itemId = decodeSyncItemId(upsert.itemId) ?? upsert.itemId
          const relayId =
            sec.relayId ??
            (itemId.startsWith('service:own-relay-key:')
              ? itemId.slice('service:own-relay-key:'.length)
              : 'default')
          if (relayId) {
            ownRelayKeyUpserts.set(relayId, { itemId: upsert.itemId, key: sec.accessKey })
            ownRelayKeyDeletes.delete(relayId)
          }
        } else if (sec.kind === 'cloudflare_token') {
          nextCloudflareToken = sec.apiToken
          cloudflareTokenItemId = upsert.itemId
        }
        continue
      }

      if (upsert.domain === 'hosts-network') {
        const item = upsert.value as PortableHostsNetworkItem
        if (item.kind === 'ssh_credential') {
          sshCredentialUpserts.push({ domain: 'hosts-network', itemId: upsert.itemId, item })
        } else if (item.kind === 'ssh_bookmark') {
          sshBookmarkUpserts.push({ ...upsert, domain: 'hosts-network', item })
        } else if (item.kind === 'own_relay') {
          ownRelayUpserts.push({ itemId: upsert.itemId, item })
        } else if (item.kind === 'relay_prefs') {
          const inbox = {
            requireConfirm: item.inboxRequireConfirm,
            minFreeBytes: item.inboxMinFreeBytes,
          }
          const remote = {
            relayRegions: item.relayRegions,
            relayMode: item.relayMode,
            officialRelay: item.officialRelay,
            communityRelay: item.communityRelay,
            relayOrder: item.relayOrder,
            webhookRelayId: item.webhookRelayId,
            allowUserForwards: item.allowUserForwards,
            allowLanForwards: item.allowLanForwards,
            inbox: withoutUndefined(inbox),
          }
          if (!isAccepted({ remote: withoutUndefined(remote) })) {
            refuse(upsert)
            continue
          }
          relayPrefsItemId = upsert.itemId
          const remotePatch: Record<string, unknown> = isRecord(settingsPatch.remote)
            ? { ...settingsPatch.remote }
            : {}
          if (Array.isArray(item.relayRegions) || item.relayRegions === null) {
            remotePatch.relayRegions = item.relayRegions ? [...item.relayRegions] : null
          }
          if (Array.isArray(item.ownRelays)) {
            legacyOwnRelays = item.ownRelays.map((entry) => ({ ...entry }))
          }
          if (isRelayRoutingMode(item.relayMode)) {
            remotePatch.relayMode = item.relayMode
          }
          if (typeof item.officialRelay === 'boolean') {
            remotePatch.officialRelay = item.officialRelay
          }
          if (typeof item.communityRelay === 'boolean') {
            remotePatch.communityRelay = item.communityRelay
          }
          if (Array.isArray(item.relayOrder)) {
            incomingRelayOrder = item.relayOrder.filter(
              (slot): slot is string => typeof slot === 'string',
            )
          }
          if (item.webhookRelayId === null || typeof item.webhookRelayId === 'string') {
            remotePatch.webhookRelayId = item.webhookRelayId
          }
          if (
            legacyOwnRelays === undefined &&
            typeof item.ownRelayUrl === 'string' &&
            item.ownRelayUrl.trim().length > 0
          ) {
            legacySingleOwnRelay = {
              url: item.ownRelayUrl.trim(),
              pin: typeof item.ownRelayPin === 'string' ? item.ownRelayPin : null,
            }
            if (typeof item.ownRelayEnabled === 'boolean') {
              legacySingleOwnRelayEnabled = item.ownRelayEnabled
            }
          }
          if (typeof item.allowUserForwards === 'boolean') {
            remotePatch.allowUserForwards = item.allowUserForwards
          }
          if (typeof item.allowLanForwards === 'boolean') {
            remotePatch.allowLanForwards = item.allowLanForwards
          }
          if (
            typeof item.inboxRequireConfirm === 'boolean' ||
            typeof item.inboxMinFreeBytes === 'number'
          ) {
            remotePatch.inbox = {
              ...(typeof item.inboxRequireConfirm === 'boolean'
                ? { requireConfirm: item.inboxRequireConfirm }
                : {}),
              ...(typeof item.inboxMinFreeBytes === 'number'
                ? { minFreeBytes: item.inboxMinFreeBytes }
                : {}),
            }
          }
          if (Object.keys(remotePatch).length > 0) settingsPatch.remote = remotePatch
        } else if (item.kind === 'host_alias' && item.hostId) {
          hostAliasUpserts.push({
            hostId: item.hostId,
            ...(item.displayName !== undefined ? { displayName: item.displayName } : {}),
            ...(item.relayRoute !== undefined ? { relayRoute: item.relayRoute } : {}),
          })
        }
        continue
      }

      if (upsert.domain === 'tasks-board') {
        const meta = upsert.value as PortableTasksBoardItem
        if (meta && meta.kind === 'project_meta') {
          projectMetaUpserts.push(structuredClone(meta))
          projectMetaUpsertIds.push(upsert.itemId)
        } else {
          upsertOutcomes.push({
            domain: 'tasks-board',
            itemId: upsert.itemId,
            status: 'failed',
            reason: 'invalid_payload',
          })
        }
        continue
      }

      if (upsert.domain === 'client-prefs') {
        const prefs = upsert.value as PortableClientPrefsItem
        if (prefs && prefs.kind === 'client_prefs' && isRecord(prefs.fields)) {
          mergeValidatedClientPrefsPatch(
            current,
            settingsPatch,
            prefs.fields,
            !!restored,
            this.deps.log,
          )
        }
      }
    }

    for (const del of batch.deletes) {
      if (isLocalBundleItem(del.domain, del.itemId)) continue
      const itemId = decodeSyncItemId(del.itemId) ?? del.itemId
      if (del.domain === 'themes') {
        if (itemId.startsWith(THEME_TWEAK_SYNC_PREFIX)) {
          const themeId = itemId.slice(THEME_TWEAK_SYNC_PREFIX.length)
          if (THEME_ID.test(themeId)) themeTweakDeletes.push({ itemId: del.itemId, themeId })
        } else if (THEME_ID.test(itemId)) {
          themeDeletes.push({ itemId: del.itemId, themeId: itemId })
        }
      } else if (del.domain === 'commands-roles') {
        const [kind, ...rest] = itemId.split(':')
        const rawStem = rest.join(':') || itemId
        commandRoleDeletes.push({
          itemId: del.itemId,
          kind: kind === 'role' ? 'role' : 'command',
          stem: sanitizeSyncFileStem(rawStem),
          rawStem,
        })
      } else if (del.domain === 'workflows') {
        const stem = sanitizeSyncFileStem(itemId)
        if (pluginWorkflowIds.has(stem) || pluginWorkflowIds.has(stem.toLowerCase())) continue
        workflowFileDeletes.push({ itemId: del.itemId, stem, rawStem: itemId })
      } else if (del.domain === 'mcp') {
        if (itemId === '_kettu-builtin' || itemId === 'kettu-builtin') continue
        const serverId = itemId.startsWith('server:') ? itemId.slice('server:'.length) : itemId
        const list = ensureMcpServers()
        // 绝不误删随插件自动注册的 MCP 服务器
        const filtered = list.filter((s) => !(s.id === serverId && s.source !== 'plugin'))
        if (filtered.length !== list.length) {
          marketIds.mcp.set(serverId, del.itemId)
          nextMcpServers = filtered
          mcpServersMutated = true
        }
      } else if (del.domain === 'skills') {
        if (itemId === '_builtin-disabled' || itemId === 'builtin-disabled') continue
        if (itemId.startsWith('custom:')) {
          const rawId = itemId.slice('custom:'.length)
          const normalizedId = normalizeLocalCustomSkillId(rawId)
          customSkillDeletes.push(normalizedId)
          customSkillDeleteIds.push(del.itemId)
          const list = ensureSkillRefs()
          const filtered = list.filter(
            (s) => !(s.source === 'local' && (s.id === rawId || s.id === normalizedId)),
          )
          if (filtered.length !== list.length) {
            marketIds.skills.set(normalizedId, del.itemId)
            nextSkillRefs = filtered
            skillRefsMutated = true
          }
        } else {
          const refId = itemId.startsWith('ref:') ? itemId.slice('ref:'.length) : itemId
          const list = ensureSkillRefs()
          // 绝不误删插件自带或本地托管自建 Skill
          const filtered = list.filter(
            (s) => !(s.id === refId && s.source !== 'plugin' && s.source !== 'local'),
          )
          if (filtered.length !== list.length) {
            marketIds.skills.set(refId, del.itemId)
            nextSkillRefs = filtered
            skillRefsMutated = true
          }
        }
      } else if (del.domain === 'plugins') {
        pluginDeletes.push(itemId)
        pluginDeleteIds.push(del.itemId)
      } else if (del.domain === 'optional') {
        if (itemId.startsWith('bot-persona:')) {
          const botId = itemId.slice('bot-persona:'.length)
          const localMatch = localBotMap?.get(botId)
          if (
            localMatch &&
            botSyncMode(localMatch.bot) === 'single_host' &&
            !localMatch.bot.relocatedTo
          ) {
            this.deps.log?.warn(
              `Skipped remote sync deletion for active single-host Bot owned by this host`,
            )
            deleteOutcomes.push({
              domain: 'optional',
              itemId: del.itemId,
              status: 'deferred',
              reason: 'single_host_local_owner',
            })
            continue
          }
          botPersonaDeletes.push(botId)
          botPersonaDeleteIds.push(del.itemId)
        } else if (itemId.startsWith('routine:')) {
          routineDeletes.push(itemId.slice('routine:'.length))
          routineDeleteIds.push(del.itemId)
        } else if (itemId.startsWith('model-provider:')) {
          modelProviderDeletes.push(itemId.slice('model-provider:'.length))
          modelProviderDeleteIds.push(del.itemId)
        } else if (itemId.startsWith('ssh-bookmark:')) {
          const id = itemId.slice('ssh-bookmark:'.length)
          sshBookmarkDeletes.push({ domain: 'optional', itemId: del.itemId, id })
        } else if (itemId.startsWith('ssh-credential:')) {
          const id = itemId.slice('ssh-credential:'.length)
          sshCredentialDeletes.push({ domain: 'optional', itemId: del.itemId, id })
        }
      } else if (del.domain === 'memory') {
        if (itemId.startsWith('global:')) {
          memoryDeletes.push({ layer: 'global', id: itemId.slice('global:'.length) })
          memoryDeleteIds.push(del.itemId)
        } else if (itemId.startsWith('project:')) {
          const rest = itemId.slice('project:'.length)
          const colon = rest.indexOf(':')
          if (colon > 0) {
            memoryDeletes.push({
              layer: 'project',
              projectKey: rest.slice(0, colon),
              id: rest.slice(colon + 1),
            })
            memoryDeleteIds.push(del.itemId)
          }
        } else if (itemId.startsWith('bot:')) {
          const rest = itemId.slice('bot:'.length)
          const colon = rest.indexOf(':')
          if (colon > 0) {
            memoryDeletes.push({
              layer: 'bot',
              botId: rest.slice(0, colon),
              id: rest.slice(colon + 1),
            })
            memoryDeleteIds.push(del.itemId)
          }
        }
      } else if (del.domain === 'secrets') {
        if (itemId.startsWith('provider-key:')) {
          marketSecretsPatch.providerKeys[itemId.slice('provider-key:'.length)] = null
          marketSecretDeleteIds.push(del.itemId)
          hasMarketSecretsChange = true
        } else if (itemId.startsWith('mcp-values:')) {
          marketSecretsPatch.mcpValues[itemId.slice('mcp-values:'.length)] = null
          marketSecretDeleteIds.push(del.itemId)
          hasMarketSecretsChange = true
        } else if (itemId.startsWith('mcp-oauth:')) {
          marketSecretsPatch.mcpOauth[itemId.slice('mcp-oauth:'.length)] = null
          marketSecretDeleteIds.push(del.itemId)
          hasMarketSecretsChange = true
        } else if (itemId.startsWith('agent-env:')) {
          if (isAddedAgentEnv(itemId)) continue
          marketSecretsPatch.agentEnv[itemId.slice('agent-env:'.length)] = null
          marketSecretDeleteIds.push(del.itemId)
          hasMarketSecretsChange = true
        } else if (itemId.startsWith('plugin-secret:')) {
          const pluginId = itemId.slice('plugin-secret:'.length)
          pluginSecretItems.set(pluginId, del.itemId)
          marketSecretsPatch.pluginSecrets[pluginId] = null
          hasMarketSecretsChange = true
        } else if (itemId.startsWith('bot-webhook-secret:')) {
          marketSecretsPatch.botWebhookSecrets[itemId.slice('bot-webhook-secret:'.length)] = null
          marketSecretDeleteIds.push(del.itemId)
          hasMarketSecretsChange = true
        } else if (itemId.startsWith('bot-channel-secret:')) {
          marketSecretsPatch.botChannelSecrets[itemId.slice('bot-channel-secret:'.length)] = null
          marketSecretDeleteIds.push(del.itemId)
          hasMarketSecretsChange = true
        } else if (itemId.startsWith('ssh-secret:')) {
          sshSecretsDeletes.push({ itemId: del.itemId, id: itemId.slice('ssh-secret:'.length) })
        } else if (/^service:own-relay-key(:|$)/.test(itemId)) {
          const relayId =
            itemId === 'service:own-relay-key'
              ? 'default'
              : itemId.slice('service:own-relay-key:'.length)
          if (relayId) {
            const itemIds = ownRelayKeyDeletes.get(relayId) ?? []
            ownRelayKeyDeletes.set(relayId, [...itemIds, del.itemId])
            ownRelayKeyUpserts.delete(relayId)
          }
        } else if (itemId === 'service:cloudflare-token') {
          nextCloudflareToken = null
          cloudflareTokenItemId = del.itemId
        }
      } else if (del.domain === 'hosts-network') {
        if (itemId.startsWith('ssh-bookmark:')) {
          const id = itemId.slice('ssh-bookmark:'.length)
          sshBookmarkDeletes.push({ domain: 'hosts-network', itemId: del.itemId, id })
        } else if (itemId.startsWith('ssh-credential:')) {
          const id = itemId.slice('ssh-credential:'.length)
          sshCredentialDeletes.push({ domain: 'hosts-network', itemId: del.itemId, id })
        } else if (itemId.startsWith('own-relay:')) {
          const relayId = itemId.slice('own-relay:'.length)
          if (relayId) ownRelayDeletes.push({ itemId: del.itemId, relayId })
        } else if (itemId.startsWith('host-alias:')) {
          const hostId = itemId.slice('host-alias:'.length)
          if (hostId) hostAliasDeletes.push({ itemId: del.itemId, hostId })
        }
      }
    }

    // Write commands, roles, and workflow files only after settings validation has isolated any bad fields.
    const workflowsTouched = await applySyncFileOps({
      commandWrites: batch.commandWrites,
      undoCommands: batch.undoCommands,
      commandsDir: this.commandsDir,
      rolesDir: this.rolesDir,
      workflowsDir: this.workflowsDir,
      commandRoleUpserts,
      workflowUpserts,
      commandRoleDeletes,
      workflowFileDeletes,
      upsertOutcomes,
      deleteOutcomes,
      workflowDeletes,
      log: this.deps.log,
    })

    for (const { upsert, item: mcpItem } of mcpServerUpserts) {
      const list = ensureMcpServers()
      const kept = list.find((item) => item.id === mcpItem.id)
      const existing = originals?.servers?.find((item) => item.id === mcpItem.id) ?? kept
      const projects = (kept ?? existing)?.projects
      const { spec, missing } = keepSpecSecrets(
        structuredClone(mcpItem.spec),
        existing?.spec,
        mcpItem.keyLeftOut === true,
      )
      const nextEntry: MarketServer = {
        id: mcpItem.id,
        name: mcpItem.name,
        title: mcpItem.title,
        source: mcpItem.source,
        version: mcpItem.version,
        spec,
        agents: withLocalAgents(mcpItem.agents, existing?.agents ?? []),
        on: mcpItem.on,
        ...(mcpItem.run !== undefined ? { run: structuredClone(mcpItem.run) } : {}),
        ...(mcpItem.toolsOff !== undefined ? { toolsOff: [...mcpItem.toolsOff] } : {}),
        ...(projects ? { projects: structuredClone(projects) } : {}),
        ...(existing?.importedFrom !== undefined
          ? { importedFrom: structuredClone(existing.importedFrom) }
          : {}),
        ...(existing?.importedWith !== undefined
          ? { importedWith: structuredClone(existing.importedWith) }
          : {}),
        ...(mcpItem.terminal !== undefined ? { terminal: mcpItem.terminal } : {}),
        ...(missing ? { keyLeftOut: true as const } : {}),
      }
      const stored = this.deps.marketKeys?.contentsForHost()
      const given = givenKeys(
        new Map(Object.entries(stored?.values[mcpItem.id] ?? {})),
        new Map(Object.entries(stored?.keyTargets?.[mcpItem.id] ?? {})),
      )
      const keyTargets = carriedKeyTargets(existing, nextEntry, false, given)
      if (keyTargets) nextEntry.keyTargets = keyTargets
      // Its user was just shown the command, so the keys of the one before go on to it.
      const isConfirmed = upsert.approved && isShownByCommand(nextEntry, existing)
      const from = existing && mcpTargetOf(existing)
      const withEntry = [...list]
      const entry = isConfirmed ? withConfirmedKeys(nextEntry, from) : nextEntry
      if (!upsertMarketEntryById(withEntry, entry, 'mcp', this.deps.log)) {
        upsertOutcomes.push({
          domain: 'mcp',
          itemId: upsert.itemId,
          status: 'deferred',
          reason: 'name_conflict',
        })
      } else if (!isAccepted({ marketplace: { mcp: withEntry } })) {
        refuse(upsert)
      } else {
        nextMcpServers = withEntry
        mcpServersMutated = true
        if (isConfirmed && from !== undefined) {
          approvedServers.push({ id: entry.id, from, target: mcpTargetOf(entry) })
        }
      }
    }

    if (
      applySyncedSkillRefUpserts({
        upserts: skillRefUpserts,
        originals: originals?.skills,
        accept: (skills) => isAccepted({ marketplace: { skills } }),
        ensureList: ensureSkillRefs,
        outcomes: upsertOutcomes,
        log: this.deps.log,
      })
    ) {
      skillRefsMutated = true
    }

    // 阶段 1：先经 agent-host 将自建纯文本 Skill 原子落盘，再把指向本机托管目录的元数据写入设置，
    // 确保 host:settings 推送到达时磁盘目录已就绪，且不产生悬空路径。
    const customSkillRes = await applySyncedCustomSkillUpserts({
      upserts: customSkillUpserts,
      originals: originals?.skills,
      itemIds: customSkillUpsertIds,
      currentSkills: nextSkillRefs ?? current.marketplace.skills,
      ensureList: ensureSkillRefs,
      agentHost: this.deps.agentHost,
      outcomes: upsertOutcomes,
      log: this.deps.log,
      logWarnings: (warnings) => this.logHostWarnings(warnings),
    })
    if (customSkillRes.mutated) skillRefsMutated = true
    const customSkillsTouched = customSkillRes.touched

    // 阶段 2：先提交主进程配置（settings / mcp / skills / themes / sshVault），
    // 避免与阶段 3 中 PluginsService.editSettings 修改 marketplace 发生覆写竞态。
    if (nextKettuMcp) settingsPatch.mcp = nextKettuMcp

    // Apply per-ID own-relay deletes and upserts without wiping unrelated peer relays.
    const handledOwnRelayIds = new Set<string>()
    for (const { itemId, relayId } of ownRelayDeletes) {
      handledOwnRelayIds.add(relayId)
      const run = (): unknown => this.deps.settings.removeOwnRelay(relayId)
      await remove('own relay', [{ domain: 'hosts-network', itemId }], run)
    }
    if (ownRelayUpserts.length > 0) {
      // Disable entries being turned off first so enabling replacements respects the 5-enabled cap.
      const disabledHandled = new Set<string>()
      for (const { itemId, item } of ownRelayUpserts) {
        handledOwnRelayIds.add(item.id)
        if (!item.enabled) {
          const existing = this.deps.settings.get().remote.ownRelays.find((e) => e.id === item.id)
          if (existing) {
            try {
              this.deps.settings.updateOwnRelay({
                id: item.id,
                name: item.name,
                url: item.url,
                pin: item.pin,
                enabled: false,
              })
              disabledHandled.add(itemId)
              upsertOutcomes.push({ domain: 'hosts-network', itemId, status: 'applied' })
            } catch (error: unknown) {
              this.deps.log?.warn(`Failed to update synced own relay: ${syncErrorKind(error)}`)
              disabledHandled.add(itemId)
              upsertOutcomes.push({
                domain: 'hosts-network',
                itemId,
                status: 'failed',
                reason: errorMessage(error),
              })
            }
          }
        }
      }
      for (const { itemId, item } of ownRelayUpserts) {
        if (disabledHandled.has(itemId)) continue
        const existing = this.deps.settings.get().remote.ownRelays.find((e) => e.id === item.id)
        try {
          if (existing) {
            this.deps.settings.updateOwnRelay({
              id: item.id,
              name: item.name,
              url: item.url,
              pin: item.pin,
              enabled: item.enabled,
            })
          } else {
            this.deps.settings.addOwnRelay({
              id: item.id,
              name: item.name,
              url: item.url,
              pin: item.pin,
              enabled: item.enabled,
            })
          }
          upsertOutcomes.push({ domain: 'hosts-network', itemId, status: 'applied' })
        } catch (error: unknown) {
          this.deps.log?.warn(`Failed to apply synced own relay: ${syncErrorKind(error)}`)
          upsertOutcomes.push({
            domain: 'hosts-network',
            itemId,
            status: 'failed',
            reason: errorMessage(error),
          })
        }
      }
    }
    // Backward-compatible merge for legacy relay-prefs payloads carrying an ownRelays array:
    // upsert entries not already handled by per-ID records without deleting other local relays.
    if (legacyOwnRelays && legacyOwnRelays.length > 0) {
      const legacyPending = legacyOwnRelays.filter((entry) => !handledOwnRelayIds.has(entry.id))
      for (const entry of legacyPending) {
        if (!entry.enabled) {
          const existing = this.deps.settings.get().remote.ownRelays.find((e) => e.id === entry.id)
          if (existing) {
            try {
              this.deps.settings.updateOwnRelay({
                id: entry.id,
                name: entry.name,
                url: entry.url,
                pin: entry.pin,
                enabled: false,
              })
            } catch (error: unknown) {
              this.deps.log?.warn(
                `Failed to update legacy synced own relay: ${syncErrorKind(error)}`,
              )
            }
          }
        }
      }
      for (const entry of legacyPending) {
        const existing = this.deps.settings.get().remote.ownRelays.find((e) => e.id === entry.id)
        try {
          if (existing) {
            this.deps.settings.updateOwnRelay({
              id: entry.id,
              name: entry.name,
              url: entry.url,
              pin: entry.pin,
              enabled: entry.enabled,
            })
          } else {
            this.deps.settings.addOwnRelay({
              id: entry.id,
              name: entry.name,
              url: entry.url,
              pin: entry.pin,
              enabled: entry.enabled,
            })
          }
        } catch (error: unknown) {
          this.deps.log?.warn(`Failed to apply legacy synced own relay: ${syncErrorKind(error)}`)
        }
      }
    } else if (
      ownRelayUpserts.length === 0 &&
      legacyOwnRelays === undefined &&
      legacySingleOwnRelay
    ) {
      try {
        this.deps.settings.useOwnRelay(legacySingleOwnRelay)
        if (legacySingleOwnRelayEnabled === false) {
          const matched = this.deps.settings
            .get()
            .remote.ownRelays.find((entry) => entry.url === legacySingleOwnRelay.url)
          if (matched && matched.enabled) {
            this.deps.settings.updateOwnRelay({ id: matched.id, enabled: false })
          }
        }
      } catch (error: unknown) {
        this.deps.log?.warn(`Failed to apply synced own-relay address: ${syncErrorKind(error)}`)
      }
    }
    if (ownRelayUpserts.length > 0 && !settingsPatch.remote) {
      incomingRelayOrder = pending.relayOrder
      if (pending.webhookRelayId) settingsPatch.remote = { webhookRelayId: pending.webhookRelayId }
    }
    if (incomingRelayOrder !== undefined) {
      const remotePatch: Record<string, unknown> = isRecord(settingsPatch.remote)
        ? { ...settingsPatch.remote }
        : {}
      remotePatch.relayOrder = mergeSyncedRelayOrder(
        incomingRelayOrder,
        this.deps.settings.get().remote.ownRelays,
      )
      settingsPatch.remote = remotePatch
    }

    // Apply synced theme upserts before tweaks and settings so newly synced themes are ready.
    if (themeUpserts.length > 0) {
      if (!this.deps.themes) {
        this.deps.log?.warn(
          `Skipped ${themeUpserts.length} synced theme(s) because ThemeStore is unavailable`,
        )
        for (const { itemId } of themeUpserts) {
          upsertOutcomes.push({
            domain: 'themes',
            itemId,
            status: 'failed',
            reason: 'theme_store_unavailable',
          })
        }
      } else {
        for (const { itemId, item } of themeUpserts) {
          try {
            const result = await this.deps.themes.applySyncedTheme(item)
            if (!result.applied) {
              if (result.reason) {
                this.deps.log?.warn(`Skipped synced theme: ${result.reason}`)
              }
              upsertOutcomes.push({
                domain: 'themes',
                itemId,
                status: 'failed',
                ...(result.reason ? { reason: result.reason } : {}),
              })
            } else {
              upsertOutcomes.push({ domain: 'themes', itemId, status: 'applied' })
            }
          } catch (error: unknown) {
            this.deps.log?.warn(`Failed to apply synced theme: ${syncErrorKind(error)}`)
            upsertOutcomes.push({
              domain: 'themes',
              itemId,
              status: 'failed',
              reason: errorMessage(error),
            })
          }
        }
      }
    }

    if (themeTweakUpserts.length > 0) {
      if (!this.deps.themes) {
        this.deps.log?.warn(
          `Skipped ${themeTweakUpserts.length} synced theme tweak(s) because ThemeStore is unavailable`,
        )
        for (const { itemId } of themeTweakUpserts) {
          upsertOutcomes.push({
            domain: 'themes',
            itemId,
            status: 'failed',
            reason: 'theme_store_unavailable',
          })
        }
      } else {
        for (const { itemId, item } of themeTweakUpserts) {
          try {
            const result = await this.deps.themes.applySyncedThemeTweak(item)
            if (!result.applied) {
              if (result.reason) {
                this.deps.log?.warn(`Skipped synced theme tweak: ${result.reason}`)
              }
              upsertOutcomes.push({
                domain: 'themes',
                itemId,
                status: 'failed',
                ...(result.reason ? { reason: result.reason } : {}),
              })
            } else {
              upsertOutcomes.push({ domain: 'themes', itemId, status: 'applied' })
            }
          } catch (error: unknown) {
            this.deps.log?.warn(`Failed to apply synced theme tweak: ${syncErrorKind(error)}`)
            upsertOutcomes.push({
              domain: 'themes',
              itemId,
              status: 'failed',
              reason: errorMessage(error),
            })
          }
        }
      }
    }

    if (mcpServersMutated || skillRefsMutated || nextDisabledBuiltinSkills) {
      const defer = (entry: MarketSkill | MarketServer, change: MarketConflict): void => {
        const domain = 'spec' in entry ? 'mcp' : 'skills'
        const itemId = marketIds[domain].get(entry.id)!
        const outcomes = change === 'remove' ? deleteOutcomes : upsertOutcomes
        const prior = outcomes.find((o) => o.domain === domain && o.itemId === itemId)
        const reason = change === 'name_conflict' ? change : 'local_change'
        const skipped = { domain, itemId, status: 'deferred', reason } as const
        if (prior) Object.assign(prior, skipped)
        else outcomes.push(skipped)
        if (domain === 'mcp') {
          const index = approvedServers.findIndex(({ id }) => id === entry.id)
          if (index >= 0) approvedServers.splice(index, 1)
        } else if (change === 'remove' && entry.source === 'local') {
          const index = customSkillDeleteIds.indexOf(itemId)
          if (index < 0) return
          customSkillDeletes.splice(index, 1)
          customSkillDeleteIds.splice(index, 1)
        }
      }
      if (mcpServersMutated || skillRefsMutated) await this.deps.settings.waitForMcpProjects()
      const before = current.marketplace
      const latest = this.deps.settings.get().marketplace
      const patch: NonNullable<SettingsPatch['marketplace']> = {}
      if (nextDisabledBuiltinSkills) patch.disabledBuiltinSkills = nextDisabledBuiltinSkills
      if (mcpServersMutated && nextMcpServers) {
        patch.mcp = mergeMarketChanges(before.mcp, nextMcpServers, latest.mcp, defer)
      }
      if (skillRefsMutated && nextSkillRefs) {
        patch.skills = mergeMarketChanges(before.skills, nextSkillRefs, latest.skills, defer)
      }
      settingsPatch.marketplace = patch
    }

    if (Object.keys(settingsPatch).length > 0) {
      applyIsolatedSettingsPatch(
        this.deps.settings,
        settingsPatch,
        preparedSettings.sourceKeysByPath,
        {
          expectedRunningSend: batch.expectedRunningSend,
          onSettingFailed: (key, reason) => {
            const existing = settingOutcomes.find((o) => o.key === key)
            if (existing) {
              existing.status = 'failed'
              existing.reason = reason
            } else {
              settingOutcomes.push({ key, status: 'failed', reason })
            }
          },
          onMcpFailed: (reason) => {
            if (kettuBuiltinItemId) {
              upsertOutcomes.push({
                domain: 'mcp',
                itemId: kettuBuiltinItemId,
                status: 'failed',
                reason,
              })
            }
          },
          onMarketplacePartFailed: (part, reason) => {
            if (part === 'disabledBuiltinSkills' && disabledBuiltinSkillsItemId) {
              upsertOutcomes.push({
                domain: 'skills',
                itemId: disabledBuiltinSkillsItemId,
                status: 'failed',
                reason,
              })
            } else if (part === 'mcp') {
              approvedServers.length = 0
              for (const { upsert } of mcpServerUpserts) {
                const { itemId } = upsert
                if (!upsertOutcomes.some((o) => o.domain === 'mcp' && o.itemId === itemId)) {
                  upsertOutcomes.push({ domain: 'mcp', itemId, status: 'failed', reason })
                }
              }
            } else if (part === 'skills') {
              for (const itemId of [
                ...skillRefUpserts.map((u) => u.itemId),
                ...customSkillUpsertIds,
              ]) {
                if (!upsertOutcomes.some((o) => o.domain === 'skills' && o.itemId === itemId)) {
                  upsertOutcomes.push({ domain: 'skills', itemId, status: 'failed', reason })
                }
              }
            }
          },
          onRemoteFailed: (reason) => {
            if (relayPrefsItemId) {
              upsertOutcomes.push({
                domain: 'hosts-network',
                itemId: relayPrefsItemId,
                status: 'failed',
                reason,
              })
            }
          },
        },
        this.deps.log,
      )
    }

    // Apply synced theme deletions after settings so removing the chosen theme falls back to Kettu.
    const { themes } = this.deps
    for (const { itemId, themeId } of themeDeletes) {
      const run = themes && (() => themes.removeSyncedTheme(themeId))
      await remove('theme', [{ domain: 'themes', itemId }], run, 'theme_store_unavailable')
    }
    for (const { itemId, themeId } of themeTweakDeletes) {
      const run = themes && (() => themes.removeSyncedThemeTweak(themeId))
      await remove('theme tweak', [{ domain: 'themes', itemId }], run, 'theme_store_unavailable')
    }
    const asSecret = (itemId: string): { domain: 'secrets'; itemId: string } => ({
      domain: 'secrets',
      itemId,
    })
    // What was not written is tried again in the next round.
    const failSecrets = (itemIds: readonly string[], reason = 'write_failed'): void => {
      for (const itemId of itemIds) {
        upsertOutcomes.push({ ...asSecret(itemId), status: 'failed', reason })
      }
    }
    const writeSecret = async (
      what: string,
      itemId: string,
      run: (() => Promise<unknown>) | undefined,
      unavailable: string,
    ): Promise<void> => {
      if (!run) {
        this.deps.log?.warn(`Skipped synced ${what}: ${unavailable}`)
        return failSecrets([itemId], unavailable)
      }
      await run().catch((error: unknown) => {
        this.deps.log?.warn(`Failed to apply synced ${what}: ${syncErrorKind(error)}`)
        failSecrets([itemId])
      })
    }
    // Why no key can be stored here now, if so.
    const keysClosed = !this.deps.marketKeys
      ? 'market_keys_unavailable'
      : this.deps.marketKeys.isReadOnly()
        ? 'market_keys_read_only'
        : undefined
    const pluginConflicts = new Set<string>()
    let storedPlugins: MarketKeyValues | undefined
    if (hasMarketSecretsChange) {
      const keys = keysClosed ? undefined : this.deps.marketKeys
      let reason = keysClosed
      try {
        await keys?.applySyncSecrets(marketSecretsPatch, {
          expected: batch.expectedPluginSecrets,
          isCurrent: batch.pluginChoiceCurrent,
          conflicts: pluginConflicts,
        })
        if (pluginSecretItems.size) storedPlugins = keys?.pluginSecretsForSync?.()
      } catch (error) {
        this.deps.log?.warn(`Failed to apply synced market secrets: ${syncErrorKind(error)}`)
        reason = 'write_failed'
      }
      if (keysClosed) this.deps.log?.warn(`Skipped synced market secrets: ${keysClosed}`)
      if (reason) failSecrets(marketSecretUpsertIds, reason)
      for (const itemId of marketSecretDeleteIds) {
        deleteOutcomes.push({
          ...asSecret(itemId),
          ...(reason ? { status: 'failed', reason } : { status: 'applied' }),
        })
      }
    }
    for (const { id, from, target } of keysClosed ? [] : approvedServers) {
      // Its user is asked for the keys as usual when this fails.
      await this.deps.marketKeys?.approve?.(id, from, target).catch((error: unknown) => {
        this.deps.log?.warn(`Failed to approve the keys of an MCP server: ${syncErrorKind(error)}`)
      })
    }
    // A conflict is settled only after the vault confirms the complete write or removal.
    for (const [id, itemId] of pluginSecretItems) {
      const values = marketSecretsPatch.pluginSecrets[id]
      const outcomes = values === null ? deleteOutcomes : upsertOutcomes
      if (pluginConflicts.has(id)) {
        outcomes.push({
          domain: 'secrets',
          itemId,
          status: 'deferred',
          reason: 'plugin_field_conflict',
        })
      } else if (!storedPlugins || !isDeepStrictEqual(storedPlugins[id] ?? null, values)) {
        const reason = keysClosed ?? 'write_failed'
        outcomes.push({ domain: 'secrets', itemId, status: 'failed', reason })
      } else {
        outcomes.push({ domain: 'secrets', itemId, status: 'applied' })
      }
    }
    // Apply SSH secrets before credential metadata and bookmarks so private keys and passwords are
    // ready before SshVault emits updated snapshots and server credential bindings resolve cleanly.
    const sshSecrets = this.deps.sshSecrets?.readOnly ? undefined : this.deps.sshSecrets
    const sshClosed = this.deps.sshSecrets ? 'ssh_secrets_read_only' : 'ssh_secrets_unavailable'
    // yuyu: Secrets arrive independently, even before their managed credential metadata.
    const { sshVault } = this.deps
    const noVault = 'ssh_vault_unavailable'
    const sshSecretIssue = (id: string, itemId: string): SyncApplyItemOutcome | undefined => {
      if (!sshSecrets) return undefined
      const item = asSecret(itemId)
      const unavailable = { ...item, status: 'failed' as const, reason: noVault }
      if (!sshVault) return unavailable
      try {
        const source = sshVault.credentialAuthType(id)
        if (source && !isPortableSshAuthType(source)) {
          return { ...item, status: 'deferred', reason: 'ssh_credential_source_conflict' }
        }
      } catch {
        // yuyu: Retry this secret separately if the vault could not be read.
        return unavailable
      }
      return undefined
    }
    for (const { itemId, id, secret } of sshSecretsUpserts) {
      const issue = sshSecretIssue(id, itemId)
      if (issue) {
        upsertOutcomes.push(issue)
        continue
      }
      const run = sshSecrets && (() => sshSecrets.set(id, secret))
      await writeSecret('SSH secret', itemId, run, sshClosed)
    }
    if (sshCredentialUpserts.length > 0) {
      if (!this.deps.sshVault) {
        for (const { domain, itemId } of sshCredentialUpserts) {
          upsertOutcomes.push({ domain, itemId, status: 'failed', reason: noVault })
        }
      } else {
        for (const { domain, itemId, item } of sshCredentialUpserts) {
          try {
            await this.deps.sshVault.upsertSyncedCredential({
              id: item.id,
              name: item.name,
              authType: item.authType,
              ...(item.keyAlgorithm ? { keyAlgorithm: item.keyAlgorithm } : {}),
              ...(item.keyFingerprint ? { keyFingerprint: item.keyFingerprint } : {}),
              ...(item.hasPassphrase !== undefined ? { hasPassphrase: item.hasPassphrase } : {}),
            })
            upsertOutcomes.push({ domain, itemId, status: 'applied' })
          } catch (error: unknown) {
            if (error instanceof SshCredentialSourceConflictError) {
              upsertOutcomes.push({ domain, itemId, status: 'deferred', reason: error.code })
              continue
            }
            this.deps.log?.warn(`Failed to apply synced SSH credential: ${syncErrorKind(error)}`)
            upsertOutcomes.push({
              domain,
              itemId,
              status: 'failed',
              reason: errorMessage(error),
            })
          }
        }
      }
    }
    const deletedCredIds = new Set(sshCredentialDeletes.map(({ id }) => id))
    if (sshBookmarkUpserts.length > 0) {
      if (!this.deps.sshVault) {
        for (const { domain, itemId } of sshBookmarkUpserts) {
          upsertOutcomes.push({ domain, itemId, status: 'failed', reason: noVault })
        }
      } else {
        const pendingBookmarks = [...sshBookmarkUpserts]
        const orderedBookmarks: typeof sshBookmarkUpserts = []
        const batchIds = new Set(pendingBookmarks.map((entry) => entry.item.id))
        const placedIds = new Set<string>()
        while (pendingBookmarks.length > 0) {
          let progressed = false
          for (let i = 0; i < pendingBookmarks.length;) {
            const entry = pendingBookmarks[i]!
            const jumpId = entry.item.jumpServerId
            if (!jumpId || !batchIds.has(jumpId) || placedIds.has(jumpId)) {
              orderedBookmarks.push(entry)
              placedIds.add(entry.item.id)
              pendingBookmarks.splice(i, 1)
              progressed = true
            } else {
              i += 1
            }
          }
          if (!progressed) {
            orderedBookmarks.push(...pendingBookmarks)
            break
          }
        }
        const applied = new Map<
          string,
          { checksum: string; replaces: boolean; outcome: SyncApplyItemOutcome }
        >()
        for (const { domain, itemId, item, replaces } of orderedBookmarks) {
          // A bookmark is synced in two domains. Written again, the change of its address would be
          // past, and a host key that came along with it would be taken.
          const checksum = computeSyncChecksum(item)
          const same = applied.get(itemId)
          if (same?.checksum === checksum && (same.replaces || !replaces)) {
            upsertOutcomes.push({ ...same.outcome, domain })
            continue
          }
          try {
            const snap = this.deps.sshVault.snapshot()
            const existingServer = snap.servers.find((s) => s.id === item.id)
            const keep = !replaces && keepsLocalLogin(existingServer, item.credentialId)
            const resolved = resolveSyncedBookmarkCredential({
              item,
              existingServer,
              credentials: snap.credentials,
              deletedCredentialIds: deletedCredIds,
            })
            const hint =
              item.credentialId && (keep || resolved.syncCredentialIssue)
                ? (sshCredentialUpserts.find((c) => c.item.id === item.credentialId)?.item ??
                  (existingServer?.syncCredentialHint?.id === item.credentialId
                    ? existingServer.syncCredentialHint
                    : { id: item.credentialId }))
                : null

            const saved = await this.deps.sshVault.upsertServer(
              {
                id: item.id,
                alias: item.alias,
                host: item.host,
                port: item.port,
                username: item.username,
                groups: item.groups,
                tier: item.tier,
                note: item.note,
                signIn: keep ? existingServer?.signIn : resolved.signIn,
                credentialId: keep ? existingServer?.credentialId : resolved.credentialId,
                syncCredentialIssue: keep ? null : resolved.syncCredentialIssue,
                jumpServerId: item.jumpServerId ?? null,
              },
              {
                preserveId: true,
                syncCredentialHint: hint,
                // yuyu: A retry must not take a host key skipped when the address changed.
                ...(item.hostKey && (replaces || !existingServer?.syncCredentialIssue)
                  ? { hostKey: item.hostKey, replaceHostKey: replaces }
                  : {}),
              },
            )
            const reason = keep ? null : resolved.deferredReason
            const outcome: SyncApplyItemOutcome = reason
              ? {
                  domain,
                  itemId,
                  status: 'deferred',
                  reason,
                  // yuyu: The saved bookmark without its login is not a concurrent local edit.
                  pendingLocalChecksum: computeSyncChecksum(sanitizeSshBookmark(saved)),
                }
              : { domain, itemId, status: 'applied' }
            applied.set(itemId, { checksum, replaces: replaces === true, outcome })
            upsertOutcomes.push(outcome)
          } catch (error: unknown) {
            this.deps.log?.warn(`Failed to apply synced SSH bookmark: ${syncErrorKind(error)}`)
            upsertOutcomes.push({
              domain,
              itemId,
              status: 'failed',
              reason: errorMessage(error),
            })
          }
        }
      }
    }
    if (sshBookmarkDeletes.length > 0) {
      const ids = sshBookmarkDeletes.map(({ id }) => id)
      const run = sshVault && (() => sshVault.deleteServers(ids))
      await remove('SSH bookmarks', sshBookmarkDeletes, run, noVault)
    }
    let credentialFailure: string | null = null
    if (deletedCredIds.size > 0) {
      const run = sshVault && (() => sshVault.deleteSyncedCredentials([...deletedCredIds]))
      credentialFailure = await remove('SSH credentials', sshCredentialDeletes, run, noVault)
    }
    for (const { itemId, id } of sshSecretsDeletes) {
      const issue = sshSecretIssue(id, itemId)
      if (issue) {
        deleteOutcomes.push(issue)
      } else if (sshSecrets && credentialFailure !== null && deletedCredIds.has(id)) {
        // The vault restored this login. Retry its secret with it on the next sync.
        deleteOutcomes.push({ ...asSecret(itemId), status: 'failed', reason: credentialFailure })
      } else {
        const run = sshSecrets && (() => sshSecrets.delete(id))
        await remove('SSH secret', [asSecret(itemId)], run, sshClosed)
      }
    }
    const { ownRelayKeys, ownRelayKey, cloudflareToken } = this.deps
    // A store of a single key holds the one of the relay there was before there were several.
    const relayKeyWrite = (relayId: string, key: string | null) => {
      if (ownRelayKeys) {
        return () => (key === null ? ownRelayKeys.delete(relayId) : ownRelayKeys.set(relayId, key))
      }
      return ownRelayKey && relayId === 'default' ? () => ownRelayKey.write(key) : undefined
    }
    for (const [relayId, { itemId, key }] of ownRelayKeyUpserts) {
      const run = relayKeyWrite(relayId, key)
      await writeSecret('own-relay key', itemId, run, 'own_relay_keys_unavailable')
    }
    for (const [relayId, itemIds] of ownRelayKeyDeletes) {
      const run = relayKeyWrite(relayId, null)
      await remove('own-relay key', itemIds.map(asSecret), run, 'own_relay_keys_unavailable')
    }
    if (nextCloudflareToken !== undefined && cloudflareTokenItemId !== null) {
      const token = nextCloudflareToken
      const run = cloudflareToken && (() => cloudflareToken.write(token))
      const closed = 'cloudflare_token_unavailable'
      if (token === null) {
        await remove('Cloudflare token', [asSecret(cloudflareTokenItemId)], run, closed)
      } else await writeSecret('Cloudflare token', cloudflareTokenItemId, run, closed)
    }
    if (this.deps.hostAliases) {
      for (const alias of hostAliasUpserts) {
        try {
          await this.deps.hostAliases.apply(alias)
        } catch (error: unknown) {
          this.deps.log?.warn(`Failed to apply synced host alias: ${syncErrorKind(error)}`)
        }
      }
    }
    for (const { itemId, hostId } of hostAliasDeletes) {
      const { hostAliases } = this.deps
      const run = hostAliases?.remove && (() => hostAliases.remove?.(hostId))
      const items = [{ domain: 'hosts-network' as const, itemId }]
      await remove('host alias', items, run, 'host_aliases_unavailable')
    }

    // 阶段 3：将 plugins、bots、routines、modelProviders、memory、tasksBoard、customSkillDeletes、workflows 刷新下发给 agent-host 落盘并广播刷新。
    const shouldSyncSkills =
      customSkillsTouched ||
      customSkillDeletes.length > 0 ||
      nextSkillRefs !== null ||
      nextDisabledBuiltinSkills !== null

    const syncedMemoryProviders = isRecord(batch.settings['memory.providers'])
      ? normalizeMemoryProvidersConfig(batch.settings['memory.providers'])
      : undefined
    const stage2Request: HostSyncApplyRequest = {
      ...(batch.providerKeyHolds ? { providerKeyHolds: batch.providerKeyHolds } : {}),
      ...(customSkillDeletes.length > 0 ? { customSkillDeletes } : {}),
      ...(pluginUpserts.length > 0 ? { pluginUpserts } : {}),
      ...(pluginDeletes.length > 0 ? { pluginDeletes } : {}),
      ...(botPersonaUpserts.length > 0 ? { botUpserts: botPersonaUpserts } : {}),
      ...(botPersonaDeletes.length > 0 ? { botDeletes: botPersonaDeletes } : {}),
      ...(routineUpserts.length > 0 ? { routineUpserts } : {}),
      ...(routineDeletes.length > 0 ? { routineDeletes } : {}),
      ...(modelProviderUpserts.length > 0 ? { providerUpserts: modelProviderUpserts } : {}),
      ...(modelProviderDeletes.length > 0 ? { providerDeletes: modelProviderDeletes } : {}),
      ...(memoryUpserts.length > 0 ? { memoryUpserts } : {}),
      ...(memoryDeletes.length > 0 ? { memoryDeletes } : {}),
      ...(syncedMemoryProviders ? { memoryProviders: syncedMemoryProviders } : {}),
      ...(projectMetaUpserts.length > 0 ? { projectMetaUpserts } : {}),
      ...(shouldSyncSkills ? { syncSkills: true } : {}),
      ...(workflowsTouched ? { refreshWorkflows: true } : {}),
      ...(workflowDeletes.length > 0 ? { workflowDeletes } : {}),
    }

    // Project aliases may have been remapped to a different local key.
    if (batch.expectedMemories) {
      for (const item of [...memoryUpserts, ...memoryDeletes]) {
        const key = memoryItemId(item)
        const expected = batch.expectedMemories[key]
        const guards = (stage2Request.expectedMemoryFingerprints ??= {})
        guards[key] = expected ? memorySyncFingerprint(expected) : null
      }
    }
    if (Object.keys(stage2Request).length > 0) {
      const hostDeletes = [
        ['skills', customSkillDeleteIds, 'customSkillDeletes'],
        ['plugins', pluginDeleteIds, 'pluginDeletes'],
        ['optional', botPersonaDeleteIds, 'botDeletes'],
        ['optional', routineDeleteIds, 'routineDeletes'],
        ['optional', modelProviderDeleteIds, 'providerDeletes'],
        ['memory', memoryDeleteIds, 'memoryDeletes'],
      ] as const
      const recordStage2Failure = (reason: string): void => {
        for (const itemId of pluginUpsertIds) {
          upsertOutcomes.push({ domain: 'plugins', itemId, status: 'failed', reason })
        }
        for (const itemId of botPersonaUpsertIds) {
          upsertOutcomes.push({ domain: 'optional', itemId, status: 'failed', reason })
        }
        for (const itemId of routineUpsertIds) {
          upsertOutcomes.push({ domain: 'optional', itemId, status: 'failed', reason })
        }
        for (const itemId of modelProviderUpsertIds) {
          upsertOutcomes.push({ domain: 'optional', itemId, status: 'failed', reason })
        }
        for (const itemId of memoryUpsertIds) {
          upsertOutcomes.push({ domain: 'memory', itemId, status: 'failed', reason })
        }
        for (const itemId of projectMetaUpsertIds) {
          upsertOutcomes.push({ domain: 'tasks-board', itemId, status: 'failed', reason })
        }
        for (const [domain, ids] of hostDeletes) {
          for (const itemId of ids) {
            deleteOutcomes.push({ domain, itemId, status: 'failed', reason })
          }
        }
      }

      if (!this.deps.agentHost) {
        this.deps.log?.warn(
          'agent-host bridge unavailable; skipped applying host-managed sync changes',
        )
        recordStage2Failure('agent_host_unavailable')
      } else {
        const stage2 = await this.deps.agentHost
          .applyChanges(stage2Request)
          .catch((error: unknown) => {
            this.deps.log?.warn(`Failed to apply agent-host sync changes: ${syncErrorKind(error)}`)
            return null
          })
        if (!stage2) {
          this.deps.log?.warn(
            'agent-host did not confirm host-managed sync changes; remaining domains stay applied',
          )
          recordStage2Failure('agent_host_unavailable')
        } else {
          this.logHostWarnings(stage2.warnings)
          const mapOutcomes = (
            domain: Exclude<ConfigSyncDomain, 'settings'>,
            ids: readonly string[],
            list:
              readonly { status: 'applied' | 'deferred' | 'failed'; reason?: string }[] | undefined,
            into = upsertOutcomes,
          ): void => {
            for (let i = 0; i < ids.length; i++) {
              const outcome = list?.[i]
              into.push({
                domain,
                itemId: ids[i]!,
                status: outcome?.status ?? 'applied',
                ...(outcome?.reason ? { reason: outcome.reason } : {}),
              })
            }
          }
          mapOutcomes('plugins', pluginUpsertIds, stage2.outcomes?.pluginUpserts)
          for (let i = 0; i < botPersonaUpsertIds.length; i++) {
            const outcome = stage2.outcomes?.botUpserts?.[i]
            if (relocatedBotUpsertIndices.has(i) && (outcome?.status ?? 'applied') === 'applied') {
              // Keep relocated single-host Bots deferred so this former host never emits a delete tombstone.
              upsertOutcomes.push({
                domain: 'optional',
                itemId: botPersonaUpsertIds[i]!,
                status: 'deferred',
                reason: 'relocated_to_other_host',
              })
            } else {
              upsertOutcomes.push({
                domain: 'optional',
                itemId: botPersonaUpsertIds[i]!,
                status: outcome?.status ?? 'applied',
                ...(outcome?.reason ? { reason: outcome.reason } : {}),
              })
            }
          }
          mapOutcomes('optional', routineUpsertIds, stage2.outcomes?.routineUpserts)
          mapOutcomes('optional', modelProviderUpsertIds, stage2.outcomes?.providerUpserts)
          mapOutcomes('memory', memoryUpsertIds, stage2.outcomes?.memoryUpserts)
          mapOutcomes('tasks-board', projectMetaUpsertIds, stage2.outcomes?.projectMetaUpserts)
          for (const [domain, ids, name] of hostDeletes) {
            mapOutcomes(domain, ids, stage2.outcomes?.[name], deleteOutcomes)
          }
        }
      }
    }

    // yuyu: a key is taken only with the addresses it came with, so it never goes to old ones.
    const unwritten = new Set(
      upsertOutcomes.filter(({ status }) => status !== 'applied').map(({ itemId }) => itemId),
    )
    const providerKeys = providerKeyUpserts.filter(({ itemId, id }) => {
      const isWritten = !unwritten.has(`model-provider:${id}`)
      if (!isWritten) failSecrets([itemId])
      return isWritten
    })
    const { marketKeys } = this.deps
    if (keysClosed || !marketKeys) {
      const ids = providerKeys.map(({ itemId }) => itemId)
      failSecrets(ids, keysClosed)
    } else if (providerKeys.length > 0) {
      const { agentHost } = this.deps
      try {
        await marketKeys.applySyncSecrets({
          providerKeys: Object.fromEntries(providerKeys.map(({ id, key }) => [id, key])),
          providerKeyAddresses: Object.fromEntries(
            providerKeys.flatMap(({ id, addresses }) => (addresses ? [[id, addresses]] : [])),
          ),
        })
        // Only a key that is really stored was given, not the one it did not replace.
        const stored = marketKeys.contentsForHost().providerKeys ?? {}
        const given = providerKeys.filter(({ id, key }) => stored[id] === key)
        failSecrets(providerKeys.filter((item) => !given.includes(item)).map((item) => item.itemId))
        const providerKeysGiven = given.map(({ id }) => id)
        if (
          agentHost &&
          given.length > 0 &&
          !(await agentHost.applyChanges({ providerKeysGiven }))
        ) {
          throw new Error('agent_host_unavailable')
        }
      } catch (error: unknown) {
        this.deps.log?.warn(`Failed to apply synced provider keys: ${syncErrorKind(error)}`)
        failSecrets(providerKeys.map(({ itemId }) => itemId))
      }
    }

    await this.settle()
    return {
      ...(settingOutcomes.length > 0 ? { settings: settingOutcomes } : {}),
      upserts: upsertOutcomes,
      ...(deleteOutcomes.length > 0 ? { deletes: deleteOutcomes } : {}),
    }
  }

  /**
   * 完整回滚到指定快照状态（覆盖 7 核心域 + 4 可选扩展域）：
   * - 按快照记录的域范围与可选扩展开关计算差集删除同步后新增的条目，同时还原快照内已有条目；
   * - 严禁删除未启用同步的可选扩展域数据、本地开发插件与插件自带资产；
   * - 复用 `applyRemoteChanges` 遵守全部安全红线（不覆盖本机密钥/敏感头/渠道绑定、Routine 不误开启）。
   */
  async restoreBackupState(
    snapshotState: ExportedSyncItems,
    context?: SyncRestoreContext,
  ): Promise<void> {
    const restoreDomains = new Set<ConfigSyncDomain>(
      context?.domains && context.domains.length > 0 ? context.domains : CONFIG_SYNC_DOMAINS,
    )
    const effectiveOptional: SyncOptionalDomains = context?.optionalDomains
      ? {
          botPersonas: context.optionalDomains.botPersonas === true,
          routines: context.optionalDomains.routines === true,
          sshBookmarks: context.optionalDomains.sshBookmarks === true,
          modelProviders: context.optionalDomains.modelProviders === true,
        }
      : {
          botPersonas: restoreDomains.has('optional'),
          routines: restoreDomains.has('optional'),
          sshBookmarks: restoreDomains.has('optional'),
          modelProviders: restoreDomains.has('optional'),
        }

    const currentExported = exportPortableWorkspace(await this.readLocalInput(), {
      optionalDomains: effectiveOptional,
    })
    // What the snapshot could not read then was on this computer all the same.
    const gapsNow = new SyncGaps(currentExported)
    const gaps = [gapsNow, SyncGaps.fromSnapshot(snapshotState)]
    const snapshotRanges = new SyncRanges(snapshotState.readRanges)
    const currentRanges = new SyncRanges(currentExported.readRanges)

    const refOf = (operation: SyncRollbackOperation, domain: string, itemId: string): string =>
      [operation, domain, decodeSyncItemId(itemId) ?? itemId].join('\0')
    const retries = context?.retryItems
    const asked = retries && new Set(retries.map((r) => refOf(r.operation, r.domain, r.itemId)))
    const isAsNow = (map: Record<string, unknown>, id: string, value: unknown): boolean =>
      Object.hasOwn(map, id) && computeSyncChecksum(map[id]) === computeSyncChecksum(value)

    const settings: Record<string, unknown> = {}
    if (restoreDomains.has('settings')) {
      for (const [key, value] of Object.entries(snapshotState.settings)) {
        if (asked && !asked.has(refOf('upsert', 'settings', key))) continue
        if (!isAsNow(currentExported.settings, key, value)) settings[key] = value
      }
    }
    // The patch clears an entry added since the snapshot only when named explicitly.
    for (const key of ['startModes', 'atLimit']) {
      const modes = settings[key]
      if (!isRecord(modes)) continue
      const since = Object.keys(currentExported.settings[key] ?? {}).filter(
        (id) => !Object.hasOwn(modes, id),
      )
      settings[key] = { ...modes, ...Object.fromEntries(since.map((id) => [id, null])) }
    }
    const batch: SyncApplyBatch = { settings, upserts: [], deletes: [] }
    const unread: SyncApplyItemOutcome[] = []
    const blocked: SyncApplyItemOutcome[] = []

    for (const domain of CONFIG_SYNC_COLLECTION_DOMAINS) {
      if (!restoreDomains.has(domain)) continue
      if (domain === 'client-prefs') {
        // This item mirrors settings. Restore each choice once, even on a prefs-only snapshot.
        for (const [id, prefs] of Object.entries(snapshotState[domain] ?? {})) {
          if (prefs?.kind !== 'client_prefs' || !isRecord(prefs.fields)) continue
          const all = !asked || asked.has(refOf('upsert', domain, id))
          for (const key of CLIENT_PREFS_KEYS) {
            if (!all && !asked.has(refOf('upsert', 'settings', key))) continue
            if (Object.hasOwn(settings, key) || !Object.hasOwn(prefs.fields, key)) continue
            const value = prefs.fields[key]
            if (!isAsNow(currentExported.settings, key, value)) settings[key] = value
          }
        }
        continue
      }
      const targetMap = (snapshotState[domain] ?? {}) as Record<string, unknown>
      const currentMap = (currentExported[domain] ?? {}) as Record<string, unknown>

      // 1. Delete the items here that the snapshot does not have.
      const commands = domain === 'commands-roles' && context?.undoCommands
      if (commands) {
        const wants = (id: string) => !asked || asked.has(refOf('delete', domain, id))
        planCommandUndo(commands, snapshotState, currentExported, wants, batch, unread)
      }
      for (const { operation, domain: of, itemId } of retries ?? []) {
        if (commands && (decodeSyncItemId(itemId) ?? itemId).startsWith('command:')) continue
        // Nobody can tell whether it is here, so it stays to be deleted.
        if (operation === 'delete' && of === domain && gapsNow.has(domain, itemId)) {
          unread.push({ domain, itemId, status: 'failed', reason: 'not_readable' })
        }
      }
      for (const [itemId, currentVal] of Object.entries(currentMap)) {
        if (commands && itemId.startsWith('command:')) continue
        if (asked && !asked.has(refOf('delete', domain, itemId))) continue
        if (domain === 'mcp' && itemId === '_kettu-builtin') continue
        if (domain === 'skills' && itemId === '_builtin-disabled') continue
        if (gaps.some((gap) => gap.has(domain, itemId))) continue
        if (hasPlaces(domain)) {
          // The snapshot only says what its own folders held.
          const name = placeNameOf(itemId) ?? ''
          const folder = snapshotRanges.folderOf(name)
          if (folder === null || folder !== currentRanges.folderOf(name)) continue
        }
        if (domain === 'optional') {
          const optKey = optionalDomainKeyOf(itemId, currentVal)
          if (!optKey || !effectiveOptional[optKey]) continue
        }
        if (!Object.hasOwn(targetMap, itemId)) {
          batch.deletes.push({ domain, itemId })
        }
      }

      // 2. Restore the items of the snapshot that differ from those here.
      // What these leave out of a snapshot may differ although the rest is the same.
      const leavesOut = domain === 'mcp' || domain === 'skills' || domain === 'optional'
      for (const [itemId, value] of Object.entries(targetMap)) {
        if (domain === 'optional') {
          const optKey = optionalDomainKeyOf(itemId, value)
          if (optKey && !effectiveOptional[optKey]) continue
        }
        if (asked && !asked.has(refOf('upsert', domain, itemId))) continue
        if (!asked && !leavesOut && isAsNow(currentMap, itemId, value)) continue
        if (gapsNow.blocksRestore(domain, itemId)) {
          blocked.push({ domain, itemId, status: 'failed', reason: 'not_readable' })
          continue
        }
        batch.upserts.push({ domain, itemId, value, replaces: true })
      }
    }

    const result = await this.applyRemoteChanges(batch, snapshotState)
    const lost = (result.upserts ?? []).filter(({ domain, itemId }) => {
      const then = (snapshotState[domain] ?? {}) as Record<string, unknown>
      const now = (currentExported[domain] ?? {}) as Record<string, unknown>
      return !isAsNow(now, itemId, then[itemId])
    })
    lost.push(...blocked)
    const deletes = [...(result.deletes ?? []), ...unread]
    assertSyncRollbackSucceeded({ settings: result.settings, upserts: lost, deletes }, { batch })
  }

  /**
   * Saves the other computer's version of a conflicted item beside the one here, under a name that
   * nothing has yet. Throws when it cannot, so the conflict stays and neither version is lost.
   */
  async writeConflictBothCopy(params: {
    domain: ConfigSyncDomain
    itemId: string
    remoteValue: unknown
    remoteDeviceLabel: string
    /** The ids of what is synced or has still to be written here, in lower case. */
    taken?: ReadonlySet<string>
  }): Promise<void> {
    if (!canCopyConflictValue(params.domain, params.remoteValue)) {
      throw new Error('This item cannot be kept twice')
    }
    const { agentHost } = this.deps
    if (params.domain === 'memory') {
      const entry = params.remoteValue as PortableMemoryItem
      const result = await agentHost?.applyChanges({ memoryCopies: [structuredClone(entry)] })
      const outcome = result?.outcomes?.memoryCopies?.[0]
      if (outcome?.status !== 'applied') {
        throw new Error(`The copy was not saved: ${outcome?.reason ?? 'agent_host_unavailable'}`)
      }
      return
    }
    const logicalItemId = decodeSyncItemId(params.itemId) ?? params.itemId
    const suffix = sanitizeSyncFileStem(`conflict-${params.remoteDeviceLabel || 'remote'}`).slice(
      0,
      32,
    )
    const save = async (
      dir: string,
      name: string,
      extension: string,
      content: string,
      idPrefix: string,
      ofPlugins?: ReadonlySet<string>,
    ) => {
      const base = `${sanitizeSyncFileStem(name).slice(0, 80)}-${suffix}`
      await mkdir(dir, { recursive: true })
      const files = new Set(
        (await readdir(dir)).map((file) => file.replace(/\.[^.]+$/, '').toLowerCase()),
      )
      const isTaken = (stem: string): boolean =>
        files.has(stem) ||
        ofPlugins?.has(stem) === true ||
        params.taken?.has(`${idPrefix}${stem}`) === true
      let stem = base
      for (let n = 2; isTaken(stem.toLowerCase()); n++) stem = `${base}-${n}`
      await writeForSync(join(dir, `${stem}${extension}`), content, FILE_MODE)
    }
    if (params.domain === 'workflows') {
      const wf = params.remoteValue as PortableWorkflowItem
      const name = wf.id || wf.name || logicalItemId
      // A copy with the name of a plugin's workflow would count as the plugin's and never sync.
      const ofPlugins = await this.pluginWorkflowIds()
      await save(this.workflowsDir, name, '.yaml', wf.content, '', ofPlugins)
      await agentHost?.applyChanges({ refreshWorkflows: true }).catch(() => {})
      return
    }
    const item = params.remoteValue as PortableCommandRoleItem
    const name = item.name || logicalItemId.replace(/^(?:command|role):/, '')
    const isRole = item.kind === 'role'
    const dir = isRole ? this.rolesDir : this.commandsDir
    await save(dir, name, '.md', item.content, isRole ? 'role:' : 'command:')
  }
}
