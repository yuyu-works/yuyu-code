// agent-host 侧配置 E2EE 云同步桥接协调器：
// 统一聚合与下发 5 个由 agent-host 托管的同步域（plugins、skills.custom、optional.bots、
// optional.routines、optional.providers），保证内存态、磁盘落盘与渲染层广播实时一致，
// 且任一子模块异常时优雅降级，绝不拖垮其他已就绪域。

import { createHash } from 'node:crypto'
import { append } from '@shared/append'
import type { Project, ProjectGroup } from '@shared/agent-host'
import {
  disambiguatedPortableProjectKey,
  memorySyncFingerprint,
  normalizePortableProjectLabel,
  normalizePortableRepoId,
  portableProjectKeyForLabel,
  HostSyncWriteError,
  type HostSyncAppliedCustomSkill,
  type HostSyncApplyItemOutcome,
  type HostSyncApplyOutcomes,
  type HostSyncApplyRequest,
  type HostSyncApplyResult,
  type HostSyncDeletedMemory,
  type HostSyncMemoryEntry,
  type HostSyncMemoryWrite,
  type HostSyncProjectMetaItem,
  type HostSyncProjectRange,
  type HostSyncReadRanges,
  type HostSyncSnapshot,
  type SyncUnavailableItem,
  type SyncUnavailableScope,
} from '@shared/config-sync-bridge'
import { INSTALL_BY_HAND, PLUGIN_DOWNLOAD_FAILED } from '@shared/config-sync'
import type { MemoryEntry, MemoryLayer, MemoryScope } from '@shared/memory'
import { pluginProvider } from '@shared/plugin-additions'
import { matchPortableProject, matchPortableProjectByName } from '@shared/portable-project-match'
import type { ProjectIcon } from '@shared/project-icon'
import type { ProjectScript } from '@shared/project-scripts'
import type { BotManager } from './bots/manager'
import type { MarketSkillsService } from './marketplace/skills'
import type { MemoryService } from './memory/service'
import { pathKey } from './paths'
import type { Platform } from '@shared/platform'
import {
  buildPortableProjectIdentities,
  readGitOriginRepoId,
  type PortableProjectIdentity,
} from './portable-project-key'
import type { PluginsService } from './plugins/service'
import type { ProviderLibrary } from './providers/library'
import type { RoutinesManager } from './routines/manager'
import { SnapshotParts } from './config-sync/snapshot-parts'
import type { WorkflowLibrary } from './workflow/library'

export interface AgentHostSyncBridgeDeps {
  plugins: Pick<PluginsService, 'listForSync' | 'syncUpsert' | 'syncRemove'> &
    Partial<Pick<PluginsService, 'uninstalledForSync'>>
  marketSkills: Pick<
    MarketSkillsService,
    'exportCustomSkillsForSync' | 'syncUpsertCustomSkill' | 'syncDeleteCustomSkill' | 'sync'
  >
  bots: Pick<BotManager, 'exportPersonasForSync' | 'syncUpsertPersona' | 'syncDeletePersona'> &
    Partial<Pick<BotManager, 'hasSyncableBot' | 'restoreSyncedBots'>>
  damagedRoutines?: () => string[] | null
  routines: Pick<RoutinesManager, 'listRawForSync' | 'syncUpsertTemplate' | 'syncDeleteTemplate'>
  providers: Pick<
    ProviderLibrary,
    'listForSync' | 'syncUpsertStructure' | 'syncRemoveStructure' | 'syncKeyGiven'
  > &
    Partial<Pick<ProviderLibrary, 'syncHoldKey' | 'isUnread' | 'listComplete'>>
  /** 可选：工作流库（提供插件工作流过滤列表，并在同步写入/删除工作流后刷新广播）。 */
  workflows?: Pick<WorkflowLibrary, 'pluginWorkflowIds' | 'syncRefresh'>
  /** Optional memory service: builtin layers sync under `memory`; routing config syncs under `settings`. */
  memory?: Pick<MemoryService, 'listForSync' | 'syncUpsert' | 'syncDelete'> &
    Partial<
      Pick<
        MemoryService,
        | 'deletions'
        | 'syncAddCopy'
        | 'isBuiltinLayer'
        | 'providersConfig'
        | 'providersUnset'
        | 'syncApplyProviders'
      >
    >
  /** 返回当前本机已打开/登记的项目列表，用于 Routine、Memory 与项目元数据按项目名自动关联。 */
  listProjects: () => readonly Pick<
    Project,
    'path' | 'name' | 'archivedAt' | 'icon' | 'scripts' | 'pinnedAt' | 'pinScope' | 'groupId'
  >[]
  /** 可选：返回当前本机的侧栏项目分组列表，用于跨机同步项目所属分组名。 */
  listProjectGroups?: () => readonly ProjectGroup[]
  /** 可选：将跨机同步的项目元数据（图标、脚本、置顶状态、分组名）应用到本机已匹配项目。 */
  applyProjectMeta?: (
    projectPath: string,
    patch: {
      name?: string | null
      icon?: ProjectIcon | null
      scripts?: ProjectScript[]
      pinnedAt?: number | null
      groupName?: string | null
    },
  ) => Promise<void> | void
  /** Optional resolver returning a project's portable Git remote identity (defaults to reading `.git/config`). */
  resolveProjectRepoId?: (projectPath: string) => Promise<string | null> | string | null
  /** Gives a provider another id, with its key and what refers to it; rejects if it stays put. */
  moveProvider?: (fromId: string, toId: string) => Promise<void>
  /** Cleans up agent bindings, default selection, and managed terminal configs after a synced provider removal. */
  onProviderRemoved?: (providerId: string) => Promise<void> | void
  /** 自建 Skill 变更后触发终端软链同步、事件广播与会话技能库刷新。 */
  onCustomSkillsChanged?: () => Promise<void> | void
  /** 插件变更后等待脚本宿主就绪，确保界面状态实时一致。 */
  onPluginsChanged?: () => Promise<void> | void
  /** Writes the changes that still wait, resolving to whether all reached the disk. */
  flush?: () => Promise<boolean>
  /** How long one part of a snapshot may take; tests make it short. */
  partBudgetMs?: number
  log?: (level: 'info' | 'warn' | 'error', message: string) => void
}

