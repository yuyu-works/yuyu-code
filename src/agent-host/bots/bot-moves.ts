import { createHash, randomUUID } from 'node:crypto'
import { constants } from 'node:fs'
import { copyFile, link, lstat, readdir, readFile, rename, rm, writeFile } from 'node:fs/promises'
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
  type BotMoveWithdrawal,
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
import { writeFileAtomic, writeFileAtomicExclusive } from '../storage'
import { botMoveBundle } from '../validate/bots'
import { HostError, invalidParams, notFound } from '../errors'
import type { AwayBotWork } from '../sessions/moved-bot-chats'
import { t, tYuyu } from '../i18n'
import { avatarFiles } from './avatar-files'
import { deliveryEndTriage } from './delivery'
import { saveBotPatch } from './bot-write'
import { MoveWithdrawals, validMoveId, type Withdrawal } from './move-withdrawals'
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

// A cancelled attempt is stopped by the sending computer, even after its Bot moves.
function movedRequest(request: BotRequest): BotRequest {
  const copy = { ...request }
  // The chat and its pending report stay on the sending computer.
  if (copy.delivery) copy.delivery = deliveryEndTriage(copy.delivery)
  delete copy.pendingRemoteStop
  delete copy.remoteDispatchPending
  return copy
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

async function readMoveFile(file: string): Promise<string | null> {
  return readFile(file, 'utf8').catch((error: NodeJS.ErrnoException) => {
    if (error.code === 'ENOENT') return null
    throw error
  })
}

class DamagedMove extends HostError {
  constructor(readonly ticket: string) {
    super('conflict', tYuyu('botMoveDamaged'))
  }
}

async function pendingMove(file: string): Promise<PendingMove | null> {
  const text = await readMoveFile(file)
  if (text === null) return null
  let value: unknown
  try {
    value = JSON.parse(text)
  } catch {
    value = null
  }
  if (
    !isRecord(value) ||
    !validMoveId(value.moveId) ||
    typeof value.hostId !== 'string' ||
    typeof value.paused !== 'boolean'
  ) {
    const stat = await lstat(file)
    if (!stat.isFile()) throw new HostError('conflict', tYuyu('botMoveBusy'))
    throw new DamagedMove(digest(JSON.stringify([stat.ino, stat.mtimeMs, text])))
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
  armWaitingHosts(): void
  disposed(): boolean
  pendingBotWrite(botId: string): Promise<void> | undefined
  writeBot(botId: string, write: () => Promise<void>): Promise<void>
  refreshRole(botId: string, options?: { forceRead?: boolean }): Promise<BotRoleSnapshot>
  scheduleDrainForBots(botIds: Iterable<string>): void
  returnAssistantCards(bot: Bot): Promise<void>
  pendingWebhooks(botId: string): number
  pendingChannels(botId: string): boolean
  wakeWaitingMessages(): void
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
  /** True while sending out, false while another operation holds the same lock. */
  private readonly moving = new Map<string, boolean>()
  private readonly fileWrites = new Map<
    string,
    { count: number; drained: PromiseWithResolvers<void>; deleted: AbortController }
  >()

  isMoving(botId: string): boolean {
    return this.moving.has(botId)
  }

  isSending(botId: string): boolean {
    return this.moving.get(botId) === true
  }

  assertCanStart(botId: string, source?: BotRequest['source']): void {
    if (source?.kind === 'channel' || source?.kind === 'webhook') return
    const bot = this.host.bots.get(botId)
    if (!bot || this.isMoving(botId) || bot.relocatedTo?.leaving) {
      throw new HostError('conflict', tYuyu('botMoveBusy'))
    }
  }

  /** Relocation leaves the old chats open, but may pause dispatch during preparation. */
  dispatchBot(botId: string, source?: BotRequest['source']): Bot {
    const bot = this.host.bots.get(botId)
    if (!bot) throw notFound(`Bot ${botId} not found`)
    this.assertCanStart(botId, source)
    if (bot.paused || bot.relocatedTo) {
      throw new HostError('conflict', `Bot "${bot.name}" is paused. Resume it before dispatching.`)
    }
    return bot
  }

  assertChatOpen(botId: string, release: () => void): void {
    try {
      this.assertCanStart(botId)
    } catch (error) {
      release()
      throw error
    }
  }

  readonly withdrawals: MoveWithdrawals

  constructor(private readonly host: BotMovesHost) {
    this.withdrawals = new MoveWithdrawals(host)
  }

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
  async writeFiles<T>(
    botId: string,
    write: (deleted: AbortSignal) => Promise<T>,
    channel = false,
  ): Promise<T> {
    // An accepted channel message needs its files even when it has to wait in line.
    if (!channel) await this.checkResume(botId)
    // No await between checking admission and counting this write.
    if ((this.isMoving(botId) && !(channel && this.isSending(botId))) || this.host.disposed()) {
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

  /** Sync can overwrite bot.json before the receipt arrives. Keep the same backup on both paths. */
  async backupPendingConfig(botId: string, transfer?: PendingMove): Promise<boolean> {
    const move = transfer ?? (await pendingMove(this.pendingFile(botId)))
    if (!move) return false
    const dir = this.host.storage.botDir(botId)
    const backup = path.join(dir, `bot.edited-${move.moveId}.json`)
    const saved = await readMoveFile(backup)
    const disk = await readFile(path.join(dir, 'bot.json'), 'utf8')
    if (configDigest(disk) === move.configDigest) return saved !== null
    if (disk !== saved) {
      const file = saved === null ? backup : path.join(dir, `bot.edited-${randomUUID()}.json`)
      await writeFileAtomic(file, disk, 0o600)
    }
    return true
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
      await this.backupPendingConfig(current.id)
      savedRelocated = await saveBotPatch(this.host.bots, this.host.storage, latest, next)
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

  // A sync can beat the receipt. Retain the move id for a later takeover, even when
  // the normal relocation banner already identifies the new home.
  async pendingView(bot: Bot): Promise<Pick<BotView, 'pendingMove' | 'damagedMove'>> {
    const choice = this.withdrawals.choice(bot.id)
    if (!bot.paused && !choice) return {}
    const move = await pendingMove(this.pendingFile(bot.id)).catch((error: unknown) => {
      this.host.deps.log('warn', `Could not read pending move for Bot ${bot.id}: ${String(error)}`)
      return error instanceof DamagedMove && !choice && !bot.relocatedTo ? error : null
    })
    if (move instanceof DamagedMove) return { damagedMove: move.ticket }
    if (choice && (!move || move.moveId === choice.moveId)) {
      const { moveId, hostId, hostName, at, movedTo } = choice
      return { pendingMove: { moveId, hostId, hostName, at, movedTo } }
    }
    if (!move || bot.relocatedTo?.leaving) return {}
    const { moveId, hostId, hostName, at } = move
    return { pendingMove: { moveId, hostId, hostName, at } }
  }

  async checkResume(botId: string): Promise<void> {
    if (this.isMoving(botId)) throw new HostError('conflict', tYuyu('botMoveBusy'))
    const move = await pendingMove(this.pendingFile(botId))
    if (move) throw new HostError('conflict', tYuyu('botMoveWaiting', { host: move.hostName }))
    if (this.isMoving(botId)) throw new HostError('conflict', tYuyu('botMoveBusy'))
  }

  private receivedMarker(moveId: string): string {
    if (!validMoveId(moveId)) throw invalidParams('Invalid Bot move id.')
    return path.join(path.dirname(this.host.storage.requestsFile), `bot-received-${moveId}`)
  }

  private async readReceivedMarker(botId: string, marker: string): Promise<string | null> {
    const value = await readMoveFile(marker)
    if (value !== 'pending' && value !== 'done') return value
    // An interrupted shutdown could acknowledge a skipped configuration write.
    const config = path.join(this.host.storage.botDir(botId), 'bot.json')
    if (this.host.bots.has(botId) || (await readMoveFile(config)) !== null) return value
    await rm(marker, { force: true })
    return null
  }

  private async receipt(botId: string) {
    const text = await readMoveFile(path.join(this.host.storage.botDir(botId), 'move-in.json'))
    const value: unknown = text && JSON.parse(text)
    return isRecord(value) && validMoveId(value.moveId)
      ? {
          moveId: value.moveId,
          from: typeof value.fromHostId === 'string' ? value.fromHostId : undefined,
          claimed: value.homeClaimedAt,
        }
      : null
  }

  /** The original sender may ask where its transfer went after this Bot moved on. */
  private async recordOnward(botId: string, hostId: string, hostName: string, moveId: string) {
    const receipt = await this.receipt(botId)
    if (!receipt) return
    const marker = this.receivedMarker(receipt.moveId)
    if ((await readMoveFile(marker)) === 'cancelled') return
    const record = { botId, from: receipt.from, hostId, hostName, moveId }
    await writeFileAtomic(marker, JSON.stringify(record), 0o600)
  }

  /** Retire the copy in place. Its workspace, chats and history stay available for takeover. */
  private async retire(
    botId: string,
    hostId: string | null,
    hostName: string,
    keepReceipt = false,
  ) {
    await this.host.writeBot(botId, async () => {
      const current = this.host.bots.get(botId)
      if (!current) return
      const move = await pendingMove(this.pendingFile(botId))
      if (move) await this.backupPendingConfig(botId, move)
      const now = this.host.now()
      const next = { ...current, paused: true, relocatedTo: { hostId, hostName, at: now } }
      delete next.syncMode
      await this.host.storage.saveBotConfig(next)
      this.host.bots.set(botId, next)
      if (move && !keepReceipt) await this.clearTransfer(botId, move)
    })
    if (this.host.disposed()) throw new HostError('conflict', tYuyu('botMoveBusy'))
    await this.host.channels.syncAll()
    const latest = this.host.bots.get(botId)
    if (latest) await this.host.emitBotChanged(latest)
  }

  /** A late delivery must see the withdrawal, including after either host restarts. */
  async cancelMoveIn(
    botId: string,
    moveId: string,
    peer: { id: string; name: string; hostId?: string | null },
    withdraw?: BotMoveWithdrawal,
  ) {
    await this.host.load()
    const marker = this.receivedMarker(moveId)
    const busy = () => new HostError('conflict', tYuyu('botMoveBusy'))
    if (this.isMoving(botId)) {
      // A cancellation and a first receipt compete for the same marker. Exactly one
      // can publish it, so a slow receiver cannot come to life after cancellation.
      if (!this.host.bots.has(botId)) {
        try {
          await writeFileAtomicExclusive(marker, 'cancelled', 0o600)
          return { cancelled: moveId }
        } catch (error) {
          if ((error as NodeJS.ErrnoException).code !== 'EEXIST') throw error
        }
      }
      throw busy()
    }
    this.moving.set(botId, false)
    try {
      const received = await this.readReceivedMarker(botId, marker)
      if (received === 'cancelled') return { cancelled: moveId }
      if (received?.startsWith('{')) {
        const next: unknown = JSON.parse(received)
        if (
          !isRecord(next) ||
          next.botId !== botId ||
          (next.from && next.from !== peer.id) ||
          !validMoveId(next.moveId) ||
          typeof next.hostName !== 'string' ||
          typeof next.hostId !== 'string'
        ) {
          throw busy()
        }
        if (!withdraw?.retire || withdraw.onward !== next.moveId) {
          return { movedTo: next.hostName, onward: next.moveId }
        }
        // Only this computer knows the next host's paired id. Use its own receipt, never
        // a destination supplied by the caller, and only after the caller chose again.
        const answer = await this.host.callRemote({
          kind: 'has_bot',
          hostId: next.hostId,
          botId,
          moveId: next.moveId,
          withdraw: { retire: true, homeName: peer.name },
        })
        if (!answer.ok || !isRecord(answer.data) || answer.data.cancelled !== next.moveId) {
          throw busy()
        }
      } else {
        const bot = this.host.bots.get(botId)
        const receipt = bot && (await this.receipt(botId))
        const incoming = receipt && receipt.moveId === moveId
        const pending = bot && (await pendingMove(this.pendingFile(botId)))
        const returning =
          pending &&
          pending.moveId === withdraw?.returnOf &&
          pending.hostId === (peer.hostId ?? peer.id)
        if (incoming && receipt.from && receipt.from !== peer.id) throw busy()
        if (incoming && pending && pending.hostId !== (peer.hostId ?? peer.id)) {
          // The next hop may have received the Bot and lost its own reply. Ask it
          // before clearing that transfer. A second choice must match that hop.
          const onward = pending.moveId
          const retire = withdraw?.retire === true && withdraw.onward === onward
          const answer = await this.host.callRemote({
            kind: 'has_bot',
            hostId: pending.hostId,
            botId,
            moveId: onward,
            withdraw: { retire, homeName: peer.name },
          })
          if (!answer.ok || !isRecord(answer.data)) throw busy()
          if (answer.data.arrived === true) return { movedTo: pending.hostName, onward }
          if (answer.data.cancelled !== onward && !answer.data.unpaired) throw busy()
        }
        if (incoming && !withdraw?.retire) return { arrived: true as const }
        if (returning || (incoming && receipt.claimed === bot?.homeClaimedAt)) {
          await this.retire(
            botId,
            withdraw?.homeName ? null : (peer.hostId ?? peer.id),
            withdraw?.homeName || peer.name,
          )
        } else if (received === 'pending' || received === 'done') {
          throw busy()
        }
      }
      await writeFileAtomic(marker, 'cancelled', 0o600)
      return { cancelled: moveId }
    } finally {
      this.moving.delete(botId)
    }
  }

  /** Only an explicit deletion releases the sender. Moving on still leaves a live copy. */
  async deleteBot(botId: string, keepSessions: boolean): Promise<void> {
    await this.host.load()
    if (this.isMoving(botId)) throw new HostError('conflict', tYuyu('botMoveBusy'))
    this.moving.set(botId, false)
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

  /** A takeover supersedes a pending transfer, even when a sync already hid its banner. */
  async takeOver(botId: string): Promise<void> {
    const move = await pendingMove(this.pendingFile(botId))
    if (move) await this.keepHere(botId, move.moveId, true)
  }

  private async keepDamagedHere(botId: string, file: string, ticket: string): Promise<void> {
    await this.host.writeBot(botId, async () => {
      const current = this.host.bots.get(botId)
      if (!current?.paused || current.relocatedTo || this.withdrawals.choice(botId)) {
        throw new HostError('conflict', tYuyu('botMoveBusy'))
      }
      const backup = file + '.damaged-' + randomUUID()
      await rename(file, backup)
      try {
        // The record can change between displaying the warning and moving the file aside.
        const moved = await pendingMove(backup).catch((error: unknown) => error)
        if (!(moved instanceof DamagedMove) || moved.ticket !== ticket) {
          throw new HostError('conflict', tYuyu('botMoveBusy'))
        }
        const now = this.host.now()
        await saveBotPatch(this.host.bots, this.host.storage, current, {
          ...current,
          updatedAt: now,
          homeClaimedAt: Math.max(now, (current.homeClaimedAt ?? 0) + 1),
        })
      } catch (error) {
        // Restore the same file for another attempt without overwriting a newer record.
        await link(backup, file).catch(async (cause: NodeJS.ErrnoException) => {
          if (cause.code === 'EEXIST' || !(await lstat(backup)).isFile()) throw cause
          await copyFile(backup, file, constants.COPYFILE_EXCL)
        })
        await rm(backup)
        throw error
      }
    })
    await this.host.channels.syncAll()
  }

  async keepHere(
    botId: string,
    moveId: string,
    confirmed = false,
    keepThere = false,
  ): Promise<void | { confirmArrived: true }> {
    await this.host.load()
    const busy = () => new HostError('conflict', tYuyu('botMoveBusy'))
    if (this.isMoving(botId)) throw busy()
    this.moving.set(botId, false)
    try {
      const file = this.pendingFile(botId)
      const move = await pendingMove(file).catch((error: unknown) => {
        if (error instanceof DamagedMove && error.ticket === moveId && confirmed && !keepThere)
          return error
        throw error
      })
      const choice = this.withdrawals.choice(botId, moveId)
      const bot = this.host.bots.get(botId)
      if (!bot || bot.relocatedTo?.leaving) throw busy()
      if (move instanceof DamagedMove) {
        await this.keepDamagedHere(botId, file, move.ticket)
      } else if ((move?.moveId ?? choice?.moveId) !== moveId) {
        throw busy()
      } else if (keepThere) {
        if (!choice?.movedTo || choice.moveId !== moveId) throw busy()
        await this.retire(botId, null, choice.movedTo)
        await this.withdrawals.forget(moveId)
      } else {
        const receipt = await this.receipt(botId)
        const item: Withdrawal = choice ?? {
          botId,
          moveId,
          hostId: move!.hostId,
          hostName: move!.hostName,
          at: this.host.now(),
          returnOf: receipt?.moveId,
        }
        const result = await this.withdrawals.withdraw(item, confirmed)
        if (result === 'confirm') return { confirmArrived: true }
        if (result === 'kept') {
          await this.host.writeBot(botId, async () => {
            const current = this.host.bots.get(botId)
            if (!current || (await pendingMove(file))?.moveId !== move?.moveId) throw busy()
            if (move) await this.backupPendingConfig(botId, move)
            const now = this.host.now()
            const next = {
              ...current,
              paused: move?.paused ?? false,
              updatedAt: now,
              homeClaimedAt: Math.max(now, (current.homeClaimedAt ?? 0) + 1),
            }
            delete next.relocatedTo
            await this.host.storage.saveBotConfig(next)
            this.host.bots.set(botId, next)
            if (move) await this.clearTransfer(botId, move)
          })
          await this.host.channels.syncAll()
        }
      }
      const latest = this.host.bots.get(botId)
      if (latest) await this.host.emitBotChanged(latest)
    } finally {
      this.moving.delete(botId)
    }
    if (!this.host.bots.get(botId)?.paused) this.host.scheduleDrainForBots([botId])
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
    this.moving.set(botId, true)
    try {
      await this.waitForWrites(bot)
      const current = this.host.bots.get(botId)
      if (!current) throw notFound(`Bot ${botId} not found`)
      await this.move(current, hostId, skipUnread)
    } finally {
      this.moving.delete(botId)
      this.host.wakeWaitingMessages()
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
        workspace: folder === 'workspace',
        skipped: (rel) =>
          this.host.deps.log('warn', `Skipped Bot ${botId} entry: ${folder}/${rel}`),
      })
    const memory = memoryDir ? await collect(memoryDir, 'memory') : []
    const workspace = await collect(this.host.storage.workspaceDir(botId), 'workspace')
    return { memory, workspace }
  }

  private hasIncoming(botId: string): boolean {
    return (
      this.fileWrites.has(botId) ||
      this.host.pendingWebhooks(botId) > 0 ||
      this.host.pendingChannels(botId)
    )
  }

  private assertIdle(bot: Bot): void {
    const botId = bot.id
    const unfinished = [...this.host.requests.values()].some(
      (r) => r.botId === botId && !BOT_TERMINAL_STATUSES.has(r.status),
    )
    const mainRunning = this.host
      .openChatSessions(bot)
      .some((sessionId) => this.host.deps.sessions.isSessionRunning(sessionId))
    if (unfinished || mainRunning || this.hasIncoming(botId)) {
      throw new HostError(
        'conflict',
        `Bot "${bot.name}" still has work running or waiting. Move it once that work has finished or been cancelled.`,
      )
    }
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
    this.assertIdle(bot)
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
    try {
      await this.host.channels.syncAll()
      // Calls can arrive during packing or while connections are being paused.
      this.assertIdle(this.host.bots.get(botId) ?? current)
    } catch (error) {
      const latest = this.host.bots.get(botId)
      if (!pending && latest && !latest.relocatedTo) {
        this.host.bots.set(botId, { ...latest, paused: transfer.paused })
        await this.host.persistBot(botId)
        await this.clearTransfer(botId, transfer)
        await this.host.channels.syncAll()
        await this.host.emitBotChanged(this.host.bots.get(botId)!)
      }
      throw error
    }
    const res = await this.host.callRemote({ kind: 'move_bot', hostId, bundle })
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

    if (await this.backupPendingConfig(botId, transfer)) {
      verificationIssue ??= { kind: 'mismatch', detail: 'bot.json' }
    }
    const keepFiles = verificationIssue !== null
    // These calls belong to connections on this computer. Keep their queues and files
    // together on the paused copy so taking over here can deliver them.
    if (this.hasIncoming(botId)) {
      await this.recordOnward(botId, hostId, target.name, transfer.moveId)
      await this.retire(botId, hostId, target.name, true)
      throw new HostError(
        'conflict',
        tYuyu('botMoveQueued', { name: bot.name, host: target.name }),
        { moveKept: true },
      )
    }
    this.moving.set(botId, false)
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
      requests: [...requests.values()].map(movedRequest),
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
    const collect = (folder: string, workspace = false) =>
      collectMoveFiles(folder, budget, BOT_MOVE_MAX_BYTES, {
        target: move.windows ? 'win32' : undefined,
        workspace,
        skipped: () => {},
      })
    if (
      configDigest(await readFile(path.join(dir, 'bot.json'), 'utf8')) !== move.configDigest ||
      ((await readMoveFile(path.join(dir, 'ROLE.md'))) ?? '') !== bundle.roleMarkdown ||
      canonicalJson(await collect(path.join(dir, 'workspace'), true)) !==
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
    const original = transfer ?? (await pendingMove(this.pendingFile(bot.id)))
    if (original) await this.recordOnward(bot.id, hostId, hostName, original.moveId)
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
      this.moving.set(bot.id, false)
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

  private checkReceiving(): void {
    if (this.host.disposed()) throw new HostError('unavailable', 'The Bot host is shutting down.')
  }

  /**
   * Takes in a Bot another computer moved here. `fromHostId` is that computer's id here: what was
   * its own becomes that computer, and what named this one becomes this computer's own.
   */
  async moveIn(bundle: BotMoveBundle, fromHostId: string): Promise<BotMoveInResult> {
    await this.host.load()
    this.checkReceiving()
    const parsed = parseMovedBot(bundle.bot)
    if (!parsed) throw invalidParams('The moved Bot is not a valid Bot.')
    if (this.isMoving(parsed.id)) throw new HostError('conflict', tYuyu('botMoveBusy'))
    this.moving.set(parsed.id, false)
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
    // A 0.2.17 sender has no move id. Keep its activation state on arrival as before.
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
      .map((r) => ({ ...movedRequest(r), targetHostId: hostOf(r.targetHostId) }))

    if (requests.length !== bundle.requests.length) {
      throw new HostError('conflict', tYuyu('botMoveUnread', { name: parsed.name }))
    }

    const received = marker ? await this.readReceivedMarker(parsed.id, marker) : null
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
        this.checkReceiving()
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
      this.checkReceiving()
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
          JSON.stringify({
            moveId,
            fromHostId,
            digest,
            homeClaimedAt: bot.homeClaimedAt,
            moveVerification,
          }),
          0o600,
        )
      }
      // writeBot skips queued writes during shutdown. Never acknowledge a skipped save.
      this.checkReceiving()
      await this.host.writeBot(bot.id, () => this.host.storage.saveBotConfig(bot))
      const config: unknown = JSON.parse(await readFile(path.join(botDir, 'bot.json'), 'utf8'))
      if (!isRecord(config) || config.id !== bot.id || config.homeClaimedAt !== bot.homeClaimedAt) {
        throw new HostError('unavailable', 'Could not verify the moved Bot configuration.')
      }
      this.checkReceiving()
      if (marker) await writeFileAtomicExclusive(marker, 'pending', 0o600)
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
    this.checkReceiving()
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
