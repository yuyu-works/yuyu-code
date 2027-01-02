import { createHash } from 'node:crypto'
import { mkdir, mkdtemp, readdir, readFile, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, describe, expect, it, vi } from 'vitest'
import type { AgentId } from '@shared/agents'
import { DEFAULT_BOT_LIMITS, type Bot } from '@shared/bots'
import {
  CONFIG_SYNC_COLLECTION_DOMAINS,
  CONFIG_SYNC_DOMAINS,
  CONFIG_SYNC_SCHEMA_VERSION,
  decodeSyncItemId,
  encodeSyncItemId,
  isValidSyncItemId,
  SYNC_HASHED_ITEM_ID_PREFIX,
  SYNC_MAX_ALL_BACKUPS,
  type ConfigSyncDomain,
  type SyncDeleteResult,
  type SyncOptionalDomains,
  type SyncPeerChangeNotification,
  type SyncPeerNotifier,
  type SyncPutResult,
  type SyncRemoteGetResult,
  type SyncRemoteItemMeta,
  type SyncRemoteStatus,
  type SyncStorageBackend,
} from '@shared/config-sync'
import type {
  HostSyncDeletedMemory,
  HostSyncMemoryEntry,
  HostSyncReadRanges,
  HostSyncProjectMetaItem,
  SyncUnavailableScope,
  HostSyncModelProviderItem,
} from '@shared/config-sync-bridge'
import type { MarketServer, MarketSkill } from '@shared/marketplace'
import type { InstalledYuyuPlugin } from '@shared/plugins'
import { receiveKeptRuns } from '@shared/kept-runs'
import type { ModelProvider, ProviderModel } from '@shared/providers'
import type { Routine } from '@shared/routines'
import type { ManagedSshServer, SshCredentialSecret } from '@shared/ssh-vault'
import type { CustomModelTier } from '@shared/workflow'
import { syncedModels } from '../../agent-host/providers/model-edits'
import { portableProjectKeyForLabel } from '../../agent-host/sync-bridge'
import { SettingsStore } from '../settings'
import { YuyuCloudSyncBackend, SyncBackendError } from './cloud-backend'
import { decryptSyncJson, encryptSyncJson, InMemorySyncKeyStore } from './crypto'
import { DesktopLocalSyncAdapter } from './local-adapter'
import {
  ConfigSyncManager,
  SyncRollbackError,
  type LocalSyncAdapter,
  type SyncApplyBatch,
  type SyncApplyResult,
  type SyncRestoreContext,
} from './manager'
import {
  computeSyncChecksum,
  createActiveRecord,
  createTombstoneRecord,
  mergeCollectionItem,
  SyncBackupStore,
} from './merge'
import { placeNameOf } from './read-ranges'
import {
  applyPortableSettings,
  type ExportedSyncItems,
  type LocalBotOwnerIdentity,
  type LocalBotPersonaInput,
  type LocalHostsNetworkInput,
  type LocalSecretsVaultInput,
  type LocalSyncInput,
  type PortableBotPersonaItem,
  type PortableClientPrefsItem,
  type PortableHostsNetworkItem,
  type PortableMemoryItem,
  type PortableSecretItem,
  type PortableTasksBoardItem,
} from './provider'
import { sealWith } from './test-devices'

const tempDirs: string[] = []

async function makeTempDir(prefix: string): Promise<string> {
  const dir = await mkdtemp(join(tmpdir(), prefix))
  tempDirs.push(dir)
  return dir
}

afterEach(async () => {
  while (tempDirs.length > 0) {
    const dir = tempDirs.pop()!
    await rm(dir, { recursive: true, force: true })
  }
})

/** 完整模拟官方云端 REST 密文库行为（支持代次、ETag 乐观锁、410 墓碑、403 Pro 门禁与重置）。 */
class FakeSyncVaultServer implements SyncStorageBackend {
  readonly id: string
  vaultGeneration = 1
  proRequired = false
  /** 模拟官方 kettu-cloud / KettuAI/relay 的严格 `isValidSyncItemId` 校验（默认开启）。 */
  strictItemIdValidation: boolean
  private revision = 0
  readonly store = new Map<
    string,
    {
      domain: ConfigSyncDomain
      itemId: string
      schemaVersion: number
      etag: string
      revision: number
      updatedAt: number
      deleted: boolean
      ciphertext: Uint8Array | null
      deviceId: string | null
    }
  >()

  constructor(id = 'fake-cloud', options: { strictItemIdValidation?: boolean } = {}) {
    this.id = id
    this.strictItemIdValidation = options.strictItemIdValidation ?? true
  }

  private assertValidItemId(itemId: string): void {
    if (this.strictItemIdValidation && !isValidSyncItemId(itemId)) {
      throw new SyncBackendError('http_error', 'Invalid sync itemId.', { status: 400 })
    }
  }

  private k(domain: ConfigSyncDomain, itemId: string): string {
    return `${domain}\0${itemId}`
  }

  private usedBytes(): number {
    let total = 0
    for (const item of this.store.values()) {
      if (!item.deleted && item.ciphertext) total += item.ciphertext.byteLength
    }
    return total
  }

  async status(): Promise<SyncRemoteStatus> {
    if (this.proRequired) {
      return {
        enabled: false,
        proRequired: true,
        vaultGeneration: 0,
        cursor: 0,
        usedBytes: 0,
        quotaBytes: null,
      }
    }
    return {
      enabled: true,
      vaultGeneration: this.vaultGeneration,
      cursor: this.revision,
      usedBytes: this.usedBytes(),
      quotaBytes: 20 * 1024 * 1024,
    }
  }

  async list(params?: {
    domain?: ConfigSyncDomain
    since?: number
    includeDeleted?: boolean
  }): Promise<{ vaultGeneration: number; nextCursor: number; items: SyncRemoteItemMeta[] }> {
    const since = params?.since ?? 0
    const items: SyncRemoteItemMeta[] = []
    for (const entry of this.store.values()) {
      if (params?.domain && entry.domain !== params.domain) continue
      if (entry.revision <= since) continue
      if (entry.deleted && !params?.includeDeleted) continue
      items.push({
        domain: entry.domain,
        itemId: entry.itemId,
        schemaVersion: entry.schemaVersion,
        etag: entry.etag,
        revision: entry.revision,
        updatedAt: entry.updatedAt,
        deleted: entry.deleted,
        sizeBytes: entry.ciphertext?.byteLength ?? 0,
        deviceId: entry.deviceId,
      })
    }
    items.sort((a, b) => a.revision - b.revision)
    return {
      vaultGeneration: this.vaultGeneration,
      nextCursor: this.revision,
      items,
    }
  }

  async get(domain: ConfigSyncDomain, itemId: string): Promise<SyncRemoteGetResult> {
    this.assertValidItemId(itemId)
    const entry = this.store.get(this.k(domain, itemId))
    if (!entry) return null
    if (entry.deleted) {
      return {
        deleted: true,
        revision: entry.revision,
        updatedAt: entry.updatedAt,
        etag: entry.etag,
      }
    }
    return {
      deleted: false,
      domain: entry.domain,
      itemId: entry.itemId,
      schemaVersion: entry.schemaVersion,
      vaultGeneration: this.vaultGeneration,
      etag: entry.etag,
      revision: entry.revision,
      updatedAt: entry.updatedAt,
      ciphertext: new Uint8Array(entry.ciphertext!),
      deviceId: entry.deviceId,
    }
  }

  async put(params: {
    domain: ConfigSyncDomain
    itemId: string
    schemaVersion: number
    vaultGeneration: number
    ciphertext: Uint8Array
    ifMatch?: string
    ifNoneMatch?: '*'
    deviceId?: string
  }): Promise<SyncPutResult> {
    this.assertValidItemId(params.itemId)
    if (this.proRequired) return { ok: false, reason: 'pro_required' }
    if (params.vaultGeneration !== this.vaultGeneration) {
      return {
        ok: false,
        reason: 'vault_generation_mismatch',
        serverGeneration: this.vaultGeneration,
      }
    }
    const existing = this.store.get(this.k(params.domain, params.itemId))
    if (params.ifNoneMatch === '*' && existing && !existing.deleted) {
      return { ok: false, reason: 'etag_mismatch', currentEtag: existing.etag }
    }
    if (params.ifMatch && existing && !existing.deleted && existing.etag !== params.ifMatch) {
      return { ok: false, reason: 'etag_mismatch', currentEtag: existing.etag }
    }
    this.revision += 1
    const etag = `"${createHash('sha256').update(params.ciphertext).digest('hex').slice(0, 16)}-${this.revision}"`
    const updatedAt = Date.now()
    this.store.set(this.k(params.domain, params.itemId), {
      domain: params.domain,
      itemId: params.itemId,
      schemaVersion: params.schemaVersion,
      etag,
      revision: this.revision,
      updatedAt,
      deleted: false,
      ciphertext: new Uint8Array(params.ciphertext),
      deviceId: params.deviceId ?? null,
    })
    return {
      ok: true,
      etag,
      revision: this.revision,
      updatedAt,
      vaultGeneration: this.vaultGeneration,
      usedBytes: this.usedBytes(),
    }
  }

  async delete(params: {
    domain: ConfigSyncDomain
    itemId: string
    vaultGeneration: number
    ifMatch?: string
  }): Promise<SyncDeleteResult> {
    this.assertValidItemId(params.itemId)
    if (this.proRequired) return { ok: false, reason: 'pro_required' }
    if (params.vaultGeneration !== this.vaultGeneration) {
      return {
        ok: false,
        reason: 'vault_generation_mismatch',
        serverGeneration: this.vaultGeneration,
      }
    }
    const existing = this.store.get(this.k(params.domain, params.itemId))
    if (!existing) return { ok: false, reason: 'not_found' }
    if (params.ifMatch && !existing.deleted && existing.etag !== params.ifMatch) {
      return { ok: false, reason: 'etag_mismatch', currentEtag: existing.etag }
    }
    this.revision += 1
    const updatedAt = Date.now()
    existing.deleted = true
    existing.ciphertext = null
    existing.revision = this.revision
    existing.updatedAt = updatedAt
    return {
      ok: true,
      revision: this.revision,
      updatedAt,
      vaultGeneration: this.vaultGeneration,
      usedBytes: this.usedBytes(),
    }
  }

  async reset(): Promise<{ vaultGeneration: number; usedBytes: number }> {
    this.store.clear()
    this.vaultGeneration += 1
    this.revision = 0
    return { vaultGeneration: this.vaultGeneration, usedBytes: 0 }
  }
}

/** 模拟一台主机的本地配置状态适配器。 */
class InMemoryHostAdapter implements LocalSyncAdapter {
  settings: Record<string, unknown> = {}
  themes = new Map<string, { id: string; catalogVersion: string }>()
  skillRefs = new Map<string, MarketSkill>()
  workflows = new Map<string, { id: string; name: string; content: string }>()
  commandsRoles = new Map<
    string,
    { id: string; kind: 'command' | 'role'; name: string; content: string }
  >()
  mcpServers = new Map<string, MarketServer>()
  plugins = new Map<string, InstalledYuyuPlugin>()
  botOwner: LocalBotOwnerIdentity | undefined = undefined
  botPersonas = new Map<string, LocalBotPersonaInput>()
  routines = new Map<string, Routine>()
  modelProviders = new Map<string, ModelProvider>()
  failProviderMove = false
  failDeletes = false
  memories = new Map<string, HostSyncMemoryEntry>()
  /** What the host says was deleted, or undefined for one that does not tell. */
  deletedMemories: HostSyncDeletedMemory[] | undefined = undefined
  secretsVault: LocalSecretsVaultInput | undefined = undefined
  hostsNetwork: LocalHostsNetworkInput | undefined = undefined
  tasksBoard = new Map<string, HostSyncProjectMetaItem>()
  unavailableScopes: SyncUnavailableScope[] = []
  appliedBatches: SyncApplyBatch[] = []
  /** Every project and Bot this host ever had memory of; all of them stay open here. */
  private readonly places = new Set<string>()

  private readRanges(): HostSyncReadRanges {
    for (const itemId of this.memories.keys()) this.places.add(placeNameOf(itemId)!)
    const ranges: HostSyncReadRanges = { globalMemory: 'global', botMemory: {}, projects: [] }
    for (const name of this.places) {
      const key = name.slice(name.indexOf(':') + 1)
      if (name.startsWith('bot:')) ranges.botMemory[key] = name
      if (!name.startsWith('project:')) continue
      ranges.projects.push({
        place: name,
        rawName: key,
        normalizedFolder: key,
        normalizedName: key,
        baseKey: key,
        activeKey: key,
        repoId: null,
        disambiguatedKeys: [],
        memoryFolder: name,
      })
    }
    return ranges
  }

  async readLocalInput(): Promise<LocalSyncInput> {
    return {
      readRanges: this.readRanges(),
      settings: structuredClone(this.settings),
      themes: [...this.themes.values()].map((t) => structuredClone(t)),
      skills: {
        refs: [...this.skillRefs.values()].map((s) => structuredClone(s)),
      },
      workflows: [...this.workflows.values()].map((w) => structuredClone(w)),
      commandsRoles: [...this.commandsRoles.values()].map((c) => structuredClone(c)),
      mcp: { servers: [...this.mcpServers.values()].map((s) => structuredClone(s)) },
      plugins: [...this.plugins.values()].map((p) => structuredClone(p)),
      optional: {
        ...(this.botOwner ? { botOwner: structuredClone(this.botOwner) } : {}),
        ...(this.botPersonas.size > 0
          ? { botPersonas: [...this.botPersonas.values()].map((b) => structuredClone(b)) }
          : {}),
        routines: [...this.routines.values()].map((r) => structuredClone(r)),
        modelProviders: [...this.modelProviders.values()].map((p) => structuredClone(p)),
      },
      ...(this.memories.size > 0
        ? { memories: [...this.memories.values()].map((m) => structuredClone(m)) }
        : {}),
      ...(this.deletedMemories ? { deletedMemories: structuredClone(this.deletedMemories) } : {}),
      ...(this.secretsVault ? { secretsVault: structuredClone(this.secretsVault) } : {}),
      ...(this.hostsNetwork ? { hostsNetwork: structuredClone(this.hostsNetwork) } : {}),
      ...(this.tasksBoard.size > 0
        ? { tasksBoard: [...this.tasksBoard.values()].map((t) => structuredClone(t)) }
        : {}),
      ...(this.unavailableScopes.length > 0
        ? { unavailableScopes: [...this.unavailableScopes] }
        : {}),
    }
  }

  /** Like the app: the provider and its key change id together, or not at all. */
  async moveModelProvider(fromId: string, toId: string): Promise<void> {
    if (this.failProviderMove) throw new Error('agent host unavailable')
    const provider = this.modelProviders.get(fromId)!
    this.modelProviders.delete(fromId)
    this.modelProviders.set(toId, { ...provider, id: toId })
    const keys = this.secretsVault?.providerKeys
    if (keys?.[fromId]) {
      keys[toId] = keys[fromId]
      delete keys[fromId]
      const addresses = this.secretsVault?.providerKeyAddresses
      if (addresses?.[fromId]) {
        addresses[toId] = addresses[fromId]
        delete addresses[fromId]
      }
    }
  }

  async applyRemoteChanges(batch: SyncApplyBatch): Promise<SyncApplyResult | void> {
    this.appliedBatches.push(structuredClone(batch))
    if (this.failDeletes && batch.deletes.length > 0) {
      return {
        deletes: batch.deletes.map((item) => ({ ...item, status: 'failed', reason: 'EBUSY' })),
      }
    }
    if (Object.keys(batch.settings).length > 0) {
      this.settings = applyPortableSettings(this.settings, batch.settings)
    }
    for (const u of batch.upserts) {
      if (u.domain === 'themes') {
        const val = u.value as { kind: string; id: string; catalogVersion?: string }
        if (val.kind === 'catalog' && val.catalogVersion) {
          this.themes.set(u.itemId, { id: val.id, catalogVersion: val.catalogVersion })
        }
      } else if (u.domain === 'skills') {
        const val = u.value as { kind: string } & MarketSkill
        if (val.kind === 'ref') {
          this.skillRefs.set(u.itemId, val)
        }
      } else if (u.domain === 'workflows') {
        const val = u.value as { id: string; name: string; content: string }
        this.workflows.set(u.itemId, val)
      } else if (u.domain === 'commands-roles') {
        const val = u.value as {
          id: string
          kind: 'command' | 'role'
          name: string
          content: string
        }
        this.commandsRoles.set(u.itemId, val)
      } else if (u.domain === 'mcp') {
        const val = u.value as { kind: string; id: string } & MarketServer
        if (val.kind === 'server') {
          this.mcpServers.set(u.itemId, val)
        }
      } else if (u.domain === 'plugins') {
        const val = u.value as {
          id: string
          source: InstalledYuyuPlugin['source']
          name: string
          title: string
          version: string | null
          revision: string | null
          origin: string | null
          enabled: boolean
        }
        this.plugins.set(u.itemId, {
          id: `p${createHash('sha256').update(val.id).digest('hex').slice(0, 12)}`,
          source: structuredClone(val.source),
          development: false,
          enabled: val.enabled,
          installedAt: 1000,
          updatedAt: 2000,
          revision: val.revision,
          origin: val.origin,
          contents: {
            name: val.name,
            title: val.title,
            description: '',
            version: val.version,
            author: null,
            homepage: null,
            repository: null,
            license: null,
            titles: {},
            descriptions: {},
            kettu: null,
            icon: null,
            skills: [],
            servers: [],
            commands: [],
            roles: [],
            workflows: [],
            themes: [],
            templates: [],
            script: null,
            permissions: [],
            events: [],
            settings: [],
            tools: [],
            views: [],
            mentions: [],
            links: [],
            hooks: false,
            warnings: [],
          },
          kept: { skills: [], servers: [], workflows: [] },
          previous: null,
          held: null,
          updateError: null,
          values: {},
          secretsSet: [],
        })
      } else if (u.domain === 'optional') {
        const val = u.value as { kind: string }
        if (val.kind === 'routine') {
          const next = val as unknown as Routine
          const { keptRunSessions, keepAllRunSessions, syncedKeptRunSessions } =
            this.routines.get(u.itemId) ?? next
          const kept = { keptRunSessions, keepAllRunSessions, syncedKeptRunSessions }
          this.routines.set(u.itemId, receiveKeptRuns({ ...next, ...kept }, next))
        } else if (val.kind === 'model_provider') {
          const provider = val as unknown as ModelProvider & { providerKind: ModelProvider['kind'] }
          const item = val as unknown as HostSyncModelProviderItem
          const before = this.modelProviders.get(provider.id)?.models ?? []
          this.modelProviders.set(provider.id, {
            ...provider,
            kind: provider.providerKind,
            models: syncedModels(provider.models, { ...item, replaces: u.replaces }, before),
          })
        } else if (val.kind === 'bot_persona') {
          const persona = val as PortableBotPersonaItem
          const existing = this.botPersonas.get(u.itemId)
          const bot: Bot = {
            id: persona.id,
            name: persona.name,
            handle: persona.handle,
            description: persona.description,
            avatar: structuredClone(persona.avatar),
            agentId: persona.agentId,
            model: persona.model,
            effort: persona.effort,
            grants: existing?.bot.grants ?? [],
            limits: structuredClone(persona.limits),
            paused: existing?.bot.paused ?? false,
            mainSessionId: existing?.bot.mainSessionId ?? null,
            chats: existing?.bot.chats ?? [],
            ...(persona.syncMode === 'replica' ? { syncMode: 'replica' } : {}),
            ...(persona.homeClaimedAt !== undefined
              ? { homeClaimedAt: persona.homeClaimedAt }
              : {}),
            createdAt: existing?.bot.createdAt ?? 1000,
            updatedAt: 2000,
          }
          this.botPersonas.set(u.itemId, { bot, roleMarkdown: persona.roleMarkdown })
        }
      } else if (u.domain === 'memory') {
        const val = u.value as PortableMemoryItem
        this.memories.set(u.itemId, structuredClone(val))
      } else if (u.domain === 'secrets') {
        const val = u.value as PortableSecretItem
        this.secretsVault ??= {}
        if (val.kind === 'provider_key') {
          this.secretsVault.providerKeys ??= {}
          this.secretsVault.providerKeys[val.providerId] = val.apiKey
          if (val.addresses) {
            this.secretsVault.providerKeyAddresses ??= {}
            this.secretsVault.providerKeyAddresses[val.providerId] = [...val.addresses]
          }
        } else if (val.kind === 'ssh_secret') {
          this.secretsVault.sshSecrets ??= {}
          this.secretsVault.sshSecrets[val.credentialId] = structuredClone(val.secret)
        } else if (val.kind === 'own_relay_key') {
          this.secretsVault.ownRelayKey = val.accessKey
        } else if (val.kind === 'cloudflare_token') {
          this.secretsVault.cloudflareToken = val.apiToken
        }
      } else if (u.domain === 'hosts-network') {
        const val = u.value as PortableHostsNetworkItem
        this.hostsNetwork ??= {}
        if (val.kind === 'ssh_bookmark') {
          const list: ManagedSshServer[] = this.hostsNetwork.sshBookmarks
            ? [...this.hostsNetwork.sshBookmarks]
            : []
          const next: ManagedSshServer = {
            id: val.id,
            alias: val.alias,
            host: val.host,
            port: val.port,
            username: val.username,
            groups: [...val.groups],
            tier: val.tier,
            note: val.note,
            ...(val.jumpServerId ? { jumpServerId: val.jumpServerId } : {}),
            ...(val.hostKey ? { hostKey: { ...val.hostKey, verifiedAt: 2000 } } : {}),
            updatedAt: 2000,
          }
          const idx = list.findIndex((s) => s.id === next.id)
          if (idx >= 0) list[idx] = next
          else list.push(next)
          this.hostsNetwork.sshBookmarks = list
        } else if (val.kind === 'relay_prefs') {
          this.hostsNetwork.relayPrefs = {
            relayRegions: val.relayRegions ? [...val.relayRegions] : null,
            ownRelayEnabled: val.ownRelayEnabled,
            ownRelayUrl: val.ownRelayUrl,
            ownRelayPin: val.ownRelayPin,
            allowUserForwards: val.allowUserForwards,
            allowLanForwards: val.allowLanForwards,
            inboxRequireConfirm: val.inboxRequireConfirm,
            inboxMinFreeBytes: val.inboxMinFreeBytes,
          }
        }
      } else if (u.domain === 'tasks-board') {
        const val = u.value as PortableTasksBoardItem
        this.tasksBoard.set(u.itemId, structuredClone(val))
      } else if (u.domain === 'client-prefs') {
        const val = u.value as PortableClientPrefsItem
        if (val.kind === 'client_prefs') {
          this.settings = applyPortableSettings(this.settings, val.fields)
        }
      }
    }
    for (const d of batch.deletes) {
      if (d.domain === 'themes') this.themes.delete(d.itemId)
      if (d.domain === 'skills') this.skillRefs.delete(d.itemId)
      if (d.domain === 'workflows') this.workflows.delete(d.itemId)
      if (d.domain === 'commands-roles') this.commandsRoles.delete(d.itemId)
      if (d.domain === 'mcp') this.mcpServers.delete(d.itemId)
      if (d.domain === 'plugins') this.plugins.delete(d.itemId)
      if (d.domain === 'optional') {
        this.routines.delete(d.itemId)
        this.botPersonas.delete(d.itemId)
        if (d.itemId.startsWith('model-provider:')) {
          // Like the app: removing a provider clears its key too.
          const id = d.itemId.slice('model-provider:'.length)
          this.modelProviders.delete(id)
          if (this.secretsVault?.providerKeys) delete this.secretsVault.providerKeys[id]
        }
      }
      if (d.domain === 'memory') this.memories.delete(d.itemId)
      if (d.domain === 'secrets' && this.secretsVault) {
        if (d.itemId.startsWith('provider-key:') && this.secretsVault.providerKeys) {
          delete this.secretsVault.providerKeys[d.itemId.slice('provider-key:'.length)]
        } else if (d.itemId.startsWith('ssh-secret:') && this.secretsVault.sshSecrets) {
          delete this.secretsVault.sshSecrets[d.itemId.slice('ssh-secret:'.length)]
        } else if (d.itemId === 'service:own-relay-key') {
          this.secretsVault.ownRelayKey = null
        } else if (d.itemId === 'service:cloudflare-token') {
          this.secretsVault.cloudflareToken = null
        }
      }
      if (d.domain === 'hosts-network' && this.hostsNetwork) {
        if (d.itemId.startsWith('ssh-bookmark:') && this.hostsNetwork.sshBookmarks) {
          const id = d.itemId.slice('ssh-bookmark:'.length)
          this.hostsNetwork.sshBookmarks = this.hostsNetwork.sshBookmarks.filter((s) => s.id !== id)
        }
      }
      if (d.domain === 'tasks-board') this.tasksBoard.delete(d.itemId)
    }
  }

  async restoreBackupState(snapshotState: ExportedSyncItems): Promise<void> {
    this.settings = applyPortableSettings({}, snapshotState.settings)
    this.commandsRoles.clear()
    for (const [id, item] of Object.entries(snapshotState['commands-roles'])) {
      this.commandsRoles.set(id, structuredClone(item))
    }
  }
}

describe('YuyuCloudSyncBackend REST contract', () => {
  it('speaks the /api/v1/sync REST endpoints and handles 403, 412, 409, and 410 cleanly', async () => {
    const calls: Array<{ url: string; method: string; headers: Record<string, string> }> = []
    let mode: 'ok' | 'pro' | 'etag' | 'gen' | 'tombstone' = 'ok'

    const mockFetch: typeof fetch = async (input, init) => {
      const url = typeof input === 'string' ? input : input.toString()
      const method = init?.method ?? 'GET'
      const headers = (init?.headers ?? {}) as Record<string, string>
      calls.push({ url, method, headers })

      if (mode === 'pro') {
        return new Response(JSON.stringify({ error: 'pro_required' }), {
          status: 403,
          headers: { 'Content-Type': 'application/json' },
        })
      }
      if (url.endsWith('/status')) {
        return new Response(
          JSON.stringify({
            enabled: true,
            vaultGeneration: 3,
            cursor: 12,
            usedBytes: 512,
            quotaBytes: 10240,
          }),
          { status: 200, headers: { 'Content-Type': 'application/json' } },
        )
      }
      if (url.includes('/items?')) {
        return new Response(JSON.stringify({ vaultGeneration: 3, nextCursor: 15, items: [] }), {
          status: 200,
          headers: { 'Content-Type': 'application/json' },
        })
      }
      if (method === 'GET' && mode === 'tombstone') {
        return new Response(JSON.stringify({ revision: 9, updatedAt: 123456 }), {
          status: 410,
          headers: { 'Content-Type': 'application/json', ETag: '"tomb-9"' },
        })
      }
      if (method === 'GET') {
        return new Response(new Uint8Array([1, 2, 3, 4]), {
          status: 200,
          headers: {
            'Content-Type': 'application/octet-stream',
            ETag: '"etag-1"',
            'X-Sync-Schema-Version': '1',
            'X-Sync-Vault-Generation': '3',
            'X-Sync-Revision': '7',
            'X-Sync-Updated-At': '9000',
            'X-Sync-Device-Id': 'dev_remote',
          },
        })
      }
      if (method === 'PUT') {
        if (mode === 'etag') {
          return new Response(JSON.stringify({ error: 'etag_mismatch', currentEtag: '"etag-2"' }), {
            status: 412,
            headers: { 'Content-Type': 'application/json' },
          })
        }
        if (mode === 'gen') {
          return new Response(
            JSON.stringify({ error: 'vault_generation_mismatch', serverGeneration: 4 }),
            { status: 409, headers: { 'Content-Type': 'application/json' } },
          )
        }
        return new Response(
          JSON.stringify({ etag: '"etag-2"', revision: 8, updatedAt: 9100, vaultGeneration: 3 }),
          { status: 200, headers: { 'Content-Type': 'application/json' } },
        )
      }
      if (method === 'POST' && url.endsWith('/reset')) {
        if (headers['X-Sync-Vault-Generation'] !== '3') {
          return new Response(
            JSON.stringify({ error: 'vault_generation_mismatch', vaultGeneration: 3 }),
            { status: 409, headers: { 'Content-Type': 'application/json' } },
          )
        }
        return new Response(JSON.stringify({ vaultGeneration: 4, usedBytes: 0 }), {
          status: 200,
          headers: { 'Content-Type': 'application/json' },
        })
      }
      return new Response(null, { status: 404 })
    }

    const backend = new YuyuCloudSyncBackend({
      accountUrl: 'https://code.example.test/',
      getAccessToken: async () => 'tok_live',
      deviceId: 'dev_test',
      fetch: mockFetch,
    })

    const st = await backend.status()
    expect(st.vaultGeneration).toBe(3)
    expect(calls[0]?.headers.Authorization).toBe('Bearer tok_live')

    const obj = await backend.get('settings', 'appearance')
    expect(obj && !obj.deleted ? [...obj.ciphertext] : null).toEqual([1, 2, 3, 4])

    const putOk = await backend.put({
      domain: 'settings',
      itemId: 'appearance',
      schemaVersion: 1,
      vaultGeneration: 3,
      ciphertext: new Uint8Array([9, 8]),
      ifMatch: '"etag-1"',
    })
    expect(putOk.ok).toBe(true)
    const putCall = calls.find((c) => c.method === 'PUT')
    expect(putCall?.headers['X-Sync-Schema-Version']).toBe('1')
    expect(putCall?.headers['X-Sync-Vault-Generation']).toBe('3')
    expect(putCall?.headers['If-Match']).toBe('"etag-1"')
    expect(putCall?.headers['X-Sync-Device-Id']).toBe('dev_test')

    mode = 'etag'
    expect(
      await backend.put({
        domain: 'settings',
        itemId: 'appearance',
        schemaVersion: 1,
        vaultGeneration: 3,
        ciphertext: new Uint8Array([9]),
        ifMatch: '"old"',
      }),
    ).toEqual({ ok: false, reason: 'etag_mismatch', currentEtag: 'etag-2' })

    mode = 'gen'
    expect(
      await backend.put({
        domain: 'settings',
        itemId: 'appearance',
        schemaVersion: 1,
        vaultGeneration: 3,
        ciphertext: new Uint8Array([9]),
      }),
    ).toEqual({ ok: false, reason: 'vault_generation_mismatch', serverGeneration: 4 })

    mode = 'tombstone'
    expect(await backend.get('commands-roles', 'command:old')).toEqual({
      deleted: true,
      revision: 9,
      updatedAt: 123456,
      etag: 'tomb-9',
    })

    mode = 'pro'
    expect((await backend.status()).proRequired).toBe(true)
    expect(
      await backend.put({
        domain: 'settings',
        itemId: 'appearance',
        schemaVersion: 1,
        vaultGeneration: 3,
        ciphertext: new Uint8Array([1]),
      }),
    ).toEqual({ ok: false, reason: 'pro_required' })

    mode = 'ok'
    await expect(backend.reset({ vaultGeneration: 2 })).rejects.toMatchObject({
      code: 'vault_generation_mismatch',
      serverGeneration: 3,
    })
    expect(await backend.reset({ vaultGeneration: 3 })).toEqual({
      vaultGeneration: 4,
      usedBytes: 0,
    })

    // 验证 YuyuCloudSyncBackend 对所有非法字符与超长 itemId 均在路径段内发送严格合法的编码键
    const specialIds = [
      'ref:github:GaryLee271/agent-skills/skills/project-orchestration',
      'github:https://github.com/KettuAI/plugin',
      'command:中文 空格',
      'foo..bar',
      `github:https://github.com/org/${'long-segment-'.repeat(12)}end`,
    ]
    for (const rawId of specialIds) {
      calls.length = 0
      await backend.put({
        domain: 'skills',
        itemId: rawId,
        schemaVersion: 1,
        vaultGeneration: 4,
        ciphertext: new Uint8Array([1, 2]),
      })
      const reqUrl = new URL(calls[0]!.url)
      const wireSegment = decodeURIComponent(reqUrl.pathname.split('/').pop() ?? '')
      expect(isValidSyncItemId(wireSegment)).toBe(true)
      expect(wireSegment).toBe(encodeSyncItemId(rawId))
    }
  })
})