export {
  disambiguatedPortableProjectKey,
  normalizePortableProjectLabel,
  normalizePortableRepoId,
  portableProjectKeyForLabel,
}

type SyncProjectInput = Pick<
  Project,
  'path' | 'name' | 'archivedAt' | 'icon' | 'scripts' | 'pinnedAt' | 'pinScope' | 'groupId'
>

type MemoryWriter = NonNullable<AgentHostSyncBridgeDeps['memory']>

type ProjectIdentity = PortableProjectIdentity<SyncProjectInput>

interface ReadMemories {
  memories: HostSyncMemoryEntry[]
  /** The entries that are there but did not read. */
  unreadable: SyncUnavailableItem[]
  /** The entries the user deleted, by the names they had. */
  deleted: HostSyncDeletedMemory[]
}

function errorMessage(error: unknown): string {
  return error instanceof Error ? error.message : String(error)
}

/** yuyu: what every step logs: the type only, since messages carry names, IDs and paths. */
function errorKind(error: unknown): string {
  const code = (error as { code?: unknown } | null)?.code
  if (typeof code === 'string') return code
  return error instanceof Error ? error.name : 'unknown'
}

/** A project's path without showing it: the snapshot leaves the process that owns the projects. */
function placeOf(projectPath: string): string {
  return createHash('sha256')
    .update(pathKey(projectPath, process.platform as Platform))
    .digest('hex')
    .slice(0, 24)
}

/** The open projects, each key once, with the folder its memory was read from. */
function projectRanges(
  identities: readonly ProjectIdentity[],
  memoryFolders: ReadonlyMap<string, string | null> | undefined,
): HostSyncProjectRange[] {
  const seenKeys = new Set<string>()
  return identities.flatMap((identity) => {
    const { project, activeKey } = identity
    if (!activeKey || seenKeys.has(activeKey)) return []
    seenKeys.add(activeKey)
    return {
      place: placeOf(project.path),
      rawName: identity.rawName,
      normalizedFolder: identity.normalizedFolder,
      normalizedName: identity.normalizedName,
      baseKey: identity.baseKey,
      activeKey,
      repoId: identity.repoId,
      disambiguatedKeys: [...identity.disambiguatedKeys],
      memoryFolder: memoryFolders?.get(project.path) ?? null,
    }
  })
}

/**
 * agent-host 侧同步桥接实现：封装 5 个真实 Store 的受控读写、容错降级与刷新触发。
 */
export class AgentHostSyncBridge {
  /** The parts whose last read ran out of time and still goes on. */
  private readonly stuckParts = new Set<string>()

  constructor(private readonly deps: AgentHostSyncBridgeDeps) {}

  /** What sync read or wrote counts as here from now on, so a crash must not lose it. */
  private async settle(): Promise<void> {
    if (this.deps.flush && !(await this.deps.flush())) {
      throw new HostSyncWriteError()
    }
  }

