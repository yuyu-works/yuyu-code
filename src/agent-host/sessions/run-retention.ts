// Which sessions of a routine's old runs stay when the routine deletes the ones beyond its number:
// those the user or another session still has a use for, and those it cannot be told of.

import { hasPendingBotDelivery } from '@shared/bot-delivery'
import type { FromYuyuEvent, ThreadEntry } from '@shared/thread'
import type { PositionedEntry } from '../threads/model'
import type { SessionRecord } from '../storage'
import { hasPendingState, type IdleArchiveHold } from './idle-archive'
import { isWrittenMessage } from './one-off'
import { hasReadableStoredThread } from './stored-entries'

type UserMessage = Extract<ThreadEntry, { kind: 'user' }>

/** Kettu passes these on to the agent, but the user gave them, on a card or in Overview. */
const USER_ANSWERS: ReadonlySet<FromYuyuEvent['kind']> = new Set([
  'decision_answer',
  'decision_undo',
  'inbox_answer',
])

/** Whether the user wrote a message, or gave the answer it carries. */
export function isFromUser({ from, kettu }: Pick<UserMessage, 'from' | 'kettu'>): boolean {
  if (from) return from.event !== undefined && USER_ANSWERS.has(from.event.kind)
  return kettu !== true
}

/**
 * Whether anyone but agents and Kettu wrote in a run's session, or in one below it, going by its
 * messages, oldest first. A run opens with the routine's own prompt, sent as its session was made; a
 * thread that opens otherwise was edited or read back from the agent, which tells nothing.
 */
export function someoneWrote(
  record: Pick<SessionRecord, 'origin' | 'createdAt'>,
  entries: readonly ThreadEntry[],
): boolean {
  const messages = entries.filter((entry) => entry.kind === 'user')
  if (record.origin !== 'routine') return messages.some(isFromUser)
  const [prompt, ...since] = messages
  return prompt?.at !== record.createdAt || since.some(isFromUser)
}

/** Whether a session that is not at work still has something to send, answer, deliver or bring back. */
export function hasMoreToCome(record: SessionRecord): boolean {
  return (
    (record.draftedOn?.length ?? 0) > 0 ||
    hasPendingState(record) ||
    hasPendingBotDelivery(record.botDelivery)
  )
}

/** Why a run's session is not deleted by itself. */
export type RunSessionHold =
  | 'gone'
  | 'bot'
  | 'pinned'
  | 'continued'
  | 'draft'
  | 'pending'
  | 'in-use'
  | 'attention'
  | 'unknown'
  | IdleArchiveHold

/** What it needs of the session manager. */
export interface RunRetentionHost {
  record(sessionId: string): SessionRecord | undefined
  /** Everything under a session, archived or not, since all of it is deleted with it. */
  descendants(sessionId: string): SessionRecord[]
  /** Shown, watched, working, or waited on by something else the host runs. */
  inUse(record: SessionRecord): boolean
  waitsForUser(record: SessionRecord): boolean
  /** Its user messages, newest first; null when they cannot be read. */
  userEntries(record: SessionRecord): Promise<readonly PositionedEntry[] | null>
  /** Open terminals and worktrees with work not kept elsewhere, or not to be told. */
  workHold(family: readonly SessionRecord[]): Promise<IdleArchiveHold | null>
}

export class RunRetention {
  constructor(private readonly host: RunRetentionHost) {}

  /** What is known right now to keep a run's session with everything under it; null if nothing. */
  hold(sessionId: string): RunSessionHold | null {
    const family = this.family(sessionId)
    if (!family) return 'gone'
    for (const record of family) {
      // Kettu never deletes a Bot's sessions by itself, so the run that started one stays with it.
      if (record.origin === 'bot_main' || record.origin === 'bot_work') return 'bot'
      if (record.pinnedAt !== undefined) return 'pinned'
      if (record.continued === true) return 'continued'
      if ((record.draftedOn?.length ?? 0) > 0) return 'draft'
      if (hasPendingState(record) || hasPendingBotDelivery(record.botDelivery)) return 'pending'
    }
    for (const record of family) {
      if (this.host.inUse(record)) return 'in-use'
      if (this.host.waitsForUser(record)) return 'attention'
    }
    return null
  }

  /** As `hold`, and what only its messages, its worktrees and its terminals tell. */
  async settledHold(sessionId: string): Promise<RunSessionHold | null> {
    const held = this.hold(sessionId)
    if (held !== null) return held
    const family = this.family(sessionId)
    if (!family) return 'gone'
    return (
      (await this.writtenHold(family)) ??
      (await this.host.workHold(family)) ??
      // The look took a while; nothing is awaited from here on.
      this.hold(sessionId)
    )
  }

  private family(sessionId: string): SessionRecord[] | null {
    const root = this.host.record(sessionId)
    return root ? [root, ...this.host.descendants(sessionId)] : null
  }

  /**
   * Whether somebody outside the family wrote in one of its sessions after the message it began
   * with. `continued` says so only for what was written since 0.1.97.
   */
  private async writtenHold(family: readonly SessionRecord[]): Promise<RunSessionHold | null> {
    const own = new Set(family.map((record) => record.id))
    for (const record of family) {
      // One whose agent never opened a session has nothing written in it.
      if (!hasReadableStoredThread(record) && record.hasMessages !== true) continue
      const entries = await this.host.userEntries(record)
      if (!entries) return 'unknown'
      const written = entries
        .slice(0, -1)
        .some(
          ({ entry }) =>
            isWrittenMessage(entry) &&
            !(
              entry.kind === 'user' &&
              entry.from &&
              !entry.from.hostId &&
              own.has(entry.from.sessionId)
            ),
        )
      if (written) return 'continued'
    }
    return null
  }
}
