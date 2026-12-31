import { accountScopeKey, accountSession } from '../../state/AccountState';
import type { AppStore } from '../../state/AppStore';
import { securityLock } from '../../state/SecurityLockStore';

// Local settings can span every paired computer. A host report owns only its selected computer.
export function settingsGuard(store: AppStore, hostId?: string): () => boolean {
  const key = (): string => {
    const ids = hostId === undefined ? store.hosts.map(host => host.id).sort() : hostId ? [hostId] : [];
    return JSON.stringify([accountScopeKey(), accountSession.sessionGeneration, securityLock.lockCount,
      ids.map(id => [id, store.hostPairingKey(id), store.hostConnectionGeneration(id)])]);
  };
  const captured = key();
  const unlocked = !securityLock.isLocked;
  return (): boolean => unlocked && !securityLock.isLocked && key() === captured;
}