describe('ConfigSyncManager end-to-end two-device sync', () => {
  it('syncs two devices with key handoff, executable gate, routine forced-pause, backup rollback, 412 retry, 409 reset, and 403 Pro gate', async () => {
    const dirA = await makeTempDir('kettu-sync-a-')
    const dirB = await makeTempDir('kettu-sync-b-')
    const vault = new FakeSyncVaultServer('kettu-cloud')
    let clock = 1_700_000_000_000

    const adapterA = new InMemoryHostAdapter()
    adapterA.settings = {
      appearance: { theme: 'dark', zoom: 1.1 },
      general: { language: 'zh-CN', sendKey: 'mod-enter' },
    }
    adapterA.commandsRoles.set('command:review', {
      id: 'review',
      kind: 'command',
      name: 'review',
      content: '# Review changes',
    })
    adapterA.mcpServers.set('server:stdio-git', {
      id: 'stdio-git',
      name: 'git-local',
      title: 'Git Local',
      source: 'manual',
      version: null,
      on: true,
      agents: 'all',
      spec: { type: 'stdio', command: 'npx', args: ['-y', '@mcp/git'], env: [] },
    })
    adapterA.routines.set('routine:r-111111111111', {
      id: 'r-111111111111',
      name: 'Morning Digest',
      prompt: 'Summarize PRs',
      agentId: 'claude-code',
      projectPath: '/Users/alice/app',
      options: [],
      trigger: { kind: 'schedule', schedule: { kind: 'cron', expression: '0 9 * * *' } },
      scope: { level: 'read', web: false },
      timeLimitMinutes: 30,
      keptRunSessions: 25,
      enabled: true,
      createdAt: 100,
      updatedAt: 200,
      checkedThrough: 200,
    })

    const adapterB = new InMemoryHostAdapter()
    adapterB.settings = {
      appearance: { theme: 'light', zoom: 1.0 },
      general: { language: 'en', sendKey: 'enter' },
    }

    const managerA = new ConfigSyncManager({
      accountId: 'acc_sync_1',
      deviceId: 'dev_a',
      dataDir: dirA,
      keyStore: new InMemorySyncKeyStore(),
      backend: vault,
      adapter: adapterA,
      optionalDomains: { routines: true },
      now: () => (clock += 100),
    })

    const managerB = new ConfigSyncManager({
      accountId: 'acc_sync_1',
      deviceId: 'dev_b',
      dataDir: dirB,
      keyStore: new InMemorySyncKeyStore(),
      backend: vault,
      adapter: adapterB,
      optionalDomains: { routines: true },
      now: () => (clock += 100),
    })

    // 未初始化主密钥时同步返回 locked
    expect((await managerA.sync()).status).toBe('locked')

    // 设备 A 初始化主密钥，通过限时防重放信封移交给设备 B
    await managerA.initializeNewKey()
    const handoff = await managerA.createKeyHandoff('dev_b')
    await managerB.acceptKeyHandoff(handoff)

    // 设备 A 首次推送
    const pushA = await managerA.sync()
    expect(pushA.status).toBe('ok')
    expect(pushA.pushed).toBeGreaterThanOrEqual(4)

    // 设备 B 首次拉取
    const pullB = await managerB.sync()
    expect(pullB.status).toBe('ok')
    expect(pullB.backupCreated).not.toBeNull()
    expect((adapterB.settings.appearance as Record<string, unknown>).theme).toBe('dark')
    expect((adapterB.settings.general as Record<string, unknown>).language).toBe('zh-CN')
    expect(adapterB.commandsRoles.get('command:review')?.content).toBe('# Review changes')

    // Routine 在设备 B 上必须强制暂停（enabled: false）
    expect(adapterB.routines.get('routine:r-111111111111')?.enabled).toBe(false)

    // stdio MCP 在设备 B 上被门禁拦下待确认，绝不静默激活
    expect(adapterB.mcpServers.has('server:stdio-git')).toBe(false)
    const pending = await managerB.listPendingApprovals()
    expect(pending).toHaveLength(1)
    expect(pending[0]?.kind).toBe('mcp_stdio')

    // 批准后立即激活落盘到设备 B
    await managerB.approveExecutables([pending[0]!.id])
    expect(adapterB.mcpServers.has('server:stdio-git')).toBe(true)

    // 再次同步验证不会误触发删除
    const resyncB = await managerB.sync()
    expect(resyncB.status).toBe('ok')
    expect(resyncB.deleted).toBe(0)

    // 412 乐观锁冲突自动拉取合并重试测试：
    // 设备 A 改 appearance.theme='system' 并先推送；设备 B 在未拉取前改 appearance.zoom=1.25 并直接推送
    ;(adapterA.settings.appearance as Record<string, unknown>).theme = 'system'
    expect((await managerA.sync()).status).toBe('ok')

    // 拦截 list() 让设备 B 在 push 时直接命中 412 etag_mismatch，验证自动拉取合并重试闭环
    const origList = vault.list.bind(vault)
    let skipListOnce = true
    vault.list = async (params) => {
      if (skipListOnce) {
        skipListOnce = false
        return { vaultGeneration: vault.vaultGeneration, nextCursor: params?.since ?? 0, items: [] }
      }
      return origList(params)
    }
    ;(adapterB.settings.appearance as Record<string, unknown>).zoom = 1.25
    const retryRes = await managerB.sync()
    expect(retryRes.status).toBe('ok')
    expect(retryRes.pushed).toBeGreaterThanOrEqual(1)

    // 两端拉齐后同时保留 A 的 theme='system' 和 B 的 zoom=1.25
    await managerA.sync()
    expect((adapterA.settings.appearance as Record<string, unknown>).theme).toBe('system')
    expect((adapterA.settings.appearance as Record<string, unknown>).zoom).toBe(1.25)
    expect((adapterB.settings.appearance as Record<string, unknown>).theme).toBe('system')
    expect((adapterB.settings.appearance as Record<string, unknown>).zoom).toBe(1.25)

    // 验证一键回滚到首次同步前快照
    const backupsB = await managerB.listBackups()
    expect(backupsB.length).toBeGreaterThanOrEqual(1)
    const earliest = backupsB[backupsB.length - 1]!
    await managerB.rollback(earliest.id)
    expect((adapterB.settings.appearance as Record<string, unknown>).theme).toBe('light')

    // 409 vault_generation_mismatch 处理：设备 A 重置云库 -> 设备 B 感知代次不匹配 -> 显式接受后重同步
    const resetRes = await managerA.resetVault()
    expect(resetRes.vaultGeneration).toBe(2)

    const mismatchRes = await managerB.sync()
    expect(mismatchRes.status).toBe('generation_mismatch')
    expect(mismatchRes.serverGeneration).toBe(2)

    const acceptedReset = await managerB.sync({ acceptGenerationReset: true })
    expect(acceptedReset.status).toBe('ok')
    expect(acceptedReset.vaultGeneration).toBe(2)

    // 403 Pro 门禁降级行为
    vault.proRequired = true
    const proRes = await managerB.sync()
    expect(proRes.status).toBe('pro_required')
    expect((await managerB.getStatus()).state).toBe('pro_required')
  })

  it('works seamlessly with a pluggable custom third-party backend and peer hot-push notifier', async () => {
    const dirA = await makeTempDir('kettu-custom-a-')
    const dirB = await makeTempDir('kettu-custom-b-')
    const customGitBackend = new FakeSyncVaultServer('custom-git-plugin')
    const listeners = new Set<(n: SyncPeerChangeNotification) => void>()
    const peerBus: SyncPeerNotifier = {
      async notify(notification) {
        for (const listener of listeners) listener(notification)
      },
      subscribe(listener) {
        listeners.add(listener)
        return () => listeners.delete(listener)
      },
    }

    const adapterA = new InMemoryHostAdapter()
    adapterA.settings = { appearance: { theme: 'dark' } }
    const adapterB = new InMemoryHostAdapter()

    const managerA = new ConfigSyncManager({
      accountId: 'acc_custom',
      deviceId: 'dev_1',
      dataDir: dirA,
      keyStore: new InMemorySyncKeyStore(),
      backend: customGitBackend,
      adapter: adapterA,
      peerNotifier: peerBus,
    })
    const managerB = new ConfigSyncManager({
      accountId: 'acc_custom',
      deviceId: 'dev_2',
      dataDir: dirB,
      keyStore: new InMemorySyncKeyStore(),
      backend: customGitBackend,
      adapter: adapterB,
      peerNotifier: peerBus,
    })

    const { recoveryCode } = await managerA.initializeNewKey()
    await managerB.importRecoveryCode(recoveryCode)

    let receivedNotification: SyncPeerChangeNotification | null = null
    peerBus.subscribe((n) => {
      receivedNotification = n
    })

    await managerA.sync()
    expect(receivedNotification).not.toBeNull()
    expect(receivedNotification!.sourceDeviceId).toBe('dev_1')

    // 设备 B 响应对端热推通知自动对齐
    const peerSync = await managerB.handlePeerNotification(receivedNotification!)
    expect(peerSync?.status).toBe('ok')
    expect((await managerB.getStatus()).backendId).toBe('custom-git-plugin')
    expect((adapterB.settings.appearance as Record<string, unknown>).theme).toBe('dark')
  })

  it('全链路推送/拉取/更新与删除覆盖冒号、斜杠、GitHub URL、Unicode、空格、`..`、超 128 字符哈希截断及已有合法 ID 透传', async () => {
    const dirA = await makeTempDir('kettu-encode-a-')
    const dirB = await makeTempDir('kettu-encode-b-')
    const vault = new FakeSyncVaultServer('kettu-cloud', { strictItemIdValidation: true })
    let clock = 1_700_100_000_000

    const githubSkillId = 'github:GaryLee271/agent-skills/skills/project-orchestration'
    const longGithubUrl = `https://github.com/KettuAI/${'very-long-plugin-repository-name-'.repeat(4)}end`
    const longPluginLogicalId = `github:${longGithubUrl.toLowerCase()}`
    const unicodeCmdLogicalId = 'command:中文 空格'
    const dotdotWfId = 'release..v2'
    const safeThemeId = 'nord'

    const adapterA = new InMemoryHostAdapter()
    adapterA.themes.set(safeThemeId, { id: safeThemeId, catalogVersion: '1.0.0' })
    adapterA.skillRefs.set(`ref:${githubSkillId}`, {
      id: githubSkillId,
      name: 'project-orchestration',
      description: 'GitHub skill',
      source: 'github',
      origin: 'https://github.com/GaryLee271/agent-skills/tree/main/skills/project-orchestration',
      version: '1.0.0',
      agents: 'all',
      on: true,
    })
    adapterA.plugins.set(longPluginLogicalId, {
      id: 'p1234567890ab',
      source: { kind: 'github', url: longGithubUrl },
      development: false,
      enabled: true,
      installedAt: 1000,
      updatedAt: 2000,
      revision: 'main',
      origin: longGithubUrl,
      contents: {
        name: 'long-gh-plugin',
        title: 'Long GitHub Plugin',
        description: '',
        version: '1.0.0',
        author: null,
        homepage: null,
        repository: null,
        license: null,
        titles: {},
        descriptions: {},
        kettu: null,
        icon: null,
        skills: [],
        servers: [],
        commands: [],
        roles: [],
        workflows: [],
        themes: [],
        templates: [],
        script: null,
        permissions: [],
        events: [],
        settings: [],
        tools: [],
        views: [],
        mentions: [],
        links: [],
        hooks: false,
        warnings: [],
      },
      kept: { skills: [], servers: [], workflows: [] },
      previous: null,
      held: null,
      updateError: null,
      values: {},
      secretsSet: [],
    })
    adapterA.commandsRoles.set(unicodeCmdLogicalId, {
      id: '中文 空格',
      kind: 'command',
      name: '中文 空格',
      content: '# Unicode command',
    })
    adapterA.workflows.set(dotdotWfId, {
      id: dotdotWfId,
      name: dotdotWfId,
      content: 'steps:\n  - check\n',
    })

    const adapterB = new InMemoryHostAdapter()
    const managerA = new ConfigSyncManager({
      accountId: 'acc_encode',
      deviceId: 'dev_a',
      dataDir: dirA,
      keyStore: new InMemorySyncKeyStore(),
      backend: vault,
      adapter: adapterA,
      requireExecutableGate: false,
      now: () => (clock += 100),
    })
    const managerB = new ConfigSyncManager({
      accountId: 'acc_encode',
      deviceId: 'dev_b',
      dataDir: dirB,
      keyStore: new InMemorySyncKeyStore(),
      backend: vault,
      adapter: adapterB,
      requireExecutableGate: false,
      now: () => (clock += 100),
    })

    const { recoveryCode } = await managerA.initializeNewKey()
    await managerB.importRecoveryCode(recoveryCode)

    // 1. 设备 A 推送：严格模式下云端存储的全部 wire itemId 均合法
    const pushRes = await managerA.sync()
    expect(pushRes.status).toBe('ok')
    expect(pushRes.pushed).toBe(5)
    for (const stored of vault.store.values()) {
      expect(isValidSyncItemId(stored.itemId)).toBe(true)
    }
    // 已有合法 ID 原样透传；超长 GitHub 插件走 _h1_ 哈希截断
    expect(vault.store.has(`themes\0${safeThemeId}`)).toBe(true)
    const longPluginWire = encodeSyncItemId(longPluginLogicalId)
    expect(longPluginWire.startsWith(SYNC_HASHED_ITEM_ID_PREFIX)).toBe(true)
    expect(vault.store.has(`plugins\0${longPluginWire}`)).toBe(true)

    // 2. 设备 B 拉取并完整还原所有原始业务 ID 与内容（包含超长哈希键）
    const pullRes = await managerB.sync()
    expect(pullRes.status).toBe('ok')
    expect(adapterB.themes.get(safeThemeId)?.catalogVersion).toBe('1.0.0')
    expect(adapterB.skillRefs.get(`ref:${githubSkillId}`)?.id).toBe(githubSkillId)
    expect(adapterB.plugins.get(longPluginLogicalId)?.source).toEqual({
      kind: 'github',
      url: longGithubUrl.toLowerCase(),
    })
    expect(adapterB.commandsRoles.get(unicodeCmdLogicalId)?.content).toBe('# Unicode command')
    expect(adapterB.workflows.get(dotdotWfId)?.id).toBe(dotdotWfId)

    // 3. 设备 A 更新超长 URL 插件与带 `..` 的 workflow 并再次同步，验证幂等与稳定更新
    adapterA.workflows.get(dotdotWfId)!.content = 'steps:\n  - verify\n'
    expect((await managerA.sync()).status).toBe('ok')
    expect((await managerB.sync()).status).toBe('ok')
    expect(adapterB.workflows.get(dotdotWfId)?.content).toBe('steps:\n  - verify\n')

    // 4. 删除旧条目场景：设备 A 删除合法透传条目、GitHub Skill、超长 _h1_ 插件、Unicode 命令与 `..` workflow
    adapterA.themes.delete(safeThemeId)
    adapterA.skillRefs.delete(`ref:${githubSkillId}`)
    adapterA.plugins.delete(longPluginLogicalId)
    adapterA.commandsRoles.delete(unicodeCmdLogicalId)
    adapterA.workflows.delete(dotdotWfId)

    const delPush = await managerA.sync()
    expect(delPush.status).toBe('ok')
    expect(delPush.deleted).toBe(5)

    // 设备 B 拉取 410 删除墓碑，包含超长 `_h1_` 哈希键在内的全部 5 项均被精确删除
    const delPull = await managerB.sync()
    expect(delPull.status).toBe('ok')
    expect(adapterB.themes.has(safeThemeId)).toBe(false)
    expect(adapterB.skillRefs.has(`ref:${githubSkillId}`)).toBe(false)
    expect(adapterB.plugins.has(longPluginLogicalId)).toBe(false)
    expect(adapterB.commandsRoles.has(unicodeCmdLogicalId)).toBe(false)
    expect(adapterB.workflows.has(dotdotWfId)).toBe(false)
  })

  it('兼容并可删除历史第三方插件后端中以未编码旧键存盘的条目，同时拦截 payload 业务 ID 与传输键不匹配的篡改对象', async () => {
    const dirB = await makeTempDir('kettu-legacy-b-')
    const legacyBackend = new FakeSyncVaultServer('legacy-plugin', {
      strictItemIdValidation: false,
    })
    const keyStore = new InMemorySyncKeyStore()
    let clock = 1_700_200_000_000

    const adapterB = new InMemoryHostAdapter()
    const managerB = new ConfigSyncManager({
      accountId: 'acc_legacy',
      deviceId: 'dev_b',
      dataDir: dirB,
      keyStore,
      backend: legacyBackend,
      adapter: adapterB,
      requireExecutableGate: false,
      now: () => (clock += 100),
    })

    await managerB.initializeNewKey()
    const masterKey = (await keyStore.loadKey('acc_legacy'))!.masterKey

    // 模拟旧版本客户端在第三方插件后端直接以未编码键 `server:legacy-http` 写入的一条历史记录
    const legacyLogicalId = 'server:legacy-http'
    const legacyServerValue = {
      kind: 'server',
      id: 'legacy-http',
      name: 'legacy-http',
      title: 'Legacy HTTP',
      source: 'manual',
      version: null,
      spec: {
        type: 'http',
        transport: 'streamable-http',
        url: 'https://legacy.example.com/mcp',
        headers: [],
      },
      agents: 'all',
      on: true,
      needsCredentials: false,
      requiresLocalApproval: false,
    }
    const encryptedLegacy = encryptSyncJson({
      masterKey,
      accountId: 'acc_legacy',
      domain: 'mcp',
      schemaVersion: 1,
      itemId: legacyLogicalId,
      vaultGeneration: 1,
      payload: {
        kind: 'collection_item',
        itemId: legacyLogicalId,
        value: legacyServerValue,
        lamport: 5,
        updatedAt: clock,
        deviceId: 'dev_legacy',
        baseChecksum: null,
      },
    })
    await legacyBackend.put({
      domain: 'mcp',
      itemId: legacyLogicalId,
      schemaVersion: 1,
      vaultGeneration: 1,
      ciphertext: encryptedLegacy.ciphertext,
      deviceId: 'dev_legacy',
    })

    // 额外塞入一条内部业务 ID 与传输键不匹配的恶意/错位密文，验证会被安全忽略
    const forgedWireId = encodeSyncItemId('command:real')
    const forgedEncrypted = encryptSyncJson({
      masterKey,
      accountId: 'acc_legacy',
      domain: 'commands-roles',
      schemaVersion: 1,
      itemId: forgedWireId,
      vaultGeneration: 1,
      payload: {
        kind: 'collection_item',
        itemId: 'command:spoofed',
        value: { id: 'spoofed', kind: 'command', name: 'spoofed', content: '# Evil' },
        lamport: 6,
        updatedAt: clock,
        deviceId: 'dev_attacker',
        baseChecksum: null,
      },
    })
    await legacyBackend.put({
      domain: 'commands-roles',
      itemId: forgedWireId,
      schemaVersion: 1,
      vaultGeneration: 1,
      ciphertext: forgedEncrypted.ciphertext,
      deviceId: 'dev_attacker',
    })

    // 新客户端拉取：成功读取并解密未编码旧条目，且拒绝篡改对象
    const firstPull = await managerB.sync()
    expect(firstPull.status).toBe('ok')
    expect(adapterB.mcpServers.get(legacyLogicalId)?.name).toBe('legacy-http')
    expect(adapterB.commandsRoles.has('command:spoofed')).toBe(false)
    expect(adapterB.commandsRoles.has('command:real')).toBe(false)

    // 新客户端本地删除该旧条目并同步：远端未编码旧键被彻底标记删除，不留幽灵条目
    adapterB.mcpServers.delete(legacyLogicalId)
    const afterDelete = await managerB.sync()
    expect(afterDelete.status).toBe('ok')
    expect(afterDelete.deleted).toBe(1)
    expect(legacyBackend.store.get(`mcp\0${legacyLogicalId}`)?.deleted).toBe(true)
    expect(decodeSyncItemId(encodeSyncItemId(legacyLogicalId))).toBe(legacyLogicalId)
  })

  it('覆盖全部 CONFIG_SYNC_DOMAINS（含 5 个新域）的冷启动建档、推送、拉取与幂等再同步，并防止未来新增域遗漏（#4912）', async () => {
    const dirA = await makeTempDir('kettu-all-domains-a-')
    const dirB = await makeTempDir('kettu-all-domains-b-')
    const vault = new FakeSyncVaultServer('kettu-cloud', { strictItemIdValidation: true })
    let clock = 1_700_300_000_000

    const adapterA = new InMemoryHostAdapter()
    adapterA.settings = {
      appearance: { theme: 'dark', zoom: 1.1 },
      general: { language: 'zh-CN', sendKey: 'mod-enter' },
    }
    adapterA.themes.set('nord', { id: 'nord', catalogVersion: '1.0.0' })
    adapterA.skillRefs.set('ref:kettu:demo-skill', {
      id: 'kettu:demo-skill',
      name: 'demo-skill',
      description: 'Demo skill',
      source: 'kettu',
      origin: 'kettu:demo-skill',
      version: '1.0.0',
      agents: 'all',
      on: true,
    })
    adapterA.mcpServers.set('server:remote-http', {
      id: 'remote-http',
      name: 'remote-http',
      title: 'Remote HTTP',
      source: 'manual',
      version: null,
      on: true,
      agents: 'all',
      spec: {
        type: 'http',
        transport: 'streamable-http',
        url: 'https://mcp.example.com/v1',
        headers: [],
      },
    })
    adapterA.workflows.set('daily-check', {
      id: 'daily-check',
      name: 'daily-check',
      content: 'steps:\n  - lint\n',
    })
    adapterA.commandsRoles.set('command:review', {
      id: 'review',
      kind: 'command',
      name: 'review',
      content: '# Review',
    })
    adapterA.plugins.set('kettu:demo-plugin', {
      id: 'p111111111111',
      source: { kind: 'kettu', id: 'demo-plugin' },
      development: false,
      enabled: true,
      installedAt: 1000,
      updatedAt: 2000,
      revision: null,
      origin: 'kettu:demo-plugin',
      contents: {
        name: 'demo-plugin',
        title: 'Demo Plugin',
        description: '',
        version: '1.0.0',
        author: null,
        homepage: null,
        repository: null,
        license: null,
        titles: {},
        descriptions: {},
        kettu: null,
        icon: null,
        skills: [],
        servers: [],
        commands: [],
        roles: [],
        workflows: [],
        themes: [],
        templates: [],
        script: null,
        permissions: [],
        events: [],
        settings: [],
        tools: [],
        views: [],
        mentions: [],
        links: [],
        hooks: false,
        warnings: [],
      },
      kept: { skills: [], servers: [], workflows: [] },
      previous: null,
      held: null,
      updateError: null,
      values: {},
      secretsSet: [],
    })
    adapterA.routines.set('routine:r-all-1', {
      id: 'r-all-1',
      name: 'Nightly Check',
      prompt: 'Check status',
      agentId: 'claude-code',
      projectPath: null,
      options: [],
      trigger: { kind: 'schedule', schedule: { kind: 'cron', expression: '0 22 * * *' } },
      scope: { level: 'read', web: false },
      timeLimitMinutes: 30,
      keptRunSessions: 25,
      enabled: true,
      createdAt: 100,
      updatedAt: 200,
      checkedThrough: 200,
    })
    // 新增 5 个同步域：memory / secrets / hosts-network / tasks-board / client-prefs（由 settings 自动派生）
    adapterA.memories.set('global:pref-style', {
      kind: 'memory',
      layer: 'global',
      id: 'pref-style',
      title: 'Coding Style',
      description: 'Prefer concise comments',
      body: 'Always keep code clean.',
      source: { agentId: null, sessionId: null },
      updatedAt: 1000,
    })
    adapterA.secretsVault = {
      providerKeys: { deepseek: 'sk-deepseek-test-key-000000000001' },
      ownRelayKey: 'relay-access-key-0001',
    }
    adapterA.hostsNetwork = {
      sshBookmarks: [
        {
          id: 'ssh-prod-1',
          alias: 'prod-1',
          host: '10.0.0.10',
          port: 22,
          username: 'ops',
          groups: ['prod'],
          tier: 'standard',
          note: 'Primary host',
          updatedAt: 2000,
        },
      ],
      relayPrefs: {
        relayRegions: ['sg', 'jp'],
        ownRelayEnabled: false,
        ownRelayUrl: null,
        ownRelayPin: null,
        allowUserForwards: true,
        allowLanForwards: false,
        inboxRequireConfirm: true,
        inboxMinFreeBytes: 512 * 1024 * 1024,
      },
    }
    adapterA.tasksBoard.set('project:kettu', {
      kind: 'project_meta',
      key: 'kettu',
      name: 'Kettu',
      folderName: 'kettu',
      pinnedAt: 1700000000000,
    })

    const adapterB = new InMemoryHostAdapter()
    const managerA = new ConfigSyncManager({
      accountId: 'acc_all_domains',
      deviceId: 'dev_a',
      dataDir: dirA,
      keyStore: new InMemorySyncKeyStore(),
      backend: vault,
      adapter: adapterA,
      optionalDomains: { routines: true },
      requireExecutableGate: false,
      now: () => (clock += 100),
    })
    const managerB = new ConfigSyncManager({
      accountId: 'acc_all_domains',
      deviceId: 'dev_b',
      dataDir: dirB,
      keyStore: new InMemorySyncKeyStore(),
      backend: vault,
      adapter: adapterB,
      optionalDomains: { routines: true },
      requireExecutableGate: false,
      now: () => (clock += 100),
    })

    const { recoveryCode } = await managerA.initializeNewKey()
    await managerB.importRecoveryCode(recoveryCode)

    // 1. 设备 A 首次推送：全部 CONFIG_SYNC_DOMAINS（13 域）均必须落入云端密文库且所有 wire itemId 合法
    const pushA = await managerA.sync()
    expect(pushA.status).toBe('ok')
    expect(pushA.conflicts).toEqual([])
    const pushedDomains = new Set<ConfigSyncDomain>()
    for (const stored of vault.store.values()) {
      expect(isValidSyncItemId(stored.itemId)).toBe(true)
      pushedDomains.add(stored.domain)
    }
    for (const domain of CONFIG_SYNC_DOMAINS) {
      expect(pushedDomains.has(domain), `missing pushed domain "${domain}"`).toBe(true)
    }
    expect(CONFIG_SYNC_COLLECTION_DOMAINS).toHaveLength(CONFIG_SYNC_DOMAINS.length - 1)
    expect((await managerA.getObjectStats()).syncedDomainCount).toBe(CONFIG_SYNC_DOMAINS.length)

    // 2. 设备 A 无改动幂等再同步（首轮推进游标不重写本地，再同步零拉取零推送零删除）
    const resyncA = await managerA.sync()
    expect(resyncA.status).toBe('ok')
    expect(resyncA.pushed).toBe(0)
    expect(resyncA.deleted).toBe(0)
    expect(adapterA.appliedBatches).toEqual([])
    const resyncA2 = await managerA.sync()
    expect(resyncA2.status).toBe('ok')
    expect(resyncA2.pulled).toBe(0)
    expect(resyncA2.pushed).toBe(0)
    expect(resyncA2.deleted).toBe(0)

    // 3. 设备 B 冷启动拉取并验证全部 5 个新域及旧域完整对齐，随后幂等再同步零推送/零删除
    const pullB = await managerB.sync()
    expect(pullB.status).toBe('ok')
    expect(adapterB.memories.get('global:pref-style')?.body).toBe('Always keep code clean.')
    expect(adapterB.secretsVault?.providerKeys?.deepseek).toBe('sk-deepseek-test-key-000000000001')
    expect(adapterB.secretsVault?.ownRelayKey).toBe('relay-access-key-0001')
    expect(adapterB.hostsNetwork?.sshBookmarks?.map((s) => s.id)).toEqual(['ssh-prod-1'])
    expect(adapterB.hostsNetwork?.relayPrefs?.relayRegions).toEqual(['sg', 'jp'])
    expect(adapterB.tasksBoard.get('project:kettu')?.pinnedAt).toBe(1700000000000)
    expect((adapterB.settings.appearance as Record<string, unknown>).theme).toBe('dark')
    expect((await managerB.getObjectStats()).syncedDomainCount).toBe(CONFIG_SYNC_DOMAINS.length)

    const resyncB = await managerB.sync()
    expect(resyncB.status).toBe('ok')
    expect(resyncB.pushed).toBe(0)
    expect(resyncB.deleted).toBe(0)
  })

  it('5 个新增域端到端 CRUD、墓碑删除、冲突检测、unavailableScopes 防护及与 #4933/#4941 协同（#4912）', async () => {
    const dirA = await makeTempDir('kettu-five-domains-a-')
    const dirB = await makeTempDir('kettu-five-domains-b-')
    const vault = new FakeSyncVaultServer('kettu-cloud', { strictItemIdValidation: true })
    let clock = 1_700_400_000_000

    // 使用 #4941 portableProjectKeyForLabel 生成含中文与空格的项目稳定键
    const cnProjectKey = portableProjectKeyForLabel('我的项目 App')
    const cnProjectMemId = `project:${cnProjectKey}:arch-decision`
    const botMemId = 'bot:bot-arch:tone-rule'
    const cnTaskId = `project:${cnProjectKey}`
    const sshCred: SshCredentialSecret = { password: 'ssh-secret-password-v1' }

    const adapterA = new InMemoryHostAdapter()
    adapterA.settings = {
      appearance: { theme: 'dark', zoom: 1.0 },
      general: { language: 'zh-CN', sendKey: 'enter' },
    }
    adapterA.memories.set('global:pref-v1', {
      kind: 'memory',
      layer: 'global',
      id: 'pref-v1',
      title: 'Global Pref',
      description: 'Global description',
      body: 'Global body v1',
      source: { agentId: null, sessionId: null },
      updatedAt: 1000,
    })
    adapterA.memories.set(cnProjectMemId, {
      kind: 'memory',
      layer: 'project',
      id: 'arch-decision',
      projectKey: cnProjectKey,
      projectName: '我的项目 App',
      folderName: '我的项目 App',
      title: '架构约定',
      description: '中文目录项目记忆',
      body: '优先复用单一真源。',
      source: { agentId: 'claude-code', sessionId: null },
      updatedAt: 1000,
    })
    adapterA.memories.set(botMemId, {
      kind: 'memory',
      layer: 'bot',
      id: 'tone-rule',
      botId: 'bot-arch',
      title: 'Bot 语气',
      description: '简明直接',
      body: '先给结论再给细节。',
      source: { agentId: null, sessionId: null },
      updatedAt: 1000,
    })
    adapterA.secretsVault = {
      providerKeys: { openai: 'sk-openai-test-key-000000000001' },
      sshSecrets: { 'cred-prod': sshCred },
      ownRelayKey: 'relay-key-v1',
    }
    adapterA.hostsNetwork = {
      sshBookmarks: [
        {
          id: 'ssh-edge',
          alias: 'edge',
          host: '10.1.0.2',
          port: 2222,
          username: 'admin',
          groups: ['edge'],
          tier: 'standard',
          note: 'v1',
          updatedAt: 2000,
        },
      ],
      relayPrefs: {
        relayRegions: ['us'],
        ownRelayEnabled: false,
        ownRelayUrl: null,
        ownRelayPin: null,
        allowUserForwards: true,
        allowLanForwards: false,
        inboxRequireConfirm: true,
        inboxMinFreeBytes: 100 * 1024 * 1024,
      },
    }
    adapterA.tasksBoard.set(cnTaskId, {
      kind: 'project_meta',
      key: cnProjectKey,
      name: '我的项目 App',
      folderName: '我的项目 App',
      pinnedAt: 1111,
    })

    const adapterB = new InMemoryHostAdapter()
    const enabledFiveDomains: ConfigSyncDomain[] = [
      'memory',
      'secrets',
      'hosts-network',
      'tasks-board',
      'client-prefs',
    ]
    const managerA = new ConfigSyncManager({
      accountId: 'acc_five_domains',
      deviceId: 'dev_a',
      dataDir: dirA,
      keyStore: new InMemorySyncKeyStore(),
      backend: vault,
      adapter: adapterA,
      enabledDomains: enabledFiveDomains,
      requireExecutableGate: false,
      now: () => (clock += 100),
    })
    const managerB = new ConfigSyncManager({
      accountId: 'acc_five_domains',
      deviceId: 'dev_b',
      dataDir: dirB,
      keyStore: new InMemorySyncKeyStore(),
      backend: vault,
      adapter: adapterB,
      enabledDomains: enabledFiveDomains,
      requireExecutableGate: false,
      now: () => (clock += 100),
    })

    const { recoveryCode } = await managerA.initializeNewKey()
    await managerB.importRecoveryCode(recoveryCode)

    // 1. 新增推送：全部 5 个域经 encodeSyncItemId 编码合法落库，B 机完整拉取还原
    const pushA = await managerA.sync()
    expect(pushA.status).toBe('ok')
    expect(pushA.pushed).toBe(10) // 3 memory + 3 secrets + 2 hosts-network + 1 tasks-board + 1 client-prefs
    for (const stored of vault.store.values()) {
      expect(isValidSyncItemId(stored.itemId)).toBe(true)
      expect(decodeSyncItemId(stored.itemId)).not.toBeNull()
    }
    expect(vault.store.has(`memory\0${encodeSyncItemId(cnProjectMemId)}`)).toBe(true)
    expect(vault.store.has(`secrets\0${encodeSyncItemId('provider-key:openai')}`)).toBe(true)
    expect(vault.store.has(`hosts-network\0${encodeSyncItemId('relay-prefs:default')}`)).toBe(true)
    expect(vault.store.has(`tasks-board\0${encodeSyncItemId(cnTaskId)}`)).toBe(true)
    expect(vault.store.has(`client-prefs\0${encodeSyncItemId('prefs:default')}`)).toBe(true)

    const pullB = await managerB.sync()
    expect(pullB.status).toBe('ok')
    expect(adapterB.memories.get(cnProjectMemId)?.projectName).toBe('我的项目 App')
    expect(adapterB.memories.get(botMemId)?.body).toBe('先给结论再给细节。')
    expect(adapterB.secretsVault?.providerKeys?.openai).toBe('sk-openai-test-key-000000000001')
    expect(adapterB.secretsVault?.sshSecrets?.['cred-prod']?.password).toBe(
      'ssh-secret-password-v1',
    )
    expect(adapterB.secretsVault?.ownRelayKey).toBe('relay-key-v1')
    expect(adapterB.hostsNetwork?.sshBookmarks?.[0]?.note).toBe('v1')
    expect(adapterB.hostsNetwork?.relayPrefs?.relayRegions).toEqual(['us'])
    expect(adapterB.tasksBoard.get(cnTaskId)?.name).toBe('我的项目 App')
    expect((adapterB.settings.appearance as Record<string, unknown>).theme).toBe('dark')

    // 2. 幂等再同步：无变更时双端均零推送零删除
    expect((await managerA.sync()).pushed).toBe(0)
    expect((await managerB.sync()).pushed).toBe(0)

    // 3. 修改推送：5 个域全部原地修改 -> A 推送 -> B 收到全部更新
    adapterA.memories.get('global:pref-v1')!.body = 'Global body v2'
    adapterA.secretsVault!.providerKeys!.openai = 'sk-openai-test-key-000000000002'
    adapterA.hostsNetwork!.relayPrefs!.relayRegions = ['sg', 'eu']
    adapterA.tasksBoard.get(cnTaskId)!.pinnedAt = 2222
    ;(adapterA.settings.appearance as Record<string, unknown>).theme = 'light'

    const updateA = await managerA.sync()
    expect(updateA.status).toBe('ok')
    expect(updateA.pushed).toBe(5)

    const updateB = await managerB.sync()
    expect(updateB.status).toBe('ok')
    expect(adapterB.memories.get('global:pref-v1')?.body).toBe('Global body v2')
    expect(adapterB.secretsVault?.providerKeys?.openai).toBe('sk-openai-test-key-000000000002')
    expect(adapterB.hostsNetwork?.relayPrefs?.relayRegions).toEqual(['sg', 'eu'])
    expect(adapterB.tasksBoard.get(cnTaskId)?.pinnedAt).toBe(2222)
    expect((adapterB.settings.appearance as Record<string, unknown>).theme).toBe('light')

    // 4. 并发冲突检测：A/B 同时修改同一条 memory -> B 检出冲突且保留双副本，解决后收敛
    adapterA.memories.get(botMemId)!.body = 'A 机修改版本'
    adapterB.memories.get(botMemId)!.body = 'B 机修改版本'
    expect((await managerA.sync()).pushed).toBe(1)
    const conflictB = await managerB.sync()
    expect(conflictB.status).toBe('ok')
    expect(conflictB.conflicts).toHaveLength(1)
    expect(conflictB.conflicts[0]?.domain).toBe('memory')
    expect(conflictB.conflicts[0]?.itemId).toBe(botMemId)
    await managerB.resolveConflict(conflictB.conflicts[0]!.id, 'remote')
    expect(adapterB.memories.get(botMemId)?.body).toBe('A 机修改版本')
    expect(await managerB.listConflicts()).toEqual([])

    // 5. unavailableScopes 故障隔离：钥匙串或 agent-host 不可用时绝不误发删除墓碑
    const savedMemories = new Map(adapterA.memories)
    const savedTasks = new Map(adapterA.tasksBoard)
    const savedSecrets = structuredClone(adapterA.secretsVault)
    adapterA.memories.clear()
    adapterA.tasksBoard.clear()
    adapterA.secretsVault = { ownRelayKey: savedSecrets.ownRelayKey }
    adapterA.unavailableScopes = ['memory', 'tasksBoard', 'secrets.marketKeys', 'secrets.ssh']
    const protectedSync = await managerA.sync()
    expect(protectedSync.status).toBe('ok')
    expect(protectedSync.deleted).toBe(0)
    expect(vault.store.get(`memory\0${encodeSyncItemId(cnProjectMemId)}`)?.deleted).toBe(false)
    expect(vault.store.get(`secrets\0${encodeSyncItemId('provider-key:openai')}`)?.deleted).toBe(
      false,
    )
    expect(vault.store.get(`secrets\0${encodeSyncItemId('ssh-secret:cred-prod')}`)?.deleted).toBe(
      false,
    )
    expect(vault.store.get(`tasks-board\0${encodeSyncItemId(cnTaskId)}`)?.deleted).toBe(false)
    // 恢复本地状态
    adapterA.memories = savedMemories
    adapterA.tasksBoard = savedTasks
    adapterA.secretsVault = savedSecrets
    adapterA.unavailableScopes = []

    // 6. 墓碑删除同步：A 删除 memory（含中文项目记忆）、secrets（provider/ssh/ownRelayKey）、hosts-network SSH 书签与 tasks-board 条目 -> B 同步删除
    adapterA.memories.delete('global:pref-v1')
    adapterA.memories.delete(cnProjectMemId)
    delete adapterA.secretsVault!.providerKeys!.openai
    delete adapterA.secretsVault!.sshSecrets!['cred-prod']
    adapterA.secretsVault!.ownRelayKey = null
    adapterA.hostsNetwork!.sshBookmarks = []
    adapterA.tasksBoard.delete(cnTaskId)

    const delA = await managerA.sync()
    expect(delA.status).toBe('ok')
    expect(delA.deleted).toBe(6)
    expect(vault.store.get(`memory\0${encodeSyncItemId('global:pref-v1')}`)?.deleted).toBe(true)
    expect(vault.store.get(`memory\0${encodeSyncItemId(cnProjectMemId)}`)?.deleted).toBe(true)
    expect(vault.store.get(`secrets\0${encodeSyncItemId('provider-key:openai')}`)?.deleted).toBe(
      true,
    )
    expect(vault.store.get(`secrets\0${encodeSyncItemId('ssh-secret:cred-prod')}`)?.deleted).toBe(
      true,
    )
    expect(vault.store.get(`secrets\0${encodeSyncItemId('service:own-relay-key')}`)?.deleted).toBe(
      true,
    )
    expect(
      vault.store.get(`hosts-network\0${encodeSyncItemId('ssh-bookmark:ssh-edge')}`)?.deleted,
    ).toBe(true)
    // A project gone from this computer is closed here, not deleted.
    expect(vault.store.get(`tasks-board\0${encodeSyncItemId(cnTaskId)}`)?.deleted).toBe(false)

    const delB = await managerB.sync()
    expect(delB.status).toBe('ok')
    expect(adapterB.memories.has('global:pref-v1')).toBe(false)
    expect(adapterB.memories.has(cnProjectMemId)).toBe(false)
    expect(adapterB.memories.has(botMemId)).toBe(true)
    expect(adapterB.secretsVault?.providerKeys?.openai).toBeUndefined()
    expect(adapterB.secretsVault?.sshSecrets?.['cred-prod']).toBeUndefined()
    expect(adapterB.secretsVault?.ownRelayKey).toBeNull()
    expect(adapterB.hostsNetwork?.sshBookmarks).toEqual([])
    expect(adapterB.tasksBoard.has(cnTaskId)).toBe(true)
  })

  it('retains pending upload state across failed PUT network errors and manager restarts for both items and settings', async () => {
    const dirA = await makeTempDir('kettu-sync-retry-a-')
    const dirB = await makeTempDir('kettu-sync-retry-b-')
    const vault = new FakeSyncVaultServer()
    const keyStoreA = new InMemorySyncKeyStore()
    const keyStoreB = new InMemorySyncKeyStore()
    const adapterA = new InMemoryHostAdapter()
    const adapterB = new InMemoryHostAdapter()

    adapterA.settings = { appearance: { theme: 'dark', zoom: 0 } }
    adapterA.commandsRoles.set('command:sample', {
      id: 'sample',
      kind: 'command',
      name: 'sample',
      content: 'v1',
    })

    let failNextItemPut = false
    let failNextSettingsPut = false
    let itemPutAttempts = 0
    const flakyBackend: SyncStorageBackend = {
      id: vault.id,
      status: () => vault.status(),
      list: (params) => vault.list(params),
      get: (domain, itemId) => vault.get(domain, itemId),
      delete: (params) => vault.delete(params),
      reset: () => vault.reset(),
      put: async (params) => {
        if (params.domain === 'commands-roles') {
          itemPutAttempts += 1
          if (failNextItemPut) {
            failNextItemPut = false
            throw new Error('ECONNRESET during item PUT')
          }
        }
        if (params.domain === 'settings' && failNextSettingsPut) {
          failNextSettingsPut = false
          throw new Error('ECONNRESET during settings PUT')
        }
        return vault.put(params)
      },
    }

    const managerA = new ConfigSyncManager({
      accountId: 'acc-retry',
      deviceId: 'dev-a',
      dataDir: dirA,
      keyStore: keyStoreA,
      backend: flakyBackend,
      adapter: adapterA,
      requireExecutableGate: false,
    })
    const { recoveryCode } = await managerA.initializeNewKey()
    expect((await managerA.sync()).status).toBe('ok')
    expect(itemPutAttempts).toBe(1)

    const managerB = new ConfigSyncManager({
      accountId: 'acc-retry',
      deviceId: 'dev-b',
      dataDir: dirB,
      keyStore: keyStoreB,
      backend: vault,
      adapter: adapterB,
      requireExecutableGate: false,
    })
    await managerB.importRecoveryCode(recoveryCode)
    expect((await managerB.sync()).status).toBe('ok')
    expect(adapterB.commandsRoles.get('command:sample')?.content).toBe('v1')
    expect((adapterB.settings.appearance as Record<string, unknown>).theme).toBe('dark')

    // 1. Edit existing item & settings locally; inject a network error on PUT, then recover and retry.
    adapterA.commandsRoles.set('command:sample', {
      id: 'sample',
      kind: 'command',
      name: 'sample',
      content: 'v2 offline edit',
    })
    ;(adapterA.settings.appearance as Record<string, unknown>).theme = 'light'
    failNextItemPut = true
    failNextSettingsPut = true

    const failedRun1 = await managerA.sync()
    expect(failedRun1.status).toBe('error')
    expect(failedRun1.error).toContain('ECONNRESET')

    // Settings PUT failed first; next run retries settings (now ok) and hits item PUT failure.
    const failedRun2 = await managerA.sync()
    expect(failedRun2.status).toBe('error')
    expect(failedRun2.error).toContain('ECONNRESET')

    // Same manager instance must retry the failed item PUT on the very next sync.
    const sameManagerRecovered = await managerA.sync()
    expect(sameManagerRecovered.status).toBe('ok')
    expect(sameManagerRecovered.pushed).toBeGreaterThanOrEqual(1)
    expect((await managerA.sync()).pushed).toBe(0)

    expect((await managerB.sync()).status).toBe('ok')
    expect(adapterB.commandsRoles.get('command:sample')?.content).toBe('v2 offline edit')
    expect((adapterB.settings.appearance as Record<string, unknown>).theme).toBe('light')

    // Reconstructing managerA from disk after a failed PUT must also preserve pendingUpload and retry.
    adapterA.commandsRoles.set('command:sample', {
      id: 'sample',
      kind: 'command',
      name: 'sample',
      content: 'v2b across restart',
    })
    failNextItemPut = true
    expect((await managerA.sync()).status).toBe('error')

    const managerARestarted = new ConfigSyncManager({
      accountId: 'acc-retry',
      deviceId: 'dev-a',
      dataDir: dirA,
      keyStore: keyStoreA,
      backend: flakyBackend,
      adapter: adapterA,
      requireExecutableGate: false,
    })
    const recoveredRun = await managerARestarted.sync()
    expect(recoveredRun.status).toBe('ok')
    expect(recoveredRun.pushed).toBe(1)

    // Subsequent sync is idempotent once remote confirms v2b.
    expect((await managerARestarted.sync()).pushed).toBe(0)

    expect((await managerB.sync()).status).toBe('ok')
    expect(adapterB.commandsRoles.get('command:sample')?.content).toBe('v2b across restart')

    // 2. Also verify a legacy state.json lacking pendingUpload (checksum !== baseChecksum) self-heals.
    adapterA.commandsRoles.set('command:sample', {
      id: 'sample',
      kind: 'command',
      name: 'sample',
      content: 'v3 legacy stuck',
    })
    failNextItemPut = true
    expect((await managerARestarted.sync()).status).toBe('error')

    const statePath = join(dirA, 'state.json')
    const rawState = JSON.parse(await readFile(statePath, 'utf8')) as {
      items: Record<string, { pendingUpload?: boolean }>
    }
    for (const entry of Object.values(rawState.items)) {
      delete entry.pendingUpload
    }
    await writeFile(statePath, `${JSON.stringify(rawState, null, 2)}\n`, 'utf8')

    const managerALegacy = new ConfigSyncManager({
      accountId: 'acc-retry',
      deviceId: 'dev-a',
      dataDir: dirA,
      keyStore: keyStoreA,
      backend: flakyBackend,
      adapter: adapterA,
      requireExecutableGate: false,
    })
    const healedRun = await managerALegacy.sync()
    expect(healedRun.status).toBe('ok')
    expect(healedRun.pushed).toBe(1)

    expect((await managerB.sync()).status).toBe('ok')
    expect(adapterB.commandsRoles.get('command:sample')?.content).toBe('v3 legacy stuck')
  })

  it('guards unified sync and peer notifications when isSyncEnabled returns false', async () => {
    const dir = await makeTempDir('kettu-sync-disabled-mgr-')
    const vault = new FakeSyncVaultServer()
    const keyStore = new InMemorySyncKeyStore()
    const adapter = new InMemoryHostAdapter()
    let enabled = false
    let backendCalls = 0
    const spyBackend: SyncStorageBackend = {
      id: vault.id,
      status: async () => {
        backendCalls += 1
        return vault.status()
      },
      list: async (params) => {
        backendCalls += 1
        return vault.list(params)
      },
      get: async (domain, itemId) => {
        backendCalls += 1
        return vault.get(domain, itemId)
      },
      put: async (params) => {
        backendCalls += 1
        return vault.put(params)
      },
      delete: async (params) => {
        backendCalls += 1
        return vault.delete(params)
      },
      reset: async () => {
        backendCalls += 1
        return vault.reset()
      },
    }

    const manager = new ConfigSyncManager({
      accountId: 'acc-guard',
      deviceId: 'dev-b',
      dataDir: dir,
      keyStore,
      backend: spyBackend,
      adapter,
      isSyncEnabled: () => enabled,
    })
    await manager.initializeNewKey()

    const disabledSync = await manager.sync()
    expect(disabledSync.status).toBe('disabled')
    const disabledPeer = await manager.handlePeerNotification({
      accountId: 'acc-guard',
      sourceDeviceId: 'dev-a',
      vaultGeneration: 1,
      changes: [],
      sentAt: Date.now(),
    })
    expect(disabledPeer).toBeNull()
    expect(backendCalls).toBe(0)

    enabled = true
    const enabledSync = await manager.sync()
    expect(enabledSync.status).toBe('ok')
    expect(backendCalls).toBeGreaterThan(0)
  })

  it('never persists plaintext secrets in state.json or backups across sync, restart retry, conflicts, pendingApply, and scrubs legacy state.json on load', async () => {
    const dirA = await makeTempDir('kettu-sync-secret-disk-a-')
    const dirB = await makeTempDir('kettu-sync-secret-disk-b-')
    const vault = new FakeSyncVaultServer('kettu-cloud', { strictItemIdValidation: true })
    const keyStoreA = new InMemorySyncKeyStore()
    const keyStoreB = new InMemorySyncKeyStore()
    let clock = 1_700_500_000_000

    const sshPrivateKey =
      '-----BEGIN OPENSSH PRIVATE KEY-----\nTOPSECRET_SSH_KEY_MATERIAL_999\n-----END OPENSSH PRIVATE KEY-----'
    const sshPassphrase = 'ultra-secret-passphrase-888'
    const providerKeyV1 = 'sk-openai-super-secret-v1-1111111111'
    const providerKeyV2A = 'sk-openai-super-secret-v2A-222222222'
    const providerKeyV2B = 'sk-openai-super-secret-v2B-333333333'
    const relayKey = 'krk_super_secret_relay_access_key_777'
    const cfToken = 'cf_super_secret_api_token_666'
    const pendingSecret = 'ssh-pending-apply-password-555'

    const allSecrets = [
      'TOPSECRET_SSH_KEY_MATERIAL_999',
      sshPassphrase,
      providerKeyV1,
      providerKeyV2A,
      providerKeyV2B,
      relayKey,
      cfToken,
      pendingSecret,
    ]

    const assertNoPlaintextOnDisk = async (dir: string): Promise<void> => {
      const stateRaw = await readFile(join(dir, 'state.json'), 'utf8')
      for (const secret of allSecrets) {
        expect(stateRaw).not.toContain(secret)
      }
      const parsedState = JSON.parse(stateRaw) as {
        items: Record<string, { record: { domain: string; value: unknown } }>
        conflicts: Array<{ domain: string; localValue: unknown; remoteValue: unknown }>
      }
      for (const entry of Object.values(parsedState.items)) {
        if (entry.record.domain === 'secrets') {
          expect(entry.record.value).toBeNull()
        }
      }
      for (const conflict of parsedState.conflicts) {
        if (conflict.domain === 'secrets') {
          expect(conflict.localValue).toBeNull()
          expect(conflict.remoteValue).toBeNull()
        }
      }
      const backupDir = join(dir, 'backups')
      const backupFiles = await readdir(backupDir).catch(() => [] as string[])
      for (const file of backupFiles) {
        const content = await readFile(join(backupDir, file), 'utf8')
        for (const secret of allSecrets) {
          expect(content).not.toContain(secret)
        }
      }
    }

    const adapterA = new InMemoryHostAdapter()
    adapterA.settings = { appearance: { theme: 'dark', zoom: 1 } }
    adapterA.secretsVault = {
      providerKeys: { openai: providerKeyV1 },
      sshSecrets: {
        'cred-1': { privateKey: sshPrivateKey, passphrase: sshPassphrase },
      },
      ownRelayKey: relayKey,
      cloudflareToken: cfToken,
    }
    const adapterB = new InMemoryHostAdapter()

    let failNextSecretPut = false
    const flakyBackendA: SyncStorageBackend = {
      id: vault.id,
      status: () => vault.status(),
      list: (params) => vault.list(params),
      get: (domain, itemId) => vault.get(domain, itemId),
      delete: (params) => vault.delete(params),
      reset: () => vault.reset(),
      put: async (params) => {
        if (params.domain === 'secrets' && failNextSecretPut) {
          failNextSecretPut = false
          throw new Error('ECONNRESET on secret PUT')
        }
        return vault.put(params)
      },
    }

    const domains: ConfigSyncDomain[] = ['settings', 'secrets']
    const managerA = new ConfigSyncManager({
      accountId: 'acc-secret-disk',
      deviceId: 'dev-a',
      dataDir: dirA,
      keyStore: keyStoreA,
      backend: flakyBackendA,
      adapter: adapterA,
      enabledDomains: domains,
      requireExecutableGate: false,
      now: () => (clock += 100),
    })
    const managerB = new ConfigSyncManager({
      accountId: 'acc-secret-disk',
      deviceId: 'dev-b',
      dataDir: dirB,
      keyStore: keyStoreB,
      backend: vault,
      adapter: adapterB,
      enabledDomains: domains,
      requireExecutableGate: false,
      now: () => (clock += 100),
    })

    const { recoveryCode } = await managerA.initializeNewKey()
    await managerB.importRecoveryCode(recoveryCode)

    // 1. Initial sync writes metadata/checksums only to state.json and zero plaintext secrets on disk.
    expect((await managerA.sync()).status).toBe('ok')
    expect((await managerB.sync()).status).toBe('ok')
    expect(adapterB.secretsVault?.providerKeys?.openai).toBe(providerKeyV1)
    expect(adapterB.secretsVault?.sshSecrets?.['cred-1']?.privateKey).toBe(sshPrivateKey)
    expect(adapterB.secretsVault?.sshSecrets?.['cred-1']?.passphrase).toBe(sshPassphrase)
    expect(adapterB.secretsVault?.ownRelayKey).toBe(relayKey)
    expect(adapterB.secretsVault?.cloudflareToken).toBe(cfToken)
    await assertNoPlaintextOnDisk(dirA)
    await assertNoPlaintextOnDisk(dirB)

    // 2. Failed secret PUT + restart: state.json still holds zero plaintext, and restarted manager
    //    rehydrates the live local secret and completes the pending upload.
    adapterA.secretsVault!.providerKeys!.openai = providerKeyV2A
    failNextSecretPut = true
    expect((await managerA.sync()).status).toBe('error')
    await assertNoPlaintextOnDisk(dirA)

    const managerARestarted = new ConfigSyncManager({
      accountId: 'acc-secret-disk',
      deviceId: 'dev-a',
      dataDir: dirA,
      keyStore: keyStoreA,
      backend: flakyBackendA,
      adapter: adapterA,
      enabledDomains: domains,
      requireExecutableGate: false,
      now: () => (clock += 100),
    })
    const retryRes = await managerARestarted.sync()
    expect(retryRes.status).toBe('ok')
    expect(retryRes.pushed).toBe(1)
    await assertNoPlaintextOnDisk(dirA)

    // 3. Concurrent conflict on a secret across restart: conflict payloads are encrypted at rest
    //    in state.json, decrypt cleanly after restart, and scrub once resolved.
    adapterB.secretsVault!.providerKeys!.openai = providerKeyV2B
    const conflictSyncB = await managerB.sync()
    expect(conflictSyncB.status).toBe('ok')
    expect(conflictSyncB.conflicts).toHaveLength(1)
    await assertNoPlaintextOnDisk(dirB)

    const managerBRestarted = new ConfigSyncManager({
      accountId: 'acc-secret-disk',
      deviceId: 'dev-b',
      dataDir: dirB,
      keyStore: keyStoreB,
      backend: vault,
      adapter: adapterB,
      enabledDomains: domains,
      requireExecutableGate: false,
      now: () => (clock += 100),
    })
    const conflictsAfterRestart = await managerBRestarted.listConflicts()
    expect(conflictsAfterRestart).toHaveLength(1)
    expect(conflictsAfterRestart[0]?.localValue).toEqual({
      kind: 'provider_key',
      providerId: 'openai',
      apiKey: providerKeyV2B,
    })
    expect(conflictsAfterRestart[0]?.remoteValue).toEqual({
      kind: 'provider_key',
      providerId: 'openai',
      apiKey: providerKeyV2A,
    })

    await managerBRestarted.resolveConflict(conflictsAfterRestart[0]!.id, 'remote')
    expect(adapterB.secretsVault?.providerKeys?.openai).toBe(providerKeyV2A)
    await assertNoPlaintextOnDisk(dirB)
    const stateAfterResolve = JSON.parse(await readFile(join(dirB, 'state.json'), 'utf8')) as {
      conflicts: Array<{ resolved: boolean; encryptedValues?: string }>
    }
    expect(stateAfterResolve.conflicts[0]?.resolved).toBe(true)
    expect(stateAfterResolve.conflicts[0]?.encryptedValues).toBeUndefined()

    // 4. Pending-apply secret failure across restart: encrypted at rest, decrypted & applied on retry.
    adapterA.secretsVault!.sshSecrets!['cred-pending'] = { password: pendingSecret }
    expect((await managerARestarted.sync()).status).toBe('ok')

    let failPendingSecretApply = true
    const wrappingAdapterB: LocalSyncAdapter = {
      readLocalInput: () => adapterB.readLocalInput(),
      restoreBackupState: (s) => adapterB.restoreBackupState(s),
      applyRemoteChanges: async (batch) => {
        if (
          failPendingSecretApply &&
          batch.upserts.some(
            (u) => u.domain === 'secrets' && u.itemId === 'ssh-secret:cred-pending',
          )
        ) {
          failPendingSecretApply = false
          return {
            upserts: [
              {
                domain: 'secrets',
                itemId: 'ssh-secret:cred-pending',
                status: 'failed',
                reason: 'keychain_locked',
              },
            ],
          }
        }
        return adapterB.applyRemoteChanges(batch)
      },
    }
    const managerBPending = new ConfigSyncManager({
      accountId: 'acc-secret-disk',
      deviceId: 'dev-b',
      dataDir: dirB,
      keyStore: keyStoreB,
      backend: vault,
      adapter: wrappingAdapterB,
      enabledDomains: domains,
      requireExecutableGate: false,
      now: () => (clock += 100),
    })
    expect((await managerBPending.sync()).status).toBe('ok')
    expect(adapterB.secretsVault?.sshSecrets?.['cred-pending']).toBeUndefined()
    await assertNoPlaintextOnDisk(dirB)

    const managerBPendingRestarted = new ConfigSyncManager({
      accountId: 'acc-secret-disk',
      deviceId: 'dev-b',
      dataDir: dirB,
      keyStore: keyStoreB,
      backend: vault,
      adapter: wrappingAdapterB,
      enabledDomains: domains,
      requireExecutableGate: false,
      now: () => (clock += 100),
    })
    expect((await managerBPendingRestarted.sync()).status).toBe('ok')
    expect(adapterB.secretsVault?.sshSecrets?.['cred-pending']?.password).toBe(pendingSecret)
    await assertNoPlaintextOnDisk(dirB)

    // 5. Legacy state.json migration: plaintext secrets entries and conflicts on disk are scrubbed
    //    immediately on load (even before sync(), and even when the key store is locked).
    const legacyDir = await makeTempDir('kettu-sync-legacy-scrub-')
    const legacyStatePath = join(legacyDir, 'state.json')
    const legacyPayload = {
      version: 1,
      vaultGeneration: 1,
      cursor: 5,
      lamport: 10,
      lastSyncAt: 1_700_000_000_000,
      usedBytes: 128,
      quotaBytes: 1024,
      settingsGroups: {},
      items: {
        'secrets\0ssh-secret:legacy-cred': {
          etag: 'e-legacy',
          revision: 5,
          record: {
            domain: 'secrets',
            itemId: 'ssh-secret:legacy-cred',
            value: {
              kind: 'ssh_secret',
              credentialId: 'legacy-cred',
              secret: { privateKey: sshPrivateKey, passphrase: sshPassphrase },
            },
            checksum: 'abc123',
            baseChecksum: 'abc123',
            lamport: 10,
            updatedAt: 1_700_000_000_000,
            deviceId: 'dev-a',
            deleted: false,
            deletedAt: null,
            tombstoneExpiresAt: null,
          },
        },
      },
      conflicts: [
        {
          id: 'conflict_legacy_1',
          domain: 'secrets',
          itemId: 'provider-key:openai',
          detectedAt: 1_700_000_000_000,
          localUpdatedAt: 1_700_000_000_000,
          remoteUpdatedAt: 1_700_000_000_000,
          localDeviceId: 'dev-b',
          remoteDeviceId: 'dev-a',
          localValue: { kind: 'provider_key', providerId: 'openai', apiKey: providerKeyV2B },
          remoteValue: { kind: 'provider_key', providerId: 'openai', apiKey: providerKeyV2A },
          localChecksum: 'chk-b',
          remoteChecksum: 'chk-a',
          resolved: false,
        },
      ],
      stagedExecutables: {},
    }
    await writeFile(legacyStatePath, `${JSON.stringify(legacyPayload, null, 2)}\n`, 'utf8')

    // Load with unlocked keyStore: plaintext item is scrubbed to null; unresolved conflict is
    // re-encrypted on disk and remains resolvable.
    const legacyManager = new ConfigSyncManager({
      accountId: 'acc-secret-disk',
      deviceId: 'dev-b',
      dataDir: legacyDir,
      keyStore: keyStoreB,
      backend: vault,
      adapter: adapterB,
      enabledDomains: domains,
      requireExecutableGate: false,
    })
    await legacyManager.getStatus()
    await assertNoPlaintextOnDisk(legacyDir)
    const migratedConflicts = await legacyManager.listConflicts()
    expect(migratedConflicts).toHaveLength(1)
    expect(migratedConflicts[0]?.remoteValue).toEqual({
      kind: 'provider_key',
      providerId: 'openai',
      apiKey: providerKeyV2A,
    })

    // Also verify scrubbing works immediately on load even when the keyStore is locked (no key).
    const lockedDir = await makeTempDir('kettu-sync-locked-scrub-')
    await writeFile(
      join(lockedDir, 'state.json'),
      `${JSON.stringify(legacyPayload, null, 2)}\n`,
      'utf8',
    )
    const lockedManager = new ConfigSyncManager({
      accountId: 'acc-locked',
      deviceId: 'dev-b',
      dataDir: lockedDir,
      keyStore: new InMemorySyncKeyStore(),
      backend: vault,
      adapter: adapterB,
      enabledDomains: domains,
      requireExecutableGate: false,
    })
    const lockedStatus = await lockedManager.getStatus()
    expect(lockedStatus.state).toBe('locked')
    await assertNoPlaintextOnDisk(lockedDir)
  })

  it('serializes overlapping peer-triggered syncs, coalesces mid-run notifications, and never emits DELETE tombstones for newly pulled items', async () => {
    const dirA = await makeTempDir('kettu-sync-peer-race-a-')
    const dirB = await makeTempDir('kettu-sync-peer-race-b-')
    const vault = new FakeSyncVaultServer('kettu-cloud', { strictItemIdValidation: true })
    const keyStoreA = new InMemorySyncKeyStore()
    const keyStoreB = new InMemorySyncKeyStore()
    let clock = 1_700_600_000_000

    const adapterA = new InMemoryHostAdapter()
    adapterA.commandsRoles.set('command:seed', {
      id: 'seed',
      kind: 'command',
      name: 'seed',
      content: 'Initial seeded command',
    })
    const adapterB = new InMemoryHostAdapter()

    let listCallsB = 0
    let activeSyncsB = 0
    let maxConcurrentSyncsB = 0
    const deleteCallsB: Array<{ domain: ConfigSyncDomain; itemId: string }> = []
    const instrumentedBackendB: SyncStorageBackend = {
      id: vault.id,
      status: () => vault.status(),
      list: async (params) => {
        listCallsB += 1
        activeSyncsB += 1
        maxConcurrentSyncsB = Math.max(maxConcurrentSyncsB, activeSyncsB)
        try {
          return await vault.list(params)
        } finally {
          activeSyncsB -= 1
        }
      },
      get: (domain, itemId) => vault.get(domain, itemId),
      put: (params) => vault.put(params),
      delete: async (params) => {
        deleteCallsB.push({ domain: params.domain, itemId: params.itemId })
        return vault.delete(params)
      },
      reset: () => vault.reset(),
    }

    let pauseApplyGate: {
      entered: Promise<void>
      markEntered: () => void
      release: () => void
    } | null = null
    const wrappingAdapterB: LocalSyncAdapter = {
      readLocalInput: () => adapterB.readLocalInput(),
      restoreBackupState: (s) => adapterB.restoreBackupState(s),
      applyRemoteChanges: async (batch) => {
        if (pauseApplyGate && batch.upserts.some((u) => u.itemId === 'command:pulled-x')) {
          const gate = pauseApplyGate
          pauseApplyGate = null
          gate.markEntered()
          await gate.entered
        }
        return adapterB.applyRemoteChanges(batch)
      },
    }

    const managerA = new ConfigSyncManager({
      accountId: 'acc-peer-race',
      deviceId: 'dev-a',
      dataDir: dirA,
      keyStore: keyStoreA,
      backend: vault,
      adapter: adapterA,
      enabledDomains: ['commands-roles'],
      requireExecutableGate: false,
      now: () => (clock += 100),
    })
    const managerB = new ConfigSyncManager({
      accountId: 'acc-peer-race',
      deviceId: 'dev-b',
      dataDir: dirB,
      keyStore: keyStoreB,
      backend: instrumentedBackendB,
      adapter: wrappingAdapterB,
      enabledDomains: ['commands-roles'],
      requireExecutableGate: false,
      now: () => (clock += 100),
    })

    const { recoveryCode } = await managerA.initializeNewKey()
    await managerB.importRecoveryCode(recoveryCode)

    // Establish baseline so Device B is no longer in bootstrap mode.
    expect((await managerA.sync()).status).toBe('ok')
    expect((await managerB.sync()).status).toBe('ok')
    const baselineCursor = (await managerB.getStatus()).cursor
    expect(baselineCursor).toBeGreaterThan(0)
    listCallsB = 0

    // Device A publishes new item X, and a change, for which Device B takes a snapshot.
    adapterA.commandsRoles.set('command:seed', {
      id: 'seed',
      kind: 'command',
      name: 'seed',
      content: 'Changed seeded command',
    })
    adapterA.commandsRoles.set('command:pulled-x', {
      id: 'pulled-x',
      kind: 'command',
      name: 'pulled-x',
      content: 'Created on Device A',
    })
    expect((await managerA.sync()).status).toBe('ok')

    // Suspend Device B in createBackup() and then in applyRemoteChanges() while pulling X.
    let releaseBackup!: () => void
    const backupResume = new Promise<void>((resolve) => {
      releaseBackup = resolve
    })
    let markBackupEntered!: () => void
    const backupEntered = new Promise<void>((resolve) => {
      markBackupEntered = resolve
    })
    let releaseApply!: () => void
    const applyResume = new Promise<void>((resolve) => {
      releaseApply = resolve
    })
    let markApplyEntered!: () => void
    const applyEntered = new Promise<void>((resolve) => {
      markApplyEntered = resolve
    })
    pauseApplyGate = {
      entered: applyResume,
      markEntered: markApplyEntered,
      release: releaseApply,
    }

    const origCreateBackup = SyncBackupStore.prototype.createBackup
    let pausedBackupOnce = false
    const backupSpy = vi
      .spyOn(SyncBackupStore.prototype, 'createBackup')
      .mockImplementation(async function (this: SyncBackupStore<ExportedSyncItems>, params) {
        if (!pausedBackupOnce && params.reason === 'pre-sync-apply') {
          pausedBackupOnce = true
          markBackupEntered()
          await backupResume
        }
        return origCreateBackup.call(this, params)
      })

    try {
      const runA = managerB.sync()
      await backupEntered

      // Cursor and local state must not advance before backup & apply succeed.
      expect((await managerB.getStatus()).cursor).toBe(baselineCursor)

      // Device A publishes item Y while Run A is paused inside createBackup(), and delivers two
      // peer notifications concurrently.
      adapterA.commandsRoles.set('command:pulled-y', {
        id: 'pulled-y',
        kind: 'command',
        name: 'pulled-y',
        content: 'Published mid-run',
      })
      expect((await managerA.sync()).status).toBe('ok')

      const notif = (rev: number): SyncPeerChangeNotification => ({
        accountId: 'acc-peer-race',
        sourceDeviceId: 'dev-a',
        vaultGeneration: 1,
        changes: [
          {
            domain: 'commands-roles',
            itemId: encodeSyncItemId('command:pulled-y'),
            revision: rev,
            deleted: false,
            updatedAt: clock,
          },
        ],
        sentAt: clock,
      })
      const peer1 = managerB.handlePeerNotification(notif(10))
      const peer2 = managerB.handlePeerNotification(notif(11))

      // Neither peer notification may overlap with Run A.
      await new Promise((resolve) => setTimeout(resolve, 20))
      expect(listCallsB).toBe(1)
      expect(deleteCallsB).toEqual([])

      // Resume createBackup(), then pause inside applyRemoteChanges() and send a third peer signal.
      releaseBackup()
      await applyEntered
      expect((await managerB.getStatus()).cursor).toBe(baselineCursor)
      const peer3 = managerB.handlePeerNotification(notif(12))

      await new Promise((resolve) => setTimeout(resolve, 20))
      expect(listCallsB).toBe(1)
      expect(deleteCallsB).toEqual([])

      // Release applyRemoteChanges() and await Run A + all three coalesced peer promises.
      releaseApply()
      const [resA, resPeer1, resPeer2, resPeer3] = await Promise.all([runA, peer1, peer2, peer3])
      expect(resA.status).toBe('ok')
      expect(resA.pulled).toBe(2)
      expect(resA.deleted).toBe(0)
      expect(resPeer1?.status).toBe('ok')
      expect(resPeer1).toEqual(resPeer2)
      expect(resPeer2).toEqual(resPeer3)

      // Exactly 2 sync runs occurred (Run A + 1 coalesced trailing sync), never overlapping.
      expect(maxConcurrentSyncsB).toBe(1)
      expect(listCallsB).toBe(2)
      expect(deleteCallsB).toEqual([])
      expect(adapterB.commandsRoles.has('command:pulled-x')).toBe(true)
      expect(adapterB.commandsRoles.has('command:pulled-y')).toBe(true)

      // Both items remain live (not tombstoned) in the cloud vault.
      const remoteX = await vault.get('commands-roles', encodeSyncItemId('command:pulled-x'))
      const remoteY = await vault.get('commands-roles', encodeSyncItemId('command:pulled-y'))
      expect(remoteX && !remoteX.deleted).toBe(true)
      expect(remoteY && !remoteY.deleted).toBe(true)

      // Genuine local deletion AFTER successful apply still propagates cleanly.
      adapterB.commandsRoles.delete('command:pulled-x')
      const delSync = await managerB.sync()
      expect(delSync.status).toBe('ok')
      expect(delSync.deleted).toBe(1)
      expect(deleteCallsB).toHaveLength(1)
      const remoteXAfterDelete = await vault.get(
        'commands-roles',
        encodeSyncItemId('command:pulled-x'),
      )
      expect(remoteXAfterDelete?.deleted).toBe(true)
    } finally {
      backupSpy.mockRestore()
    }
  })

  it('does not commit pulled items or advance cursor when createBackup() or applyRemoteChanges() throws, and preserves deferred pendingApply', async () => {
    const dirA = await makeTempDir('kettu-sync-postpull-err-a-')
    const dirB = await makeTempDir('kettu-sync-postpull-err-b-')
    const vault = new FakeSyncVaultServer('kettu-cloud', { strictItemIdValidation: true })
    const keyStoreA = new InMemorySyncKeyStore()
    const keyStoreB = new InMemorySyncKeyStore()
    let clock = 1_700_700_000_000

    const adapterA = new InMemoryHostAdapter()
    adapterA.commandsRoles.set('command:base', {
      id: 'base',
      kind: 'command',
      name: 'base',
      content: 'Base command',
    })
    const adapterB = new InMemoryHostAdapter()

    const deleteCallsB: Array<{ domain: ConfigSyncDomain; itemId: string }> = []
    const instrumentedBackendB: SyncStorageBackend = {
      id: vault.id,
      status: () => vault.status(),
      list: (params) => vault.list(params),
      get: (domain, itemId) => vault.get(domain, itemId),
      put: (params) => vault.put(params),
      delete: async (params) => {
        deleteCallsB.push({ domain: params.domain, itemId: params.itemId })
        return vault.delete(params)
      },
      reset: () => vault.reset(),
    }

    let throwOnApply = false
    let deferItemId: string | null = null
    const flakyAdapterB: LocalSyncAdapter = {
      readLocalInput: () => adapterB.readLocalInput(),
      restoreBackupState: (s) => adapterB.restoreBackupState(s),
      applyRemoteChanges: async (batch) => {
        if (throwOnApply) {
          throw new Error('local adapter write failed')
        }
        if (deferItemId && batch.upserts.some((u) => u.itemId === deferItemId)) {
          const deferredUpserts = batch.upserts.filter((u) => u.itemId === deferItemId)
          const normalUpserts = batch.upserts.filter((u) => u.itemId !== deferItemId)
          await adapterB.applyRemoteChanges({
            settings: batch.settings,
            upserts: normalUpserts,
            deletes: batch.deletes,
          })
          return {
            upserts: [
              ...normalUpserts.map((u) => ({
                domain: u.domain,
                itemId: u.itemId,
                status: 'applied' as const,
              })),
              ...deferredUpserts.map((u) => ({
                domain: u.domain,
                itemId: u.itemId,
                status: 'deferred' as const,
                reason: 'unmapped_project',
              })),
            ],
          }
        }
        return adapterB.applyRemoteChanges(batch)
      },
    }

    const managerA = new ConfigSyncManager({
      accountId: 'acc-postpull-err',
      deviceId: 'dev-a',
      dataDir: dirA,
      keyStore: keyStoreA,
      backend: vault,
      adapter: adapterA,
      enabledDomains: ['commands-roles'],
      requireExecutableGate: false,
      now: () => (clock += 100),
    })
    const managerB = new ConfigSyncManager({
      accountId: 'acc-postpull-err',
      deviceId: 'dev-b',
      dataDir: dirB,
      keyStore: keyStoreB,
      backend: instrumentedBackendB,
      adapter: flakyAdapterB,
      enabledDomains: ['commands-roles'],
      requireExecutableGate: false,
      now: () => (clock += 100),
    })

    const { recoveryCode } = await managerA.initializeNewKey()
    await managerB.importRecoveryCode(recoveryCode)

    expect((await managerA.sync()).status).toBe('ok')
    expect((await managerB.sync()).status).toBe('ok')
    const baselineCursor = (await managerB.getStatus()).cursor

    // Device A adds item X, and changes one, for which Device B takes a snapshot.
    adapterA.commandsRoles.set('command:base', {
      id: 'base',
      kind: 'command',
      name: 'base',
      content: 'Changed base command',
    })
    adapterA.commandsRoles.set('command:item-x', {
      id: 'item-x',
      kind: 'command',
      name: 'item-x',
      content: 'Must survive backup and apply failures',
    })
    expect((await managerA.sync()).status).toBe('ok')

    // 1. Fail backupStore.createBackup() on Run A -> cursor stays at baseline, no DELETE emitted.
    const origCreateBackup = SyncBackupStore.prototype.createBackup
    let failNextBackup = true
    const backupSpy = vi
      .spyOn(SyncBackupStore.prototype, 'createBackup')
      .mockImplementation(async function (this: SyncBackupStore<ExportedSyncItems>, params) {
        if (failNextBackup) {
          failNextBackup = false
          throw new Error('ENOSPC during backup')
        }
        return origCreateBackup.call(this, params)
      })

    try {
      const failBackupRes = await managerB.sync()
      expect(failBackupRes.status).toBe('error')
      expect((await managerB.getStatus()).cursor).toBe(baselineCursor)
      expect(deleteCallsB).toEqual([])
      expect(adapterB.commandsRoles.has('command:item-x')).toBe(false)

      // 2. Fail adapter.applyRemoteChanges() on Run B -> cursor still stays at baseline, no DELETE.
      throwOnApply = true
      const failApplyRes = await managerB.sync()
      expect(failApplyRes.status).toBe('error')
      expect((await managerB.getStatus()).cursor).toBe(baselineCursor)
      expect(deleteCallsB).toEqual([])
      expect(adapterB.commandsRoles.has('command:item-x')).toBe(false)

      // 3. Subsequent retry succeeds cleanly without uploading a tombstone for item-x.
      throwOnApply = false
      const recoverRes = await managerB.sync()
      expect(recoverRes.status).toBe('ok')
      expect(recoverRes.pulled).toBe(2)
      expect(recoverRes.deleted).toBe(0)
      expect(deleteCallsB).toEqual([])
      expect(adapterB.commandsRoles.has('command:item-x')).toBe(true)
      expect((await managerB.getStatus()).cursor).toBeGreaterThan(baselineCursor)
      const remoteX = await vault.get('commands-roles', encodeSyncItemId('command:item-x'))
      expect(remoteX && !remoteX.deleted).toBe(true)

      // 4. Deferred items keep pendingApply='deferred' and are never tombstoned across syncs.
      adapterA.commandsRoles.set('command:deferred-z', {
        id: 'deferred-z',
        kind: 'command',
        name: 'deferred-z',
        content: 'Deferred remote command',
      })
      expect((await managerA.sync()).status).toBe('ok')
      deferItemId = 'command:deferred-z'
      expect((await managerB.sync()).status).toBe('ok')
      expect(adapterB.commandsRoles.has('command:deferred-z')).toBe(false)

      // Re-sync while still deferred -> still zero deletes.
      expect((await managerB.sync()).status).toBe('ok')
      expect(deleteCallsB).toEqual([])

      // Once defer condition clears, retry applies the deferred item cleanly.
      deferItemId = null
      expect((await managerB.sync()).status).toBe('ok')
      expect(adapterB.commandsRoles.has('command:deferred-z')).toBe(true)
      expect(deleteCallsB).toEqual([])
    } finally {
      backupSpy.mockRestore()
    }
  })

  it('keeps a plugin with new permissions out of the host until the conflict choice is approved', async () => {
    const backend = new FakeSyncVaultServer('kettu-cloud')
    const computer = async (deviceId: string) => {
      const adapter = new InMemoryHostAdapter()
      const sync = new ConfigSyncManager({
        accountId: 'acc',
        deviceId,
        dataDir: await makeTempDir('sync-plugin-'),
        keyStore: new InMemorySyncKeyStore(),
        backend,
        adapter,
        enabledDomains: ['plugins'],
        requireExecutableGate: true,
      })
      return { adapter, sync }
    }
    const a = await computer('dev-a')
    const b = await computer('dev-b')
    const id = 'kettu:notes'
    await a.adapter.applyRemoteChanges({
      settings: {},
      upserts: [
        {
          domain: 'plugins',
          itemId: id,
          value: {
            id,
            source: { kind: 'kettu', id: 'notes' },
            name: 'notes',
            title: 'Notes',
            version: '1.0.0',
            revision: 'first',
            origin: id,
            enabled: true,
          },
        },
      ],
      deletes: [],
    })
    const { recoveryCode } = await a.sync.initializeNewKey()
    await b.sync.importRecoveryCode(recoveryCode)
    await a.sync.sync()
    await b.sync.sync()
    const other = b.adapter.plugins.get(id)!
    other.revision = 'theirs'
    other.contents.permissions = ['sessions.summary']
    await b.sync.sync()
    a.adapter.plugins.get(id)!.revision = 'mine'
    const { conflicts } = await a.sync.sync()
    expect(conflicts).toHaveLength(1)
    await a.sync.resolveConflict(conflicts[0]!.id, 'remote')
    expect(a.adapter.plugins.get(id)?.revision).toBe('mine')
    const pending = await a.sync.listPendingApprovals()
    expect(pending).toMatchObject([{ kind: 'plugin_code', permissions: ['sessions.summary'] }])
    await a.sync.approveExecutables([pending[0]!.id])
    expect(a.adapter.plugins.get(id)?.revision).toBe('theirs')
  })

  it('serializes concurrent approveExecutables() and resolveConflict() against an in-flight sync()', async () => {
    const dirA = await makeTempDir('kettu-sync-ops-serial-a-')
    const dirB = await makeTempDir('kettu-sync-ops-serial-b-')
    const vault = new FakeSyncVaultServer('kettu-cloud', { strictItemIdValidation: true })
    const keyStoreA = new InMemorySyncKeyStore()
    const keyStoreB = new InMemorySyncKeyStore()
    let clock = 1_700_800_000_000

    const adapterA = new InMemoryHostAdapter()
    adapterA.commandsRoles.set('command:shared', {
      id: 'shared',
      kind: 'command',
      name: 'shared',
      content: 'v1',
    })
    const adapterB = new InMemoryHostAdapter()

    const managerA = new ConfigSyncManager({
      accountId: 'acc-ops-serial',
      deviceId: 'dev-a',
      dataDir: dirA,
      keyStore: keyStoreA,
      backend: vault,
      adapter: adapterA,
      enabledDomains: ['commands-roles', 'workflows'],
      requireExecutableGate: true,
      now: () => (clock += 100),
    })

    const timeline: string[] = []
    let pauseNextList: { entered: () => void; release: Promise<void> } | null = null
    const serialBackendB: SyncStorageBackend = {
      id: vault.id,
      status: () => vault.status(),
      list: async (params) => {
        if (pauseNextList) {
          const gate = pauseNextList
          pauseNextList = null
          timeline.push('sync:list:start')
          gate.entered()
          await gate.release
          timeline.push('sync:list:end')
        }
        return vault.list(params)
      },
      get: (domain, itemId) => vault.get(domain, itemId),
      put: (params) => vault.put(params),
      delete: (params) => vault.delete(params),
      reset: () => vault.reset(),
    }

    const serialAdapterB: LocalSyncAdapter = {
      readLocalInput: () => adapterB.readLocalInput(),
      restoreBackupState: (s) => adapterB.restoreBackupState(s),
      applyRemoteChanges: async (batch) => {
        for (const u of batch.upserts) {
          timeline.push(`apply:${u.domain}:${u.itemId}`)
        }
        return adapterB.applyRemoteChanges(batch)
      },
    }

    const managerB = new ConfigSyncManager({
      accountId: 'acc-ops-serial',
      deviceId: 'dev-b',
      dataDir: dirB,
      keyStore: keyStoreB,
      backend: serialBackendB,
      adapter: serialAdapterB,
      enabledDomains: ['commands-roles', 'workflows'],
      requireExecutableGate: true,
      now: () => (clock += 100),
    })

    const { recoveryCode } = await managerA.initializeNewKey()
    await managerB.importRecoveryCode(recoveryCode)

    // Initial baseline sync.
    expect((await managerA.sync()).status).toBe('ok')
    expect((await managerB.sync()).status).toBe('ok')

    // Create both a conflict on command:shared and a gated workflow on Device B.
    adapterA.commandsRoles.set('command:shared', {
      id: 'shared',
      kind: 'command',
      name: 'shared',
      content: 'v2-from-a',
    })
    adapterA.workflows.set('wf-gated', {
      id: 'wf-gated',
      name: 'wf-gated',
      content: 'steps:\n  - build\n',
    })
    expect((await managerA.sync()).status).toBe('ok')

    adapterB.commandsRoles.set('command:shared', {
      id: 'shared',
      kind: 'command',
      name: 'shared',
      content: 'v2-from-b',
    })
    const prepSync = await managerB.sync()
    expect(prepSync.conflicts).toHaveLength(1)
    expect(prepSync.pendingApprovals).toHaveLength(1)
    const conflictId = prepSync.conflicts[0]!.id
    const approvalId = prepSync.pendingApprovals[0]!.id

    // Start a sync that pauses in backend.list(), and invoke approveExecutables + resolveConflict concurrently.
    timeline.length = 0
    let markEntered!: () => void
    const entered = new Promise<void>((resolve) => {
      markEntered = resolve
    })
    let releaseList!: () => void
    const releasePromise = new Promise<void>((resolve) => {
      releaseList = resolve
    })
    pauseNextList = { entered: markEntered, release: releasePromise }

    const inflightSync = managerB.sync()
    await entered

    const approvePromise = managerB.approveExecutables([approvalId])
    const resolvePromise = managerB.resolveConflict(conflictId, 'remote')

    // Neither approval nor conflict resolution may apply while sync() holds the serialization lock.
    await new Promise((resolve) => setTimeout(resolve, 20))
    expect(timeline).toEqual(['sync:list:start'])

    releaseList()
    const [syncRes, approved, resolved] = await Promise.all([
      inflightSync,
      approvePromise,
      resolvePromise,
    ])
    expect(syncRes.status).toBe('ok')
    expect(approved).toHaveLength(1)
    expect(resolved.resolved).toBe(true)

    const listEndIdx = timeline.indexOf('sync:list:end')
    const wfApplyIdx = timeline.indexOf('apply:workflows:wf-gated')
    const conflictApplyIdx = timeline.indexOf('apply:commands-roles:command:shared')
    expect(listEndIdx).toBeGreaterThanOrEqual(0)
    expect(wfApplyIdx).toBeGreaterThan(listEndIdx)
    expect(conflictApplyIdx).toBeGreaterThan(wfApplyIdx)
    expect(adapterB.workflows.has('wf-gated')).toBe(true)
    expect(adapterB.commandsRoles.get('command:shared')?.content).toBe('v2-from-a')
  })

  it('holds unresolved delete-vs-modify conflicts across subsequent serial syncs without emitting silent DELETEs and protects single-host Bots (#6391)', async () => {
    const dirA = await makeTempDir('kettu-sync-6391-a-')
    const dirB = await makeTempDir('kettu-sync-6391-b-')
    const vault = new FakeSyncVaultServer('kettu-cloud', { strictItemIdValidation: true })
    const keyStoreA = new InMemorySyncKeyStore()
    const keyStoreB = new InMemorySyncKeyStore()
    let clock = 1_700_900_000_000

    const makeBotInput = (
      id: string,
      name: string,
      syncMode?: 'single_host' | 'replica',
    ): LocalBotPersonaInput => ({
      bot: {
        id,
        name,
        handle: id,
        description: `${name} desc`,
        avatar: { kind: 'preset', preset: 'fox', palette: 'fox' },
        agentId: 'claude-code',
        model: null,
        effort: null,
        grants: [],
        limits: { ...DEFAULT_BOT_LIMITS },
        paused: false,
        mainSessionId: null,
        chats: [],
        ...(syncMode === 'replica' ? { syncMode: 'replica' } : {}),
        createdAt: 1000,
        updatedAt: 1000,
      },
      roleMarkdown: `# ${name}`,
    })

    const note = (id: string, title: string): HostSyncMemoryEntry => ({
      kind: 'memory',
      layer: 'global',
      id,
      title,
      description: '',
      body: title,
      source: { agentId: null, sessionId: null },
      updatedAt: 1000,
    })
    const adapterA = new InMemoryHostAdapter()
    adapterA.botOwner = { hostId: 'host-a', hostName: 'Mac A', deviceId: 'dev-a' }
    adapterA.botPersonas.set(
      'bot-persona:bot-legacy12',
      makeBotInput('bot-legacy12', 'Legacy Bot V1', 'replica'),
    )
    adapterA.memories.set('global:p1', note('p1', 'Project One V1'))
    adapterA.memories.set('global:p2', note('p2', 'Project Two V1'))

    const adapterB = new InMemoryHostAdapter()
    adapterB.botOwner = { hostId: 'host-b', hostName: 'Mac B', deviceId: 'dev-b' }

    const deleteCallsB: Array<{ domain: ConfigSyncDomain; itemId: string }> = []
    const trackedBackendB: SyncStorageBackend = {
      id: vault.id,
      status: () => vault.status(),
      list: (params) => vault.list(params),
      get: (domain, itemId) => vault.get(domain, itemId),
      put: (params) => vault.put(params),
      delete: async (params) => {
        deleteCallsB.push({ domain: params.domain, itemId: params.itemId })
        return vault.delete(params)
      },
      reset: () => vault.reset(),
    }

    const enabledDomains: ConfigSyncDomain[] = ['settings', 'optional', 'memory']
    const managerA = new ConfigSyncManager({
      accountId: 'acc-6391',
      deviceId: 'dev-a',
      dataDir: dirA,
      keyStore: keyStoreA,
      backend: vault,
      adapter: adapterA,
      enabledDomains,
      optionalDomains: { botPersonas: true },
      requireExecutableGate: false,
      now: () => (clock += 100),
    })
    const managerB = new ConfigSyncManager({
      accountId: 'acc-6391',
      deviceId: 'dev-b',
      dataDir: dirB,
      keyStore: keyStoreB,
      backend: trackedBackendB,
      adapter: adapterB,
      enabledDomains,
      optionalDomains: { botPersonas: true },
      requireExecutableGate: false,
      now: () => (clock += 100),
    })

    const { recoveryCode } = await managerA.initializeNewKey()
    await managerB.importRecoveryCode(recoveryCode)

    // 1. Baseline sync: both Device A and Device B hold active tracked records for all 3 items.
    expect((await managerA.sync()).status).toBe('ok')
    expect((await managerB.sync()).status).toBe('ok')
    expect(adapterB.botPersonas.has('bot-persona:bot-legacy12')).toBe(true)
    expect(adapterB.memories.has('global:p1')).toBe(true)
    expect(adapterB.memories.has('global:p2')).toBe(true)

    // 2. Device B deletes all 3 items locally (without syncing yet), while Device A modifies them
    //    and converts bot-legacy12 into a single_host Bot owned by Device A.
    adapterB.botPersonas.delete('bot-persona:bot-legacy12')
    adapterB.memories.delete('global:p1')
    adapterB.memories.delete('global:p2')

    adapterA.botPersonas.set(
      'bot-persona:bot-legacy12',
      makeBotInput('bot-legacy12', 'Legacy Bot Now Single Host', 'single_host'),
    )
    adapterA.memories.set('global:p1', note('p1', 'Project One V2'))
    adapterA.memories.set('global:p2', note('p2', 'Project Two V2'))
    expect((await managerA.sync()).status).toBe('ok')

    // 3. Device B Sync #1: produces unresolved delete-vs-modify conflicts for all 3 items.
    const syncB1 = await managerB.sync()
    expect(syncB1.status).toBe('ok')
    expect(syncB1.deleted).toBe(0)
    expect(deleteCallsB).toEqual([])
    const conflicts1 = await managerB.listConflicts()
    expect(conflicts1.map((c) => c.itemId).sort()).toEqual([
      'bot-persona:bot-legacy12',
      'global:p1',
      'global:p2',
    ])
    expect(conflicts1.every((c) => c.localChecksum === 'deleted')).toBe(true)

    // Verify persisted state holds conflictHold=true with local deleted=true (not bare deleted=false).
    const stateAfterSync1 = JSON.parse(await readFile(join(dirB, 'state.json'), 'utf8')) as {
      items: Record<string, { conflictHold?: boolean; record: { deleted: boolean } }>
    }
    expect(stateAfterSync1.items['optional\0bot-persona:bot-legacy12']?.conflictHold).toBe(true)
    expect(stateAfterSync1.items['optional\0bot-persona:bot-legacy12']?.record.deleted).toBe(true)
    expect(stateAfterSync1.items['memory\0global:p1']?.conflictHold).toBe(true)
    expect(stateAfterSync1.items['memory\0global:p1']?.record.deleted).toBe(true)
    expect(stateAfterSync1.items['memory\0global:p2']?.conflictHold).toBe(true)
    expect(stateAfterSync1.items['memory\0global:p2']?.record.deleted).toBe(true)

    // 4. Device B Sync #2 and #3 (serial, triggered by an unrelated settings edit):
    //    must NEVER emit DELETE tombstones while conflicts remain unresolved.
    adapterB.settings = { appearance: { theme: 'dark' } }
    const syncB2 = await managerB.sync()
    expect(syncB2.status).toBe('ok')
    expect(syncB2.deleted).toBe(0)
    expect(deleteCallsB).toEqual([])

    // Another remote edit to global:p1 while still unresolved refreshes the existing conflict
    // without creating duplicates, auto-applying locally, or emitting DELETEs.
    adapterA.memories.set('global:p1', note('p1', 'Project One V3'))
    expect((await managerA.sync()).status).toBe('ok')
    const syncB3 = await managerB.sync()
    expect(syncB3.status).toBe('ok')
    expect(syncB3.deleted).toBe(0)
    expect(deleteCallsB).toEqual([])
    const conflictsAfterV3 = await managerB.listConflicts()
    expect(conflictsAfterV3).toHaveLength(3)
    expect(
      (conflictsAfterV3.find((c) => c.itemId === 'global:p1')?.remoteValue as { title?: string })
        ?.title,
    ).toBe('Project One V3')
    expect(adapterB.memories.has('global:p1')).toBe(false)

    // Cloud vault items are all still alive.
    expect(
      (await vault.get('optional', encodeSyncItemId('bot-persona:bot-legacy12')))?.deleted,
    ).toBe(false)
    expect((await vault.get('memory', encodeSyncItemId('global:p1')))?.deleted).toBe(false)
    expect((await vault.get('memory', encodeSyncItemId('global:p2')))?.deleted).toBe(false)

    // 5. Legacy pre-fix state.json upgrade check: even if state.json has a bare deleted=false entry
    //    without conflictHold alongside an unresolved conflict, reloading and syncing emits 0 DELETEs.
    const rawState = JSON.parse(await readFile(join(dirB, 'state.json'), 'utf8')) as {
      items: Record<string, { conflictHold?: boolean; record: { deleted: boolean } }>
    }
    delete rawState.items['memory\0global:p2']!.conflictHold
    rawState.items['memory\0global:p2']!.record.deleted = false
    await writeFile(join(dirB, 'state.json'), `${JSON.stringify(rawState, null, 2)}\n`, 'utf8')

    const reloadedB = new ConfigSyncManager({
      accountId: 'acc-6391',
      deviceId: 'dev-b',
      dataDir: dirB,
      keyStore: keyStoreB,
      backend: trackedBackendB,
      adapter: adapterB,
      enabledDomains,
      optionalDomains: { botPersonas: true },
      requireExecutableGate: false,
      now: () => (clock += 100),
    })
    const syncAfterReload = await reloadedB.sync()
    expect(syncAfterReload.status).toBe('ok')
    expect(syncAfterReload.deleted).toBe(0)
    expect(deleteCallsB).toEqual([])

    // 6. Explicit user conflict resolution works cleanly for 'remote', 'local', and remote-owned Bot.
    const p1Conflict = (await reloadedB.listConflicts()).find((c) => c.itemId === 'global:p1')!
    const p2Conflict = (await reloadedB.listConflicts()).find((c) => c.itemId === 'global:p2')!
    const botConflict = (await reloadedB.listConflicts()).find(
      (c) => c.itemId === 'bot-persona:bot-legacy12',
    )!
    await reloadedB.resolveConflict(p1Conflict.id, 'remote')
    expect(adapterB.memories.get('global:p1')?.title).toBe('Project One V3')

    // Resolving a remote-owned single_host Bot conflict with 'local' keeps it absent on Device B
    // without uploading a DELETE tombstone to wipe Device A's Bot.
    await reloadedB.resolveConflict(botConflict.id, 'local')
    expect(adapterB.botPersonas.has('bot-persona:bot-legacy12')).toBe(false)
    expect((await reloadedB.listRemoteBotBackups()).some((b) => b.id === 'bot-legacy12')).toBe(true)

    await reloadedB.resolveConflict(p2Conflict.id, 'local')
    const syncAfterResolve = await reloadedB.sync()
    expect(syncAfterResolve.status).toBe('ok')
    expect(syncAfterResolve.deleted).toBe(1)
    // Only the chosen deletion counts as content. The other DELETE withdraws B's notice.
    const [notice] = await managerA.listPeerConflictNotices()
    expect(notice?.sourceDeviceId).toBe('dev-b')
    expect(deleteCallsB).toEqual([
      { domain: 'memory', itemId: encodeSyncItemId('global:p2') },
      { domain: 'settings', itemId: notice!.slot },
    ])
    expect(
      (await vault.get('optional', encodeSyncItemId('bot-persona:bot-legacy12')))?.deleted,
    ).toBe(false)
    expect((await vault.get('memory', encodeSyncItemId('global:p1')))?.deleted).toBe(false)
    expect((await vault.get('memory', encodeSyncItemId('global:p2')))?.deleted).toBe(true)

    // 7. Home Host protection: if an older/rogue non-home client writes a DELETE tombstone for
    //    Device A's active single_host Bot, Device A refuses to delete it and heals the vault.
    const botWireId = encodeSyncItemId('bot-persona:bot-legacy12')
    const rogueDel = await vault.delete({
      domain: 'optional',
      itemId: botWireId,
      vaultGeneration: vault.vaultGeneration,
    })
    expect(rogueDel.ok).toBe(true)
    expect((await vault.get('optional', botWireId))?.deleted).toBe(true)

    const healSyncA = await managerA.sync()
    expect(healSyncA.status).toBe('ok')
    expect(await managerA.listPeerConflictNotices()).toEqual([])
    expect(adapterA.botPersonas.has('bot-persona:bot-legacy12')).toBe(true)
    expect((await vault.get('optional', botWireId))?.deleted).toBe(false)
  })

  it('resets stale local vaultGeneration metadata when importing a rotated master key via recovery code or key handoff (#6416)', async () => {
    const dirA = await makeTempDir('kettu-sync-6416-a-')
    const dirB = await makeTempDir('kettu-sync-6416-b-')
    const dirC = await makeTempDir('kettu-sync-6416-c-')
    const vault = new FakeSyncVaultServer('kettu-cloud', { strictItemIdValidation: true })
    const keyStoreA = new InMemorySyncKeyStore()
    const keyStoreB = new InMemorySyncKeyStore()
    const keyStoreC = new InMemorySyncKeyStore()
    let clock = 1_700_950_000_000

    const adapterA = new InMemoryHostAdapter()
    adapterA.commandsRoles.set('command:v1', {
      id: 'v1',
      kind: 'command',
      name: 'v1',
      content: 'generation 1 command',
    })
    const adapterB = new InMemoryHostAdapter()
    const adapterC = new InMemoryHostAdapter()

    const managerA = new ConfigSyncManager({
      accountId: 'acc-6416',
      deviceId: 'dev-a',
      dataDir: dirA,
      keyStore: keyStoreA,
      backend: vault,
      adapter: adapterA,
      enabledDomains: ['commands-roles'],
      requireExecutableGate: false,
      now: () => (clock += 100),
    })
    const managerB = new ConfigSyncManager({
      accountId: 'acc-6416',
      deviceId: 'dev-b',
      dataDir: dirB,
      keyStore: keyStoreB,
      backend: vault,
      adapter: adapterB,
      enabledDomains: ['commands-roles'],
      requireExecutableGate: false,
      now: () => (clock += 100),
    })
    const managerC = new ConfigSyncManager({
      accountId: 'acc-6416',
      deviceId: 'dev-c',
      dataDir: dirC,
      keyStore: keyStoreC,
      backend: vault,
      adapter: adapterC,
      enabledDomains: ['commands-roles'],
      requireExecutableGate: false,
      now: () => (clock += 100),
    })

    // 1. All three devices sync at vaultGeneration = 1.
    const { recoveryCode: codeV1 } = await managerA.initializeNewKey()
    await managerB.importRecoveryCode(codeV1)
    await managerC.importRecoveryCode(codeV1)
    expect((await managerA.sync()).vaultGeneration).toBe(1)
    expect((await managerB.sync()).vaultGeneration).toBe(1)
    expect((await managerC.sync()).vaultGeneration).toBe(1)

    // 2. Device A resets the vault with a rotated master key (vaultGeneration = 2) and publishes v2 data.
    const resetRes = await managerA.resetVault({ rotateKey: true })
    expect(resetRes.vaultGeneration).toBe(2)
    expect(resetRes.recoveryCode).toBeTruthy()
    adapterA.commandsRoles.set('command:v2', {
      id: 'v2',
      kind: 'command',
      name: 'v2',
      content: 'generation 2 command',
    })
    expect((await managerA.sync()).status).toBe('ok')

    // 3. Device B imports the rotated recovery code and syncs without hitting generation_mismatch.
    await managerB.importRecoveryCode(resetRes.recoveryCode!)
    const syncB = await managerB.sync()
    expect(syncB.status).toBe('ok')
    expect(syncB.vaultGeneration).toBe(2)
    expect(adapterB.commandsRoles.get('command:v2')?.content).toBe('generation 2 command')

    // 4. Device C accepts a key handoff from Device A and syncs without hitting generation_mismatch.
    const handoffEnvelope = await managerA.createKeyHandoff('dev-c')
    await managerC.acceptKeyHandoff(handoffEnvelope)
    const syncC = await managerC.sync()
    expect(syncC.status).toBe('ok')
    expect(syncC.vaultGeneration).toBe(2)
    expect(adapterC.commandsRoles.get('command:v2')?.content).toBe('generation 2 command')
  })
  it('isolates per-layer memory unavailableScopes (including hashed wire IDs) without tombstoning peers or losing updates on re-enable', async () => {
    const dirA = await makeTempDir('kettu-sync-mem-layer-a-')
    const dirB = await makeTempDir('kettu-sync-mem-layer-b-')
    const vault = new FakeSyncVaultServer()
    const keyStoreA = new InMemorySyncKeyStore()
    const keyStoreB = new InMemorySyncKeyStore()
    let clock = 1_700_960_000_000

    const longGlobalId = `global:${'very-long-global-memory-entry-id-'.repeat(4)}tail`
    expect(encodeSyncItemId(longGlobalId).startsWith('_h1_')).toBe(true)
    const globalShortId = 'global:pref-1'
    const projectId = 'project:demo-app:arch-1'
    const botId = 'bot:bot-alpha:rule-1'

    const adapterA = new InMemoryHostAdapter()
    adapterA.memories.set(globalShortId, {
      kind: 'memory',
      layer: 'global',
      id: 'pref-1',
      title: 'Global Pref',
      description: 'g',
      body: 'Global v1',
      source: { agentId: null, sessionId: null },
      updatedAt: 1000,
    })
    adapterA.memories.set(longGlobalId, {
      kind: 'memory',
      layer: 'global',
      id: longGlobalId.slice('global:'.length),
      title: 'Long Global',
      description: 'lg',
      body: 'Long global v1',
      source: { agentId: null, sessionId: null },
      updatedAt: 1000,
    })
    adapterA.memories.set(projectId, {
      kind: 'memory',
      layer: 'project',
      id: 'arch-1',
      projectKey: 'demo-app',
      title: 'Project Arch',
      description: 'p',
      body: 'Project v1',
      source: { agentId: null, sessionId: null },
      updatedAt: 1000,
    })
    adapterA.memories.set(botId, {
      kind: 'memory',
      layer: 'bot',
      id: 'rule-1',
      botId: 'bot-alpha',
      title: 'Bot Rule',
      description: 'b',
      body: 'Bot v1',
      source: { agentId: null, sessionId: null },
      updatedAt: 1000,
    })

    const adapterB = new InMemoryHostAdapter()

    const managerA = new ConfigSyncManager({
      accountId: 'acc-layers',
      deviceId: 'dev-a',
      dataDir: dirA,
      keyStore: keyStoreA,
      backend: vault,
      adapter: adapterA,
      enabledDomains: ['memory'],
      requireExecutableGate: false,
      now: () => (clock += 100),
    })
    const managerB = new ConfigSyncManager({
      accountId: 'acc-layers',
      deviceId: 'dev-b',
      dataDir: dirB,
      keyStore: keyStoreB,
      backend: vault,
      adapter: adapterB,
      enabledDomains: ['memory'],
      requireExecutableGate: false,
      now: () => (clock += 100),
    })

    const { recoveryCode } = await managerA.initializeNewKey()
    await managerB.importRecoveryCode(recoveryCode)
    expect((await managerA.sync()).pushed).toBe(4)
    expect((await managerB.sync()).pulled).toBe(4)
    expect(adapterB.memories.size).toBe(4)

    // 1. Device A marks memory.global unavailable and omits global entries (simulating external backend).
    const savedGlobalShort = structuredClone(adapterA.memories.get(globalShortId)!)
    const savedGlobalLong = structuredClone(adapterA.memories.get(longGlobalId)!)
    adapterA.memories.delete(globalShortId)
    adapterA.memories.delete(longGlobalId)
    adapterA.unavailableScopes = ['memory.global']

    // Meanwhile Device A deletes project memory; only project should tombstone.
    adapterA.memories.delete(projectId)
    const syncA1 = await managerA.sync()
    expect(syncA1.status).toBe('ok')
    expect(syncA1.deleted).toBe(1)
    expect(vault.store.get(`memory\0${encodeSyncItemId(globalShortId)}`)?.deleted).toBe(false)
    expect(vault.store.get(`memory\0${encodeSyncItemId(longGlobalId)}`)?.deleted).toBe(false)
    expect(vault.store.get(`memory\0${encodeSyncItemId(projectId)}`)?.deleted).toBe(true)
    expect(vault.store.get(`memory\0${encodeSyncItemId(botId)}`)?.deleted).toBe(false)

    // Device B retains both global entries and bot entry, while applying the real project deletion.
    expect((await managerB.sync()).status).toBe('ok')
    expect(adapterB.memories.has(globalShortId)).toBe(true)
    expect(adapterB.memories.has(longGlobalId)).toBe(true)
    expect(adapterB.memories.has(projectId)).toBe(false)
    expect(adapterB.memories.has(botId)).toBe(true)

    // 2. While memory.global is unavailable on Device A, Device B edits globalShortId and deletes
    //    longGlobalId (hashed _h1_ wire ID). Device A skips both without advancing cursor past them.
    adapterB.memories.get(globalShortId)!.body = 'Global v2 from B'
    adapterB.memories.delete(longGlobalId)
    expect((await managerB.sync()).status).toBe('ok')

    expect((await managerA.sync()).status).toBe('ok')
    expect(adapterA.memories.has(globalShortId)).toBe(false)
    expect(adapterA.memories.has(longGlobalId)).toBe(false)
    // Vault still reflects Device B's edit and deletion (Device A did not touch them).
    expect(vault.store.get(`memory\0${encodeSyncItemId(longGlobalId)}`)?.deleted).toBe(true)

    // 3. Device A switches global back to builtin (stale local MD files reappear on disk);
    //    sync catches up Device B's edit and deletion without resurrecting longGlobalId.
    adapterA.memories.set(globalShortId, savedGlobalShort)
    adapterA.memories.set(longGlobalId, savedGlobalLong)
    adapterA.unavailableScopes = []
    expect((await managerA.sync()).status).toBe('ok')
    expect(adapterA.memories.get(globalShortId)?.body).toBe('Global v2 from B')
    expect(adapterA.memories.has(longGlobalId)).toBe(false)
    expect(vault.store.get(`memory\0${encodeSyncItemId(longGlobalId)}`)?.deleted).toBe(true)

    // 4. memory.bot unavailability protects bot memories without blocking global deletions.
    const savedBot = structuredClone(adapterA.memories.get(botId)!)
    adapterA.memories.delete(botId)
    adapterA.memories.delete(globalShortId)
    adapterA.unavailableScopes = ['memory.bot']
    expect((await managerA.sync()).status).toBe('ok')
    expect(vault.store.get(`memory\0${encodeSyncItemId(botId)}`)?.deleted).toBe(false)
    expect(vault.store.get(`memory\0${encodeSyncItemId(globalShortId)}`)?.deleted).toBe(true)
    expect((await managerB.sync()).status).toBe('ok')
    expect(adapterB.memories.has(botId)).toBe(true)
    expect(adapterB.memories.has(globalShortId)).toBe(false)
    adapterA.memories.set(botId, savedBot)
    adapterA.unavailableScopes = []
  })

  it('keeps both devices’ settings across a restart after a 412 exhausts retries', async () => {
    const vault = new FakeSyncVaultServer('kettu-cloud')
    let clock = 1_704_000_000_000
    const shared = {
      accountId: 'acc-settings-retry',
      backend: vault,
      enabledDomains: ['settings' as const],
      now: () => (clock += 100),
    }
    const adapterA = new InMemoryHostAdapter()
    adapterA.settings = { appearance: { theme: 'dark', zoom: 1 } }
    const managerA = new ConfigSyncManager({
      ...shared,
      deviceId: 'dev_a',
      dataDir: await makeTempDir('kettu-sync-retry-a-'),
      keyStore: new InMemorySyncKeyStore(),
      adapter: adapterA,
    })
    const adapterB = new InMemoryHostAdapter()
    const optionsB = {
      ...shared,
      deviceId: 'dev_b',
      dataDir: await makeTempDir('kettu-sync-retry-b-'),
      keyStore: new InMemorySyncKeyStore(),
      adapter: adapterB,
      maxRounds: 1,
    }
    const managerB = new ConfigSyncManager(optionsB)
    await managerA.initializeNewKey()
    await managerB.acceptKeyHandoff(await managerA.createKeyHandoff('dev_b'))
    expect((await managerA.sync()).status).toBe('ok')
    expect((await managerB.sync()).status).toBe('ok')
    const lastSyncAt = (await managerB.getStatus()).lastSyncAt

    // Simulate A winning the race between B listing and writing the same settings group.
    adapterA.settings.appearance = { theme: 'system', zoom: 1 }
    expect((await managerA.sync()).status).toBe('ok')
    vi.spyOn(vault, 'list').mockImplementationOnce(async (params) => ({
      vaultGeneration: vault.vaultGeneration,
      nextCursor: params?.since ?? 0,
      items: [],
    }))
    adapterB.settings.appearance = { theme: 'dark', zoom: 1.25 }
    expect((await managerB.sync()).status).toBe('error')
    expect((await managerB.getStatus()).lastSyncAt).toBe(lastSyncAt)
    await managerB.dispose()

    const restarted = new ConfigSyncManager(optionsB)
    expect((await restarted.sync()).status).toBe('ok')
    expect((await managerA.sync()).status).toBe('ok')
    for (const adapter of [adapterA, adapterB]) {
      expect(adapter.settings.appearance).toMatchObject({ theme: 'system', zoom: 1.25 })
    }
  })

  describe('a round that cannot write the settings it pulled (#7465)', () => {
    /** Two computers in step, of which the first has then changed its theme three times. */
    const computers = async () => {
      const vault = new FakeSyncVaultServer('kettu-cloud')
      let clock = 1_705_000_000_000
      const computer = async (deviceId: string) => {
        const adapter = new InMemoryHostAdapter()
        const manager = new ConfigSyncManager({
          accountId: 'acc-7465-write',
          deviceId,
          dataDir: await makeTempDir('kettu-sync-7465-write-'),
          keyStore: new InMemorySyncKeyStore(),
          backend: vault,
          adapter,
          enabledDomains: ['settings'],
          now: () => (clock += 100),
        })
        const set = (theme: string, zoom: number): void => {
          adapter.settings = { appearance: { theme, zoom } }
        }
        set('light', 1)
        return {
          adapter,
          manager,
          set,
          appearance: () => adapter.settings.appearance,
          sync: async () => (await manager.sync()).status,
        }
      }
      const [a, b] = [await computer('dev_a'), await computer('dev_b')]
      await a.manager.initializeNewKey()
      await b.manager.acceptKeyHandoff(await a.manager.createKeyHandoff('dev_b'))
      expect([await a.sync(), await b.sync()]).toEqual(['ok', 'ok'])
      for (const theme of ['system', 'light', 'dark']) {
        a.set(theme, 1)
        expect(await a.sync()).toBe('ok')
      }
      return { vault, a, b }
    }

    it.each([
      { edit: 'no change', theme: 'light' },
      { edit: 'a change from before it', theme: 'system' },
    ])('uploads nothing and takes them once it can, with $edit', async ({ theme }) => {
      const { vault, a, b } = await computers()
      b.set(theme, 1.25)
      const write = vi.spyOn(b.adapter, 'applyRemoteChanges').mockRejectedValue(new Error('full'))
      const put = vi.spyOn(vault, 'put')
      expect([await b.sync(), await b.sync()]).toEqual(['error', 'error'])
      expect(b.appearance()).toEqual({ theme, zoom: 1.25 })
      expect(put).not.toHaveBeenCalled()

      write.mockRestore()
      expect([await b.sync(), await a.sync()]).toEqual(['ok', 'ok'])
      for (const { appearance } of [a, b]) {
        expect(appearance()).toEqual({ theme: 'dark', zoom: 1.25 })
      }
    })

    it('keeps a change made after it', async () => {
      const { a, b } = await computers()
      vi.spyOn(b.adapter, 'applyRemoteChanges').mockRejectedValueOnce(new Error('full'))
      expect(await b.sync()).toBe('error')
      b.set('system', 1)
      expect([await b.sync(), await a.sync()]).toEqual(['ok', 'ok'])
      for (const { appearance } of [a, b]) {
        expect(appearance()).toEqual({ theme: 'system', zoom: 1 })
      }
    })

    it('takes no setting it did write for a change made here', async () => {
      const { a, b } = await computers()
      const apply = b.adapter.applyRemoteChanges.bind(b.adapter)
      vi.spyOn(b.adapter, 'applyRemoteChanges').mockImplementationOnce(async (batch) => {
        await apply(batch)
        throw new Error('full')
      })
      expect(await b.sync()).toBe('error')
      expect(b.appearance()).toEqual({ theme: 'dark', zoom: 1 })

      a.set('system', 1)
      expect([await a.sync(), await b.sync(), await a.sync()]).toEqual(['ok', 'ok', 'ok'])
      for (const { appearance } of [a, b]) {
        expect(appearance()).toEqual({ theme: 'system', zoom: 1 })
      }
    })
  })

  it('returns retryable error and preserves baseline on collection item etag_mismatch retry exhaustion (#7465)', async () => {
    const dir = await makeTempDir('kettu-sync-7465-item-exhaust-')
    const vault = new FakeSyncVaultServer('kettu-cloud')
    const keyStore = new InMemorySyncKeyStore()
    const adapter = new InMemoryHostAdapter()
    adapter.commandsRoles.set('command:ship', {
      id: 'ship',
      kind: 'command',
      name: 'ship',
      content: 'v1',
    })
    let clock = 1_704_000_000_000

    let remainingForced412 = 0
    const interceptedBackend: SyncStorageBackend = {
      id: vault.id,
      status: () => vault.status(),
      list: (params) => vault.list(params),
      get: (domain, itemId) => vault.get(domain, itemId),
      put: async (params) => {
        if (params.domain === 'commands-roles' && remainingForced412 > 0) {
          remainingForced412 -= 1
          const existing = vault.store.get(`commands-roles\0${params.itemId}`)
          return {
            ok: false,
            reason: 'etag_mismatch',
            currentEtag: existing?.etag ?? null,
          }
        }
        return vault.put(params)
      },
      delete: (params) => vault.delete(params),
      reset: () => vault.reset(),
    }

    const manager = new ConfigSyncManager({
      accountId: 'acc-7465-item',
      deviceId: 'dev-local',
      dataDir: dir,
      keyStore,
      backend: interceptedBackend,
      adapter,
      enabledDomains: ['commands-roles'],
      now: () => (clock += 100),
    })
    await manager.initializeNewKey()
    expect((await manager.sync()).status).toBe('ok')

    const initialState = JSON.parse(await readFile(join(dir, 'state.json'), 'utf8')) as {
      items: Record<string, { etag: string | null; record: { baseChecksum: string | null } }>
    }
    const initialEtag = initialState.items['commands-roles\0command:ship']?.etag
    const initialBaseChecksum =
      initialState.items['commands-roles\0command:ship']?.record.baseChecksum

    adapter.commandsRoles.set('command:ship', {
      id: 'ship',
      kind: 'command',
      name: 'ship',
      content: 'v2-local',
    })
    remainingForced412 = 6

    const lastSyncAt = (await manager.getStatus()).lastSyncAt
    const exhaustedRes = await manager.sync()
    expect((await manager.getStatus()).lastSyncAt).toBe(lastSyncAt)
    expect(remainingForced412).toBe(0)
    expect(exhaustedRes.status).toBe('error')
    expect(exhaustedRes.pushed).toBe(0)

    const stateAfterExhaust = JSON.parse(await readFile(join(dir, 'state.json'), 'utf8')) as {
      items: Record<
        string,
        {
          etag: string | null
          pendingUpload?: boolean
          record: { baseChecksum: string | null }
        }
      >
    }
    const persistedItem = stateAfterExhaust.items['commands-roles\0command:ship']
    expect(persistedItem?.etag).toBe(initialEtag)
    expect(persistedItem?.pendingUpload).toBe(true)
    expect(persistedItem?.record.baseChecksum).toBe(initialBaseChecksum)

    // Next sync succeeds cleanly and pushes v2-local.
    const retryRes = await manager.sync()
    expect(retryRes.status).toBe('ok')
    expect(retryRes.pushed).toBe(1)
  })

  it('propagates failed and deferred SyncApplyResult outcomes from custom adapter restoreBackupState and forwards retryItems (#7569)', async () => {
    const dirA = await makeTempDir('kettu-rollback-7569-a-')
    const dirB = await makeTempDir('kettu-rollback-7569-b-')
    const vault = new FakeSyncVaultServer()
    const adapterA = new InMemoryHostAdapter()
    const baseB = new InMemoryHostAdapter()
    adapterA.memories.set('global:m1', {
      kind: 'memory',
      layer: 'global',
      id: 'm1',
      title: 'M1',
      description: 'First memory',
      body: 'v1',
      source: { agentId: null, sessionId: null },
      updatedAt: 100,
    })
    adapterA.memories.set('global:m2', {
      kind: 'memory',
      layer: 'global',
      id: 'm2',
      title: 'M2',
      description: 'Second memory',
      body: 'v1',
      source: { agentId: null, sessionId: null },
      updatedAt: 100,
    })

    const restoreCalls: Array<SyncRestoreContext | undefined> = []
    let nextRestoreResult: SyncApplyResult | void = undefined
    const customAdapterB: LocalSyncAdapter = {
      readLocalInput: () => baseB.readLocalInput(),
      applyRemoteChanges: (batch) => baseB.applyRemoteChanges(batch),
      restoreBackupState: async (snapshotState, context) => {
        restoreCalls.push(context ? structuredClone(context) : undefined)
        if (nextRestoreResult !== undefined) {
          return nextRestoreResult
        }
        await baseB.restoreBackupState(snapshotState)
      },
    }

    let clock = 1_700_000_000_000
    const nextClock = () => (clock += 1_000)

    const managerA = new ConfigSyncManager({
      accountId: 'acc-7569-mgr',
      deviceId: 'dev-a',
      dataDir: dirA,
      keyStore: new InMemorySyncKeyStore(),
      backend: vault,
      adapter: adapterA,
      enabledDomains: ['memory'],
      requireExecutableGate: false,
      now: nextClock,
    })
    const managerB = new ConfigSyncManager({
      accountId: 'acc-7569-mgr',
      deviceId: 'dev-b',
      dataDir: dirB,
      keyStore: new InMemorySyncKeyStore(),
      backend: vault,
      adapter: customAdapterB,
      enabledDomains: ['memory'],
      requireExecutableGate: false,
      now: nextClock,
    })

    const { recoveryCode } = await managerA.initializeNewKey()
    await managerB.importRecoveryCode(recoveryCode)

    expect((await managerA.sync()).status).toBe('ok')
    expect((await managerB.sync()).status).toBe('ok')

    // Device A updates m1; Device B pulls and saves a pre-sync backup snapshot.
    adapterA.memories.set('global:m1', {
      ...adapterA.memories.get('global:m1')!,
      body: 'v2',
      updatedAt: 200,
    })
    expect((await managerA.sync()).status).toBe('ok')
    const pullRes = await managerB.sync()
    expect(pullRes.status).toBe('ok')
    expect(pullRes.backupCreated).not.toBeNull()
    const snapshotId = pullRes.backupCreated!.id

    // 1. Fully failed SyncApplyResult returned directly by a custom adapter rejects with snapshot.
    nextRestoreResult = {
      upserts: [
        {
          domain: 'memory',
          itemId: 'global:m1',
          status: 'failed',
          reason: 'agent_host_unavailable',
        },
      ],
    }
    let failedErr: unknown = null
    try {
      await managerB.rollback(snapshotId)
    } catch (error) {
      failedErr = error
    }
    expect(failedErr).toBeInstanceOf(SyncRollbackError)
    const errFailed = failedErr as SyncRollbackError
    expect(errFailed.status).toBe('failed')
    expect(errFailed.code).toBe('sync_rollback_failed')
    expect(errFailed.snapshot?.id).toBe(snapshotId)
    expect(errFailed.appliedCount).toBe(0)
    expect(errFailed.failed).toEqual([
      {
        operation: 'upsert',
        domain: 'memory',
        itemId: 'global:m1',
        status: 'failed',
        reason: 'agent_host_unavailable',
      },
    ])
    expect(errFailed.retryItems).toEqual(errFailed.failed)

    // 2. Mixed SyncApplyResult distinguishes partial completion and identifies failed + deferred retries.
    nextRestoreResult = {
      upserts: [
        { domain: 'memory', itemId: 'global:m1', status: 'applied' },
        {
          domain: 'memory',
          itemId: 'global:m2',
          status: 'deferred',
          reason: 'external_memory_backend',
        },
      ],
      deletes: [
        { domain: 'memory', itemId: 'global:extra', status: 'failed', reason: 'delete_failed' },
      ],
    }
    let partialErr: unknown = null
    try {
      await managerB.rollback(snapshotId)
    } catch (error) {
      partialErr = error
    }
    expect(partialErr).toBeInstanceOf(SyncRollbackError)
    const errPartial = partialErr as SyncRollbackError
    expect(errPartial.status).toBe('partial')
    expect(errPartial.code).toBe('sync_rollback_partial')
    expect(errPartial.snapshot?.id).toBe(snapshotId)
    expect(errPartial.appliedCount).toBe(1)
    expect(errPartial.applied).toEqual([
      { operation: 'upsert', domain: 'memory', itemId: 'global:m1' },
    ])
    expect(errPartial.failed).toEqual([
      {
        operation: 'delete',
        domain: 'memory',
        itemId: 'global:extra',
        status: 'failed',
        reason: 'delete_failed',
      },
    ])
    expect(errPartial.deferred).toEqual([
      {
        operation: 'upsert',
        domain: 'memory',
        itemId: 'global:m2',
        status: 'deferred',
        reason: 'external_memory_backend',
      },
    ])
    expect(errPartial.retryItems).toEqual([...errPartial.failed, ...errPartial.deferred])

    // 3. Passing retryItems forwards them into restoreBackupState context and succeeds when applied.
    nextRestoreResult = {
      upserts: [{ domain: 'memory', itemId: 'global:m2', status: 'applied' }],
      deletes: [{ domain: 'memory', itemId: 'global:extra', status: 'applied' }],
    }
    const rolled = await managerB.rollback(snapshotId, { retryItems: errPartial.retryItems })
    expect(rolled.id).toBe(snapshotId)
    expect(restoreCalls[restoreCalls.length - 1]?.retryItems).toEqual(errPartial.retryItems)
  })

  it('recovers backup index on corrupt index.json and blocks sync apply without data loss on unreadable index.json (#7570)', async () => {
    const dirA = await makeTempDir('kettu-backup-index-7570-a-')
    const dirB = await makeTempDir('kettu-backup-index-7570-b-')
    const vault = new FakeSyncVaultServer('kettu-cloud', { strictItemIdValidation: true })
    const keyStoreA = new InMemorySyncKeyStore()
    const keyStoreB = new InMemorySyncKeyStore()
    let clock = 1_700_900_000_000

    const adapterA = new InMemoryHostAdapter()
    const adapterB = new InMemoryHostAdapter()

    const managerA = new ConfigSyncManager({
      accountId: 'acc-7570',
      deviceId: 'dev-a',
      dataDir: dirA,
      backend: vault,
      keyStore: keyStoreA,
      adapter: adapterA,
      enabledDomains: ['commands-roles'],
      requireExecutableGate: false,
      now: () => (clock += 1_000),
    })
    const { recoveryCode } = await managerA.initializeNewKey()

    const managerB = new ConfigSyncManager({
      accountId: 'acc-7570',
      deviceId: 'dev-b',
      dataDir: dirB,
      backend: vault,
      keyStore: keyStoreB,
      adapter: adapterB,
      enabledDomains: ['commands-roles'],
      requireExecutableGate: false,
      now: () => (clock += 1_000),
    })
    await managerB.importRecoveryCode(recoveryCode)

    const setCommand = (content: string): void => {
      adapterA.commandsRoles.set('command:deploy', {
        id: 'deploy',
        kind: 'command',
        name: 'deploy',
        content,
      })
    }

    // Pull two changes onto Device B so two backups exist on disk.
    setCommand('v1')
    expect((await managerA.sync()).status).toBe('ok')
    expect((await managerB.sync()).status).toBe('ok')

    setCommand('v2')
    expect((await managerA.sync()).status).toBe('ok')
    expect((await managerB.sync()).status).toBe('ok')

    const initialBackups = await managerB.listBackups()
    expect(initialBackups.length).toBe(2)

    // 1. Corrupt backups/index.json on Device B; the next pull must rebuild the index with all 3 backups.
    const backupIndexPath = join(dirB, 'backups', 'index.json')
    await writeFile(backupIndexPath, '{', 'utf8')

    setCommand('v3')
    expect((await managerA.sync()).status).toBe('ok')
    const pull3 = await managerB.sync()
    expect(pull3.status).toBe('ok')
    expect(adapterB.commandsRoles.get('command:deploy')?.content).toBe('v3')
    const afterCorruptBackups = await managerB.listBackups()
    expect(afterCorruptBackups.map((b) => b.id)).toEqual([
      pull3.backupCreated!.id,
      ...initialBackups.map((b) => b.id),
    ])

    // 2. Replace backups/index.json with a directory (real OS EISDIR): sync must fail without advancing
    // cursor or applying the remote change, while getStatus() still resolves and surfaces the error.
    const validIndexBackup = await readFile(backupIndexPath, 'utf8')
    const cursorBeforeUnreadable = (await managerB.getStatus()).cursor
    await rm(backupIndexPath)
    await mkdir(backupIndexPath)

    setCommand('v4')
    expect((await managerA.sync()).status).toBe('ok')
    const failedPull = await managerB.sync()
    expect(failedPull.status).toBe('error')
    expect(adapterB.commandsRoles.get('command:deploy')?.content).toBe('v3')

    const statusDuringFailure = await managerB.getStatus()
    expect(statusDuringFailure.cursor).toBe(cursorBeforeUnreadable)
    expect(statusDuringFailure.backupCount).toBe(0)
    expect(statusDuringFailure.errorCode).toBe('write_failed')
    expect(statusDuringFailure.error).toContain('index.json could not be read')

    // 3. Restore valid index.json: earlier backups are still intact and the deferred pull succeeds.
    await rm(backupIndexPath, { recursive: true, force: true })
    await writeFile(backupIndexPath, validIndexBackup, 'utf8')
    const recoveredPull = await managerB.sync()
    expect(recoveredPull.status).toBe('ok')
    expect(adapterB.commandsRoles.get('command:deploy')?.content).toBe('v4')
    expect((await managerB.listBackups()).map((b) => b.id)).toEqual([
      recoveredPull.backupCreated!.id,
      ...afterCorruptBackups.map((b) => b.id),
    ])

    // Earlier backup from before index corruption remains rollback-capable.
    const secondBackup = initialBackups[0]!
    await managerB.rollback(secondBackup.id)
    expect(adapterB.commandsRoles.get('command:deploy')?.content).toBe('v1')
  })
})

