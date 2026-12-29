import { createHash, randomUUID } from 'node:crypto'
import { lstat, readdir, readFile, rm, writeFile } from 'node:fs/promises'
import path from 'node:path'
import {
  BOT_EXPORT_MAX_BYTES,
  BOT_MOVE_MAX_BYTES,
  BOT_ROLE_CHARS,
  BOT_TERMINAL_STATUSES,
  botPersonalBotId,
  botRoutingMode,
  hostSupportsVerifiedBotMove,
  settleBotGrantHolds,
  type Bot,
  type BotAvatar,
  type BotChangeFailReason,
  type BotHostTarget,
  type BotMoveAvatarFile,
  type BotMoveBundle,
  type BotMoveFile,
  type BotMoveInResult,
  type BotMoveVerification,
  type BotRelocationInfo,
  type BotRemoteAnswer,
  type BotRemoteCall,
  type BotRequest,
  type BotView,
} from '@shared/bots'
import { harnessOf, type HarnessId } from '@shared/agents'
import { hostKnownSince, SINCE_KETTU_0_1_107 } from '@shared/yuyu/kettu-version'
import { scopeOfLevel } from '@shared/bot-grants'
import { hostReachable, unreachableText } from '@shared/host-reach'
import { canonicalJson, isRecord } from '@shared/mcp-tool-schema'
import type { Platform } from '@shared/platform'
import { writeFileAtomic } from '../storage'
import { botMoveBundle } from '../validate/bots'
import { HostError, invalidParams, notFound } from '../errors'
import type { AwayBotWork } from '../sessions/moved-bot-chats'
import { t, tYuyu } from '../i18n'
import { avatarFiles } from './avatar-files'
import { saveBotPatch } from './bot-write'
import type { BotChannelManager } from './channels/manager'
import { botExportName, botExportZip } from './export'
import {
  canonicalMovePath,
  restoreSetAsideDir,
  setAsideExistingDir,
  validateMoveFiles,
} from './move-files'
import {
  type BotStorage,
  collectMoveFiles,
  expectedMoveChecks,
  extractMoveVerification,
  inspectMoveFiles,
  isSafeMovePath,
  movedBot,
  parseMovedBot,
  parseMovedRequest,
  verifyMoveAvatars,
  verifyMoveEntries,
  writeMoveFiles,
  type BotRoleSnapshot,
} from './storage'
import type { BotManagerDeps } from './manager-deps'
import { mebibytes } from './chat-text'
import { blankMainChat, withReturnedChats } from './moved-chats'
import type { BotGroups } from './bot-groups'
import type { RequestLedger } from './request-ledger'
import { OLDER_REQUESTS } from './request-store'
import type { BotTargets } from './bot-targets'

const MOVE_WRITE_WAIT_MS = 10_000

// Earlier versions leave out work of an agent whose id they cannot parse, even if the
// Bot itself moves successfully. A disabled agent can still have readable history.
const READS_AGENT_SINCE: Partial<Record<HarnessId, string>> = {
  kiro: '0.2.1',
  trae: '0.2.1',
  deveco: '0.2.5',
  openclaw: '0.2.5',
  doubao: '0.2.7',
  plugin: SINCE_KETTU_0_1_107,
}

/** The destination has no copy of the missing parents to check the origin against. */
function restrictDescendants(requests: Map<string, BotRequest>, omitted: string[]): void {
  const children = new Map<string, BotRequest[]>()
  for (const request of requests.values()) {
    const parent = request.parentRequestId
    if (!parent) continue
    const list = children.get(parent) ?? []
    list.push(request)
    children.set(parent, list)
  }
  const pending = new Set(omitted)
  for (const parent of pending) {
    for (const child of children.get(parent) ?? []) {
      pending.add(child.id)
      requests.set(child.id, {
        ...child,
        turnOrigin: 'outside',
        turnCeiling: 'read',
        level: 'read',
        scope: scopeOfLevel('read'),
      })
    }
  }
}

// The bundle validator preserves the versioned Bot definition, including fields older
// receivers ignore. Keep the transfer id out of the Bot that is installed or moved on.
interface PendingMove extends NonNullable<BotView['pendingMove']> {
  paused: boolean
  digest?: string
  configDigest?: string
  windows?: boolean
}

function digest(text: string): string {
  return createHash('sha256').update(text).digest('hex')
}

// Chat state stays on this computer and relocation itself changes during handover.
function configDigest(text: string): string | null {
  try {
    const config: unknown = JSON.parse(text)
    if (!isRecord(config)) return null
    for (const key of [
      'chats',
      'defaultChatId',
      'mainSessionId',
      'unread',
      'relocatedTo',
      'updatedAt',
    ]) {
      delete config[key]
    }
    return digest(canonicalJson(config))
  } catch {
    return null
  }
}

function validMoveId(id: unknown): id is string {
  return typeof id === 'string' && /^[a-f0-9]{8}-(?:[a-f0-9]{4}-){3}[a-f0-9]{12}$/.test(id)
}

async function readMoveFile(file: string): Promise<string | null> {
  return readFile(file, 'utf8').catch((error: NodeJS.ErrnoException) => {
    if (error.code === 'ENOENT') return null
    throw error
  })
}

async function pendingMove(file: string): Promise<PendingMove | null> {
  const text = await readMoveFile(file)
  if (text === null) return null
  const value: unknown = JSON.parse(text)
  if (
    !isRecord(value) ||
    !validMoveId(value.moveId) ||
    typeof value.hostId !== 'string' ||
    typeof value.paused !== 'boolean'
  ) {
    throw new HostError('conflict', 'Could not read the pending Bot move.')
  }
  return {
    moveId: value.moveId,
    hostId: value.hostId,
    paused: value.paused,
    ...(typeof value.digest === 'string' ? { digest: value.digest } : {}),
    ...(typeof value.configDigest === 'string' ? { configDigest: value.configDigest } : {}),
    ...(value.windows === true ? { windows: true } : {}),
    hostName: typeof value.hostName === 'string' ? value.hostName : value.hostId,
    at: typeof value.at === 'number' ? value.at : (await lstat(file)).mtimeMs,
  }
}

/** What it needs of the Bot manager. */
export interface BotMovesHost {
  readonly deps: BotManagerDeps
  readonly storage: BotStorage
  readonly channels: BotChannelManager
  readonly bots: Map<string, Bot>
  readonly roles: Map<string, BotRoleSnapshot>
  readonly requests: RequestLedger
  readonly targets: BotTargets
  readonly groups: BotGroups
  now(): number
  load(): Promise<void>
  disposed(): boolean
  pendingBotWrite(botId: string): Promise<void> | undefined
  writeBot(botId: string, write: () => Promise<void>): Promise<void>
  refreshRole(botId: string, options?: { forceRead?: boolean }): Promise<BotRoleSnapshot>
  scheduleDrainForBots(botIds: Iterable<string>): void
  returnAssistantCards(bot: Bot): Promise<void>
  pendingWebhooks(botId: string): number
  openChatSessions(bot: Bot): string[]
  emitBotChanged(bot: Bot, options?: { refreshRole?: boolean }): Promise<BotView>
  persistRequests(): Promise<void>
  persistBot(botId: string): Promise<void>
  /** Marks the chat of an archived session archived. */
  syncChatArchived(sessionId: string): Promise<unknown>
  removeBotRecord(
    botId: string,
    mode:
      | { kind: 'delete'; keepSessions: boolean }
      | {
          kind: 'moved'
          hostId: string
          hostName?: string
          finishFiles(leftChats: boolean): Promise<void>
        },
  ): Promise<void>
  callRemote(call: BotRemoteCall): Promise<BotRemoteAnswer>
}