  /** 读取全部 5 个域的当前真实快照；单模块出错仅标记该子域为不可用，不影响其余域同步。 */
  async readSnapshot(): Promise<HostSyncSnapshot> {
    const parts = new SnapshotParts(this.stuckParts, {
      budgetMs: this.deps.partBudgetMs,
      log: this.deps.log,
    })
    // yuyu: what an error says stays out of the log, where `SnapshotParts` would put it.
    const readPart = async <T>(
      scope: SyncUnavailableScope,
      name: string,
      read: (signal: AbortSignal) => Promise<T>,
    ): Promise<T | null> => {
      const result = await parts.read(
        scope,
        name,
        async (signal): Promise<{ value: Awaited<T> } | { error: unknown }> => {
          try {
            return { value: await read(signal) }
          } catch (error) {
            return { error }
          }
        },
      )
      if (result === null) return null
      if ('value' in result) return result.value
      parts.skip(scope)
      parts.warnings.push(`Failed to read ${name} for sync: ${errorMessage(result.error)}`)
      this.deps.log?.('warn', `Failed to read ${name} for sync: ${errorKind(result.error)}`)
      return null
    }
    const { memory } = this.deps
    // Both parts that name projects read their folders once; each gives up on its own.
    let projectIdentities: Promise<ProjectIdentity[]> | null = null
    const getProjectIdentities = (): Promise<ProjectIdentity[]> =>
      (projectIdentities ??= this.buildProjectIdentities())

    const botPersonasRead = readPart('optional.botPersonas', 'Bot personas', async () => {
      const unreadable: SyncUnavailableItem[] = []
      return { personas: await this.deps.bots.exportPersonasForSync(unreadable), unreadable }
    })
    // Only builtin-routed memory layers are exported; externally routed ones are marked unavailable
    // so switching backends never tombstones synced builtin memories on other devices.
    const readMemory = <T>(
      layer: MemoryLayer,
      read: (signal: AbortSignal) => Promise<T>,
    ): Promise<T | null> => {
      if (!memory) return Promise.resolve(null)
      if (memory.isBuiltinLayer?.(layer) === false) {
        parts.skip(`memory.${layer}`)
        return Promise.resolve(null)
      }
      return readPart(`memory.${layer}`, `${layer} memories`, read)
    }

    const [
      plugins,
      customSkills,
      botPersonas,
      routines,
      modelProviders,
      globalMemories,
      projectMemories,
      botMemories,
      projects,
    ] = await Promise.all([
      readPart('plugins', 'plugins', async () => ({
        installed: await this.deps.plugins.listForSync(),
        uninstalled: await this.deps.plugins.uninstalledForSync?.(),
      })),
      readPart('skills.custom', 'custom skills', async () => {
        const unreadable: SyncUnavailableItem[] = []
        const skills = await this.deps.marketSkills.exportCustomSkillsForSync(unreadable)
        return { skills, unreadable }
      }),
      botPersonasRead,
      readPart('optional.routines', 'routines', () => this.deps.routines.listRawForSync()),
      // What a plugin added comes and goes with it, on the computer it is installed on.
      // The main process tracks corrupt copies and restores missing providers from sync.
      this.deps.providers.isUnread
        ? (() => {
            parts.skip('optional.modelProviders')
            return Promise.resolve(null)
          })()
        : readPart('optional.modelProviders', 'model providers', async () =>
            (await this.deps.providers.listForSync()).filter(
              ({ id }) => pluginProvider(id) === null,
            ),
          ),
      readMemory('global', () => this.readMemories({ layer: 'global' }, 'global')),
      readMemory('project', async (signal) => {
        const identities = await getProjectIdentities()
        const read: ReadMemories = { memories: [], unreadable: [], deleted: [] }
        const folders = new Map<string, string | null>()
        for (const { project, activeKey, rawName, rawFolder, repoId } of identities) {
          if (signal.aborted) break
          if (!activeKey) continue
          const { memories, unreadable, deleted, folder } = await this.readMemories(
            { layer: 'project', project: project.path },
            `project:${activeKey}`,
            {
              projectKey: activeKey,
              ...(rawName ? { projectName: rawName } : {}),
              ...(rawFolder ? { folderName: rawFolder } : {}),
              ...(repoId ? { repoId } : {}),
            },
          )
          append(read.memories, memories)
          append(read.unreadable, unreadable)
          append(read.deleted, deleted)
          folders.set(project.path, folder)
        }
        return { ...read, identities, folders }
      }),
      botPersonasRead.then((bots) => {
        if (memory && bots === null) {
          parts.skip('memory.bot')
          return null
        }
        return readMemory('bot', async (signal) => {
          const read: ReadMemories = { memories: [], unreadable: [], deleted: [] }
          const folders: HostSyncReadRanges['botMemory'] = {}
          for (const { bot } of bots?.personas ?? []) {
            if (signal.aborted) break
            const { memories, unreadable, deleted, folder } = await this.readMemories(
              { layer: 'bot', botId: bot.id },
              `bot:${bot.id}`,
              { botId: bot.id },
            )
            append(read.memories, memories)
            append(read.unreadable, unreadable)
            append(read.deleted, deleted)
            if (folder !== null) folders[bot.id] = folder
          }
          return { ...read, folders }
        })
      }),
      readPart('tasksBoard', 'project metadata', async () => {
        const identities = await getProjectIdentities()
        return { identities, metas: this.projectMetas(identities) }
      }),
    ])

    const memoryParts = [globalMemories, projectMemories, botMemories].filter(
      (part) => part !== null,
    )
    const unavailableItems = [
      ...(customSkills?.unreadable ?? []),
      ...(botPersonas?.unreadable ?? []),
      ...memoryParts.flatMap((part) => part.unreadable),
    ]
    const identities = projects?.identities ?? projectMemories?.identities ?? []
    const memoryProviders = memory?.providersConfig?.()
    const pluginWorkflowIds = this.deps.workflows?.pluginWorkflowIds()

    parts.report()
    await this.settle()
    return {
      plugins: plugins?.installed ?? [],
      ...(plugins?.uninstalled ? { uninstalledPlugins: plugins.uninstalled } : {}),
      customSkills: customSkills?.skills ?? [],
      botPersonas: botPersonas?.personas ?? [],
      routines: routines ?? [],
      ...(this.deps.damagedRoutines ? { damagedRoutines: this.deps.damagedRoutines() } : {}),
      modelProviders: modelProviders ?? [],
      memories: memoryParts.flatMap((part) => part.memories),
      ...(memory?.deletions
        ? { deletedMemories: memoryParts.flatMap((part) => part.deleted) }
        : {}),
      ...(memoryProviders ? { memoryProviders } : {}),
      ...(memoryProviders && memory?.providersUnset ? { memoryProvidersUnset: true as const } : {}),
      projectMetas: projects?.metas ?? [],
      ...(pluginWorkflowIds && pluginWorkflowIds.length > 0 ? { pluginWorkflowIds } : {}),
      unavailableScopes: parts.unavailable,
      ...(unavailableItems.length > 0 ? { unavailableItems } : {}),
      readRanges: {
        globalMemory: globalMemories?.folder ?? null,
        botMemory: botMemories?.folders ?? {},
        projects: projectRanges(identities, projectMemories?.folders),
      },
      warnings: parts.warnings,
    }
  }

