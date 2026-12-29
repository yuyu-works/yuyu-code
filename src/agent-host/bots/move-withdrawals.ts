import { mkdir, readdir, readFile, rm } from 'node:fs/promises'
import path from 'node:path'
import { isBotId, type BotView } from '@shared/bots'
import { isRecord } from '@shared/mcp-tool-schema'
import { HostError } from '../errors'
import { writeFileAtomic } from '../storage'
import type { BotMovesHost } from './bot-moves'

const KEEP_MS = 30 * 86_400_000

export function validMoveId(id: unknown): id is string {
  return typeof id === 'string' && /^[a-f0-9]{8}-(?:[a-f0-9]{4}-){3}[a-f0-9]{12}$/.test(id)
}

export interface Withdrawal extends NonNullable<BotView['pendingMove']> {
  botId: string
  returnOf?: string
  onward?: string
}

/** A decision made here must survive both a lost reply and a restart of either computer. */
export class MoveWithdrawals {
  private readonly pending = new Map<string, Withdrawal>()
  private readonly sending = new Map<string, Promise<void>>()
  private readonly dir: string

  constructor(private readonly host: BotMovesHost) {
    this.dir = path.join(path.dirname(host.storage.requestsFile), 'bot-withdrawals')
  }

  private file(id: string): string {
    return path.join(this.dir, id + '.json')
  }

  async load(): Promise<void> {
    const names = await readdir(this.dir).catch((error: NodeJS.ErrnoException) => {
      if (error.code === 'ENOENT') return []
      throw error
    })
    for (const name of names) {
      if (!name.endsWith('.json') || !validMoveId(name.slice(0, -5))) continue
      try {
        const value: unknown = JSON.parse(await readFile(path.join(this.dir, name), 'utf8'))
        if (
          !isRecord(value) ||
          !isBotId(value.botId) ||
          value.moveId !== name.slice(0, -5) ||
          typeof value.hostId !== 'string' ||
          typeof value.hostName !== 'string' ||
          typeof value.at !== 'number' ||
          (value.returnOf !== undefined && !validMoveId(value.returnOf)) ||
          (value.onward !== undefined && !validMoveId(value.onward)) ||
          (value.movedTo !== undefined && typeof value.movedTo !== 'string')
        ) {
          throw new Error('Invalid Bot move withdrawal')
        }
        this.pending.set(value.moveId, value as unknown as Withdrawal)
      } catch (error) {
        this.host.deps.log('warn', `Could not load Bot move withdrawal: ${String(error)}`)
      }
    }
  }

  get needed(): boolean {
    return this.pending.size > 0
  }

  choice(botId: string, moveId?: string): Withdrawal | undefined {
    for (const item of this.pending.values()) {
      if (item.botId === botId && item.movedTo && (!moveId || item.moveId === moveId)) return item
    }
    return undefined
  }

  async forget(moveId: string): Promise<void> {
    if (!this.pending.has(moveId)) return
    await rm(this.file(moveId), { force: true })
    this.pending.delete(moveId)
  }

  private async save(item: Withdrawal): Promise<void> {
    await mkdir(this.dir, { recursive: true })
    await writeFileAtomic(this.file(item.moveId), JSON.stringify(item), 0o600)
    this.pending.set(item.moveId, item)
    this.host.armWaitingHosts()
  }

  /** A reply about a third computer is never permission to retire its copy. */
  async withdraw(item: Withdrawal, retire: boolean): Promise<'confirm' | 'choose' | 'kept'> {
    const { hostId, botId, moveId, returnOf, onward } = item
    const answer = await this.host.callRemote({
      kind: 'has_bot',
      hostId,
      botId,
      moveId,
      withdraw: { retire, returnOf, onward },
    })
    if (answer.ok) {
      const data = answer.data
      if (isRecord(data)) {
        if (data.cancelled === moveId || data.unpaired === true) {
          await this.forget(moveId)
          return 'kept'
        }
        if (data.arrived === true && !retire) return 'confirm'
        if (typeof data.movedTo === 'string' && data.movedTo && validMoveId(data.onward)) {
          await this.save({ ...item, movedTo: data.movedTo, onward: data.onward })
          return 'choose'
        }
      }
      throw new HostError('conflict', 'Unexpected reply to a Bot move withdrawal.')
    }
    // The request or its acknowledgement can be lost. Retry the same id, never a new move.
    if (!this.pending.has(moveId) || item.movedTo) {
      const retry = { ...item }
      delete retry.movedTo
      await this.save(retry)
    }
    return 'kept'
  }

  async retry(hostId?: string): Promise<void> {
    for (const item of [...this.pending.values()]) {
      if (this.host.disposed()) return
      if (hostId && item.hostId !== hostId) continue
      const id = item.moveId
      const running = this.sending.get(id)
      if (running) {
        await running
        continue
      }
      const attempt = this.retryOne(item)
        .catch((error: unknown) => {
          this.host.deps.log('warn', `Could not withdraw Bot move: ${String(error)}`)
        })
        .finally(() => this.sending.delete(id))
      this.sending.set(id, attempt)
      await attempt
    }
  }

  private async retryOne(item: Withdrawal): Promise<void> {
    if (this.host.now() - item.at >= KEEP_MS) {
      await this.forget(item.moveId)
    } else if (item.movedTo || (await this.withdraw(item, true)) !== 'choose') {
      return
    }
    const bot = this.host.bots.get(item.botId)
    if (bot && !this.host.disposed()) await this.host.emitBotChanged(bot)
  }
}