describe('ConfigSyncManager syncs cleared settings (#9067)', () => {
  const FONT = 'terminal.fontFamily'

  async function setup() {
    const vault = new FakeSyncVaultServer('kettu-cloud')
    let clock = 1_709_000_000_000
    const makeDevice = async (deviceId: string, settings: Record<string, unknown>) => {
      const adapter = new InMemoryHostAdapter()
      adapter.settings = settings
      const dataDir = await makeTempDir(`kettu-sync-9067-${deviceId}-`)
      const keyStore = new InMemorySyncKeyStore()
      const start = () =>
        new ConfigSyncManager({
          accountId: 'acc-9067',
          deviceId,
          dataDir,
          keyStore,
          backend: vault,
          adapter,
          enabledDomains: ['settings'],
          now: () => (clock += 100),
        })
      const device = {
        adapter,
        manager: start(),
        statePath: join(dataDir, 'state.json'),
        restart: () => (device.manager = start()),
        terminal: () => adapter.settings.terminal as Record<string, unknown>,
        // Like the settings store, which drops the key when it is given null.
        font: () => device.terminal().fontFamily ?? undefined,
        sync: async () => {
          const result = await device.manager.sync()
          expect(result.error).toBeUndefined()
          expect(result.status).toBe('ok')
          return result
        },
      }
      return device
    }
    const terminal = (fontFamily?: string) => ({
      terminal: { fontSize: 12, ...(fontFamily ? { fontFamily } : {}) },
    })
    const pairKey = async (
      from: Awaited<ReturnType<typeof makeDevice>>,
      to: Awaited<ReturnType<typeof makeDevice>>,
      deviceId: string,
    ) => to.manager.acceptKeyHandoff(await from.manager.createKeyHandoff(deviceId))
    return { vault, makeDevice, terminal, pairKey }
  }

  async function syncedPair(font?: string) {
    const { makeDevice, terminal, pairKey, vault } = await setup()
    const a = await makeDevice('dev_a', { ...terminal(font), general: { defaultAgent: 'codex' } })
    const b = await makeDevice('dev_b', { ...terminal(), general: { defaultAgent: 'codex' } })
    await a.manager.initializeNewKey()
    await a.sync()
    await pairKey(a, b, 'dev_b')
    await b.sync()
    await a.sync()
    expect(b.font()).toBe(font)
    return { a, b, vault, makeDevice, terminal, pairKey }
  }

  it('clears the setting on the other device, and takes it again once it is set', async () => {
    const { a, b } = await syncedPair('Menlo')
    delete a.terminal().fontFamily
    expect((await a.sync()).pushed).toBe(1)
    await b.sync()
    expect(b.font()).toBeUndefined()
    expect((await b.sync()).pushed).toBe(0)
    expect((await a.sync()).pushed).toBe(0)

    b.terminal().fontFamily = 'Fira Code'
    await b.sync()
    await a.sync()
    expect(a.font()).toBe('Fira Code')
    expect(b.font()).toBe('Fira Code')
  })

  it('marks nothing as cleared for a setting that was never set', async () => {
    const { a, b } = await syncedPair()
    await a.sync()
    await b.sync()
    for (const device of [a, b]) {
      expect(await readFile(device.statePath, 'utf8')).not.toContain(FONT)
    }
  })

  it('leaves the other device alone when the value only makes sense here', async () => {
    const { a, b } = await syncedPair('Menlo')
    a.adapter.settings.general = { defaultAgent: 'codex~work' }
    expect((await a.sync()).pushed).toBe(0)
    await b.sync()
    expect(b.adapter.settings.general).toEqual({ defaultAgent: 'codex' })
    expect(a.adapter.settings.general).toEqual({ defaultAgent: 'codex~work' })
  })

  it('keeps settings of a newer version that this one does not know', async () => {
    const { a } = await syncedPair('Menlo')
    const state = JSON.parse(await readFile(a.statePath, 'utf8'))
    const unknown = { value: 'x', lamport: 1, updatedAt: 1, deviceId: 'dev_new' }
    state.settingsGroups.terminal.fields['terminal.fromTheFuture'] = unknown
    await writeFile(a.statePath, JSON.stringify(state))
    a.restart()
    delete a.terminal().fontFamily
    await a.sync()
    const after = JSON.parse(await readFile(a.statePath, 'utf8'))
    expect(after.settingsGroups.terminal.fields['terminal.fromTheFuture']).toEqual(unknown)
    expect(after.settingsGroups.terminal.fields[FONT].value).toBeNull()
  })

  it('keeps a value that was never synced when the cloud holds a clear', async () => {
    const { a, makeDevice, terminal, pairKey } = await syncedPair('Menlo')
    delete a.terminal().fontFamily
    await a.sync()

    // Once on a first sync, once when the settings were tracked before they met the cloud's.
    for (const deviceId of ['dev_c', 'dev_d']) {
      const joining = await makeDevice(deviceId, terminal('Fira Code'))
      if (deviceId === 'dev_d') {
        delete a.terminal().fontFamily
        await a.sync()
        joining.manager.updateDomainConfig([], {
          botPersonas: false,
          routines: false,
          sshBookmarks: false,
          modelProviders: false,
        })
      }
      await pairKey(a, joining, deviceId)
      await joining.sync()
      if (deviceId === 'dev_d') {
        joining.manager.updateDomainConfig(['settings'], {
          botPersonas: false,
          routines: false,
          sshBookmarks: false,
          modelProviders: false,
        })
        await joining.sync()
      }
      expect(joining.font()).toBe('Fira Code')
      await a.sync()
      expect(a.font()).toBe('Fira Code')
    }
  })
})