/** Exporting a Bot and moving it to another computer. */
export class BotMoves {
  private readonly moving = new Set<string>()
  private readonly fileWrites = new Map<
    string,
    { count: number; drained: PromiseWithResolvers<void>; deleted: AbortController }
  >()

  isMoving(botId: string): boolean {
    return this.moving.has(botId)
  }

  constructor(private readonly host: BotMovesHost) {}

  private pendingFile(botId: string): string {
    return path.join(this.host.storage.botDir(botId), 'move-out.json')
  }

  private bundleFile(botId: string, move: PendingMove): string {
    return path.join(this.host.storage.botDir(botId), `move-out-${move.moveId}.json`)
  }

  private async readBundle(botId: string, move: PendingMove): Promise<BotMoveBundle> {
    const text = await readFile(this.bundleFile(botId, move), 'utf8')
    if (digest(text) !== move.digest) throw new HostError('conflict', tYuyu('botMoveBusy'))
    const bundle = botMoveBundle(JSON.parse(text))
    if (
      bundle.bot.id !== botId ||
      bundle.toHostId !== move.hostId ||
      !('moveId' in bundle.bot) ||
      bundle.bot.moveId !== move.moveId
    ) {
      throw new HostError('conflict', tYuyu('botMoveBusy'))
    }
    return bundle
  }

  private async clearTransfer(botId: string, move: PendingMove): Promise<void> {
    await rm(this.pendingFile(botId), { force: true })
    if (move.digest) await rm(this.bundleFile(botId, move), { force: true })
  }

  /** Files can take arbitrarily long. Only a move waits for them, never another chat or edit. */
  async writeFiles<T>(botId: string, write: (deleted: AbortSignal) => Promise<T>): Promise<T> {
    await this.checkResume(botId)
    // No await between checking admission and counting this write.
    if (this.isMoving(botId) || this.host.disposed()) {
      throw new HostError('conflict', tYuyu('botMoveBusy'))
    }
    if (!this.host.bots.has(botId)) throw notFound(`Bot ${botId} not found`)
    let writes = this.fileWrites.get(botId)
    if (!writes) {
      writes = { count: 0, drained: Promise.withResolvers<void>(), deleted: new AbortController() }
      this.fileWrites.set(botId, writes)
    }
    writes.count++
    try {
      return await write(writes.deleted.signal)
    } finally {
      if (--writes.count === 0) {
        if (this.fileWrites.get(botId) === writes) this.fileWrites.delete(botId)
        writes.drained.resolve()
      }
    }
  }

  /** Timing out abandons only this move. A retry still has to wait for unfinished writes. */
  private async waitForWrites(bot: Bot): Promise<void> {
    const files = this.fileWrites.get(bot.id)
    const config = this.host.pendingBotWrite(bot.id)
    if (!files && !config) return
    const timeout = Promise.withResolvers<never>()
    const timer = setTimeout(() => {
      timeout.reject(new HostError('conflict', tYuyu('botMoveSaving', { name: bot.name })))
    }, MOVE_WRITE_WAIT_MS)
    timer.unref?.()
    try {
      await Promise.race([Promise.allSettled([config, files?.drained.promise]), timeout.promise])
    } finally {
      clearTimeout(timer)
    }
    if (this.host.disposed()) throw new HostError('conflict', tYuyu('botMoveBusy'))
  }

  async applySyncedRelocation(
    current: Bot,
    incomingRelocation: BotRelocationInfo,
    now: number,
  ): Promise<{ status: 'updated' | 'skipped' }> {
    let savedRelocated: Bot | null = null
    await this.host.writeBot(current.id, async () => {
      const latest = this.host.bots.get(current.id)
      if (!latest) return
      const next: Bot = {
        ...latest,
        paused: true,
        unread: false,
        relocatedTo: incomingRelocation,
        updatedAt: now,
      }
      savedRelocated = await saveBotPatch(this.host.bots, this.host.storage, latest, next)
      if (savedRelocated && !this.isMoving(current.id)) {
        await this.clearPendingAfterRelocation(current.id)
      }
    })
    if (!savedRelocated) return { status: 'skipped' }
    await this.host.channels.syncAll()
    const relocated = this.host.bots.get(current.id) ?? savedRelocated
    if (botPersonalBotId(this.host.deps.settings().bots) === current.id) {
      await this.host.deps
        .updateBotGlobalSettings?.({ personalBotId: null })
        .catch((error: unknown) => {
          this.host.deps.log(
            'warn',
            `Could not clear personalBotId for relocated Bot ${current.id}: ${(error as Error).message}`,
          )
        })
      this.host.deps.emit({
        type: 'bot.personalChanged',
        personalBotId: null,
        routingMode: botRoutingMode(this.host.deps.settings().bots),
      })
      await this.host.returnAssistantCards(relocated)
    }
    await this.host.emitBotChanged(this.host.bots.get(current.id) ?? relocated)
    return { status: 'updated' }
  }

  private async clearPendingAfterRelocation(botId: string, moveId?: string): Promise<void> {
    const relocation = this.host.bots.get(botId)?.relocatedTo
    if (!relocation || relocation.leaving) return
    const move = await pendingMove(this.pendingFile(botId))
    if (move?.hostId !== relocation.hostId || (moveId && move.moveId !== moveId)) return
    await this.clearTransfer(botId, move)
  }

  async pendingView(bot: Bot): Promise<Pick<BotView, 'pendingMove'>> {
    if (!bot.paused || bot.relocatedTo) return {}
    const move = await pendingMove(this.pendingFile(bot.id)).catch((error: unknown) => {
      this.host.deps.log('warn', `Could not read pending move for Bot ${bot.id}: ${String(error)}`)
      return null
    })
    if (!move) return {}
    const { moveId, hostId, hostName, at } = move
    return { pendingMove: { moveId, hostId, hostName, at } }
  }

  async checkResume(botId: string): Promise<void> {
    if (this.isMoving(botId)) throw new HostError('conflict', tYuyu('botMoveBusy'))
    await this.clearPendingAfterRelocation(botId)
    const move = await pendingMove(this.pendingFile(botId))
    if (move) throw new HostError('conflict', tYuyu('botMoveWaiting', { host: move.hostName }))
    if (this.isMoving(botId)) throw new HostError('conflict', tYuyu('botMoveBusy'))
  }

