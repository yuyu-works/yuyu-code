import type { AccessTier } from '../permission-gates'
import type { SessionRecord } from '../storage'
import { isExternalBotSource } from './bot-sessions'
import { parentOrFormer } from './top-level'

/** A session's SSH access follows its local starters, even after a move or restart. */
export function sshAccess(
  record: SessionRecord,
  lookup: (id: string) => SessionRecord | undefined,
  tierOf: (id: string) => AccessTier,
  channel: (id: string) => boolean,
): { tier: AccessTier; unattended: boolean } {
  const seen = new Set<string>()
  let tier = tierOf(record.id)
  let current = record
  for (;;) {
    if (
      current.origin === 'routine' ||
      current.origin === 'bot_work' ||
      current.origin === 'task' ||
      current.workOrigin === 'unattended' ||
      isExternalBotSource(current.bot?.sourceKind) ||
      channel(current.id)
    ) {
      return { tier: current === record ? tier : 'ask', unattended: true }
    }
    const parent = parentOrFormer(current)
    const starter = current.startedBy ?? parent
    if (current.remoteStartedBy || (parent !== null && parent !== starter)) {
      return { tier: 'ask', unattended: false }
    }
    if (starter === null) return { tier, unattended: false }
    seen.add(current.id)
    const next = lookup(starter)
    if (!next || seen.has(starter)) return { tier: 'ask', unattended: false }
    if (next.origin !== 'user' || tierOf(starter) !== 'full') tier = 'ask'
    current = next
  }
}
