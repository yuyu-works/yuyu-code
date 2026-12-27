import { readFile } from 'node:fs/promises'
import { join } from 'node:path'
import { acrossComputers, isCalendarDay } from '@shared/agent-subscription'
import { isAgentId } from '@shared/agents'
import {
  expiryKey,
  isExpiryKey,
  validExpiryEvent,
  type ExpiryAttention,
  type ExpiryItem,
} from '@shared/subscription-expiry'
import { writeFileAtomic } from '../../main/json-file'
import { expiryMessage, safeAgentName, stopFirst } from '../subscription-notices'

/** Rebuild the visible text and the sealed route from a small set of validated fields. */
export function readExpiryItems(message: ExpiryAttention): ExpiryItem[] | null {
  if (!Array.isArray(message.items) || !isExpiryKey(message.key)) return null
  if (message.items.length && !validExpiryEvent(message)) return null
  const items: ExpiryItem[] = []
  for (const raw of message.items) {
    if (!raw || !isExpiryKey(raw.key) || !isExpiryKey(raw.group) || !isAgentId(raw.agentId))
      return null
    const { key, group, agentId, name, routines, bots, soon } = raw
    const item: ExpiryItem = { key, group, agentId }
    if (raw.anonymous === true) item.anonymous = true
    if (typeof name === 'string') item.name = safeAgentName(name)
    if (routines && Number.isSafeInteger(routines) && routines > 0) item.routines = routines
    if (bots && Number.isSafeInteger(bots) && bots > 0) item.bots = bots
    if (soon !== undefined) {
      if (
        !soon ||
        !isExpiryKey(soon.weekKey) ||
        !Number.isInteger(soon.days) ||
        soon.days < 0 ||
        soon.days > 7 ||
        !isCalendarDay(soon.date?.day)
      )
        return null
      const { day, source, checkedAt, asOf } = soon.date
      if (source !== 'exact' && source !== 'estimated' && source !== 'user') return null
      if (key !== expiryKey(group, day, 1) && key !== soon.weekKey) return null
      if (soon.weekKey !== expiryKey(group, day, 7)) return null
      item.soon = {
        days: soon.days,
        weekKey: soon.weekKey,
        date: {
          day,
          source,
          ...(Number.isFinite(checkedAt) ? { checkedAt } : {}),
          ...(isCalendarDay(asOf) ? { asOf } : {}),
        },
      }
    }
    items.push(item)
  }
  const actual = expiryMessage(items, 'en')
  return actual.key === message.key &&
    actual.level === message.level &&
    actual.agentId === message.agentId &&
    JSON.stringify(message.keys) === JSON.stringify(actual.keys)
    ? items
    : null
}

/** A stop takes precedence even if a second computer still expects the account to work. */
export function distinctExpiry(items: ExpiryItem[]): ExpiryItem[] {
  const best = new Map<string, ExpiryItem>()
  for (const item of items) {
    const old = best.get(item.group)
    if (!old) best.set(item.group, item)
    else if (old.soon) {
      if (
        !item.soon ||
        acrossComputers([
          { date: old.soon.date, renews: false },
          { date: item.soon.date, renews: false },
        ])?.date === item.soon.date ||
        (item.soon.weekKey === old.soon.weekKey &&
          old.key === old.soon.weekKey &&
          item.key !== old.key)
      )
        best.set(item.group, item)
    }
  }
  return [...best.values()].sort(stopFirst)
}

/** Machine-local, outside Settings and sync. Only opaque per-recipient event fingerprints survive. */
export class ExpiryReceipts {
  private readonly entries = new Set<string>()
  private readonly file?: string
  private loading?: Promise<boolean>

  constructor(folder: string | undefined, channel: 'desktop' | 'push') {
    if (folder) this.file = join(folder, 'subscription-' + channel + '-receipts.json')
  }

  ready(): Promise<boolean> {
    return (this.loading ??= this.load())
  }

  private async load(): Promise<boolean> {
    if (!this.file) return true
    try {
      const data: unknown = JSON.parse(await readFile(this.file, 'utf8'))
      if (!Array.isArray(data) || !data.every(isExpiryKey)) return false
      for (const key of data) this.entries.add(key)
      return true
    } catch (error) {
      return (error as NodeJS.ErrnoException).code === 'ENOENT'
    }
  }

  unseen(device: string, items: ExpiryItem[]): ExpiryItem[] {
    return distinctExpiry(items).filter(({ key }) => !this.entries.has(expiryKey(device, key)))
  }

  /** A confirmed recovery ends the stop even if the next host reuses its counter. */
  async rearm(device: string, keys: string[]): Promise<void> {
    let changed = false
    for (const key of keys) {
      if (this.entries.delete(expiryKey(device, key))) changed = true
    }
    if (changed) await this.save()
  }

  async accepted(device: string, items: ExpiryItem[]): Promise<void> {
    for (const { key, soon } of items) {
      this.entries.add(expiryKey(device, key))
      // Catch-up on the final tier also satisfies the earlier one, even if clocks disagree.
      if (soon) this.entries.add(expiryKey(device, soon.weekKey))
    }
    for (const key of this.entries) {
      if (this.entries.size <= 8192) break
      this.entries.delete(key)
    }
    await this.save()
  }

  private async save(): Promise<void> {
    if (this.file) await writeFileAtomic(this.file, JSON.stringify([...this.entries]), 0o600)
  }
}
