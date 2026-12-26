import { isRecordDamaged, type HostEvent } from '@shared/agent-host'
import type { BotMemoryProposal } from '@shared/bots'
import { botProposalBody } from '@shared/bot-memory-draft'
import { HostError, notFound } from '../errors'
import { t } from '../i18n'
import { WatchedMap } from './manager-state'

export class BotMemoryProposals extends WatchedMap<string, BotMemoryProposal[]> {
  constructor(
    changed: () => void,
    private readonly emit: (event: HostEvent) => void,
    private readonly now: () => number,
  ) {
    super(changed)
  }

  note(
    botId: string,
    sessionId: string,
    entryId: string,
    proposal: Pick<BotMemoryProposal, 'title' | 'description' | 'body'>,
  ): void {
    const list = this.get(botId) ?? []
    if (list.some((item) => item.sessionId === sessionId && item.entryId === entryId)) return
    const { title, description, body } = proposal
    this.set(botId, [
      ...list,
      { sessionId, entryId, title, description, ...botProposalBody(body), createdAt: this.now() },
    ])
    this.emitMemoryProposals(botId)
  }

  /** Forgets a proposal once it was answered, wherever that happened. */
  drop(sessionId: string, entryId: string): void {
    for (const [botId, list] of [...this.entries()]) {
      const kept = list.filter((item) => item.sessionId !== sessionId || item.entryId !== entryId)
      if (kept.length === list.length) continue
      if (kept.length > 0) this.set(botId, kept)
      else this.delete(botId)
      this.emitMemoryProposals(botId)
    }
  }

  /**
   * Answers a proposal listed for `botId` with `answer`, which writes or declines it in its
   * session, then forgets it; one its session no longer holds is forgotten too.
   */
  async answer(
    botId: string,
    sessionId: string,
    entryId: string,
    answer: () => Promise<void>,
  ): Promise<void> {
    const listed = this.get(botId) ?? []
    if (!listed.some((item) => item.sessionId === sessionId && item.entryId === entryId)) {
      throw notFound(t('session.waiting.memoryProposal.gone'))
    }
    try {
      await answer()
    } catch (error) {
      if (
        error instanceof HostError &&
        error.code === 'not_found' &&
        !isRecordDamaged(error.data)
      ) {
        this.drop(sessionId, entryId)
      }
      throw error
    }
    this.drop(sessionId, entryId)
  }

  private emitMemoryProposals(botId: string): void {
    this.emit({
      type: 'bot.memoryProposals',
      botId,
      proposals: [...(this.get(botId) ?? [])],
    })
  }
}