  private receivedMarker(moveId: string): string {
    if (!validMoveId(moveId)) throw invalidParams('Invalid Bot move id.')
    return path.join(path.dirname(this.host.storage.requestsFile), `bot-received-${moveId}`)
  }

  /** A late delivery must see the withdrawal, including after either host restarts. */
  async cancelMoveIn(botId: string, moveId: string) {
    await this.host.load()
    const marker = this.receivedMarker(moveId)
    if (this.isMoving(botId)) throw new HostError('conflict', tYuyu('botMoveBusy'))
    this.moving.add(botId)
    try {
      const received = await readMoveFile(marker)
      if (
        this.host.bots.has(botId) ||
        this.host.storage.unreadableBotIds.includes(botId) ||
        (received !== null && received !== 'cancelled' && received !== 'deleted')
      ) {
        return { arrived: true as const }
      }
      if (received !== 'cancelled') await writeFileAtomic(marker, 'cancelled', 0o600)
      return { cancelled: moveId }
    } finally {
      this.moving.delete(botId)
    }
  }

  /** Only an explicit deletion releases the sender. Moving on still leaves a live copy. */
  async deleteBot(botId: string, keepSessions: boolean): Promise<void> {
    await this.host.load()
    if (this.isMoving(botId)) throw new HostError('conflict', tYuyu('botMoveBusy'))
    this.moving.add(botId)
    try {
      const bot = this.host.bots.get(botId)
      let marker: string | undefined
      if (bot && !bot.relocatedTo && !(await pendingMove(this.pendingFile(botId)))) {
        const file = path.join(this.host.storage.botDir(botId), 'move-in.json')
        const receipt: unknown = await readMoveFile(file)
          .then((text) => text && JSON.parse(text))
          .catch(() => null)
        if (isRecord(receipt) && validMoveId(receipt.moveId)) {
          marker = this.receivedMarker(receipt.moveId)
        }
      }
      this.fileWrites.get(botId)?.deleted.abort()
      this.fileWrites.delete(botId)
      await this.host.removeBotRecord(botId, { kind: 'delete', keepSessions })
      if (marker) await writeFileAtomic(marker, 'deleted', 0o600)
    } finally {
      this.moving.delete(botId)
    }
  }

  async keepHere(botId: string, moveId: string, confirmOffline: boolean) {
    const result = await this.tryKeepHere(botId, moveId, confirmOffline)
    if (!result && !this.host.bots.get(botId)?.paused) this.host.scheduleDrainForBots([botId])
    return result
  }

  private async tryKeepHere(
    botId: string,
    moveId: string,
    confirmOffline: boolean,
  ): Promise<void | { confirmOffline: true }> {
    await this.host.load()
    const busy = () => new HostError('conflict', tYuyu('botMoveBusy'))
    if (this.isMoving(botId)) throw busy()
    this.moving.add(botId)
    try {
      const file = this.pendingFile(botId)
      const move = await pendingMove(file)
      const bot = this.host.bots.get(botId)
      if (!move || move.moveId !== moveId || !bot?.paused || bot.relocatedTo) throw busy()
      // A list cannot distinguish an absent Bot from one still being written.
      const answer = await this.host.callRemote({
        kind: 'has_bot',
        hostId: move.hostId,
        botId,
        moveId,
      })
      if (answer.ok) {
        if (!isRecord(answer.data)) throw busy()
        if (answer.data.arrived === true)
          throw new HostError('conflict', tYuyu('botMoveArrived', { host: move.hostName }))
        if (answer.data.cancelled !== moveId) throw busy()
      } else {
        if (answer.code !== 'offline') throw new HostError('conflict', answer.message)
        if (!confirmOffline) return { confirmOffline: true }
      }
      await this.host.writeBot(botId, async () => {
        const current = this.host.bots.get(botId)
        if (!current?.paused || current.relocatedTo || (await pendingMove(file))?.moveId !== moveId)
          throw busy()
        const next = {
          ...current,
          paused: move.paused,
          updatedAt: this.host.now(),
          homeClaimedAt: Math.max(this.host.now(), (current.homeClaimedAt ?? 0) + 1),
        }
        await rm(file)
        try {
          await this.host.storage.saveBotConfig(next)
        } catch (error) {
          await writeFileAtomic(file, JSON.stringify(move), 0o600)
          throw error
        }
        this.host.bots.set(botId, next)
        if (move.digest) await rm(this.bundleFile(botId, move), { force: true })
      })
      await this.host.channels.syncAll()
      await this.host.emitBotChanged(this.host.bots.get(botId)!)
    } finally {
      this.moving.delete(botId)
    }
  }

  /**
   * A zip of the Bot's definition, ROLE.md, chats, memory and space, for the user to keep before
   * deleting it. Refused once its files or the zip pass `limit`.
   */
  async export(
    botId: string,
    limit = BOT_EXPORT_MAX_BYTES,
  ): Promise<{ fileName: string; bytes: Uint8Array }> {
    await this.host.load()
    const bot = this.host.bots.get(botId)
    if (!bot) throw notFound(`Bot ${botId} not found`)
    const budget = { left: limit }
    const avatars: BotMoveFile[] = []
    for (const fileName of new Set(avatarFiles(bot.avatar))) {
      const bytes = await readMovedAvatar(this.host.storage.botDir(bot.id), fileName)
      if (!bytes) continue
      budget.left -= bytes.byteLength
      if (budget.left < 0) {
        throw new HostError(
          'conflict',
          t(limit < BOT_EXPORT_MAX_BYTES ? 'bot.export.tooLargeHere' : 'bot.export.tooLarge', {
            mb: mebibytes(limit),
          }),
        )
      }
      avatars.push({ path: fileName, data: bytes.toString('base64') })
    }
    const primaryAvatarFile =
      bot.avatar.kind === 'image' || bot.avatar.kind === 'pack' ? bot.avatar.file : null
    const avatar = primaryAvatarFile
      ? (avatars.find((entry) => entry.path === primaryAvatarFile) ?? null)
      : null
    let memory: BotMoveFile[]
    let space: BotMoveFile[]
    try {
      ;({ memory, workspace: space } = await this.collectFiles(bot.id, budget, limit))
    } catch {
      throw new HostError(
        'conflict',
        t(limit < BOT_EXPORT_MAX_BYTES ? 'bot.export.tooLargeHere' : 'bot.export.tooLarge', {
          mb: mebibytes(limit),
        }),
      )
    }
    const chats = (await this.host.deps.sessions.botChatTurns?.(bot.id)) ?? []
    const names = new Map(this.host.deps.agents().map((agent) => [agent.id, agent.name]))
    const roleSnapshot = await this.host.refreshRole(bot.id)
    const bytes = await botExportZip({
      bot: this.host.bots.get(bot.id) ?? bot,
      roleMarkdown: roleSnapshot.markdown,
      avatar,
      avatars,
      chats,
      memory,
      space,
      agentName: (agentId) => names.get(agentId) ?? agentId,
    })
    if (bytes.byteLength > limit) {
      throw new HostError(
        'conflict',
        t(limit < BOT_EXPORT_MAX_BYTES ? 'bot.export.tooLargeHere' : 'bot.export.tooLarge', {
          mb: mebibytes(limit),
        }),
      )
    }
    return { fileName: botExportName(bot, this.host.now()), bytes }
  }