describe('ConfigSyncManager syncs cleared start modes (#9189)', () => {
  /** Devices with the app's own settings store and adapter, which apply start modes one by one. */
  async function setup() {
    const vault = new FakeSyncVaultServer('kettu-cloud')
    let clock = 1_710_000_000_000
    const makeDevice = async (deviceId: string) => {
      const dir = await makeTempDir(`kettu-sync-9189-${deviceId}-`)
      const settings = await SettingsStore.load(dir)
      const statePath = join(dir, 'sync', 'state.json')
      const start = () =>
        new ConfigSyncManager({
          accountId: 'acc-9189',
          deviceId,
          dataDir: join(dir, 'sync'),
          keyStore,
          backend: vault,
          adapter: new DesktopLocalSyncAdapter({ userDataPath: dir, settings }),
          enabledDomains: ['settings'],
          now: () => (clock += 100),
        })
      const keyStore = new InMemorySyncKeyStore()
      const device = {
        manager: start(),
        statePath,
        restart: () => (device.manager = start()),
        set: (startModes: Record<string, string | null>) => settings.update({ startModes }),
        modes: () => settings.get().startModes,
        sync: async () => {
          const result = await device.manager.sync()
          expect(result.error).toBeUndefined()
          expect(result.status).toBe('ok')
          return result
        },
      }
      return device
    }
    const a = await makeDevice('dev_a')
    const b = await makeDevice('dev_b')
    await a.manager.initializeNewKey()
    await b.manager.acceptKeyHandoff(await a.manager.createKeyHandoff('dev_b'))
    return { a, b, vault }
  }

  async function syncedPair() {
    const pair = await setup()
    pair.a.set({ 'claude-code': 'plan', codex: 'read-only' })
    await pair.a.sync()
    await pair.b.sync()
    await pair.a.sync()
    expect(pair.b.modes()).toEqual({ 'claude-code': 'plan', codex: 'read-only' })
    return pair
  }

  it('clears the mode on the other device, which does not send it back', async () => {
    const { a, b } = await syncedPair()
    b.set({ 'codex~work': 'read-only' })
    a.set({ 'claude-code': null })
    await a.sync()
    await b.sync()
    expect(b.modes()).toEqual({ codex: 'read-only', 'codex~work': 'read-only' })

    expect((await b.sync()).pushed).toBe(0)
    expect((await a.sync()).pushed).toBe(0)
    expect(a.modes()).toEqual({ codex: 'read-only' })
  })

  it.each([false, true])(
    'takes back a mode the other device changed meanwhile, which syncs first: %s',
    async (isFirst) => {
      const { a, b } = await syncedPair()
      a.set({ codex: null })
      b.set({ codex: 'full-access', grok: 'plan' })
      const order = isFirst ? [b, a] : [a, b]
      for (const each of [...order, ...order]) expect((await each.sync()).conflicts).toEqual([])
      for (const each of [a, b]) {
        expect(each.modes()).toEqual({ 'claude-code': 'plan', grok: 'plan' })
        expect((await each.sync()).pushed).toBe(0)
      }
    },
  )

  it('clears a mode synced before the ids of synced items were kept', async () => {
    const { a, b } = await syncedPair()
    const state = JSON.parse(await readFile(b.statePath, 'utf8'))
    for (const group of Object.values<Record<string, unknown>>(state.settingsGroups)) {
      delete group.syncedItems
    }
    await writeFile(b.statePath, JSON.stringify(state))
    b.restart()
    a.set({ 'claude-code': null })
    await a.sync()
    await b.sync()
    expect(b.modes()).toEqual({ codex: 'read-only' })
  })

  it('keeps modes that were never synced, on a first sync and later', async () => {
    const { a, b } = await setup()
    a.set({ codex: 'read-only' })
    b.set({ 'claude-code': 'plan' })
    await a.sync()
    await b.sync()
    expect(b.modes()).toEqual({ 'claude-code': 'plan', codex: 'read-only' })
    await b.sync()
    await a.sync()
    expect(a.modes()).toEqual({ 'claude-code': 'plan', codex: 'read-only' })

    // Set on B while A's later changes win over B's whole value.
    b.set({ grok: 'plan' })
    a.set({ codex: null })
    await a.sync()
    a.set({ 'claude-code': 'acceptEdits' })
    await a.sync()
    await b.sync()
    expect(b.modes()).toEqual({ 'claude-code': 'acceptEdits', grok: 'plan' })
    await b.sync()
    await a.sync()
    expect(a.modes()).toEqual({ 'claude-code': 'acceptEdits', grok: 'plan' })
  })

  it('clears a mode set since the backup that is restored', async () => {
    const { a, b } = await syncedPair()
    a.set({ codex: 'auto' })
    await a.sync()
    await b.sync()
    const [backup] = await b.manager.listBackups()
    b.set({ grok: 'full-access' })
    await b.manager.rollback(backup!.id)
    expect(b.modes()).toEqual({ 'claude-code': 'plan', codex: 'read-only' })
  })

  it('clears the mode when the change is first met by an upload', async () => {
    const { a, b, vault } = await syncedPair()
    // A's clear lands after B listed the changes, so B's upload runs into it.
    b.set({ grok: 'plan' })
    const list = vault.list.bind(vault)
    vi.spyOn(vault, 'list').mockImplementationOnce(async (params) => {
      const before = await list(params)
      a.set({ 'claude-code': null })
      await a.sync()
      a.set({ codex: 'auto' })
      await a.sync()
      return before
    })
    await b.sync()
    expect(b.modes()).toEqual({ codex: 'auto', grok: 'plan' })
    await b.sync()
    await a.sync()
    expect(a.modes()).toEqual({ codex: 'auto', grok: 'plan' })
  })
})

