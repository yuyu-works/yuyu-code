import { resolveBotChangeAnswerSessionId, visibleInlineText } from '@yuyu/kit';
import type { BotGrant, BotHostProject, BotHostTarget, ThreadEntry } from '@yuyu/kit';
import type { AppStore } from '../state/AppStore';
import type { NewBotPrefill } from '../theme/BotV2Strings';

// Keep the original proposal separate from the user's editable fields.
export interface ProposalPrefill extends NewBotPrefill {
  sourceProposal?: string;
  sourceExpiresAt?: number;
}

export type OriginAction = 'block' | 'createOnly' | 'createAndAnswer';

export class NewBotProposal {
  readonly sessionId: string;
  readonly entryId: string;
  private readonly hostId: string;
  private readonly generation: number;
  private readonly original: string | undefined;
  private readonly expiresAt: number | undefined;
  private readonly store: AppStore;

  constructor(store: AppStore, prefill: ProposalPrefill, originHostId: string) {
    this.store = store;
    this.sessionId = resolveBotChangeAnswerSessionId(prefill.sourceSessionId, originHostId) ?? '';
    this.entryId = prefill.sourceEntryId ?? '';
    this.hostId = this.sessionId.split('/')[0];
    this.generation = store.hostConnectionGeneration(this.hostId);
    this.original = prefill.sourceProposal;
    this.expiresAt = prefill.sourceExpiresAt;
  }

  private connected(): boolean {
    return this.store.isHostConnected(this.hostId) && this.generation === this.store.hostConnectionGeneration(this.hostId);
  }

  private action(entry: ThreadEntry | undefined): OriginAction {
    const card = entry?.botChange;
    if (entry?.kind !== 'bot_change' || entry.id !== this.entryId || card === undefined ||
      card.id !== this.entryId || card.action !== 'create' || card.hasUnlistedChanges ||
      JSON.stringify(card.bot) !== this.original) return 'block';
    if (card.outcome !== undefined) return card.outcome.kind === 'expired' ? 'createOnly' : 'block';
    if (card.expiresAt > 0 && card.expiresAt <= Date.now()) return 'createOnly';
    if (this.expiresAt !== undefined && card.expiresAt !== this.expiresAt) return 'block';
    return 'createAndAnswer';
  }

  currentAction(): OriginAction {
    if (!this.connected()) return 'block';
    const cached = this.store.getThread(this.sessionId).entries.find((item: ThreadEntry): boolean => item.id === this.entryId);
    if (cached !== undefined) return this.action(cached);
    return this.expiresAt !== undefined && this.expiresAt > 0 && this.expiresAt <= Date.now() ? 'createOnly' : 'createAndAnswer';
  }

  async check(): Promise<OriginAction> {
    const session = this.sessionId.substring(this.hostId.length + 1);
    if (!session || !this.entryId.trim() || !this.connected()) throw new Error('Proposal unavailable');
    const client = this.store.requireHostClient(this.hostId);
    const result = await client.call(client.wire.getSessionEntry(session, this.entryId, true));
    if (!this.connected() || result.hydratedEntry === undefined) throw new Error('Proposal unavailable');
    const action = this.action(result.hydratedEntry);
    // A decision may have arrived while the single-entry response was in flight.
    const local = this.currentAction();
    if (action === 'block' || local === 'block') return 'block';
    return local === 'createOnly' ? local : action;
  }
}

export async function checkBotProjects(store: AppStore, home: string, grants: BotGrant[], language: string): Promise<string> {
  if (!grants.some((grant: BotGrant): boolean => grant.kind === 'project')) return '';
  const zh = language.startsWith('zh');
  try {
    const client = store.requireHostClient(home);
    const result = await client.call(client.wire.request('bots.listTargets', { force: true }));
    if (result.botTargets === undefined) throw new Error('Missing targets');
    for (const grant of grants) {
      if (grant.kind !== 'project') continue;
      const host = grant.hostId || home;
      const target = result.botTargets.find((item: BotHostTarget): boolean =>
        item.isSelf ? host === home : item.hostId === host);
      const path = grant.path;
      if (target?.online && target.projects.some((project: BotHostProject): boolean => project.path === path)) continue;
      const computer = visibleInlineText(target?.name || store.hostById(host)?.name || host);
      const folder = visibleInlineText(path);
      return zh ? `无法确认「${computer}」上的项目「${folder}」，请重新选择。` :
        `Could not verify “${folder}” on “${computer}”. Select the project again.`;
    }
    return '';
  } catch {
    return zh ? '无法核对项目，请重试。' : 'Could not check the projects. Try again.';
  }
}