  /**
   * Moves a Bot to another home computer with its role, memory, folder, grants and work record,
   * once no work of its own still runs. Its chats stay here, archived and read-only, and work
   * sessions stay owned by the Bot with their home host updated.
   */
  async moveHome(botId: string, hostId: string, skipUnread?: string): Promise<void> {
    await this.host.load()
    const bot = this.host.bots.get(botId)
    if (!bot) throw notFound(`Bot ${botId} not found`)
    if (this.isMoving(botId)) throw new HostError('conflict', tYuyu('botMoveBusy'))
    const count = this.host.pendingWebhooks(botId)
    if (count) throw new HostError('conflict', tYuyu('botMovePending', { name: bot.name, count }))
    // Close admission before the first asynchronous step and reopen it on every failure.
    this.moving.add(botId)
    try {
      await this.waitForWrites(bot)
      const current = this.host.bots.get(botId)
      if (!current) throw notFound(`Bot ${botId} not found`)
      await this.move(current, hostId, skipUnread)
    } finally {
      this.moving.delete(botId)
    }
  }

  private async collectFiles(
    botId: string,
    budget: { left: number },
    limit: number,
    target?: Platform,
  ) {
    const memoryDir = this.host.deps.memoryDir?.(botId)
    const collect = (dir: string, folder: string) =>
      collectMoveFiles(dir, budget, limit, {
        target,
        skipped: (rel) =>
          this.host.deps.log('warn', `Skipped Bot ${botId} entry: ${folder}/${rel}`),
      })
    const memory = memoryDir ? await collect(memoryDir, 'memory') : []
    const workspace = await collect(this.host.storage.workspaceDir(botId), 'workspace')
    return { memory, workspace }
  }

  private async move(bot: Bot, hostId: string, skipUnread?: string): Promise<void> {
    const botId = bot.id
    // The other computer has it already, and only clearing this copy away failed.
    if (bot.relocatedTo?.leaving) return this.finishLeaving(bot)
    const pendingFile = this.pendingFile(botId)
    const pending = await pendingMove(pendingFile)
    if (pending && pending.hostId !== hostId) {
      throw new HostError('conflict', tYuyu('botMoveWaiting', { host: pending.hostName }))
    }
    const unfinished = [...this.host.requests.values()].some(
      (r) => r.botId === botId && !BOT_TERMINAL_STATUSES.has(r.status),
    )
    const mainRunning = this.host
      .openChatSessions(bot)
      .some((sessionId) => this.host.deps.sessions.isSessionRunning(sessionId))
    if (unfinished || mainRunning) {
      throw new HostError(
        'conflict',
        `Bot "${bot.name}" still has work running or waiting. Move it once that work has finished or been cancelled.`,
      )
    }
    const targets = await this.host.targets.discoverAllTargets()
    const target = targets.find((t) => t.hostId === hostId)
    if (!target) throw notFound(`Computer ${hostId} not found`)
    if (!hostReachable(target)) {
      throw new HostError('conflict', unreachableText(target, `${target.name} is offline.`))
    }
    if (!hostSupportsVerifiedBotMove(target.version)) {
      throw new HostError('conflict', t('bot.move.targetNeedsUpdate', { name: target.name }))
    }

    // A retry must send exactly the original bytes, even if the source has since changed.
    const transfer: PendingMove = pending ?? {
      moveId: randomUUID(),
      hostId,
      hostName: target.name,
      at: this.host.now(),
      paused: bot.paused,
    }
    let bundle: BotMoveBundle
    if (transfer.digest) {
      bundle = await this.readBundle(botId, transfer)
    } else {
      bundle = await this.pack(bot, target, skipUnread)
      const outgoing = { ...bundle.bot, paused: transfer.paused, moveId: transfer.moveId }
      bundle = { ...bundle, bot: outgoing }
      const text = JSON.stringify(bundle)
      transfer.digest = digest(text)
      transfer.windows = target.platform === 'win32'
      await writeFileAtomic(this.bundleFile(botId, transfer), text, 0o600)
    }
    const current = this.host.bots.get(botId)
    if (!current || current.relocatedTo) throw new HostError('conflict', tYuyu('botMoveBusy'))
    const botDir = this.host.storage.botDir(botId)
    const config = path.join(botDir, 'bot.json')
    if (!transfer.configDigest) {
      // Only publish a pending decision once the pause is durable.
      try {
        this.host.bots.set(botId, { ...current, paused: true })
        await this.host.persistBot(botId)
        const hash = configDigest(await readFile(config, 'utf8'))
        if (!hash) throw new HostError('conflict', tYuyu('botMoveBusy'))
        transfer.configDigest = hash
        await writeFileAtomic(pendingFile, JSON.stringify(transfer), 0o600)
      } catch (error) {
        const latest = this.host.bots.get(botId)
        if (latest && !latest.relocatedTo && !pending) {
          this.host.bots.set(botId, { ...latest, paused: current.paused })
          await this.host.persistBot(botId)
          await rm(this.bundleFile(botId, transfer), { force: true })
        }
        throw error
      }
    }
    await this.host.channels.syncAll()
    const res = await this.host
      .callRemote({ kind: 'move_bot', hostId, bundle })
      .finally(() => this.clearPendingAfterRelocation(botId, transfer.moveId))
    if (!res.ok) {
      const local = this.host.bots.get(botId)
      if (
        local &&
        !local.relocatedTo &&
        !pending &&
        (res.unsent || !['timeout', 'offline', 'failed', 'unsure'].includes(res.code))
      ) {
        this.host.bots.set(botId, { ...local, paused: transfer.paused })
        await this.host.persistBot(botId)
        await this.clearTransfer(botId, transfer)
        await this.host.channels.syncAll()
      }
      const latest = this.host.bots.get(botId)
      if (latest) await this.host.emitBotChanged(latest)
      throw new HostError('conflict', res.message)
    }

    // The target host has already activated the Bot. Always retire this local copy so only one
    // Bot stays active, but keep the original files on disk if verification fails or is absent.
    const expectedWorkspace = expectedMoveChecks(bundle.workspace)
    const expectedMemory = expectedMoveChecks(bundle.memory)
    const expectedAvatars = (bundle.avatarFiles ?? []).map((entry) => ({
      fileName: entry.fileName,
      size: Buffer.from(entry.data, 'base64').byteLength,
    }))
    const hasFilesToVerify =
      expectedWorkspace.length > 0 || expectedMemory.length > 0 || expectedAvatars.length > 0
    const verification = extractMoveVerification(res.data)
    let verificationIssue: { kind: 'missing' } | { kind: 'mismatch'; detail: string } | null = null
    if (hasFilesToVerify && !verification) {
      verificationIssue = { kind: 'missing' }
    } else if (verification) {
      const checkExecutable = verification.preservesExecutable
      const mismatch =
        verifyMoveEntries('workspace', expectedWorkspace, verification.workspace, {
          checkExecutable,
          requireExecutable: checkExecutable,
        }) ??
        verifyMoveEntries('memory', expectedMemory, verification.memory, {
          checkExecutable,
          requireExecutable: checkExecutable,
        }) ??
        verifyMoveAvatars(expectedAvatars, verification.avatars)
      if (mismatch) verificationIssue = { kind: 'mismatch', detail: mismatch }
    }

    const disk = await readFile(config, 'utf8')
    if (configDigest(disk) !== transfer.configDigest) {
      await writeFileAtomic(path.join(botDir, `bot.edited-${transfer.moveId}.json`), disk, 0o600)
      verificationIssue ??= { kind: 'mismatch', detail: 'bot.json' }
    }
    const keepFiles = verificationIssue !== null
    // Written down first, so a stop from here on leaves no second Bot at work on this computer.
    const left: Bot = {
      ...(this.host.bots.get(botId) ?? bot),
      paused: true,
      relocatedTo: {
        hostId,
        hostName: target.name,
        at: this.host.now(),
        leaving: true,
        ...(keepFiles ? { keepFiles: true as const } : {}),
      },
    }
    this.host.bots.set(botId, left)
    await this.host.persistBot(botId)
    await this.finishLeaving(left, verificationIssue, bundle, transfer)
  }