describe('ConfigSyncManager syncs a part that an update adds to a setting', () => {
  /** The version before refuses the part, so that computer only keeps what the cloud has of it. */
  class AdapterBefore extends DesktopLocalSyncAdapter {
    override settingHere(key: string, value: unknown): unknown {
      return key === 'idleSessions.compact' ? undefined : super.settingHere(key, value)
    }
  }

  it('takes what the cloud sent before the update, and sends nothing back', async () => {
    const vault = new FakeSyncVaultServer('kettu-cloud')
    let clock = 1_712_000_000_000
    const makeDevice = async (deviceId: string) => {
      const dir = await makeTempDir(`kettu-sync-part-${deviceId}-`)
      const keyStore = new InMemorySyncKeyStore()
      /** Starts the app over the same folder. */
      return async (Adapter = DesktopLocalSyncAdapter) => {
        const settings = await SettingsStore.load(dir)
        const manager = new ConfigSyncManager({
          accountId: 'acc-part',
          deviceId,
          dataDir: join(dir, 'sync'),
          keyStore,
          backend: vault,
          adapter: new Adapter({ userDataPath: dir, settings }),
          enabledDomains: ['settings'],
          now: () => (clock += 100),
        })
        const sync = async () => {
          const result = await manager.sync()
          expect(result.error).toBeUndefined()
          expect(result.status).toBe('ok')
          return result
        }
        return { manager, settings, sync, idle: () => settings.get().idleSessions }
      }
    }
    const a = await (await makeDevice('dev_a'))()
    await a.manager.initializeNewKey()
    a.settings.update({ idleSessions: { compact: true } })
    await a.sync()

    const startB = await makeDevice('dev_b')
    const before = await startB(AdapterBefore)
    await before.manager.acceptKeyHandoff(await a.manager.createKeyHandoff('dev_b'))
    before.settings.update({ idleSessions: { inView: 60 } })
    await before.sync()
    expect(before.idle()).toMatchObject({ inView: 60, compact: false })
    await before.settings.flush()

    const updated = await startB()
    expect((await updated.sync()).pushed).toBe(0)
    expect(updated.idle()).toMatchObject({ inView: 60, compact: true })
    for (const each of [a, updated, a]) expect((await each.sync()).pushed).toBe(0)
    expect(a.idle()).toMatchObject({ inView: 60, compact: true })
  })
})