  /** One layer's entries, those that did not read or were deleted, and the folder they are in. */
  private async readMemories(
    scope: MemoryScope,
    itemPrefix: string,
    names: Pick<
      HostSyncMemoryEntry,
      'projectKey' | 'projectName' | 'folderName' | 'repoId' | 'botId'
    > = {},
  ): Promise<ReadMemories & { folder: string | null }> {
    const { memory } = this.deps
    if (!memory) return { memories: [], unreadable: [], deleted: [], folder: null }
    const { entries, unreadable, folder } = await memory.listForSync(scope)
    const deleted = (await memory.deletions?.(scope)) ?? []
    const { projectKey, repoId, botId } = names
    return {
      memories: entries.map(({ id, title, description, body, source, updatedAt }) => ({
        kind: 'memory',
        layer: scope.layer,
        ...names,
        id,
        title,
        description,
        body,
        source,
        updatedAt,
      })),
      unreadable: unreadable.map((id) => ({
        domain: 'memory',
        itemId: `${itemPrefix}:${id}`,
        title: id,
        reason: 'read_failed',
      })),
      deleted: deleted.map(({ id, content }) => ({
        layer: scope.layer,
        id,
        ...(projectKey ? { projectKey } : {}),
        ...(repoId ? { repoId } : {}),
        ...(botId ? { botId } : {}),
        content,
      })),
      folder,
    }
  }

  /** 读取跨机可移植项目元数据（图标、脚本、置顶顺序、分组名称，不含本机绝对路径） */
  private projectMetas(identities: readonly ProjectIdentity[]): HostSyncProjectMetaItem[] {
    const projectMetas: HostSyncProjectMetaItem[] = []
    const seenKeys = new Set<string>()
    const groupNameById = new Map<string, string>()
    for (const group of this.deps.listProjectGroups?.() ?? []) {
      groupNameById.set(group.id, group.name)
    }
    for (const identity of identities) {
      const { project } = identity
      const key = identity.activeKey
      if (!key || seenKeys.has(key)) continue
      seenKeys.add(key)
      // Emit explicit `null` when no custom icon is set so removals propagate;
      // omit only when an image icon temporarily lacks hydrated image data.
      const syncIcon: ProjectIcon | null | undefined = project.icon
        ? project.icon.kind === 'image' && !project.icon.dataUrl
          ? undefined
          : { ...project.icon }
        : null
      // Emit explicit `null` when ungrouped so removals propagate; omit only when groupId cannot be resolved.
      const resolvedGroupName = project.groupId
        ? this.deps.listProjectGroups
          ? (groupNameById.get(project.groupId) ?? null)
          : undefined
        : null
      // Global ('sidebar') pins stay on this computer alone: omit `pinnedAt` so other computers
      // keep whatever pin state they have; computer-level pins and unpinned state travel as before.
      const isGlobalPin = project.pinnedAt != null && project.pinScope === 'sidebar'
      const scripts = project.scripts ? project.scripts.map((script) => ({ ...script })) : []
      projectMetas.push({
        kind: 'project_meta',
        key,
        name: project.name,
        ...(identity.rawFolder ? { folderName: identity.rawFolder } : {}),
        ...(identity.repoId ? { repoId: identity.repoId } : {}),
        ...(syncIcon !== undefined ? { icon: syncIcon } : {}),
        scripts,
        ...(!isGlobalPin && project.pinnedAt !== undefined ? { pinnedAt: project.pinnedAt } : {}),
        ...(resolvedGroupName !== undefined ? { groupName: resolvedGroupName } : {}),
      })
    }
    return projectMetas
  }