  private async pack(bot: Bot, target: BotHostTarget, skipUnread?: string): Promise<BotMoveBundle> {
    const botId = bot.id
    const hostId = target.hostId!
    const budget = { left: BOT_MOVE_MAX_BYTES }
    const roleSnapshot = await this.host.refreshRole(bot.id)
    const latestBot = this.host.bots.get(bot.id) ?? bot
    const collectedAvatars: BotMoveAvatarFile[] = []
    for (const fileName of new Set(avatarFiles(latestBot.avatar))) {
      const bytes = await readMovedAvatar(this.host.storage.botDir(bot.id), fileName)
      if (!bytes) continue
      budget.left -= bytes.byteLength
      if (budget.left < 0) {
        throw new HostError(
          'conflict',
          `The Bot's files are larger than ${Math.round(BOT_MOVE_MAX_BYTES / 1024 / 1024)} MB.`,
        )
      }
      collectedAvatars.push({ fileName, data: bytes.toString('base64') })
    }
    const primaryAvatarFile =
      latestBot.avatar.kind === 'image' || latestBot.avatar.kind === 'pack'
        ? latestBot.avatar.file
        : null
    const avatar: BotMoveBundle['avatar'] = primaryAvatarFile
      ? (collectedAvatars.find((entry) => entry.fileName === primaryAvatarFile) ?? null)
      : null
    const { memory, workspace } = await this.collectFiles(
      bot.id,
      budget,
      BOT_MOVE_MAX_BYTES,
      target.platform,
    )
    const older = await this.host.storage.records.allRequests(botId)
    if (!older) throw new HostError('unavailable', 'The work record could not be read. Try again.')
    const requests = new Map(older.requests.map((request) => [request.id, request]))
    for (const r of this.host.requests.values()) if (r.botId === botId) requests.set(r.id, r)
    const unsupported = [...requests.values()].filter(({ agentId }) => {
      const since = READS_AGENT_SINCE[harnessOf(agentId)]
      return (
        since &&
        !hostKnownSince(target.version, since) &&
        !target.agents?.some((agent) => agent.id === agentId)
      )
    })
    if (unsupported.length) {
      throw new HostError(
        'conflict',
        tYuyu('botMoveUpdate', {
          host: target.name,
          ids: unsupported.map((r) => r.id).join(', '),
        }),
      )
    }
    const unread = tYuyu('botMoveUnread', { name: latestBot.name })
    if (this.host.storage.unreadable[0].namesField('botId', botId, 'requests', true)) {
      throw new HostError('conflict', unread)
    }
    if (older.unread.length) {
      const unreadIds = older.unread.map((row) => row.id).sort()
      const copy = JSON.stringify({ botId, rows: older.unread })
      const token = createHash('sha256').update(hostId).update('\0').update(copy).digest('hex')
      if (token !== skipUnread) {
        throw new HostError('conflict', unread, { unreadIds, skipUnread: token })
      }
      // Keep the originals outside the Bot's directory even if an earlier backup was removed.
      const file = path.join(path.dirname(this.host.storage.requestsFile), `bot-move-${token}.json`)
      await writeFileAtomic(file, copy, 0o600)
      restrictDescendants(requests, unreadIds)
    }
    const groupName = await this.host.groups.nameFor(botId).catch(() => null)
    const bundle: BotMoveBundle = {
      toHostId: hostId,
      // Chat sessions stay behind on this computer, so only the main chat goes along.
      bot: movedBot({
        ...latestBot,
        mainSessionId: null,
        unread: false,
        chats: blankMainChat(latestBot),
      }),
      roleMarkdown: roleSnapshot.markdown,
      avatar,
      ...(collectedAvatars.length > 0 ? { avatarFiles: collectedAvatars } : {}),
      memory,
      workspace,
      requests: [...requests.values()],
      ...(groupName !== null ? { groupName } : {}),
    }
    if (requests.size && !hostKnownSince(target.version, SINCE_KETTU_0_1_107)) {
      // Older computers keep one history for all their Bots. Check it just before sending.
      const result =
        requests.size <= OLDER_REQUESTS
          ? await this.host.callRemote({ kind: 'count_bot_requests', hostId })
          : null
      const count = result?.ok ? result.data : null
      if (
        typeof count !== 'number' ||
        !Number.isSafeInteger(count) ||
        count < 0 ||
        count + requests.size > OLDER_REQUESTS
      ) {
        throw new HostError('conflict', tYuyu('botMoveHistoryLimit', { host: target.name }))
      }
    }
    return bundle
  }

