import type { AccountComputer, AccountViewState } from '@yuyu/kit';
import { accountSession } from '../../state/AccountState';
import type { AppStore } from '../../state/AppStore';
import type { InstanceViewSnapshot } from '../../state/InstanceStore';
import { rpcFailureWords } from '../YuyuServerCopy';
import type { ComputerDiscovery } from './YuyuComputersModel';

export function signedInComputerOwner(account: AccountViewState, instance: InstanceViewSnapshot): string {
  if (account.status !== 'signedIn' || (account.instanceId && account.instanceId !== instance.activeId)) return '';
  return account.reading?.account.id ?? '';
}

export function computerIdentity(store: AppStore, id: string): string {
  const host = store.hosts.find(item => item.id === id && item.connectionReason !== 'other_account');
  if (!host) return '';
  return JSON.stringify([accountSession.sessionGeneration, store.hostPairingKey(id), host.pairedAt,
    store.hostConnectionGeneration(id), store.hostOnline(id), host.connectionReason]);
}

function sameChoice(a: AccountComputer, b: AccountComputer): boolean {
  return a.id === b.id && a.state.kind === 'connect' && b.state.kind === 'connect' &&
    JSON.stringify(a.state.host) === JSON.stringify(b.state.host);
}

// Resolve the displayed selection against the current account list, never against all paired hosts.
export function pairingPicks(shown: AccountComputer[], discovery: ComputerDiscovery, batch: boolean): AccountComputer[] {
  if (batch) {
    const group = discovery.group;
    if (group.length !== shown.length || !shown.every((row, i) => sameChoice(row, group[i]))) return [];
    return group;
  }
  const target = discovery.account.concat(discovery.own).find(row => sameChoice(row, shown[0]));
  return target ? [target] : [];
}

export class ComputerActions {
  private busy: Set<string> = new Set();
  private lastKey: string = '';
  private lastAt: number = 0;

  async run(key: string, store: AppStore, language: string, current: () => boolean,
    work: () => Promise<void>): Promise<void> {
    const now = Date.now();
    if (!current() || this.busy.has(key) || (!key.startsWith('remove/') && this.lastKey === key && now - this.lastAt < 400)) return;
    this.lastAt = now;
    this.lastKey = key;
    this.busy.add(key);
    try {
      await work();
    } catch (error) {
      if (current()) store.showToast(rpcFailureWords(error, language), '', undefined, 'alert');
    } finally {
      this.busy.delete(key);
    }
  }
}