  /** 将远端增量变更按域应用到真实 Store 并刷新实时事件；单条失败降级告警不阻断其余项。 */
  async applyChanges(request: HostSyncApplyRequest): Promise<HostSyncApplyResult> {
    const appliedCustomSkills: HostSyncAppliedCustomSkill[] = []
    const warnings: string[] = []
    const outcomes: HostSyncApplyOutcomes = {}
    let customSkillsTouched = false
    let pluginsTouched = false

    if (request.providerMoves && request.providerMoves.length > 0) {
      const moveOutcomes: HostSyncApplyItemOutcome[] = []
      for (const { fromId, toId } of request.providerMoves) {
        try {
          if (!this.deps.moveProvider) throw new Error('unsupported')
          await this.deps.moveProvider(fromId, toId)
          moveOutcomes.push({ status: 'applied' })
        } catch (error) {
          const reason = errorMessage(error)
          warnings.push(`Failed to move model provider "${fromId}": ${reason}`)
          moveOutcomes.push({ status: 'failed', reason })
        }
      }
      outcomes.providerMoves = moveOutcomes
    }

    // 1. 自建纯文本 Skill 落盘与清理
    if (request.customSkillUpserts && request.customSkillUpserts.length > 0) {
      const skillOutcomes: HostSyncApplyItemOutcome[] = []
      for (const skill of request.customSkillUpserts) {
        try {
          const applied = await this.deps.marketSkills.syncUpsertCustomSkill(skill)
          appliedCustomSkills.push(applied)
          customSkillsTouched = true
          skillOutcomes.push({ status: 'applied' })
        } catch (error) {
          const msg = `Failed to apply custom skill "${skill.id}": ${errorMessage(error)}`
          warnings.push(msg)
          this.deps.log?.('warn', `Failed to apply custom skill: ${errorKind(error)}`)
          skillOutcomes.push({ status: 'failed', reason: errorMessage(error) })
        }
      }
      outcomes.customSkillUpserts = skillOutcomes
    }

    if (request.customSkillDeletes && request.customSkillDeletes.length > 0) {
      const skillDeleteOutcomes: HostSyncApplyItemOutcome[] = []
      for (const rawId of request.customSkillDeletes) {
        try {
          const removed = await this.deps.marketSkills.syncDeleteCustomSkill(rawId)
          if (removed) customSkillsTouched = true
          skillDeleteOutcomes.push({ status: 'applied' })
        } catch (error) {
          const reason = errorMessage(error)
          const msg = `Failed to delete custom skill "${rawId}": ${reason}`
          warnings.push(msg)
          this.deps.log?.('warn', `Failed to delete custom skill: ${errorKind(error)}`)
          skillDeleteOutcomes.push({ status: 'failed', reason })
        }
      }
      outcomes.customSkillDeletes = skillDeleteOutcomes
    }

    if (customSkillsTouched || request.syncSkills) {
      try {
        await this.deps.marketSkills.sync()
        await this.deps.onCustomSkillsChanged?.()
      } catch (error) {
        const msg = `Failed to refresh skills after sync: ${errorMessage(error)}`
        warnings.push(msg)
        this.deps.log?.('warn', `Failed to refresh skills after sync: ${errorKind(error)}`)
      }
    }

    // 2. 插件更新、安装与卸载
    if (request.pluginUpserts && request.pluginUpserts.length > 0) {
      const pluginOutcomes: HostSyncApplyItemOutcome[] = []
      for (const plugin of request.pluginUpserts) {
        try {
          const res = await this.deps.plugins.syncUpsert(plugin)
          if (res.warning) warnings.push(res.warning)
          if (res.status !== 'skipped') {
            pluginsTouched = true
            pluginOutcomes.push({ status: 'applied' })
          } else if (res.downloadFailed) {
            pluginOutcomes.push({ status: 'failed', reason: PLUGIN_DOWNLOAD_FAILED })
          } else if (res.byHand) {
            pluginOutcomes.push({ status: 'deferred', reason: res.reason ?? INSTALL_BY_HAND })
          } else {
            pluginOutcomes.push({ status: 'failed', reason: res.warning ?? 'skipped' })
          }
        } catch (error) {
          const msg = `Failed to apply synced plugin "${plugin.id}": ${errorMessage(error)}`
          warnings.push(msg)
          this.deps.log?.('warn', `Failed to apply synced plugin: ${errorKind(error)}`)
          pluginOutcomes.push({ status: 'failed', reason: errorMessage(error) })
        }
      }
      outcomes.pluginUpserts = pluginOutcomes
    }

    if (request.pluginDeletes && request.pluginDeletes.length > 0) {
      const pluginDeleteOutcomes: HostSyncApplyItemOutcome[] = []
      for (const stableId of request.pluginDeletes) {
        try {
          const res = await this.deps.plugins.syncRemove(stableId)
          if (res.warning) warnings.push(res.warning)
          if (res.removed) {
            pluginsTouched = true
            pluginDeleteOutcomes.push({ status: 'applied' })
          } else if (res.warning) {
            pluginDeleteOutcomes.push({ status: 'failed', reason: res.warning })
          } else {
            pluginDeleteOutcomes.push({ status: 'applied' })
          }
        } catch (error) {
          const reason = errorMessage(error)
          const msg = `Failed to remove synced plugin "${stableId}": ${reason}`
          warnings.push(msg)
          this.deps.log?.('warn', `Failed to remove synced plugin: ${errorKind(error)}`)
          pluginDeleteOutcomes.push({ status: 'failed', reason })
        }
      }
      outcomes.pluginDeletes = pluginDeleteOutcomes
    }

    if (pluginsTouched) {
      await Promise.resolve(this.deps.onPluginsChanged?.()).catch((error: unknown) => {
        const msg = `Failed to settle plugin scripts after sync: ${errorMessage(error)}`
        warnings.push(msg)
        this.deps.log?.('warn', `Failed to settle plugin scripts after sync: ${errorKind(error)}`)
      })
    }

    // 3. Bot 人设模板更新、新建与删除
    if (request.botUpserts && request.botUpserts.length > 0) {
      const botOutcomes: HostSyncApplyItemOutcome[] = []
      for (const persona of request.botUpserts) {
        try {
          const res = await this.deps.bots.syncUpsertPersona(persona)
          if (res.warning) warnings.push(res.warning)
          if (res.status === 'skipped') {
            botOutcomes.push({ status: 'failed', reason: res.warning ?? 'skipped' })
          } else {
            botOutcomes.push({ status: 'applied' })
          }
        } catch (error) {
          const msg = `Failed to apply synced Bot persona "${persona.id}": ${errorMessage(error)}`
          warnings.push(msg)
          this.deps.log?.('warn', `Failed to apply synced Bot persona: ${errorKind(error)}`)
          botOutcomes.push({ status: 'failed', reason: errorMessage(error) })
        }
      }
      outcomes.botUpserts = botOutcomes
    }

    if (request.botDeletes && request.botDeletes.length > 0) {
      const botDeleteOutcomes: HostSyncApplyItemOutcome[] = []
      for (const botId of request.botDeletes) {
        try {
          await this.deps.bots.syncDeletePersona(botId)
          botDeleteOutcomes.push({ status: 'applied' })
        } catch (error) {
          const reason = errorMessage(error)
          const msg = `Failed to delete synced Bot "${botId}": ${reason}`
          warnings.push(msg)
          this.deps.log?.('warn', `Failed to delete synced Bot: ${errorKind(error)}`)
          botDeleteOutcomes.push({ status: 'failed', reason })
        }
      }
      outcomes.botDeletes = botDeleteOutcomes
    }

    const needsProjectIdentities =
      (request.routineUpserts?.length ?? 0) > 0 ||
      (request.memoryUpserts?.length ?? 0) > 0 ||
      (request.memoryDeletes?.length ?? 0) > 0 ||
      (request.memoryCopies?.length ?? 0) > 0 ||
      (request.projectMetaUpserts?.length ?? 0) > 0
    const projectIdentities = needsProjectIdentities ? await this.buildProjectIdentities() : []

    // 4. Routines 定时任务模板更新、新建与删除
    const resolveProjectByName = (projectName: string): string | null =>
      matchPortableProjectByName(projectName, projectIdentities)?.project.path ?? null

    if (request.routineUpserts && request.routineUpserts.length > 0) {
      const routineOutcomes: HostSyncApplyItemOutcome[] = []
      for (const routine of request.routineUpserts) {
        try {
          const res = await this.deps.routines.syncUpsertTemplate(routine, { resolveProjectByName })
          if (res.warning) warnings.push(res.warning)
          if (res.status === 'skipped') {
            routineOutcomes.push({ status: 'failed', reason: res.warning ?? 'skipped' })
          } else {
            routineOutcomes.push({ status: 'applied' })
          }
        } catch (error) {
          const msg = `Failed to apply synced routine "${routine.id}": ${errorMessage(error)}`
          warnings.push(msg)
          this.deps.log?.('warn', `Failed to apply synced routine: ${errorKind(error)}`)
          routineOutcomes.push({ status: 'failed', reason: errorMessage(error) })
        }
      }
      outcomes.routineUpserts = routineOutcomes
    }

    if (request.routineDeletes && request.routineDeletes.length > 0) {
      const routineDeleteOutcomes: HostSyncApplyItemOutcome[] = []
      for (const routineId of request.routineDeletes) {
        try {
          await this.deps.routines.syncDeleteTemplate(routineId)
          routineDeleteOutcomes.push({ status: 'applied' })
        } catch (error) {
          const reason = errorMessage(error)
          const msg = `Failed to delete synced routine "${routineId}": ${reason}`
          warnings.push(msg)
          this.deps.log?.('warn', `Failed to delete synced routine: ${errorKind(error)}`)
          routineDeleteOutcomes.push({ status: 'failed', reason })
        }
      }
      outcomes.routineDeletes = routineDeleteOutcomes
    }

    // 5. 模型服务商无 Key 结构更新、新建与删除
    if (request.providerUpserts && request.providerUpserts.length > 0) {
      const providerOutcomes: HostSyncApplyItemOutcome[] = []
      for (const provider of request.providerUpserts) {
        try {
          if (pluginProvider(provider.id)) throw new Error('It belongs to a plugin')
          const res = await this.deps.providers.syncUpsertStructure(provider)
          if (res.warning) warnings.push(res.warning)
          if (res.status === 'skipped') {
            providerOutcomes.push({ status: 'failed', reason: res.warning ?? 'skipped' })
          } else {
            providerOutcomes.push({ status: 'applied' })
          }
        } catch (error) {
          const msg = `Failed to apply synced model provider "${provider.id}": ${errorMessage(error)}`
          warnings.push(msg)
          this.deps.log?.('warn', `Failed to apply synced model provider: ${errorKind(error)}`)
          providerOutcomes.push({ status: 'failed', reason: errorMessage(error) })
        }
      }
      outcomes.providerUpserts = providerOutcomes
    }

    for (const { id, waiting } of request.providerKeyHolds ?? []) {
      await this.deps.providers.syncHoldKey?.(id, waiting)
    }
    // yuyu: a failure fails the whole request, so the key is given again in a later round.
    for (const providerId of request.providerKeysGiven ?? []) {
      await this.deps.providers.syncKeyGiven(providerId)
    }

    if (request.providerDeletes && request.providerDeletes.length > 0) {
      const providerDeleteOutcomes: HostSyncApplyItemOutcome[] = []
      for (const providerId of request.providerDeletes) {
        try {
          if (pluginProvider(providerId)) throw new Error('It belongs to a plugin')
          await this.deps.providers.syncRemoveStructure(providerId)
        } catch (error) {
          const reason = errorMessage(error)
          const msg = `Failed to delete synced model provider "${providerId}": ${reason}`
          warnings.push(msg)
          this.deps.log?.('warn', `Failed to delete synced model provider: ${errorKind(error)}`)
          providerDeleteOutcomes.push({ status: 'failed', reason })
          continue
        }
        providerDeleteOutcomes.push({ status: 'applied' })
        if (this.deps.onProviderRemoved) {
          try {
            await this.deps.onProviderRemoved(providerId)
          } catch (error) {
            const msg = `Failed to clean up bindings for deleted model provider "${providerId}": ${errorMessage(error)}`
            warnings.push(msg)
            this.deps.log?.(
              'warn',
              `Failed to clean up bindings for deleted model provider: ${errorKind(error)}`,
            )
          }
        }
      }
      outcomes.providerDeletes = providerDeleteOutcomes
    }

    // 6. Sync memory backend routing config (`settings` domain), then apply builtin memory upserts/deletes.
    if (request.memoryProviders && this.deps.memory?.syncApplyProviders) {
      try {
        await this.deps.memory.syncApplyProviders(request.memoryProviders)
      } catch (error) {
        const msg = `Failed to apply synced memory provider routing: ${errorMessage(error)}`
        warnings.push(msg)
        this.deps.log?.(
          'warn',
          `Failed to apply synced memory provider routing: ${errorKind(error)}`,
        )
      }
    }

    const isBuiltinMemoryLayer = (layer: MemoryLayer): boolean =>
      this.deps.memory?.isBuiltinLayer ? this.deps.memory.isBuiltinLayer(layer) : true

    const botExistsCache = new Map<string, boolean>()
    const hasLocalBotForMemory = async (botId: string): Promise<boolean> => {
      if (!this.deps.bots.hasSyncableBot) return true
      const cached = botExistsCache.get(botId)
      if (cached !== undefined) return cached
      const exists = await this.deps.bots.hasSyncableBot(botId)
      botExistsCache.set(botId, exists)
      return exists
    }

    // Run inside the layer's write turn so a save queued ahead of this pull wins.
    const changedHere = new Error('Memory changed during sync')
    // Two project names may write the same target, in order, in a single pull.
    const written = new Map<string, string>()
    const checkMemory = (key: string, expected?: string | null) => {
      if (expected === undefined) return undefined
      const before = written.get(key) ?? expected
      return (current: MemoryEntry | null): void => {
        if ((current ? memorySyncFingerprint(current) : null) !== before) throw changedHere
      }
    }
    const writeMemories = async (
      entries: readonly HostSyncMemoryWrite[],
      write: (
        memory: MemoryWriter,
        scope: MemoryScope,
        entry: HostSyncMemoryWrite,
      ) => Promise<void>,
    ): Promise<HostSyncApplyItemOutcome[]> => {
      const memoryOutcomes: HostSyncApplyItemOutcome[] = []
      for (const entry of entries) {
        if (!this.deps.memory) {
          memoryOutcomes.push({ status: 'failed', reason: 'memory_unavailable' })
          continue
        }
        try {
          const scope = this.resolveMemoryScope(entry, projectIdentities)
          if (!scope) {
            memoryOutcomes.push({
              status: 'deferred',
              reason: entry.layer === 'project' ? 'unmapped_project' : 'unmapped_scope',
            })
            continue
          }
          if (!isBuiltinMemoryLayer(scope.layer)) {
            memoryOutcomes.push({ status: 'deferred', reason: 'external_memory_backend' })
            continue
          }
          if (scope.layer === 'bot' && !(await hasLocalBotForMemory(scope.botId))) {
            memoryOutcomes.push({ status: 'deferred', reason: 'unmapped_bot' })
            continue
          }
          await write(this.deps.memory, scope, entry)
          memoryOutcomes.push({ status: 'applied' })
        } catch (error) {
          if (error === changedHere) {
            memoryOutcomes.push({ status: 'deferred', reason: 'local_change' })
            continue
          }
          const msg = `Failed to apply synced memory "${entry.id}": ${errorMessage(error)}`
          warnings.push(msg)
          this.deps.log?.('warn', `Failed to apply synced memory: ${errorKind(error)}`)
          memoryOutcomes.push({ status: 'failed', reason: errorMessage(error) })
        }
      }
      return memoryOutcomes
    }

    if (request.memoryUpserts && request.memoryUpserts.length > 0) {
      outcomes.memoryUpserts = await writeMemories(
        request.memoryUpserts,
        async (memory, scope, entry) => {
          const { id, title, description, body, source, updatedAt, expectedFingerprint } = entry
          const key = JSON.stringify([scope, id])
          await memory.syncUpsert(
            scope,
            { id, title, description, body, source, updatedAt },
            checkMemory(key, expectedFingerprint),
          )
          written.set(key, memorySyncFingerprint(entry))
        },
      )
    }
    if (request.memoryCopies && request.memoryCopies.length > 0) {
      outcomes.memoryCopies = await writeMemories(request.memoryCopies, (memory, scope, entry) => {
        if (!memory.syncAddCopy) throw new Error('This memory keeps no copies')
        return memory.syncAddCopy(scope, entry)
      })
    }
    if (request.memoryDeletes && request.memoryDeletes.length > 0) {
      const memoryDeleteOutcomes: HostSyncApplyItemOutcome[] = []
      if (!this.deps.memory) {
        for (let i = 0; i < request.memoryDeletes.length; i++) {
          memoryDeleteOutcomes.push({ status: 'failed', reason: 'memory_unavailable' })
        }
      } else {
        for (const del of request.memoryDeletes) {
          try {
            const scope = this.resolveMemoryScope(del, projectIdentities)
            if (!scope) {
              memoryDeleteOutcomes.push({
                status: 'deferred',
                reason: del.layer === 'project' ? 'unmapped_project' : 'unmapped_scope',
              })
              continue
            }
            if (!isBuiltinMemoryLayer(scope.layer)) {
              memoryDeleteOutcomes.push({
                status: 'deferred',
                reason: 'external_memory_backend',
              })
              continue
            }
            if (scope.layer === 'bot' && !(await hasLocalBotForMemory(scope.botId))) {
              memoryDeleteOutcomes.push({
                status: 'deferred',
                reason: 'unmapped_bot',
              })
              continue
            }
            const key = JSON.stringify([scope, del.id])
            const check = checkMemory(key, del.expectedFingerprint)
            await this.deps.memory.syncDelete(scope, del.id, check)
            memoryDeleteOutcomes.push({ status: 'applied' })
          } catch (error) {
            if (error === changedHere) {
              memoryDeleteOutcomes.push({ status: 'deferred', reason: 'local_change' })
              continue
            }
            const reason = errorMessage(error)
            const msg = `Failed to delete synced memory "${del.id}": ${reason}`
            warnings.push(msg)
            this.deps.log?.('warn', `Failed to delete synced memory: ${errorKind(error)}`)
            memoryDeleteOutcomes.push({ status: 'failed', reason })
          }
        }
      }
      outcomes.memoryDeletes = memoryDeleteOutcomes
    }

    // 7. 跨机项目元数据（名称/图标/脚本/置顶）应用到本机同名项目
    if (request.projectMetaUpserts && request.projectMetaUpserts.length > 0) {
      const projectMetaOutcomes: HostSyncApplyItemOutcome[] = []
      if (!this.deps.applyProjectMeta) {
        for (let i = 0; i < request.projectMetaUpserts.length; i++) {
          projectMetaOutcomes.push({ status: 'deferred', reason: 'project_meta_unavailable' })
        }
      } else {
        for (const meta of request.projectMetaUpserts) {
          const matched = matchPortableProject(
            {
              folderName: meta.folderName,
              projectName: meta.name,
              projectKey: meta.key,
              repoId: meta.repoId,
            },
            projectIdentities,
          )
          if (!matched) {
            projectMetaOutcomes.push({ status: 'deferred', reason: 'unmapped_project' })
            continue
          }
          try {
            const incomingIcon =
              meta.icon?.kind === 'image' && !meta.icon.dataUrl ? undefined : meta.icon
            const locallyGlobalPinned =
              matched.project.pinnedAt != null && matched.project.pinScope === 'sidebar'
            await this.deps.applyProjectMeta(matched.project.path, {
              name: meta.name,
              ...(incomingIcon !== undefined ? { icon: incomingIcon } : {}),
              ...(meta.scripts !== undefined ? { scripts: meta.scripts } : {}),
              ...(!locallyGlobalPinned && meta.pinnedAt !== undefined
                ? { pinnedAt: meta.pinnedAt }
                : {}),
              ...(meta.groupName !== undefined ? { groupName: meta.groupName } : {}),
            })
            projectMetaOutcomes.push({ status: 'applied' })
          } catch (error) {
            const msg = `Failed to apply synced project metadata "${meta.key}": ${errorMessage(error)}`
            warnings.push(msg)
            this.deps.log?.('warn', `Failed to apply synced project metadata: ${errorKind(error)}`)
            projectMetaOutcomes.push({ status: 'failed', reason: errorMessage(error) })
          }
        }
      }
      outcomes.projectMetaUpserts = projectMetaOutcomes
    }

    // 8. 同步写入或删除用户工作流后清理元数据并广播刷新 WorkflowLibrary
    if (
      (request.refreshWorkflows ||
        (request.workflowDeletes && request.workflowDeletes.length > 0)) &&
      this.deps.workflows
    ) {
      try {
        await this.deps.workflows.syncRefresh(request.workflowDeletes ?? [])
      } catch (error) {
        const msg = `Failed to refresh workflows after sync: ${errorMessage(error)}`
        warnings.push(msg)
        this.deps.log?.('warn', `Failed to refresh workflows after sync: ${errorKind(error)}`)
      }
    }

    await this.settle()
    if (request.restoreBotPersonas && this.deps.bots.restoreSyncedBots) {
      await this.deps.bots.restoreSyncedBots()
      return { appliedCustomSkills, warnings, outcomes, botPersonasRestored: true }
    }
    return { appliedCustomSkills, warnings, outcomes }
  }