  private async matchesSource(
    dir: string,
    memory: string | null,
    bundle: BotMoveBundle,
    move: PendingMove,
  ): Promise<boolean> {
    const budget = { left: BOT_MOVE_MAX_BYTES }
    const collect = (folder: string) =>
      collectMoveFiles(folder, budget, BOT_MOVE_MAX_BYTES, {
        target: move.windows ? 'win32' : undefined,
        skipped: () => {},
      })
    if (
      configDigest(await readFile(path.join(dir, 'bot.json'), 'utf8')) !== move.configDigest ||
      ((await readMoveFile(path.join(dir, 'ROLE.md'))) ?? '') !== bundle.roleMarkdown ||
      canonicalJson(await collect(path.join(dir, 'workspace'))) !==
        canonicalJson(bundle.workspace) ||
      canonicalJson(memory ? await collect(memory) : []) !== canonicalJson(bundle.memory)
    ) {
      return false
    }
    const known = new Set(['bot.json', 'move-in.json', 'ROLE.md', 'workspace'])
    for (const entry of bundle.avatarFiles ?? []) {
      known.add(entry.fileName)
      const bytes = await readMovedAvatar(dir, entry.fileName)
      if (bytes?.toString('base64') !== entry.data) return false
    }
    return (await readdir(dir)).every((file) => known.has(file))
  }

  /** Clears away what is left here of a Bot another computer has taken in, apart from its chats. */
  private async finishLeaving(
    bot: Bot,
    issue: { kind: 'missing' } | { kind: 'mismatch'; detail: string } | null = null,
    sent?: BotMoveBundle,
    transfer?: PendingMove,
  ): Promise<void> {
    const hostId = bot.relocatedTo?.hostId
    const current = this.host.bots.get(bot.id)
    if (
      !hostId ||
      !current?.relocatedTo?.leaving ||
      current.relocatedTo.hostId !== hostId ||
      current.relocatedTo.at !== bot.relocatedTo?.at
    )
      return
    const hostName = bot.relocatedTo.hostName ?? hostId
    const memoryDir = this.host.deps.memoryDir?.(bot.id) ?? null
    let paths: string[] = []
    await this.host.removeBotRecord(bot.id, {
      kind: 'moved',
      hostId,
      hostName,
      finishFiles: async (leftChats) => {
        const move = transfer ?? (await pendingMove(this.pendingFile(bot.id)))
        const bundle =
          sent ??
          (move?.digest && move.hostId === hostId
            ? await this.readBundle(bot.id, move).catch(() => null)
            : null)
        if (move) await this.clearTransfer(bot.id, move)
        paths = await this.host.storage.finishMove(
          bot.id,
          memoryDir,
          leftChats,
          move && bundle && !bot.relocatedTo?.keepFiles
            ? (dir, memory) => this.matchesSource(dir, memory, bundle, move)
            : null,
        )
      },
    })
    this.host.deps.log('info', `Bot ${bot.id} moved to ${hostName}`)
    if (paths.length) {
      const params = { name: bot.name, host: hostName, path: paths.join(', ') }
      const message =
        issue?.kind === 'missing'
          ? t('bot.move.unverifiedKept', params)
          : issue
            ? t('bot.move.verifyFailedKept', { ...params, detail: issue.detail })
            : tYuyu('botMoveKept', params)
      throw new HostError('conflict', message, { moveKept: true })
    }
  }

  /** Finishes the moves a stop of Kettu cut off after the other computer had the Bot. */
  async finishCutMoves(): Promise<void> {
    for (const bot of [...this.host.bots.values()]) {
      if (!bot.relocatedTo?.leaving || this.isMoving(bot.id)) continue
      this.moving.add(bot.id)
      try {
        await this.finishLeaving(bot)
      } catch (error) {
        this.host.deps.log('warn', `Could not finish the move of Bot ${bot.id}: ${String(error)}`)
      } finally {
        this.moving.delete(bot.id)
      }
    }
  }

  /**
   * Gives Bots that live here what is kept from before they moved away: one Bot that just came
   * in, or all of them at start, after a stop in between.
   */
  async bringBack(botId?: string): Promise<void> {
    await this.bringChatsBack(botId)
    await this.bringWorkBack(botId)
  }

  /**
   * Makes the work sessions here the Bot's own again. Its work record came along, so it tells
   * them from those that a copy of the Bot on another computer, with the same id, sent here.
   * Which computer they name does not: the Bot may come back from another one than it left for.
   */
  private async bringWorkBack(botId?: string): Promise<void> {
    const moved = this.host.deps.sessions.movedChats?.()
    const away = new Map<string, AwayBotWork[]>()
    for (const item of moved?.workAway() ?? []) {
      const bot = this.host.bots.get(item.botId)
      if (!bot || bot.relocatedTo || (botId !== undefined && item.botId !== botId)) continue
      away.set(item.botId, [...(away.get(item.botId) ?? []), item])
    }
    for (const [id, items] of away) {
      try {
        await this.host.requests.recall(items.map((item) => item.requestId))
        const own = items.filter((item) => this.host.requests.get(item.requestId)?.botId === id)
        if (own.length === 0) continue
        let corrected = false
        for (const { requestId, sessionId } of own) {
          const request = this.host.requests.get(requestId)!
          // Another computer may have known this one by an id that says nothing here.
          if (request.sessionId !== sessionId || request.targetHostId === null) continue
          request.targetHostId = null
          corrected = true
        }
        if (corrected) await this.host.persistRequests()
        moved!.takeWorkBack(own.map((item) => item.sessionId))
        const { name, handle } = this.host.bots.get(id)!
        this.host.deps.sessions.syncBotIdentity?.(id, { botName: name, botHandle: handle })
      } catch (error) {
        this.host.deps.log('warn', `Could not bring back the work of Bot ${id}: ${String(error)}`)
      }
    }
  }

  /** The Bot lists its chats before their sessions open, so the next start makes up for a stop. */
  private async bringChatsBack(botId?: string): Promise<void> {
    const moved = this.host.deps.sessions.movedChats?.()
    const kept = moved?.list() ?? []
    for (const id of new Set(kept.map((item) => item.botId))) {
      const bot = this.host.bots.get(id)
      if (!bot || bot.relocatedTo || (botId !== undefined && id !== botId)) continue
      try {
        const chats = kept.filter((item) => item.botId === id)
        this.host.bots.set(id, withReturnedChats(bot, chats))
        await this.host.persistBot(id)
        for (const sessionId of await moved!.giveBack(id)) {
          await this.host.syncChatArchived(sessionId)
        }
      } catch (error) {
        this.host.deps.log('warn', `Could not bring back the chats of Bot ${id}: ${String(error)}`)
      }
    }
  }

  /**
   * Takes in a Bot another computer moved here. `fromHostId` is that computer's id here: what was
   * its own becomes that computer, and what named this one becomes this computer's own.
   */
  async moveIn(bundle: BotMoveBundle, fromHostId: string): Promise<BotMoveInResult> {
    await this.host.load()
    const parsed = parseMovedBot(bundle.bot)
    if (!parsed) throw invalidParams('The moved Bot is not a valid Bot.')
    if (this.isMoving(parsed.id)) throw new HostError('conflict', tYuyu('botMoveBusy'))
    this.moving.add(parsed.id)
    try {
      return await this.receive(bundle, fromHostId, parsed)
    } finally {
      this.moving.delete(parsed.id)
    }
  }