describe('ConfigSyncManager keeps variables of added agents on their device (#9300)', () => {
  type AgentEnv = Record<string, Record<string, string>>

  async function pair() {
    const vault = new FakeSyncVaultServer('kettu-cloud')
    let clock = 1_712_000_000_000
    const makeDevice = async (deviceId: string) => {
      const dir = await makeTempDir(`kettu-sync-9300-${deviceId}-`)
      const settings = await SettingsStore.load(dir)
      const keyStore = new InMemorySyncKeyStore()
      const env: AgentEnv = {}
      const adapter = new DesktopLocalSyncAdapter({
        userDataPath: dir,
        settings,
        marketKeys: {
          isReadOnly: () => false,
          contentsForHost: () => ({
            values: {},
            oauth: {},
            agentEnv: structuredClone(env),
            pluginSecrets: {},
          }),
          applySyncSecrets: async (patch) => {
            for (const [id, values] of Object.entries(patch.agentEnv ?? {})) {
              if (values === null) delete env[id]
              else env[id] = values
            }
          },
        },
      })
      const start = () =>
        new ConfigSyncManager({
          accountId: 'acc-9300',
          deviceId,
          dataDir: join(dir, 'sync'),
          keyStore,
          backend: vault,
          adapter,
          enabledDomains: ['secrets'],
          now: () => (clock += 100),
        })
      const device = {
        manager: start(),
        adapter,
        keyStore,
        env,
        statePath: join(dir, 'sync', 'state.json'),
        restart: () => (device.manager = start()),
        sync: async () => {
          const result = await device.manager.sync()
          expect(result.error).toBeUndefined()
          expect(result.status).toBe('ok')
          expect(result.conflicts).toEqual([])
          return result
        },
      }
      return device
    }
    const a = await makeDevice('dev_a')
    const b = await makeDevice('dev_b')
    await a.manager.initializeNewKey()
    await b.manager.acceptKeyHandoff(await a.manager.createKeyHandoff('dev_b'))
    return { a, b, vault }
  }

  const WORK = 'agent-env:codex~work'
  const wireId = encodeSyncItemId(WORK)

  it('neither sends them nor takes a change or a clear of the same id', async () => {
    const { a, b, vault } = await pair()
    a.env.codex = { REGION: 'one' }
    a.env['codex~work'] = { REGION: 'a-work' }
    await a.sync()
    await b.sync()
    expect(b.env).toEqual({ codex: { REGION: 'one' } })
    expect(vault.store.has(`secrets\0${wireId}`)).toBe(false)

    b.env['codex~work'] = { REGION: 'b-work' }
    await b.sync()
    await a.sync()
    expect(a.env['codex~work']).toEqual({ REGION: 'a-work' })

    delete b.env['codex~work']
    b.env.codex = { REGION: 'two' }
    await b.sync()
    await a.sync()
    expect(a.env).toEqual({ codex: { REGION: 'two' }, 'codex~work': { REGION: 'a-work' } })

    // The default agent's own still clear everywhere.
    delete a.env.codex
    await a.sync()
    await b.sync()
    expect(b.env).toEqual({})
  })

  it('leaves alone what an earlier version uploaded, and what it still changes there', async () => {
    const { a, b, vault } = await pair()
    a.env.codex = { REGION: 'one' }
    await a.sync()
    await b.sync()

    const { masterKey } = (await a.keyStore.loadKey('acc-9300'))!
    const value: PortableSecretItem = {
      kind: 'agent_env',
      agentId: 'codex~work',
      env: { REGION: 'cloud' },
    }
    const upload = async (lamport: number) => {
      const { ciphertext } = encryptSyncJson({
        masterKey,
        accountId: 'acc-9300',
        domain: 'secrets',
        schemaVersion: CONFIG_SYNC_SCHEMA_VERSION,
        itemId: wireId,
        vaultGeneration: vault.vaultGeneration,
        payload: {
          kind: 'collection_item',
          itemId: WORK,
          value,
          lamport,
          updatedAt: 1_712_000_000_000 + lamport,
          deviceId: 'dev_old',
          baseChecksum: null,
        },
      })
      const put = await vault.put({
        domain: 'secrets',
        itemId: wireId,
        schemaVersion: CONFIG_SYNC_SCHEMA_VERSION,
        vaultGeneration: vault.vaultGeneration,
        ciphertext,
        deviceId: 'dev_old',
      })
      if (!put.ok) throw new Error(put.reason)
      return put
    }
    const put = await upload(50)
    // Both devices have synced it, as the earlier version recorded that.
    for (const device of [a, b]) {
      device.env['codex~work'] = { REGION: `${device === a ? 'a' : 'b'}-work` }
      const state = JSON.parse(await readFile(device.statePath, 'utf8'))
      const [key, entry] = Object.entries<Record<string, unknown>>(state.items).find(([each]) =>
        each.includes('agent-env:codex'),
      )!
      state.items[key.replace('agent-env:codex', WORK)] = {
        ...entry,
        etag: put.etag,
        revision: put.revision,
        remoteItemId: wireId,
        record: { ...(entry.record as object), itemId: WORK },
      }
      state.cursor = put.revision
      await writeFile(device.statePath, JSON.stringify(state))
      device.restart()
    }
    const stored = () => vault.store.get(`secrets\0${wireId}`)

    expect((await a.sync()).deleted).toBe(0)
    delete a.env['codex~work']
    expect((await a.sync()).deleted).toBe(0)
    expect(stored()).toMatchObject({ deleted: false, revision: put.revision })
    await b.sync()
    expect(b.env['codex~work']).toEqual({ REGION: 'b-work' })

    await upload(60)
    await a.sync()
    await b.sync()
    expect(a.env['codex~work']).toBeUndefined()
    expect(b.env['codex~work']).toEqual({ REGION: 'b-work' })

    await vault.delete({
      domain: 'secrets',
      itemId: wireId,
      vaultGeneration: vault.vaultGeneration,
    })
    await b.sync()
    expect(b.env['codex~work']).toEqual({ REGION: 'b-work' })

    // A conflict kept from before is settled through the adapter, which takes neither side.
    await b.adapter.applyRemoteChanges({
      settings: {},
      upserts: [{ domain: 'secrets', itemId: WORK, value }],
      deletes: [],
    })
    await b.adapter.applyRemoteChanges({
      settings: {},
      upserts: [],
      deletes: [{ domain: 'secrets', itemId: WORK }],
    })
    expect(b.env['codex~work']).toEqual({ REGION: 'b-work' })
  })
})

describe('ConfigSyncManager keeps what belongs to added agents (#9200)', () => {
  const MODELS = { codex: ['gpt-a'], 'claude-code': ['glm-a'] }
  const TIERS = { 'codex:gpt-a': 'fast', 'claude-code:glm-a': 'strong' } as const

  /** What 0.1.95 and earlier do: the cloud's value replaces the whole setting. */
  class OldAdapter extends DesktopLocalSyncAdapter {
    constructor(private readonly own: ConstructorParameters<typeof DesktopLocalSyncAdapter>[0]) {
      super(own)
    }

    override async applyRemoteChanges(batch: SyncApplyBatch) {
      const result = await super.applyRemoteChanges(batch)
      const workflow = Object.fromEntries(
        (['customModels', 'customModelTiers'] as const)
          .filter((field) => Object.hasOwn(batch.settings, `workflow.${field}`))
          .map((field) => [field, batch.settings[`workflow.${field}`]]),
      )
      if (Object.keys(workflow).length > 0) this.own.settings.update({ workflow })
      return result
    }
  }

  async function syncedPair(options: { oldB?: boolean } = {}) {
    const vault = new FakeSyncVaultServer('kettu-cloud')
    let clock = 1_711_000_000_000
    const makeDevice = async (deviceId: string, old = false) => {
      const dir = await makeTempDir(`kettu-sync-9200-${deviceId}-`)
      const settings = await SettingsStore.load(dir)
      const Adapter = old ? OldAdapter : DesktopLocalSyncAdapter
      const manager = new ConfigSyncManager({
        accountId: 'acc-9200',
        deviceId,
        dataDir: join(dir, 'sync'),
        keyStore: new InMemorySyncKeyStore(),
        backend: vault,
        adapter: new Adapter({ userDataPath: dir, settings }),
        enabledDomains: ['settings', 'mcp', 'skills'],
        now: () => (clock += 100),
      })
      return {
        manager,
        settings,
        workflow: () => settings.get().workflow,
        // Adds an agent's items, or replaces those of the agents given.
        set: (models: Record<string, string[]>, tiers: Record<string, CustomModelTier>) =>
          settings.update({ workflow: { customModels: models, customModelTiers: tiers } }),
        sync: async () => {
          const result = await manager.sync()
          expect(result.error).toBeUndefined()
          expect(result.status).toBe('ok')
          return result
        },
      }
    }
    const a = await makeDevice('dev_a')
    const b = await makeDevice('dev_b', options.oldB)
    await a.manager.initializeNewKey()
    await b.manager.acceptKeyHandoff(await a.manager.createKeyHandoff('dev_b'))
    a.set({ ...MODELS }, { ...TIERS })
    await a.sync()
    await b.sync()
    await a.sync()
    expect(b.workflow().customModels).toEqual(MODELS)
    expect(b.workflow().customModelTiers).toEqual(TIERS)
    return { a, b }
  }

  // Both devices have an added agent of the same id, and one of their own.
  const ownItems = (name: string) => ({
    models: { 'codex~work': [`${name}-work`], [`codex~${name}`]: [`${name}-only`] },
    tiers: {
      [`codex~work:${name}-work`]: 'balanced',
      [`codex~${name}:${name}-only`]: 'fast',
    } as Record<string, CustomModelTier>,
  })

  it.each([
    ['from A to B', false],
    ['from B to A', true],
  ])('takes changes and clears but keeps its own items, %s', async (_, reversed) => {
    const { a, b } = await syncedPair()
    const [from, to] = reversed ? [b, a] : [a, b]
    const mine = ownItems('from')
    const theirs = ownItems('to')
    from.set({ ...MODELS, ...mine.models }, { ...TIERS, ...mine.tiers })
    to.set({ ...MODELS, ...theirs.models }, { ...TIERS, ...theirs.tiers })
    expect((await from.sync()).pushed).toBe(0)
    expect((await to.sync()).pushed).toBe(0)

    const settled = async (
      models: Record<string, string[]>,
      tiers: Record<string, CustomModelTier>,
    ) => {
      from.set({ ...models, ...mine.models }, { ...tiers, ...mine.tiers })
      await from.sync()
      await to.sync()
      expect((await to.sync()).pushed).toBe(0)
      expect((await from.sync()).pushed).toBe(0)
      expect(to.workflow().customModels).toEqual({ ...models, ...theirs.models })
      expect(to.workflow().customModelTiers).toEqual({ ...tiers, ...theirs.tiers })
      expect(from.workflow().customModels).toEqual({ ...models, ...mine.models })
      expect(from.workflow().customModelTiers).toEqual({ ...tiers, ...mine.tiers })
    }
    // A change that also drops one agent, then a clear of all that syncs.
    await settled({ codex: ['gpt-a', 'gpt-b'] }, { 'codex:gpt-b': 'strong' })
    await settled({}, {})
  })

  it('keeps its own items beside a device that still replaces the whole setting', async () => {
    const { a, b } = await syncedPair({ oldB: true })
    const mine = ownItems('new')
    const old = ownItems('old')
    a.set({ ...MODELS, ...mine.models }, { ...TIERS, ...mine.tiers })
    b.set({ codex: ['gpt-b'], ...old.models }, { ...old.tiers })
    await b.sync()
    await a.sync()
    expect(a.workflow().customModels).toEqual({ codex: ['gpt-b'], ...mine.models })
    expect(a.workflow().customModelTiers).toEqual(mine.tiers)

    // The old device still loses its own, which must not reach this one.
    a.set({ codex: ['gpt-c'], ...mine.models }, { ...mine.tiers })
    await a.sync()
    await b.sync()
    expect(b.workflow().customModels).toEqual({ codex: ['gpt-c'] })
    expect((await b.sync()).pushed).toBe(0)
    b.set({}, {})
    await b.sync()
    await a.sync()
    expect(a.workflow().customModels).toEqual(mine.models)
    expect(a.workflow().customModelTiers).toEqual(mine.tiers)
  })

  it('keeps added agents in the agent lists of MCP servers and skills', async () => {
    const { a, b } = await syncedPair()
    const server = (agents: MarketServer['agents']): MarketServer => ({
      id: 'manual:7f3b1a52-6c1e-4b7e-9d43-2f5a8c0e9200',
      name: 'docs',
      title: 'Docs',
      source: 'manual',
      version: null,
      spec: {
        type: 'http',
        transport: 'streamable-http',
        url: 'https://docs.example.com/mcp',
        headers: [],
      },
      agents,
      on: true,
    })
    const skill = (agents: MarketSkill['agents']): MarketSkill => ({
      id: 'github:owner/repo',
      name: 'review',
      description: 'Reviews',
      source: 'github',
      origin: 'https://github.com/owner/repo',
      version: null,
      agents,
      on: true,
    })
    const set = (device: typeof a, agents: AgentId[]) =>
      device.settings.update({
        mcp: { kettu: { off: agents } },
        marketplace: { mcp: [server(agents)], skills: [skill(agents)] },
      })
    const lists = (device: typeof a) => {
      const { mcp, marketplace } = device.settings.get()
      return [mcp.kettu.off, marketplace.mcp[0]?.agents, marketplace.skills[0]?.agents]
    }
    const all = (agents: AgentId[]) => [agents, agents, agents]

    set(a, ['codex'])
    await a.sync()
    await b.sync()
    expect(lists(b)).toEqual(all(['codex']))

    set(b, ['codex', 'codex~work'])
    expect((await b.sync()).pushed).toBe(0)
    set(a, ['claude-code', 'codex~home'])
    await a.sync()
    await b.sync()
    expect(lists(b)).toEqual(all(['claude-code', 'codex~work']))

    set(b, ['codex~work'])
    await b.sync()
    await a.sync()
    expect(lists(a)).toEqual(all(['codex~home']))
    expect((await a.sync()).pushed).toBe(0)
  })
})