  private async resolveRepoId(projectPath: string): Promise<string | null> {
    if (this.deps.resolveProjectRepoId) {
      try {
        const raw = await this.deps.resolveProjectRepoId(projectPath)
        return raw ? normalizePortableRepoId(raw) : null
      } catch {
        return null
      }
    }
    return readGitOriginRepoId(projectPath)
  }

  private buildProjectIdentities(): Promise<ProjectIdentity[]> {
    const openProjects = this.deps.listProjects().filter((project) => project.archivedAt == null)
    return buildPortableProjectIdentities(openProjects, (projectPath) =>
      this.resolveRepoId(projectPath),
    )
  }

  private resolveMemoryScope(
    ref: {
      layer: 'global' | 'project' | 'bot'
      projectKey?: string | null
      projectName?: string | null
      folderName?: string | null
      repoId?: string | null
      botId?: string | null
    },
    identities: readonly ProjectIdentity[],
  ):
    | { layer: 'global' }
    | { layer: 'project'; project: string }
    | { layer: 'bot'; botId: string }
    | null {
    if (ref.layer === 'global') return { layer: 'global' }
    if (ref.layer === 'bot') {
      return ref.botId ? { layer: 'bot', botId: ref.botId } : null
    }
    const matched = matchPortableProject(
      {
        folderName: ref.folderName,
        projectName: ref.projectName,
        projectKey: ref.projectKey,
        repoId: ref.repoId,
      },
      identities,
    )
    return matched ? { layer: 'project', project: matched.project.path } : null
  }
}