  private async receive(
    bundle: BotMoveBundle,
    fromHostId: string,
    parsed: Bot,
  ): Promise<BotMoveInResult> {
    const { moveId } = bundle.bot as Bot & { moveId?: unknown }
    if (moveId !== undefined && !validMoveId(moveId)) throw invalidParams('Invalid Bot move id.')
    const botDir = this.host.storage.botDir(parsed.id)
    const receiptFile = path.join(botDir, 'move-in.json')
    // Only the id survives deletion or another move. Keep file names and checks with the Bot.
    const marker = moveId && this.receivedMarker(moveId)
    const digest =
      moveId &&
      createHash('sha256')
        .update(canonicalJson([fromHostId, bundle]))
        .digest('hex')
    const hostOf = (hostId: string | null): string | null =>
      hostId === bundle.toHostId ? null : hostId === null ? fromHostId : hostId
    const requests = bundle.requests
      .map((raw) => parseMovedRequest(raw))
      .filter((r): r is BotRequest => r !== null && r.botId === parsed.id)
      .map((r) => ({ ...r, targetHostId: hostOf(r.targetHostId) }))

    if (requests.length !== bundle.requests.length) {
      throw new HostError('conflict', tYuyu('botMoveUnread', { name: parsed.name }))
    }

    const received = marker ? await readMoveFile(marker) : null
    const existing = this.host.bots.get(parsed.id)
    if (existing || received !== null) {
      const conflict = new HostError(
        'conflict',
        `Bot "${parsed.name}" already lives on this computer.`,
      )
      if (!marker || !existing || existing.relocatedTo || existing.homeClaimedAt === undefined) {
        throw conflict
      }
      const text = await readMoveFile(receiptFile)
      const receipt: unknown = text && JSON.parse(text)
      const moveVerification = extractMoveVerification(receipt)
      if (
        !isRecord(receipt) ||
        receipt.digest !== digest ||
        receipt.homeClaimedAt !== existing.homeClaimedAt ||
        !moveVerification ||
        (await pendingMove(path.join(botDir, 'move-out.json')))
      )
        throw conflict

      // A stop after bot.json but before the work record was flushed leaves the
      // verified files in place. Complete only the missing work, never overwrite later edits.
      if (received !== 'done') {
        await this.host.requests.recall(requests.map((request) => request.id))
        for (const request of requests) {
          if (!this.host.requests.has(request.id)) this.host.requests.set(request.id, request)
        }
        await this.host.persistRequests()
        await writeFileAtomic(marker, 'done', 0o600)
        await this.bringBack(parsed.id)
        await this.host.channels.syncAll()
      }
      const current = this.host.bots.get(parsed.id)
      if (!current || current.relocatedTo || current.homeClaimedAt !== existing.homeClaimedAt)
        throw conflict
      const view = await this.host.emitBotChanged(current)
      if (this.host.bots.get(parsed.id)?.homeClaimedAt !== existing.homeClaimedAt) throw conflict
      return { ...view, moveVerification }
    }
    if ([...this.host.bots.values()].some((b) => b.handle === parsed.handle)) {
      throw new HostError('conflict', `Another Bot here already uses @${parsed.handle}.`, {
        reason: 'handle_taken' satisfies BotChangeFailReason,
        handle: parsed.handle,
      })
    }
    const grants = parsed.grants.map((grant) =>
      grant.kind === 'ssh' || grant.kind === 'mcp_tool'
        ? grant
        : { ...grant, hostId: hostOf(grant.hostId) },
    )
    let bot: Bot = {
      ...parsed,
      grants,
      mainSessionId: null,
      chats: blankMainChat(parsed),
      unread: false,
      homeClaimedAt: this.host.now(),
      updatedAt: this.host.now(),
    }
    delete bot.relocatedTo
    delete bot.defaultChatId
    // Their secrets stay in the old computer's key store, so entries are made again here.
    delete bot.webhooks
    bot = settleBotGrantHolds(bot)
    const platform = this.host.deps.platform
    const incomingAvatars = collectIncomingAvatars(bundle, platform)
    const writtenAvatarNames = new Set(incomingAvatars.map((entry) => entry.fileName))
    bot = { ...bot, avatar: reconcileMovedAvatar(bot.avatar, writtenAvatarNames) }

    const movedRoleMarkdown = bundle.roleMarkdown.slice(0, BOT_ROLE_CHARS)
    const movedRole: { snapshot: BotRoleSnapshot | null } = { snapshot: null }
    const memoryDir = this.host.deps.memoryDir?.(bot.id) ?? null
    const preservesExecutable = platform !== 'win32'
    const renamePath = (from: string, to: string) => this.host.storage.renamePath(from, to)
    const writeOpts = {
      allowSymlinks: true,
      platform,
      createSymlink: (target: string, linkPath: string) =>
        this.host.storage.createSymlink(target, linkPath),
    }

    // Validate all incoming workspace and memory paths before touching disk or setting aside folders.
    validateMoveFiles(bundle.workspace, writeOpts)
    if (memoryDir && bundle.memory.length > 0) {
      validateMoveFiles(bundle.memory, writeOpts)
    }

    // Preserve any non-empty leftover folder/memory from an earlier move (e.g. kept after a
    // verification mismatch) under a timestamped sibling path before writing fresh files.
    const setAsideAt = this.host.now()
    let keptBotDir: string | null = null
    let keptMemoryDir: string | null = null
    try {
      keptBotDir = await setAsideExistingDir(botDir, setAsideAt, renamePath)
      if (memoryDir) {
        keptMemoryDir = await setAsideExistingDir(memoryDir, setAsideAt, renamePath)
      }
    } catch (error) {
      if (keptBotDir) {
        await restoreSetAsideDir(keptBotDir, botDir, renamePath, this.host.deps.log)
      }
      throw error
    }

    let moveVerification: BotMoveVerification
    try {
      await writeMoveFiles(this.host.storage.workspaceDir(bot.id), bundle.workspace, writeOpts)
      await this.host.writeBot(bot.id, async () => {
        movedRole.snapshot = await this.host.storage.saveRole(bot.id, movedRoleMarkdown)
      })
      if (memoryDir && bundle.memory.length > 0) {
        await writeMoveFiles(memoryDir, bundle.memory, writeOpts)
      }
      for (const entry of incomingAvatars) {
        await writeFile(path.join(botDir, entry.fileName), Buffer.from(entry.data, 'base64'), {
          flag: 'wx',
        })
      }
      // Equal lengths do not prove the destination has the original contents.
      const verifyBytes = async (file: string, data: string): Promise<void> => {
        if (
          !(await lstat(file)).isFile() ||
          !(await readFile(file)).equals(Buffer.from(data, 'base64'))
        ) {
          throw new HostError('conflict', 'Moved files verification failed on destination.')
        }
      }
      for (const file of bundle.workspace) {
        if ((file.kind ?? 'file') === 'file') {
          await verifyBytes(path.join(this.host.storage.workspaceDir(bot.id), file.path), file.data)
        }
      }
      for (const file of bundle.memory) {
        if (memoryDir && (file.kind ?? 'file') === 'file') {
          await verifyBytes(path.join(memoryDir, file.path), file.data)
        }
      }
      for (const entry of incomingAvatars) {
        await verifyBytes(path.join(botDir, entry.fileName), entry.data)
      }
      const actualWorkspace = await inspectMoveFiles(
        this.host.storage.workspaceDir(bot.id),
        platform,
      )
      const actualMemory = memoryDir ? await inspectMoveFiles(memoryDir, platform) : []
      const actualAvatars: { fileName: string; size: number }[] = []
      for (const entry of incomingAvatars) {
        const info = await lstat(path.join(botDir, entry.fileName))
        actualAvatars.push({ fileName: entry.fileName, size: info.size })
      }
      const expectedAvatars = incomingAvatars.map((entry) => ({
        fileName: entry.fileName,
        size: Buffer.from(entry.data, 'base64').byteLength,
      }))
      const mismatch =
        verifyMoveEntries('workspace', expectedMoveChecks(bundle.workspace), actualWorkspace, {
          checkExecutable: preservesExecutable,
        }) ??
        verifyMoveEntries('memory', expectedMoveChecks(bundle.memory), actualMemory, {
          checkExecutable: preservesExecutable,
        }) ??
        verifyMoveAvatars(expectedAvatars, actualAvatars)
      if (mismatch) {
        throw new HostError(
          'conflict',
          `Moved files verification failed on destination: ${mismatch}`,
        )
      }
      moveVerification = {
        workspace: actualWorkspace,
        memory: actualMemory,
        avatars: actualAvatars,
        preservesExecutable,
      }
      if (marker) {
        await writeFileAtomic(
          receiptFile,
          JSON.stringify({ moveId, digest, homeClaimedAt: bot.homeClaimedAt, moveVerification }),
          0o600,
        )
      }
      // Publish bot.json only once the transferred files have passed verification.
      await this.host.writeBot(bot.id, () => this.host.storage.saveBotConfig(bot))
      if (marker) await writeFileAtomic(marker, 'pending', 0o600)
    } catch (error) {
      await this.host.storage.deleteBotDir(bot.id).catch(() => {})
      if (memoryDir) await rm(memoryDir, { recursive: true, force: true }).catch(() => {})
      if (keptBotDir) {
        await restoreSetAsideDir(keptBotDir, botDir, renamePath, this.host.deps.log)
      }
      if (keptMemoryDir && memoryDir) {
        await restoreSetAsideDir(keptMemoryDir, memoryDir, renamePath, this.host.deps.log)
      }
      throw error
    }
    if (keptBotDir) {
      this.host.deps.log(
        'info',
        `Kept previous folder for Bot ${bot.id} at ${keptBotDir} before moving in`,
      )
    }
    if (keptMemoryDir) {
      this.host.deps.log(
        'info',
        `Kept previous memory folder for Bot ${bot.id} at ${keptMemoryDir} before moving in`,
      )
    }
    this.host.bots.set(bot.id, bot)
    if (movedRole.snapshot) this.host.roles.set(bot.id, movedRole.snapshot)
    for (const request of requests) this.host.requests.set(request.id, request)
    await this.host.persistRequests()
    if (marker) await writeFileAtomic(marker, 'done', 0o600)
    await this.bringBack(bot.id)
    if (bundle.groupName !== undefined) {
      await this.host.groups.join(bot.id, bundle.groupName).catch((error: unknown) => {
        this.host.deps.log('warn', `Could not group Bot ${bot.id}: ${String(error)}`)
      })
    }
    await this.host.channels.syncAll()
    this.host.deps.log('info', `Bot ${bot.id} moved in from ${fromHostId}`)
    const view = await this.host.emitBotChanged(this.host.bots.get(bot.id) ?? bot)
    return { ...view, moveVerification }
  }
}