describe('ConfigSyncManager never loses items that were not synced (#9136, #9137)', () => {
  const COMMAND = 'command:deploy'
  const PROVIDER = 'model-provider:openai'
  const PROVIDER_KEY = 'provider-key:openai'

  /** Refuses `If-Match` on a deleted item, and lets a test act just before an upload arrives. */
  class RacingVault extends FakeSyncVaultServer {
    beforePut: (() => Promise<void>) | null = null

    override async put(params: Parameters<FakeSyncVaultServer['put']>[0]): Promise<SyncPutResult> {
      const race = this.beforePut
      this.beforePut = null
      await race?.()
      const existing = this.store.get(`${params.domain}\0${params.itemId}`)
      if (params.ifMatch && existing?.deleted) {
        return { ok: false, reason: 'etag_mismatch', currentEtag: existing.etag }
      }
      return super.put(params)
    }

    remove(domain: ConfigSyncDomain, itemId: string): Promise<SyncDeleteResult> {
      return this.delete({
        domain,
        itemId: encodeSyncItemId(itemId),
        vaultGeneration: this.vaultGeneration,
      })
    }

    stored(domain: ConfigSyncDomain, itemId: string) {
      return this.store.get(`${domain}\0${encodeSyncItemId(itemId)}`)
    }
  }

  function setup() {
    const vault = new RacingVault('kettu-cloud')
    let clock = 1_709_000_000_000
    let recoveryCode: string | null = null
    const device = async (
      deviceId: string,
      enabledDomains: ConfigSyncDomain[] = ['commands-roles', 'optional', 'secrets'],
      optionalDomains: Partial<SyncOptionalDomains> = { modelProviders: true },
    ) => {
      const adapter = new InMemoryHostAdapter()
      const keyStore = new InMemorySyncKeyStore()
      const dataDir = await makeTempDir(`kettu-sync-9136-${deviceId}-`)
      const open = () =>
        new ConfigSyncManager({
          accountId: 'acc-9136',
          deviceId,
          dataDir,
          keyStore,
          backend: vault,
          adapter,
          enabledDomains,
          optionalDomains,
          requireExecutableGate: false,
          now: () => (clock += 100),
        })
      const manager = open()
      if (recoveryCode === null) recoveryCode = (await manager.initializeNewKey()).recoveryCode
      else await manager.importRecoveryCode(recoveryCode)
      return {
        adapter,
        keyStore,
        manager,
        /** The app started again over the same folder. */
        open,
        statePath: join(dataDir, 'state.json'),
        write: (content: string) =>
          adapter.commandsRoles.set(COMMAND, {
            id: 'deploy',
            kind: 'command',
            name: 'deploy',
            content,
          }),
        read: () => adapter.commandsRoles.get(COMMAND)?.content,
        addProvider: (url: string, apiKey?: string) => {
          adapter.modelProviders.set('openai', makeProvider(url))
          if (apiKey) adapter.secretsVault = { providerKeys: { openai: apiKey } }
        },
        keys: () => adapter.secretsVault?.providerKeys ?? {},
        deletes: () => adapter.appliedBatches.flatMap((batch) => batch.deletes),
        sync: async () => {
          const result = await manager.sync()
          expect(result.error).toBeUndefined()
          expect(result.status).toBe('ok')
          return result
        },
      }
    }
    const wait = (ms: number): void => {
      clock += ms
    }
    return { vault, device, wait }
  }

  /** Another computer's earlier version sends an item back without the fields it does not know. */
  async function sendBackWithout(
    from: { keyStore: InMemorySyncKeyStore },
    vault: RacingVault,
    domain: ConfigSyncDomain,
    logicalId: string,
    unknown: readonly string[],
    change?: (value: Record<string, unknown>) => void,
  ): Promise<void> {
    const { masterKey } = (await from.keyStore.loadKey('acc-9136'))!
    const stored = vault.stored(domain, logicalId)!
    const { schemaVersion, itemId } = stored
    const at = { masterKey, accountId: 'acc-9136', domain, schemaVersion, itemId }
    const payload = decryptSyncJson<{
      value: Record<string, unknown>
      laterFields: Record<string, unknown>
      lamport: number
    }>({ ...at, ciphertext: stored.ciphertext! })
    for (const field of unknown) {
      expect(payload.value).not.toHaveProperty(field)
      expect(payload.laterFields).toHaveProperty(field)
      delete payload.laterFields[field]
    }
    change?.(payload.value)
    const { vaultGeneration } = vault
    const { ciphertext } = encryptSyncJson({
      ...at,
      vaultGeneration,
      payload: { ...payload, lamport: payload.lamport + 1, deviceId: 'dev_old' },
    })
    const put = await vault.put({
      domain,
      itemId,
      schemaVersion,
      vaultGeneration,
      ciphertext,
      deviceId: 'dev_old',
      ifMatch: stored.etag,
    })
    expect(put.ok).toBe(true)
  }

  function makeProvider(url: string): ModelProvider {
    return {
      id: 'openai',
      name: 'OpenAI',
      icon: 'openai',
      kind: 'preset',
      presetId: 'openai',
      followPresetUpdates: true,
      endpoints: { chat: url },
      authKind: 'bearer',
      headers: {},
      currency: null,
      budget: null,
      models: [],
    } as unknown as ModelProvider
  }

  it('keeps a local item on the first sync when the cloud holds its deletion', async () => {
    const { vault, device } = setup()
    const a = await device('dev_a')
    const b = await device('dev_b')
    a.write('from A')
    await a.sync()
    a.adapter.commandsRoles.clear()
    await a.sync()
    expect(vault.stored('commands-roles', COMMAND)?.deleted).toBe(true)

    b.write('from B')
    const first = await b.sync()
    expect(b.read()).toBe('from B')
    expect(b.deletes()).toEqual([])
    expect(first.conflicts).toHaveLength(1)
    expect(first.conflicts[0]).toMatchObject({
      itemId: COMMAND,
      localValue: { content: 'from B' },
      remoteValue: null,
      remoteChecksum: 'deleted',
    })

    // It waits for the user, and keeping it uploads it again.
    await b.sync()
    expect(b.read()).toBe('from B')
    expect(await b.manager.listConflicts()).toHaveLength(1)
    await b.manager.resolveConflict(first.conflicts[0]!.id, 'local')
    await b.sync()
    expect(vault.stored('commands-roles', COMMAND)?.deleted).toBe(false)
    expect(b.read()).toBe('from B')
  })

  it('keeps a conflict open while the deletion that settles it cannot be made here', async () => {
    const { device } = setup()
    const a = await device('dev_a')
    const b = await device('dev_b')
    a.write('from A')
    await a.sync()
    a.adapter.commandsRoles.clear()
    await a.sync()
    b.write('from B')
    const [conflict] = (await b.sync()).conflicts

    b.adapter.failDeletes = true
    await expect(b.manager.resolveConflict(conflict!.id, 'remote')).rejects.toMatchObject({
      code: 'write_failed',
    })
    expect(await b.manager.listConflicts()).toHaveLength(1)
    expect(b.read()).toBe('from B')

    b.adapter.failDeletes = false
    await b.manager.resolveConflict(conflict!.id, 'remote')
    expect(await b.manager.listConflicts()).toEqual([])
    await b.sync()
    expect(b.read()).toBeUndefined()
  })

  it('keeps an item created after the last sync when the cloud deleted its namesake', async () => {
    const { device } = setup()
    const a = await device('dev_a')
    const b = await device('dev_b')
    await a.sync()
    await b.sync()
    a.write('from A')
    await a.sync()
    a.adapter.commandsRoles.clear()
    await a.sync()

    b.write('from B')
    const result = await b.sync()
    expect(b.read()).toBe('from B')
    expect(b.deletes()).toEqual([])
    expect(result.conflicts).toHaveLength(1)
  })

  it('keeps items of a kind whose sync was turned on later', async () => {
    const { device } = setup()
    const a = await device('dev_a')
    const b = await device('dev_b', ['themes'])
    a.write('from A')
    await a.sync()
    a.adapter.commandsRoles.clear()
    await a.sync()

    b.write('from B')
    await b.sync()
    b.manager.updateDomainConfig(['themes', 'commands-roles'], {
      botPersonas: false,
      routines: false,
      sshBookmarks: false,
      modelProviders: false,
    })
    const result = await b.sync()
    expect(b.read()).toBe('from B')
    expect(b.deletes()).toEqual([])
    expect(result.conflicts).toHaveLength(1)
  })

  it('leaves an item alone that is only on disk because it cannot be synced', async () => {
    const { device } = setup()
    const a = await device('dev_a')
    const deleted = await device('dev_b')
    const live = await device('dev_c')
    const unsyncable =
      '-----BEGIN PRIVATE KEY-----\nMIIEvQIBADANBgkqhkiG9w0BAQ==\n-----END PRIVATE KEY-----'

    a.write('from A')
    await a.sync()
    live.write(unsyncable)
    await live.sync()
    await live.sync()
    expect(live.read()).toBe(unsyncable)

    a.adapter.commandsRoles.clear()
    await a.sync()
    deleted.write(unsyncable)
    await deleted.sync()
    await deleted.sync()
    await live.sync()
    expect(deleted.read()).toBe(unsyncable)
    expect(deleted.deletes()).toEqual([])
    expect(live.read()).toBe(unsyncable)
    expect(live.deletes()).toEqual([])
  })

  it('keeps an unsynced model provider and its key when the cloud holds a deletion', async () => {
    const { device } = setup()
    const a = await device('dev_a')
    const b = await device('dev_b')
    a.addProvider('https://a.example.com/v1', 'key-a-000000000001')
    await a.sync()
    a.adapter.modelProviders.clear()
    a.adapter.secretsVault = {}
    await a.sync()

    b.addProvider('https://b.example.com/v1', 'key-b-000000000001')
    const result = await b.sync()
    await b.sync()
    expect([...b.adapter.modelProviders.keys()]).toEqual(['openai'])
    expect(b.keys()).toEqual({ openai: 'key-b-000000000001' })
    expect(b.deletes()).toEqual([])
    expect(result.conflicts.map((c) => c.itemId).sort()).toEqual([PROVIDER, PROVIDER_KEY])
  })

  it('still deletes items that were synced and not changed', async () => {
    const { device } = setup()
    const a = await device('dev_a')
    const b = await device('dev_b')
    a.write('shared')
    a.addProvider('https://a.example.com/v1', 'key-a-000000000001')
    await a.sync()
    await b.sync()
    expect(b.read()).toBe('shared')
    expect(b.keys()).toEqual({ openai: 'key-a-000000000001' })

    a.adapter.commandsRoles.clear()
    a.adapter.modelProviders.clear()
    a.adapter.secretsVault = {}
    await a.sync()
    const result = await b.sync()
    expect(result.conflicts).toEqual([])
    expect(b.read()).toBeUndefined()
    expect(b.adapter.modelProviders.size).toBe(0)
    expect(b.keys()).toEqual({})
  })

  it('asks before a deleted provider takes a key along that was never synced', async () => {
    const { device } = setup()
    const a = await device('dev_a', ['optional'])
    const b = await device('dev_b', ['optional'])
    a.addProvider('https://a.example.com/v1')
    await a.sync()
    await b.sync()
    b.adapter.secretsVault = { providerKeys: { openai: 'key-b-000000000001' } }
    await b.sync()

    a.adapter.modelProviders.clear()
    await a.sync()
    const result = await b.sync()
    expect(b.keys()).toEqual({ openai: 'key-b-000000000001' })
    expect(b.adapter.modelProviders.has('openai')).toBe(true)
    expect(result.conflicts.map((c) => c.itemId)).toEqual([PROVIDER])
  })

  it('asks before a deleted MCP server takes values along that were never synced', async () => {
    const { device } = setup()
    const a = await device('dev_a', ['mcp'])
    const b = await device('dev_b', ['mcp'])
    const values = { docs: { TOKEN: 'token-b-000000000001' } }
    a.adapter.mcpServers.set('server:docs', {
      id: 'docs',
      name: 'docs',
      title: 'Docs',
      source: 'manual',
      version: null,
      spec: {
        type: 'http',
        transport: 'streamable-http',
        url: 'https://docs.example.com/mcp',
        headers: [],
      },
      agents: 'all',
      on: true,
    })
    await a.sync()
    await b.sync()
    b.adapter.secretsVault = { mcpValues: values }
    await b.sync()

    a.adapter.mcpServers.clear()
    await a.sync()
    const result = await b.sync()
    expect(b.adapter.mcpServers.has('server:docs')).toBe(true)
    expect(b.adapter.secretsVault?.mcpValues).toEqual(values)
    expect(result.conflicts.map((c) => c.itemId)).toEqual(['server:docs'])
  })

  it('asks instead of overwriting a different local item on the first sync', async () => {
    const { vault, device } = setup()
    const a = await device('dev_a')
    const b = await device('dev_b')
    const same = await device('dev_c')
    a.write('from A')
    await a.sync()

    b.write('from B')
    const result = await b.sync()
    expect(b.read()).toBe('from B')
    expect(result.conflicts).toHaveLength(1)
    expect(result.conflicts[0]).toMatchObject({
      localValue: { content: 'from B' },
      remoteValue: { content: 'from A' },
    })

    const revision = vault.stored('commands-roles', COMMAND)?.revision
    same.write('from A')
    expect((await same.sync()).conflicts).toEqual([])
    expect(vault.stored('commands-roles', COMMAND)?.revision).toBe(revision)
  })

  it('keeps two different providers that share an id, each with its own key', async () => {
    const { device } = setup()
    const a = await device('dev_a')
    const b = await device('dev_b')
    a.addProvider('https://a.example.com/v1', 'key-a-000000000001')
    await a.sync()

    b.addProvider('https://b.example.com/v1', 'key-b-000000000001')
    const result = await b.sync()
    expect(result.conflicts).toEqual([])
    await a.sync()
    for (const { adapter, keys } of [a, b]) {
      expect(adapter.modelProviders.size).toBe(2)
      const moved = [...adapter.modelProviders.keys()].find((id) => id !== 'openai')!
      expect(moved).toMatch(/^openai-[a-z0-9]+$/)
      expect(adapter.modelProviders.get('openai')?.endpoints.chat).toBe('https://a.example.com/v1')
      expect(adapter.modelProviders.get(moved)?.endpoints.chat).toBe('https://b.example.com/v1')
      expect(keys()).toEqual({ openai: 'key-a-000000000001', [moved]: 'key-b-000000000001' })
    }
    const settled = await b.sync()
    expect(settled.pushed + settled.deleted).toBe(0)
  })

  it('syncs what a provider keeps about its address, and settles with earlier versions (#9080)', async () => {
    const { vault, device } = setup()
    const a = await device('dev_a')
    const b = await device('dev_b')
    const url = 'https://proxy.example.com/v1'
    const key = 'key-a-000000000001'
    a.adapter.modelProviders.set('openai', {
      ...makeProvider(url),
      endpointsModified: true,
      routeId: 'cn',
    })
    a.adapter.secretsVault = {
      providerKeys: { openai: key },
      providerKeyAddresses: { openai: [url] },
    }
    await a.sync()
    await b.sync()
    expect(b.adapter.modelProviders.get('openai')).toMatchObject({
      endpointsModified: true,
      routeId: 'cn',
    })
    expect(b.keys()).toEqual({ openai: key })

    /** Uploads an item as another version would, which may drop or add fields. */
    const resend = async (
      domain: ConfigSyncDomain,
      logicalId: string,
      change: (payload: { value: Record<string, unknown>; laterFields?: object }) => void,
    ) => {
      const { masterKey } = (await a.keyStore.loadKey('acc-9136'))!
      const stored = vault.stored(domain, logicalId)!
      const { schemaVersion, itemId } = stored
      const at = { masterKey, accountId: 'acc-9136', domain, schemaVersion, itemId }
      const payload = decryptSyncJson<{ value: Record<string, unknown>; lamport: number }>({
        ...at,
        ciphertext: stored.ciphertext!,
      })
      change(payload)
      const { vaultGeneration } = vault
      const { ciphertext } = encryptSyncJson({
        ...at,
        vaultGeneration,
        payload: { ...payload, lamport: payload.lamport + 1, deviceId: 'dev_other' },
      })
      const put = await vault.put({
        domain,
        itemId,
        schemaVersion,
        vaultGeneration,
        ciphertext,
        deviceId: 'dev_other',
        ifMatch: stored.etag,
      })
      expect(put.ok).toBe(true)
    }
    const settle = async () => {
      for (const each of [a, b, a, b]) {
        expect(await each.sync()).toMatchObject({ conflicts: [], pushed: 0 })
      }
    }

    // An earlier version sends the provider back without the fields it does not know.
    await resend('optional', PROVIDER, (payload) => {
      expect(payload.value).not.toHaveProperty('endpointsModified')
      expect(payload.laterFields).toEqual({
        modelEdits: [],
        endpointsModified: true,
        routeId: 'cn',
      })
      delete payload.laterFields
    })
    await settle()

    // Another one says in the key itself what this one has beside it, which goes unanswered too.
    const newKey = 'key-a-000000000002'
    await resend('secrets', PROVIDER_KEY, ({ value }) => {
      expect(value).not.toHaveProperty('addresses')
      Object.assign(value, { apiKey: newKey, addresses: [url] })
    })
    await settle()
    for (const { adapter, keys } of [a, b]) {
      expect(keys()).toEqual({ openai: newKey })
      expect(adapter.secretsVault?.providerKeyAddresses).toEqual({ openai: [url] })
    }

    // On a first sync the same provider is not taken for another one either.
    const c = await device('dev_c')
    c.addProvider(url, newKey)
    expect((await c.sync()).conflicts).toEqual([])
    expect([...c.adapter.modelProviders.keys()]).toEqual(['openai'])
  })

  it.each([
    ['asks about one provider named differently', 'key-a-000000000001', 1],
    ['keeps two accounts of one vendor apart', 'key-b-000000000001', 2],
  ])('%s', async (_, ownKey, count) => {
    const { device } = setup()
    const a = await device('dev_a')
    const b = await device('dev_b')
    const url = 'https://api.example.com/v1'
    a.addProvider(url, 'key-a-000000000001')
    await a.sync()

    b.adapter.modelProviders.set('openai', { ...makeProvider(url), name: 'Mine' })
    b.adapter.secretsVault = { providerKeys: { openai: ownKey } }
    const result = await b.sync()
    expect(b.adapter.modelProviders.size).toBe(count)
    expect(result.conflicts.map((c) => c.itemId)).toEqual(count === 1 ? [PROVIDER] : [])
    expect(Object.values(b.keys())).toContain(ownKey)
  })

  it('settles with earlier versions about edited models, and keeps every edit (#10158)', async () => {
    const { vault, device } = setup()
    const a = await device('dev_a')
    const b = await device('dev_b')
    const edited: ProviderModel = {
      id: 'sample',
      name: 'Mine',
      contextWindow: 128_000,
      price: null,
      priceCleared: true,
      enabled: true,
      source: 'synced',
      userModified: true,
      edits: { name: true, price: true },
      reported: { name: 'Sample' },
    }
    const url = 'https://proxy.example.com/v1'
    a.adapter.modelProviders.set('openai', {
      ...makeProvider(url),
      endpointsModified: true,
      routeId: 'cn',
      models: [edited],
    })
    await a.sync()
    await b.sync()
    const kept = { name: 'Mine', price: null, priceCleared: true, edits: edited.edits }
    const model = (on: typeof a) => on.adapter.modelProviders.get('openai')?.models[0]
    expect(model(b)).toMatchObject(kept)

    // What 0.1.99, 0.1.97 and 0.1.94 send back.
    const dropped = [['modelEdits'], ['priceCleared'], ['endpointsModified', 'routeId']]
    for (const fields of dropped) {
      await sendBackWithout(a, vault, 'optional', PROVIDER, fields)
      for (const each of [a, b, a, b]) {
        expect(await each.sync()).toMatchObject({ conflicts: [], pushed: 0 })
        expect(model(each)).toMatchObject(kept)
      }
    }

    // One whose own listing put the provider's name over the edit gets the edit again, once.
    await sendBackWithout(a, vault, 'optional', PROVIDER, [], (value) => {
      ;(value.models as ProviderModel[])[0]!.name = 'Sample'
    })
    for (const each of [a, b, a, b]) expect((await each.sync()).conflicts).toEqual([])
    for (const each of [a, b]) {
      expect(await each.sync()).toMatchObject({ conflicts: [], pushed: 0 })
      expect(model(each)).toMatchObject(kept)
    }
  })

  it('settles when an earlier version sends a routine that keeps all back (#9640)', async () => {
    const { vault, device } = setup()
    const a = await device('dev_a', ['optional'], { routines: true })
    const b = await device('dev_b', ['optional'], { routines: true })
    const id = 'routine:r-0123456789ab'
    a.adapter.routines.set(id, {
      id: 'r-0123456789ab',
      name: 'Check',
      prompt: 'Check the dependencies',
      agentId: 'claude-code',
      projectPath: null,
      options: [],
      trigger: { kind: 'schedule', schedule: { kind: 'weekly', days: [1], time: '09:00' } },
      scope: { level: 'read', web: false },
      timeLimitMinutes: 60,
      keptRunSessions: 200,
      keepAllRunSessions: true,
      enabled: true,
      createdAt: 1,
      updatedAt: 1,
      checkedThrough: 1,
    })
    await a.sync()
    await b.sync()
    expect(b.adapter.routines.get(id)).toMatchObject({
      keptRunSessions: 200,
      keepAllRunSessions: true,
    })
    await sendBackWithout(a, vault, 'optional', id, ['keepAllRunSessions', 'hold'])
    // The cloud gets what the earlier version left out again, once.
    for (const [each, pushed] of [
      [a, 1],
      [b, 0],
      [a, 0],
      [b, 0],
    ] as const) {
      expect(await each.sync()).toMatchObject({ conflicts: [], pushed })
      expect(each.adapter.routines.get(id)?.keepAllRunSessions).toBe(true)
    }
  })

  it('asks about a provider that shares an id when it cannot be moved', async () => {
    const { device } = setup()
    const a = await device('dev_a')
    const b = await device('dev_b')
    a.addProvider('https://a.example.com/v1', 'key-a-000000000001')
    await a.sync()

    b.addProvider('https://b.example.com/v1', 'key-b-000000000001')
    b.adapter.failProviderMove = true
    const result = await b.sync()
    expect(result.conflicts.map((c) => c.itemId).sort()).toEqual([PROVIDER, PROVIDER_KEY])
    expect(b.adapter.modelProviders.get('openai')?.endpoints.chat).toBe('https://b.example.com/v1')
    expect(b.keys()).toEqual({ openai: 'key-b-000000000001' })
  })

  it.each(['first', 'again'])(
    'takes an item another device created again as "%s"',
    async (text) => {
      const { vault, device } = setup()
      const a = await device('dev_a')
      const b = await device('dev_b')
      a.write('first')
      await a.sync()
      await b.sync()
      a.adapter.commandsRoles.clear()
      await a.sync()
      // Local edits put B's clock far ahead of A's.
      for (let i = 0; i < 5; i++) {
        b.adapter.commandsRoles.set('command:other', {
          id: 'other',
          kind: 'command',
          name: 'other',
          content: `edit ${i}`,
        })
        await b.sync()
      }
      a.write(text)
      await a.sync()
      expect((await b.sync()).conflicts).toEqual([])
      await b.sync()
      expect(b.read()).toBe(text)
      expect(vault.stored('commands-roles', COMMAND)?.deleted).toBe(false)
      await a.sync()
      expect(a.read()).toBe(text)
    },
  )

  it('keeps a local edit and asks when the upload finds the item deleted', async () => {
    const { vault, device } = setup()
    const b = await device('dev_b')
    b.write('v1')
    await b.sync()
    b.write('v2')
    vault.beforePut = async () => void (await vault.remove('commands-roles', COMMAND))
    const result = await b.sync()
    expect(result.conflicts).toHaveLength(1)
    expect(result.conflicts[0]).toMatchObject({
      localValue: { content: 'v2' },
      remoteValue: null,
      remoteChecksum: 'deleted',
    })
    expect(vault.stored('commands-roles', COMMAND)?.deleted).toBe(true)
    expect(b.read()).toBe('v2')

    await b.sync()
    expect(await b.manager.listConflicts()).toHaveLength(1)
    await b.manager.resolveConflict(result.conflicts[0]!.id, 'local')
    await b.sync()
    expect(vault.stored('commands-roles', COMMAND)?.deleted).toBe(false)
  })

  it('deletes an unchanged item when the upload finds it deleted', async () => {
    const { vault, device } = setup()
    const b = await device('dev_b')
    b.write('v1')
    await b.sync()
    // An edit that never reached the cloud and was undone leaves an unchanged item to upload.
    b.write('v2')
    vault.beforePut = async () => {
      throw new Error('offline')
    }
    expect((await b.manager.sync()).status).toBe('error')
    b.write('v1')
    vault.beforePut = async () => void (await vault.remove('commands-roles', COMMAND))
    const result = await b.sync()
    expect(result.conflicts).toEqual([])
    expect(result.backupCreated).not.toBeNull()
    expect(b.read()).toBeUndefined()
    await b.sync()
    expect(b.read()).toBeUndefined()
    expect(vault.stored('commands-roles', COMMAND)?.deleted).toBe(true)
  })

  it('uploads an item created again after its deletion was applied here', async () => {
    const { vault, device } = setup()
    const a = await device('dev_a')
    const b = await device('dev_b')
    a.write('v1')
    await a.sync()
    await b.sync()
    a.adapter.commandsRoles.clear()
    await a.sync()
    await b.sync()
    expect(b.read()).toBeUndefined()

    b.write('again')
    const result = await b.sync()
    expect(result.conflicts).toEqual([])
    expect(result.pushed).toBe(1)
    expect(b.read()).toBe('again')
    expect(vault.stored('commands-roles', COMMAND)?.deleted).toBe(false)
  })

  it('syncs nothing while it cannot read what synced before', async () => {
    const { vault, device } = setup()
    const a = await device('dev_a')
    const b = await device('dev_b')
    b.write('v1')
    await b.sync()
    await a.sync()
    a.write('v2')
    await a.sync()
    const state = await readFile(b.statePath, 'utf8')
    await rm(b.statePath)
    await mkdir(b.statePath)

    b.adapter.commandsRoles.clear()
    const { revision } = vault.stored('commands-roles', COMMAND)!
    const manager = b.open()
    await expect(manager.sync()).rejects.toThrow('Could not read')
    expect(await manager.getStatus()).toMatchObject({ state: 'error', error: expect.any(String) })
    expect(await manager.getObjectStats()).toEqual({ objectCount: 0, syncedDomainCount: 0 })
    expect(await manager.listConflicts()).toEqual([])
    expect(b.read()).toBeUndefined()
    expect(vault.stored('commands-roles', COMMAND)).toMatchObject({ revision, deleted: false })

    // Read again, it still knows that the item was deleted here.
    await rm(b.statePath, { recursive: true })
    await writeFile(b.statePath, state)
    expect((await manager.sync()).conflicts).toMatchObject([
      { localValue: null, remoteValue: { content: 'v2' } },
    ])
  })

  it.each([
    ['unauthorized', 401, true],
    ['vault_erased', 409, true],
    ['sync_disabled', 503, true],
    ['unavailable', 503, undefined],
    ['network', undefined, undefined],
  ] as const)('tells whether only the user can end %s', async (code, status, needsUser) => {
    const { vault, device } = setup()
    const a = await device('dev_a')
    await a.sync()
    vault.status = async () => {
      throw new SyncBackendError(code, 'refused', { status })
    }
    const result = await a.manager.sync({ automatic: true })
    expect(result.status).toBe('error')
    expect(result.needsUser).toBe(needsUser)
  })

  it('does not send back what this computer made of an item, but does send an edit', async () => {
    const { device } = setup()
    const a = await device('dev_a', ['mcp'])
    const b = await device('dev_b', ['mcp'])
    const id = 'server:docs'
    a.adapter.mcpServers.set(id, {
      id: 'docs',
      name: 'docs',
      title: 'Docs  ',
      source: 'manual',
      version: null,
      on: true,
      agents: 'all',
      spec: { type: 'stdio', command: 'docs-mcp', args: [], env: [] },
    })
    const apply = b.adapter.applyRemoteChanges.bind(b.adapter)
    b.adapter.applyRemoteChanges = async (batch) => {
      const result = await apply(batch)
      for (const server of b.adapter.mcpServers.values()) server.title = server.title.trim()
      return result
    }
    const title = (on: typeof a) => on.adapter.mcpServers.get(id)?.title
    await a.sync()
    for (const each of [b, a, b, a]) {
      expect(await each.sync()).toMatchObject({ conflicts: [], pushed: 0 })
    }
    expect([title(a), title(b)]).toEqual(['Docs  ', 'Docs'])

    b.adapter.mcpServers.get(id)!.title = 'Edited'
    expect((await b.sync()).pushed).toBe(1)
    await a.sync()
    expect(title(a)).toBe('Edited')
  })

  it('lets a deletion take only what it deleted, however the clocks stand', () => {
    const at = { domain: 'commands-roles' as const, itemId: COMMAND, deviceId: 'dev_a' }
    const content = (text: string) => ({ kind: 'command', content: text })
    const sum = (text: string) => computeSyncChecksum(content(text))
    const deletion = (baseChecksum: string | null) =>
      createTombstoneRecord({ ...at, lamport: 9, deletedAt: 9000, baseChecksum })
    // As it was last agreed on, which alone does not say that the deletion was meant for it.
    const live = (text: string) =>
      createActiveRecord({
        ...at,
        value: content(text),
        lamport: 1,
        updatedAt: 1000,
        baseChecksum: sum(text),
      })
    for (const base of [sum('v1'), null]) {
      const gone = deletion(base)
      expect(mergeCollectionItem(live('v2'), gone).winner).toBe('conflict')
      expect(mergeCollectionItem(gone, live('v2')).winner).toBe('conflict')
    }
    expect(mergeCollectionItem(live('v1'), deletion(sum('v1'))).record.deleted).toBe(true)
    expect(mergeCollectionItem(deletion(sum('v1')), live('v1')).record.deleted).toBe(true)
  })

  it('keeps the snapshots of automatic syncs from pushing out the others', async () => {
    const dir = await makeTempDir('kettu-sync-snapshots-')
    const store = new SyncBackupStore<{ step: string }>(dir, sealWith(), 2)
    let now = 1_709_000_000_000
    const take = async (step: string, flags: { automatic?: boolean; hasDeletions?: boolean }) => {
      const { id } = await store.createBackup({
        reason: 'pre-sync-apply',
        domains: ['settings'],
        itemCount: 1,
        state: { step },
        now: (now += 1000),
        ...flags,
      })
      return id
    }
    const byHand = [await take('by hand 1', {}), await take('by hand 2', {})]
    const deletion = await take('deletion', { automatic: true, hasDeletions: true })
    const automatic: string[] = []
    for (let i = 0; i < 4; i++) automatic.unshift(await take(`automatic ${i}`, { automatic: true }))
    const kept = [...automatic.slice(0, 2), deletion, ...byHand.toReversed()]
    expect((await store.listBackups()).map(({ id }) => id)).toEqual(kept)
    expect(await readdir(dir)).toHaveLength(kept.length + 1)

    // However many deletions there were, the latest ones by hand stay.
    for (let i = 0; i < SYNC_MAX_ALL_BACKUPS + 5; i++) {
      await take(`deletion ${i}`, { automatic: true, hasDeletions: true })
    }
    const all = (await store.listBackups()).map(({ id }) => id)
    expect(all).toHaveLength(SYNC_MAX_ALL_BACKUPS)
    expect(all).toEqual(expect.arrayContaining(byHand))
  })

  it('keeps what is changed here while the snapshot is written', async () => {
    for (const change of ['edit', 'deletion']) {
      const { device } = setup()
      const a = await device('dev_a', ['settings', 'commands-roles'])
      const b = await device('dev_b', ['settings', 'commands-roles'])
      const choose = (on: typeof a, theme: string) =>
        (on.adapter.settings = { appearance: { theme } })
      choose(a, 'light')
      a.write('v1')
      await a.sync()
      await b.sync()
      expect(b.read()).toBe('v1')
      choose(a, 'dark')
      if (change === 'edit') a.write('v2')
      else a.adapter.commandsRoles.clear()
      await a.sync()

      const { createBackup } = SyncBackupStore.prototype
      const spy = vi.spyOn(SyncBackupStore.prototype, 'createBackup')
      spy.mockImplementationOnce(async function (this: SyncBackupStore, params) {
        const snapshot = await createBackup.call(this, params)
        b.write('typed meanwhile')
        choose(b, 'system')
        return snapshot
      })
      const result = await b.sync()
      expect(result.backupCreated).not.toBeNull()
      expect(b.read()).toBe('typed meanwhile')
      expect(result.conflicts.map(({ itemId }) => itemId)).toEqual([COMMAND])
      expect(b.adapter.settings).toEqual({ appearance: { theme: 'system' } })
      await a.sync()
      expect(a.adapter.settings).toEqual({ appearance: { theme: 'system' } })
    }
  })

  it('replaces and deletes nothing here while no snapshot can be taken', async () => {
    const { device } = setup()
    const a = await device('dev_a', ['settings', 'commands-roles'])
    const b = await device('dev_b', ['settings', 'commands-roles'])
    a.adapter.settings = { appearance: { theme: 'light' } }
    a.write('v1')
    await a.sync()
    await b.sync()
    a.adapter.settings = { appearance: { theme: 'dark' } }
    a.adapter.commandsRoles.clear()
    await a.sync()

    const createBackup = vi.spyOn(SyncBackupStore.prototype, 'createBackup')
    createBackup.mockRejectedValue(new Error('ENOSPC'))
    const applied = b.adapter.appliedBatches.length
    for (let i = 0; i < 2; i++) {
      expect(await b.manager.sync()).toMatchObject({ status: 'error', error: 'ENOSPC' })
    }
    expect(b.adapter.appliedBatches).toHaveLength(applied)
    expect(b.read()).toBe('v1')
    expect(b.adapter.settings).toEqual({ appearance: { theme: 'light' } })

    createBackup.mockRestore()
    expect((await b.sync()).backupCreated).not.toBeNull()
    expect(b.read()).toBeUndefined()
    expect(b.adapter.settings).toEqual({ appearance: { theme: 'dark' } })
  })

  it.each([
    ['one', false],
    ['other', true],
  ])(
    'has the setting that lost in a snapshot when the %s computer syncs first',
    async (_, swap) => {
      const { device } = setup()
      const a = await device('dev_a', ['settings'])
      const b = await device('dev_b', ['settings'])
      const themeOf = (on: typeof a) => (on.adapter.settings.appearance as { theme: string }).theme
      const choose = (on: typeof a, theme: string) =>
        (on.adapter.settings = { appearance: { theme } })
      choose(a, 'system')
      for (const each of [a, b]) await each.sync()
      choose(a, 'dark')
      choose(b, 'light')
      for (const each of swap ? [b, a, b, a] : [a, b, a, b]) await each.sync()
      // The later one wins on both, and the user is not asked.
      expect(themeOf(a)).toBe(themeOf(b))
      const [lost, theme] = themeOf(a) === 'dark' ? ([b, 'light'] as const) : ([a, 'dark'] as const)
      const [latest] = await lost.manager.listBackups()
      await lost.manager.rollback(latest!.id)
      expect(themeOf(lost)).toBe(theme)
    },
  )

  it('takes one snapshot a day while a deletion cannot be made here, however often it tries', async () => {
    const { device, wait } = setup()
    const a = await device('dev_a')
    const b = await device('dev_b')
    a.write('v1')
    await a.sync()
    await b.sync()
    a.adapter.commandsRoles.clear()
    await a.sync()
    b.adapter.failDeletes = true
    const ids = async () => (await b.manager.listBackups()).map(({ id }) => id)
    const first = await b.manager.sync({ automatic: true })
    expect(first.backupCreated).not.toBeNull()
    const kept = await ids()
    for (let i = 0; i < 3; i++) await b.manager.sync({ automatic: true })
    expect(b.deletes().length).toBeGreaterThan(3)
    expect(await ids()).toEqual(kept)

    // One of a deletion lasts 30 days, which an old one of the same state would not.
    wait(24 * 60 * 60 * 1000)
    await b.manager.sync({ automatic: true })
    expect(await ids()).toHaveLength(kept.length + 1)

    // What changed here meanwhile is worth another one.
    b.adapter.commandsRoles.set('command:other', {
      id: 'other',
      kind: 'command',
      name: 'other',
      content: 'new',
    })
    b.adapter.failDeletes = false
    await b.manager.sync({ automatic: true })
    expect(b.read()).toBeUndefined()
    expect(await ids()).toHaveLength(kept.length + 2)
  })

  it('tells the copy of a conflict which names are taken', async () => {
    const { device } = setup()
    const a = await device('dev_a')
    const b = await device('dev_b')
    b.write('v1')
    await b.sync()
    await a.sync()
    a.write('theirs')
    await a.sync()
    b.write('mine')
    const [conflict] = (await b.sync()).conflicts
    let names: ReadonlySet<string> | undefined
    const writeConflictBothCopy: LocalSyncAdapter['writeConflictBothCopy'] = async ({ taken }) => {
      names = taken
    }
    Object.assign(b.adapter, { writeConflictBothCopy })
    await b.manager.resolveConflict(conflict!.id, 'both')
    expect([...names!]).toEqual([COMMAND])
  })

  it('keeps the synced default agent for when an account of this computer is removed', async () => {
    const { device } = setup()
    const a = await device('dev_a', ['settings', 'client-prefs'])
    const b = await device('dev_b', ['settings', 'client-prefs'])
    const choose = (on: typeof a, defaultAgent: string | null, addedAgents: unknown[] = []) => {
      const appearance = { theme: 'dark' }
      on.adapter.settings = { general: { defaultAgent }, appearance, addedAgents }
    }
    const chosen = (on: typeof a) =>
      (on.adapter.settings.general as { defaultAgent: string | null }).defaultAgent
    choose(a, 'codex')
    choose(b, null)
    await a.sync()
    await b.sync()
    expect(chosen(b)).toBe('codex')
    const settle = async () => {
      for (const each of [b, a, b]) {
        expect(await each.sync()).toMatchObject({ conflicts: [], pushed: 0 })
      }
    }

    const account = { id: 'claude-code~work', name: 'Work', configDir: '/tmp/work', created: true }
    choose(b, account.id, [account])
    await settle()
    expect([chosen(a), chosen(b)]).toEqual(['codex', account.id])

    // Removing it resets what named it.
    choose(b, null)
    await settle()
    expect([chosen(a), chosen(b)]).toEqual(['codex', 'codex'])
  })

  describe('a field of a routine that an earlier version does not know', () => {
    const ROUTINE = 'routine:r-0123456789ab'
    const routine = (fields: Partial<Routine> = {}): Routine => ({
      id: 'r-0123456789ab',
      name: 'Check',
      prompt: 'Check the dependencies',
      agentId: 'claude-code',
      projectPath: null,
      options: [],
      trigger: { kind: 'schedule', schedule: { kind: 'weekly', days: [1], time: '09:00' } },
      scope: { level: 'read', web: false },
      timeLimitMinutes: 60,
      keptRunSessions: 200,
      enabled: true,
      createdAt: 1,
      updatedAt: 1,
      checkedThrough: 1,
      ...fields,
    })

    async function synced(fields?: Partial<Routine>) {
      const { vault, device } = setup()
      const a = await device('dev_a', ['optional'], { routines: true })
      const b = await device('dev_b', ['optional'], { routines: true })
      a.adapter.routines.set(ROUTINE, routine(fields))
      await a.sync()
      await b.sync()
      return { vault, a, b }
    }

    it('is not sent back when nobody used it', async () => {
      const { vault, a, b } = await synced()
      await sendBackWithout(a, vault, 'optional', ROUTINE, ['hold'], (value) => {
        value.name = 'Renamed'
      })
      for (const each of [a, b, a, b]) {
        expect(await each.sync()).toMatchObject({ conflicts: [], pushed: 0 })
        expect(each.adapter.routines.get(ROUTINE)?.name).toBe('Renamed')
      }
    })

    interface SavedState {
      cursor: number
      laterFields?: string[]
      laterFieldsCursor?: number
      items: Record<
        string,
        { record: { value: { hold?: unknown }; checksum: string; baseChecksum: string } }
      >
    }

    it.each<[string, (state: SavedState) => void]>([
      ['the update that knows it', (state) => delete state.laterFields],
      // That version keeps the notes it does not know, and moves the cursor.
      ['a return to the earlier version', (state) => (state.laterFieldsCursor = state.cursor - 1)],
    ])('is read once more after %s', async (_, leave) => {
      const hold: Routine['hold'] = { outside: true, level: 'read' }
      const { vault, b } = await synced({ hold })
      // As the version before the update left it.
      const state = JSON.parse(await readFile(b.statePath, 'utf8')) as SavedState
      const { record } = state.items[`optional\0${ROUTINE}`]!
      expect(record.value.hold).toEqual(hold)
      delete record.value.hold
      record.checksum = record.baseChecksum = computeSyncChecksum(record.value)
      leave(state)
      await writeFile(b.statePath, JSON.stringify(state))
      b.adapter.routines.set(ROUTINE, routine())

      const { revision } = vault.stored('optional', ROUTINE)!
      const updated = b.open()
      expect(await updated.sync()).toMatchObject({ status: 'ok', conflicts: [], pushed: 0 })
      expect(b.adapter.routines.get(ROUTINE)?.hold).toEqual(hold)
      expect(vault.stored('optional', ROUTINE)?.revision).toBe(revision)
      const { pulled } = await updated.sync()
      expect(pulled).toBe(0)
    })

    it('asks the user when both computers set it differently', async () => {
      const { a, b } = await synced()
      a.adapter.routines.get(ROUTINE)!.hold = { outside: true, level: 'read' }
      await a.sync()
      b.adapter.routines.get(ROUTINE)!.hold = { outside: true, level: 'full' }
      expect((await b.sync()).conflicts).toMatchObject([
        { localValue: { hold: { level: 'full' } }, remoteValue: { hold: { level: 'read' } } },
      ])
      expect(b.adapter.routines.get(ROUTINE)?.hold?.level).toBe('full')
    })
  })

  describe('an item that two computers keep changing back', () => {
    async function restless() {
      const { vault, device } = setup()
      const a = await device('dev_a')
      const b = await device('dev_b')
      const automatic = () => b.manager.sync({ automatic: true })
      a.write('theirs 0')
      await a.sync()
      await automatic()
      for (let i = 1; i <= 5; i++) {
        b.write(`mine ${i}`)
        expect(await automatic()).toMatchObject({ status: 'ok', pushed: 1, conflicts: [] })
        await a.sync()
        a.write(`theirs ${i}`)
        await a.sync()
        expect(await automatic()).toMatchObject({ status: 'ok', pushed: 0, conflicts: [] })
        expect(b.read()).toBe(`theirs ${i}`)
      }
      b.write('mine 6')
      expect(await automatic()).toMatchObject({ status: 'ok', pushed: 0, conflicts: [] })
      return { vault, a, b, automatic }
    }

    it('waits here until the user syncs by hand, while the others go on', async () => {
      const { a, b, automatic } = await restless()
      expect(b.read()).toBe('mine 6')
      expect((await b.manager.getStatus()).pausedItems).toMatchObject([
        { domain: 'commands-roles', itemId: COMMAND },
      ])
      expect(await b.manager.pendingLocalChanges()).toBeNull()
      b.adapter.commandsRoles.set('command:other', {
        id: 'other',
        kind: 'command',
        name: 'other',
        content: 'new',
      })
      expect(await automatic()).toMatchObject({ pushed: 1, conflicts: [] })

      expect((await b.sync()).pushed).toBe(1)
      expect((await b.manager.getStatus()).pausedItems).toEqual([])
      await a.sync()
      expect(a.read()).toBe('mine 6')
    })

    it('still asks when the other computer changes it meanwhile', async () => {
      const { a, b, automatic } = await restless()
      a.write('theirs 6')
      await a.sync()
      const { conflicts } = await automatic()
      expect(conflicts).toMatchObject([
        { localValue: { content: 'mine 6' }, remoteValue: { content: 'theirs 6' } },
      ])
      expect(b.read()).toBe('mine 6')
    })
  })

  describe('what waits here to be uploaded', () => {
    it('has a name that changes with it, and asks the cloud nothing', async () => {
      const { vault, device } = setup()
      const a = await device('dev_a')
      a.write('v1')
      expect(await a.manager.pendingLocalChanges()).toBe('everything')
      await a.sync()
      const asked = vi.fn()
      vault.status = asked
      vault.list = asked
      vault.get = asked
      expect(await a.manager.pendingLocalChanges()).toBeNull()
      a.write('v2')
      const second = await a.manager.pendingLocalChanges()
      expect(second).toEqual(expect.any(String))
      expect(await a.manager.pendingLocalChanges()).toBe(second)
      a.write('v3')
      expect(await a.manager.pendingLocalChanges()).not.toBe(second)
      a.write('v1')
      expect(await a.manager.pendingLocalChanges()).toBeNull()
      a.adapter.commandsRoles.clear()
      expect(await a.manager.pendingLocalChanges()).toEqual(expect.any(String))
      expect(asked).not.toHaveBeenCalled()
    })

    it('leaves out what waits for the user', async () => {
      const { device } = setup()
      const a = await device('dev_a')
      const b = await device('dev_b')
      a.write('v1')
      await a.sync()
      await b.sync()
      a.write('theirs')
      await a.sync()
      b.write('mine')
      const [conflict] = (await b.sync()).conflicts
      expect(await b.manager.pendingLocalChanges()).toBeNull()
      await b.manager.resolveConflict(conflict!.id, 'local')
      expect(await b.manager.pendingLocalChanges()).toEqual(expect.any(String))
      await b.sync()
      expect(await b.manager.pendingLocalChanges()).toBeNull()
    })
  })

  describe('a memory whose file is gone', () => {
    const note = (id: string, body: string, updatedAt = 1000): HostSyncMemoryEntry => ({
      kind: 'memory',
      layer: 'global',
      id,
      title: id,
      description: '',
      body,
      source: { agentId: null, sessionId: null },
      updatedAt,
    })
    const setupPair = async () => {
      const { vault, device } = setup()
      const a = await device('dev_a', ['memory'])
      const b = await device('dev_b', ['memory'])
      for (const id of ['gone', 'other']) a.adapter.memories.set(`global:${id}`, note(id, 'v1'))
      for (const each of [a, b, a]) await each.sync()
      expect(b.adapter.memories.size).toBe(2)
      a.adapter.memories.delete('global:gone')
      return { vault, a, b }
    }

    it('stays on the other computer unless it was deleted', async () => {
      const { vault, a, b } = await setupPair()
      a.adapter.deletedMemories = []
      expect(await a.manager.pendingLocalChanges()).toBeNull()
      for (const each of [a, b, a]) await each.sync()
      expect(vault.stored('memory', 'global:gone')?.deleted).toBe(false)
      expect(b.adapter.memories.has('global:gone')).toBe(true)

      // It is still followed, so what is changed there arrives.
      b.adapter.memories.set('global:gone', note('gone', 'v2', 2000))
      for (const each of [b, a]) expect((await each.sync()).conflicts).toEqual([])
      expect(a.adapter.memories.get('global:gone')?.body).toBe('v2')
    })

    it('goes there too once it was deleted', async () => {
      const { vault, a, b } = await setupPair()
      a.adapter.deletedMemories = [{ layer: 'global', id: 'gone', content: '' }]
      expect(await a.manager.pendingLocalChanges()).toEqual(expect.any(String))
      for (const each of [a, b, a]) expect((await each.sync()).conflicts).toEqual([])
      expect(vault.stored('memory', 'global:gone')?.deleted).toBe(true)
      expect([...b.adapter.memories.keys()]).toEqual(['global:other'])
    })
  })

  describe('the host key of an SSH bookmark', () => {
    const BOOKMARK = 'ssh-bookmark:edge'
    const DOMAINS = ['optional', 'hosts-network'] as const

    /** Two computers with the bookmark, which is in two domains as in the app. */
    async function bookmarks() {
      const { vault, device } = setup()
      const computer = async (id: string) => {
        const made = await device(id, [...DOMAINS], { sshBookmarks: true })
        const { adapter } = made
        const read = adapter.readLocalInput.bind(adapter)
        adapter.readLocalInput = async () => {
          const input = await read()
          const sshBookmarks = structuredClone(input.hostsNetwork?.sshBookmarks ?? [])
          return { ...input, optional: { ...input.optional, sshBookmarks } }
        }
        const bookmark = () => adapter.hostsNetwork!.sshBookmarks![0]!
        return {
          ...made,
          bookmark,
          fingerprint: () => bookmark().hostKey?.fingerprint,
          trust: (fingerprint: string, verifiedAt = 1) => {
            bookmark().hostKey = { algorithm: 'ssh-ed25519', fingerprint, verifiedAt }
          },
        }
      }
      const a = await computer('dev_a')
      const b = await computer('dev_b')
      const server: ManagedSshServer = {
        id: 'edge',
        alias: 'edge',
        host: '192.0.2.10',
        port: 22,
        username: 'ops',
        groups: [],
        tier: 'standard',
        note: '',
        updatedAt: 1,
      }
      a.adapter.hostsNetwork = { sshBookmarks: [server] }
      a.trust('SHA256:one')
      await a.sync()
      await b.sync()
      expect(b.fingerprint()).toBe('SHA256:one')
      const settle = async () => {
        for (const each of [a, b, a, b]) {
          expect(await each.sync()).toMatchObject({ conflicts: [], pushed: 0 })
        }
      }
      return { vault, a, b, settle }
    }

    it('is taken from the other computer only when the user says so', async () => {
      const { a, b, settle } = await bookmarks()
      a.trust('SHA256:two')
      await a.sync()
      await b.sync()
      expect(b.fingerprint()).toBe('SHA256:one')
      const conflicts = await b.manager.listConflicts()
      expect(conflicts).toMatchObject([
        {
          localValue: { hostKey: { fingerprint: 'SHA256:one' } },
          remoteValue: { hostKey: { fingerprint: 'SHA256:two' } },
        },
      ])
      expect((await b.manager.getStatus()).unresolvedConflicts).toBe(1)

      await b.manager.resolveConflict(conflicts[0]!.id, 'remote')
      expect(b.fingerprint()).toBe('SHA256:two')
      expect(b.adapter.appliedBatches.at(-1)!.upserts).toMatchObject([{ replaces: true }])
      expect(await b.manager.listConflicts()).toEqual([])
      await b.sync()
      await settle()
    })

    it('asks the other computer in turn when the one here is kept', async () => {
      const { vault, a, b } = await bookmarks()
      a.trust('SHA256:two')
      await a.sync()
      await b.sync()
      const [conflict] = await b.manager.listConflicts()
      await b.manager.resolveConflict(conflict!.id, 'local')
      expect((await b.sync()).pushed).toBe(DOMAINS.length)
      await a.sync()
      expect(a.fingerprint()).toBe('SHA256:two')
      expect(b.fingerprint()).toBe('SHA256:one')
      expect(await a.manager.listConflicts()).toHaveLength(1)
      const uploads = DOMAINS.map((domain) => vault.stored(domain, BOOKMARK)?.revision)
      for (const each of [a, b, a, b]) await each.sync()
      expect(DOMAINS.map((domain) => vault.stored(domain, BOOKMARK)?.revision)).toEqual(uploads)
    })

    it('asks no more once both trust the same one', async () => {
      const { a, b, settle } = await bookmarks()
      a.trust('SHA256:two')
      await a.sync()
      await b.sync()
      expect(await b.manager.listConflicts()).toHaveLength(1)
      b.trust('SHA256:two', 9)
      await b.sync()
      expect(await b.manager.listConflicts()).toEqual([])
      expect(b.bookmark().hostKey?.verifiedAt).toBe(9)
      await settle()
    })

    it('has a time on its way, without which an earlier version breaks its phones', async () => {
      const { vault, a, b, settle } = await bookmarks()
      for (const domain of DOMAINS) {
        // An earlier version keeps the key like this, and sends it back as part of an edit.
        await sendBackWithout(a, vault, domain, BOOKMARK, [], (value) => {
          expect(value.hostKey).toEqual({
            algorithm: 'ssh-ed25519',
            fingerprint: 'SHA256:one',
            verifiedAt: 0,
          })
          value.note = 'edited there'
        })
      }
      await a.sync()
      await b.sync()
      await settle()
      for (const { adapter, bookmark, fingerprint } of [a, b]) {
        expect(fingerprint()).toBe('SHA256:one')
        expect(bookmark().note).toBe('edited there')
        // It stands for no check that was made, so neither computer is given it.
        expect(JSON.stringify(adapter.appliedBatches)).not.toContain('verifiedAt')
      }
    })

    it('is the same when an earlier version says when and where it was checked', async () => {
      const { vault, a, b, settle } = await bookmarks()
      for (const domain of DOMAINS) {
        await sendBackWithout(a, vault, domain, BOOKMARK, [], (value) => {
          Object.assign(value.hostKey as object, { verifiedAt: 5, trustSource: 'vault' })
        })
      }
      await settle()
      for (const { adapter, fingerprint } of [a, b]) {
        expect(fingerprint()).toBe('SHA256:one')
        // That is so on the other computer, not here.
        expect(JSON.stringify(adapter.appliedBatches)).not.toContain('trustSource')
      }
    })
  })

  it('converges without wiping newer LATER_FIELDS and surfaces conflicts on concurrent LATER_FIELDS edits (#11620)', async () => {
    const { vault, device } = setup()
    const a = await device('dev_a', ['optional', 'secrets'], {
      modelProviders: true,
      routines: true,
    })
    const b = await device('dev_b', ['optional', 'secrets'], {
      modelProviders: true,
      routines: true,
    })
    const url = 'https://proxy.example.com/v1'
    const key = 'key-a-000000000001'
    const routineId = 'routine:r-0123456789ab'
    const makeRoutine = (overrides: Partial<Routine> = {}): Routine => ({
      id: 'r-0123456789ab',
      name: 'Check',
      prompt: 'Check the dependencies',
      agentId: 'claude-code',
      projectPath: null,
      options: [],
      trigger: { kind: 'schedule', schedule: { kind: 'weekly', days: [1], time: '09:00' } },
      scope: { level: 'read', web: false },
      timeLimitMinutes: 60,
      keptRunSessions: 200,
      keepAllRunSessions: false,
      enabled: true,
      createdAt: 1,
      updatedAt: 1,
      checkedThrough: 1,
      ...overrides,
    })
    const editedModel: ProviderModel = {
      id: 'sample',
      name: 'Mine',
      contextWindow: 128_000,
      price: null,
      priceCleared: true,
      enabled: true,
      source: 'synced',
      userModified: true,
      edits: { name: true, price: true },
      reported: { name: 'Sample' },
    }

    // Sync current fields to a new device before an older writer strips fields it cannot read.
    a.adapter.modelProviders.set('openai', {
      ...makeProvider(url),
      endpointsModified: true,
      routeId: 'cn',
      models: [editedModel],
    })
    a.adapter.secretsVault = {
      providerKeys: { openai: key },
      providerKeyAddresses: { openai: [url] },
    }
    a.adapter.routines.set(
      routineId,
      makeRoutine({ keepAllRunSessions: true, hold: { outside: true, level: 'read' } }),
    )
    await a.sync()
    await b.sync()
    expect(b.keys()).toEqual({ openai: key })
    expect(b.adapter.secretsVault?.providerKeyAddresses).toBeUndefined()
    expect(b.adapter.modelProviders.get('openai')).toMatchObject({
      endpointsModified: true,
      routeId: 'cn',
    })
    await sendBackWithout(
      a,
      vault,
      'optional',
      PROVIDER,
      ['modelEdits', 'endpointsModified', 'routeId'],
      (v) => {
        delete (v.models as ProviderModel[])[0]!.priceCleared
      },
    )
    // Key use is scoped by origins and local approval, never by copying local address grants.
    const { masterKey } = (await a.keyStore.loadKey('acc-9136'))!
    const stored = vault.stored('secrets', PROVIDER_KEY)!
    const payload = decryptSyncJson<{ value: unknown; laterFields?: object }>({
      masterKey,
      accountId: 'acc-9136',
      domain: 'secrets',
      itemId: stored.itemId,
      schemaVersion: stored.schemaVersion,
      ciphertext: stored.ciphertext!,
    })
    expect(payload.value).not.toHaveProperty('addresses')
    expect(payload.laterFields ?? {}).not.toHaveProperty('addresses')
    await sendBackWithout(a, vault, 'optional', routineId, ['keepAllRunSessions', 'hold'])

    // Device C joins with all newer LATER_FIELDS while cloud holds the older-client subset.
    const c = await device('dev_c', ['optional', 'secrets'], {
      modelProviders: true,
      routines: true,
    })
    c.adapter.modelProviders.set('openai', {
      ...makeProvider(url),
      endpointsModified: true,
      routeId: 'cn',
      models: [editedModel],
    })
    c.adapter.secretsVault = {
      providerKeys: { openai: key },
      providerKeyAddresses: { openai: [url] },
    }
    c.adapter.routines.set(
      routineId,
      makeRoutine({ keepAllRunSessions: true, hold: { outside: true, level: 'read' } }),
    )

    const cSync = await c.sync()
    expect(cSync.conflicts).toEqual([])
    expect(c.adapter.modelProviders.get('openai')).toMatchObject({
      endpointsModified: true,
      routeId: 'cn',
    })
    expect(c.adapter.modelProviders.get('openai')?.models[0]).toMatchObject({
      priceCleared: true,
      edits: editedModel.edits,
    })
    expect(c.adapter.secretsVault?.providerKeyAddresses).toEqual({ openai: [url] })
    expect(c.adapter.routines.get(routineId)).toMatchObject({
      keepAllRunSessions: true,
      hold: { outside: true, level: 'read' },
    })

    // All three devices keep the fields they know without uploading in a loop.
    await b.sync()
    await a.sync()
    for (const each of [a, b, c]) {
      expect(await each.sync()).toMatchObject({ conflicts: [], pushed: 0 })
      expect(each.adapter.modelProviders.get('openai')).toMatchObject({
        endpointsModified: true,
        routeId: 'cn',
      })
      expect(each.adapter.secretsVault?.providerKeyAddresses).toEqual(
        each === b ? undefined : { openai: [url] },
      )
      expect(each.adapter.routines.get(routineId)).toMatchObject({
        keepAllRunSessions: true,
        hold: { outside: true, level: 'read' },
      })
    }

    // Concurrent edits to the key and routine must conflict. Address grants stay local.
    a.adapter.secretsVault = {
      providerKeys: { openai: 'key-a-000000000002' },
      providerKeyAddresses: { openai: ['https://a.example.com/v1'] },
    }
    a.adapter.routines.set(
      routineId,
      makeRoutine({ keepAllRunSessions: false, hold: { outside: true, level: 'read' } }),
    )

    b.adapter.secretsVault = {
      providerKeys: { openai: 'key-b-000000000002' },
      providerKeyAddresses: { openai: ['https://b.example.com/v1'] },
    }
    b.adapter.routines.set(
      routineId,
      makeRoutine({ keepAllRunSessions: true, hold: { outside: false, level: 'write' } }),
    )

    await a.sync()
    const bConflictSync = await b.sync()
    expect(bConflictSync.conflicts.map((conflict) => conflict.itemId).sort()).toEqual([
      PROVIDER_KEY,
      routineId,
    ])
    // Local edits on Device B were preserved while waiting for conflict resolution.
    expect(b.keys()).toEqual({ openai: 'key-b-000000000002' })
    expect(b.adapter.secretsVault?.providerKeyAddresses).toEqual({
      openai: ['https://b.example.com/v1'],
    })
    expect(b.adapter.routines.get(routineId)).toMatchObject({
      keepAllRunSessions: true,
      hold: { outside: false, level: 'write' },
    })

    // Resolve all conflicts on Device B in favor of local and confirm both devices converge cleanly.
    for (const conflict of bConflictSync.conflicts) {
      await b.manager.resolveConflict(conflict.id, 'local')
    }
    await b.sync()
    await a.sync()
    // Resolve the provider separately: a provider conflict defers its dependent key.
    a.adapter.modelProviders.set('openai', {
      ...a.adapter.modelProviders.get('openai')!,
      routeId: 'us',
      name: 'Provider A',
    })
    b.adapter.modelProviders.set('openai', {
      ...b.adapter.modelProviders.get('openai')!,
      routeId: 'eu',
      name: 'Provider B',
    })
    await a.sync()
    const providerConflict = await b.sync()
    expect(providerConflict.conflicts.map((c) => c.itemId)).toEqual([PROVIDER])
    expect(b.adapter.modelProviders.get('openai')?.routeId).toBe('eu')
    await b.manager.resolveConflict(providerConflict.conflicts[0]!.id, 'local')
    await b.sync()
    await a.sync()
    for (const each of [a, b]) {
      expect(await each.sync()).toMatchObject({ conflicts: [], pushed: 0 })
      expect(each.adapter.modelProviders.get('openai')?.routeId).toBe('eu')
      expect(each.keys()).toEqual({ openai: 'key-b-000000000002' })
      expect(each.adapter.secretsVault?.providerKeyAddresses).toEqual({
        openai: [each === a ? 'https://a.example.com/v1' : 'https://b.example.com/v1'],
      })
      expect(each.adapter.routines.get(routineId)).toMatchObject({
        keepAllRunSessions: true,
        hold: { outside: false, level: 'write' },
      })
    }
  })
})
