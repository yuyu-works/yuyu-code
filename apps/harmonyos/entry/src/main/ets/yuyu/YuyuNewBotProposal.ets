import { HostResponseError, resolveBotChangeAnswerSessionId, visibleInlineText } from '@yuyu/kit';
import type { BotGrant, BotHostProject, BotHostTarget, ThreadEntry } from '@yuyu/kit';
import type { AppStore } from '../state/AppStore';
import { HostCallError } from '../state/HostSessions';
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
  private readonly pairing: string;
  private readonly original: string | undefined;
  private readonly expiresAt: number | undefined;
  private readonly store: AppStore;
  private lostContact: boolean = false;

  constructor(store: AppStore, prefill: ProposalPrefill, originHostId: string) {
    this.store = store;
    this.sessionId = resolveBotChangeAnswerSessionId(prefill.sourceSessionId, originHostId) ?? '';
    this.entryId = prefill.sourceEntryId ?? '';
    this.hostId = this.sessionId.split('/')[0];
    this.generation = store.hostConnectionGeneration(this.hostId);
    this.pairing = store.hostPairingKey(this.hostId);
    this.original = prefill.sourceProposal;
    this.expiresAt = prefill.sourceExpiresAt;
  }

  private connected(): boolean {
    return this.store.isHostConnected(this.hostId) && this.pairing === this.store.hostPairingKey(this.hostId) &&
      this.generation === this.store.hostConnectionGeneration(this.hostId);
  }

  get unreachable(): boolean { return this.lostContact || !this.connected(); }

  private action(entry: ThreadEntry | undefined): OriginAction {
    const card = entry?.botChange;
    if (entry?.kind !== 'bot_change' || entry.id !== this.entryId || card === undefined ||
      card.id !== this.entryId || card.action !== 'create' || card.hasUnlistedChanges ||
      JSON.stringify(card.bot) !== this.original) return 'block';
    if (card.outcome !== undefined) return card.outcome.kind === 'expired' ? 'createOnly' : 'block';
    if (card.expiresAt > 0 && this.store.onPhoneClock(this.hostId, card.expiresAt) <= Date.now()) return 'createOnly';
    if (this.expiresAt !== undefined && card.expiresAt !== this.expiresAt) return 'block';
    return 'createAndAnswer';
  }

  currentAction(): OriginAction {
    const cached = this.store.getThread(this.sessionId).entries.find((item: ThreadEntry): boolean => item.id === this.entryId);
    if (cached !== undefined) {
      const action = this.action(cached);
      if (action !== 'createAndAnswer') return action;
    }
    if (this.unreachable) return 'createOnly';
    return this.expiresAt !== undefined && this.expiresAt > 0 && this.store.onPhoneClock(this.hostId, this.expiresAt) <= Date.now()
      ? 'createOnly' : 'createAndAnswer';
  }

  async check(): Promise<OriginAction> {
    const session = this.sessionId.substring(this.hostId.length + 1);
    if (!session || !this.entryId.trim()) return 'block';
    if (this.unreachable) {
      this.lostContact = true;
      return this.currentAction();
    }
    let entry: ThreadEntry | undefined;
    try {
      const client = this.store.requireHostClient(this.hostId);
      const result = await client.call(client.wire.getSessionEntry(session, this.entryId, true), undefined, undefined, 'noReplay');
      entry = result.hydratedEntry;
    } catch (error) {
      if (error instanceof HostResponseError && error.code === 'invalid_message') return 'block';
      if (error instanceof HostCallError && !['offline', 'host_offline', 'timeout', 'host_restarted', 'transport',
        'unknown_method', 'method_not_found'].includes(error.code)) throw error;
      // The proposing computer can be asleep. Never answer this card later on reconnect.
      this.lostContact = true;
      return this.currentAction();
    }
    const action = this.action(entry);
    // A decision may have arrived while the single-entry response was in flight.
    const local = this.currentAction();
    if (action === 'block' || local === 'block') return 'block';
    return local === 'createOnly' ? local : action;
  }
}

export async function checkBotProjects(store: AppStore, home: string, grants: BotGrant[], language: string): Promise<string> {
  if (!grants.some((grant: BotGrant): boolean => grant.kind === 'project')) return '';
  let targets: BotHostTarget[] | undefined;
  try {
    const client = store.requireHostClient(home);
    const result = await client.call(client.wire.request('bots.listTargets', { force: true }), undefined, undefined, 'noReplay');
    targets = result.botTargets;
  } catch {
    // Older computers may not support listing targets. The host checks grants when used.
    return '';
  }
  if (!targets) return '';
  for (const grant of grants) {
    if (grant.kind !== 'project') continue;
    const host = grant.hostId || home;
    const target = targets.find((item: BotHostTarget): boolean =>
      item.isSelf ? host === home : item.hostId === host);
    if (!target?.online || target.projectsUnavailable) continue;
    const path = grant.path;
    if (target.projects.some((project: BotHostProject): boolean => project.path === path)) continue;
    const computer = visibleInlineText(target.name || store.hostById(host)?.name || host);
    const folder = visibleInlineText(path);
    return language.startsWith('zh') ? `「${computer}」的项目列表里没有「${folder}」，请重新选择。` :
      `“${folder}” is not listed on “${computer}”. Select the project again.`;
  }
  return '';
}
