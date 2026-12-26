import { createHash } from 'node:crypto'
import { ALREADY_ANSWERED, type HostEvent } from '@shared/agent-host'
import type { BotMemoryProposal } from '@shared/bots'
import { botProposalBody } from '@shared/bot-memory-draft'
import type { MemoryEntry } from '@shared/memory'
import type { FromDevice, MemoryWriteEntry } from '@shared/thread'
import { HostError, invalidParams, notFound } from '../errors'
import { t } from '../i18n'
import { WatchedMap } from './manager-state'

export type StoredProposal = BotMemoryProposal & { memoryId?: string | null }
export type ProposalDraft = Pick<
  StoredProposal,
  'title' | 'description' | 'body' | 'action' | 'memoryId'
>

export function storedProposalFields(
  raw: Record<string, unknown>,
): Pick<StoredProposal, 'action' | 'memoryId' | 'body' | 'bodyIncomplete'> {
  const { action, memoryId } = raw
  return {
    ...botProposalBody(raw.body, raw.bodyIncomplete),
    action:
      action === 'remember' || action === 'update' || action === 'forget' ? action : undefined,
    memoryId: typeof memoryId === 'string' || memoryId === null ? memoryId : undefined,
  }
}

export interface BotMemoryReview {
  botId: string
  checkDraft(entry: MemoryWriteEntry): (current: MemoryEntry | null) => void
}

function version(item: ProposalDraft, current: MemoryEntry | null): string | undefined {
  const { action, memoryId, title, description, body } = item
  if (action === 'remember') {
    if (memoryId !== null) return
  } else if (!action || !current?.title.trim() || current.id !== memoryId) {
    return
  }
  if (action !== 'forget' && !botProposalBody(body).body) return
  const draft = action === 'forget' ? null : [title, description, body]
  const target = current && [
    current.id,
    current.title,
    current.description,
    current.body,
    current.createdAt,
    current.updatedAt,
    current.source.agentId,
    current.source.sessionId,
    current.readOnly,
  ]
  return createHash('sha256')
    .update(JSON.stringify([action, memoryId, draft, target]))
    .digest('hex')
}

export class BotMemoryProposals extends WatchedMap<string, StoredProposal[]> {
  private readonly answering = new Map<string, FromDevice | null>()

  constructor(
    changed: () => void,
    private readonly emit: (event: HostEvent) => void,
    private readonly now: () => number,
    private readonly read: (botId: string, id: string) => Promise<MemoryEntry | null>,
  ) {
    super(changed)
  }

  note(
    botId: string,
    sessionId: string,
    entryId: string,
    proposal: ProposalDraft,
    publish = true,
  ): void {
    const list = this.get(botId) ?? []
    const previous = list.find((item) => item.sessionId === sessionId && item.entryId === entryId)
    const { title, description, body, action, memoryId } = proposal
    const next = {
      sessionId,
      entryId,
      title,
      description,
      action,
      memoryId,
      ...botProposalBody(body),
      createdAt: previous?.createdAt ?? this.now(),
    }
    this.set(
      botId,
      previous ? list.map((item) => (item === previous ? next : item)) : [...list, next],
    )
    if (publish) void this.publish(botId)
  }

  async list(botId: string): Promise<BotMemoryProposal[]> {
    const items = this.get(botId) ?? []
    return Promise.all(
      items.map(async (item) => {
        const { memoryId, ...card } = item
        const current = memoryId ? await this.read(botId, memoryId).catch(() => null) : null
        const digest = version(item, current)
        return {
          ...card,
          ...(current && { targetTitle: current.title }),
          ...(digest && { digest }),
        }
      }),
    )
  }

  private async publish(botId: string): Promise<void> {
    const items = this.get(botId)
    const proposals = await this.list(botId)
    if (items === this.get(botId)) this.emit({ type: 'bot.memoryProposals', botId, proposals })
  }

  /** Forgets a proposal once it was answered, wherever that happened. */
  drop(sessionId: string, entryId?: string): void {
    this.removeWhere(
      (item) => item.sessionId === sessionId && (entryId === undefined || item.entryId === entryId),
    )
  }

  removeWhere(matches: (item: StoredProposal) => boolean): void {
    for (const [botId, list] of this) {
      const kept = list.filter((item) => !matches(item))
      if (kept.length === list.length) continue
      if (kept.length > 0) this.set(botId, kept)
      else this.delete(botId)
      void this.publish(botId)
    }
  }

  async answer(
    botId: string,
    sessionId: string,
    entryId: string,
    answer: (review?: BotMemoryReview) => Promise<void>,
    approval?: { digest?: string },
    device?: FromDevice,
  ): Promise<void> {
    const listed = this.get(botId)?.find(
      (item) => item.sessionId === sessionId && item.entryId === entryId,
    )
    if (!listed) throw notFound(t('session.waiting.memoryProposal.gone'))
    const key = `${sessionId}\n${entryId}`
    const first = this.answering.get(key)
    if (first !== undefined) {
      throw new HostError('not_found', t('session.waiting.memoryProposal.answered'), {
        reason: ALREADY_ANSWERED,
        device: first,
      })
    }
    const stale = () => invalidParams(t('session.waiting.memoryProposal.review'))
    const checkDraft = (entry: MemoryWriteEntry) => {
      const actual: ProposalDraft = {
        action: entry.action,
        memoryId: entry.memoryId,
        ...(entry.draft ?? { title: entry.title, description: '' }),
      }
      if (
        !entry.draft ||
        entry.action === 'forget' ||
        entry.action !== listed.action ||
        entry.memoryId !== listed.memoryId ||
        actual.title !== listed.title ||
        actual.description !== listed.description ||
        actual.body !== listed.body
      ) {
        if (this.get(botId)?.includes(listed)) this.note(botId, sessionId, entryId, actual, false)
        throw stale()
      }
      return (current: MemoryEntry | null) => {
        if (!this.get(botId)?.includes(listed) || version(actual, current) !== approval?.digest) {
          throw stale()
        }
      }
    }
    this.answering.set(key, device ?? null)
    try {
      if (
        approval &&
        (!approval.digest ||
          !listed.body ||
          listed.bodyIncomplete ||
          !listed.action ||
          listed.action === 'forget')
      )
        throw stale()
      await answer(approval ? { botId, checkDraft } : undefined)
    } catch (error) {
      if (error instanceof HostError && error.code === 'invalid_params') await this.publish(botId)
      // Only a bare not_found confirms the source is gone. The session card may still be saving.
      if (error instanceof HostError && error.code === 'not_found' && error.data === undefined) {
        this.drop(sessionId, entryId)
      }
      throw error
    } finally {
      this.answering.delete(key)
    }
    this.drop(sessionId, entryId)
  }
}