const SAFE_AVATAR_FILE = /^avatar[a-z0-9._-]*$/i

async function readMovedAvatar(dir: string, name: string): Promise<Buffer | null> {
  if (!SAFE_AVATAR_FILE.test(name) || !isSafeMovePath(name)) return null
  const file = path.join(dir, name)
  const info = await lstat(file).catch(() => null)
  if (!info?.isFile() || info.nlink > 1) return null
  return readFile(file).catch(() => null)
}

function collectIncomingAvatars(bundle: BotMoveBundle, platform: Platform): BotMoveAvatarFile[] {
  const raw =
    bundle.avatarFiles !== undefined ? bundle.avatarFiles : bundle.avatar ? [bundle.avatar] : []
  const seen = new Map<string, string>()
  const out: BotMoveAvatarFile[] = []
  for (const entry of raw) {
    if (!isSafeMovePath(entry.fileName, platform) || !SAFE_AVATAR_FILE.test(entry.fileName)) {
      throw invalidParams(`Unsafe avatar filename in moved Bot: ${entry.fileName}`)
    }
    const key = canonicalMovePath(entry.fileName, platform)
    const existing = seen.get(key)
    if (existing !== undefined) {
      if (existing !== entry.fileName) {
        throw invalidParams(
          `Conflicting avatar filenames in moved Bot: "${existing}" and "${entry.fileName}"`,
        )
      }
      throw invalidParams('Duplicate avatar filename in moved Bot.')
    }
    seen.set(key, entry.fileName)
    out.push(entry)
  }
  return out
}

/** Ensures a moved Bot's avatar never references image or rig files that were not transferred. */
function reconcileMovedAvatar(avatar: BotAvatar, written: ReadonlySet<string>): BotAvatar {
  if (avatar.kind === 'image') {
    return written.has(avatar.file) ? avatar : { kind: 'preset', preset: 'fox', palette: 'fox' }
  }
  if (avatar.kind !== 'pack') return avatar
  if (!written.has(avatar.file)) {
    return { kind: 'preset', preset: 'fox', palette: avatar.palette ?? 'fox' }
  }
  const stateFiles = avatar.stateFiles
    ? Object.fromEntries(
        Object.entries(avatar.stateFiles).filter(
          ([, file]) => typeof file === 'string' && written.has(file),
        ),
      )
    : undefined
  const rigAssets = avatar.rigAssets?.filter((file) => written.has(file))
  const rigFile =
    avatar.rigFile &&
    written.has(avatar.rigFile) &&
    (avatar.rigAssets?.length ?? 0) === (rigAssets?.length ?? 0)
      ? avatar.rigFile
      : undefined
  return {
    kind: 'pack',
    packId: avatar.packId,
    avatarId: avatar.avatarId,
    mode: avatar.mode,
    ...(avatar.palette !== undefined ? { palette: avatar.palette } : {}),
    file: avatar.file,
    ...(stateFiles && Object.keys(stateFiles).length > 0 ? { stateFiles } : {}),
    ...(rigFile ? { rigFile } : {}),
    ...(rigFile && rigAssets && rigAssets.length > 0 ? { rigAssets } : {}),
  }
}
