import { APP_TOAST_KEY, dismissAppToast } from '../../components/ToastOverlay';
import type { AppToastPayload } from '../../components/ToastOverlay';
import type { AppStore } from '../../state/AppStore';
import { securityLock } from '../../state/SecurityLockStore';
import { CatalogHost } from './YuyuCatalogHost';

// Capture the connection and pairing before the write. A receipt survives
// navigation, but must never follow a reused host id into another pairing.
export function archiveHost(store: AppStore, id: string): () => boolean {
  const host = new CatalogHost(store, id);
  const pairing = store.hostPairingKey(id);
  const locks = securityLock.lockCount;
  return (): boolean => securityLock.lockCount === locks && !securityLock.snapshot().locked &&
    host.current() && store.isHostConnected(id) && store.hostPairingKey(id) === pairing;
}

export function showArchiveUndo(store: AppStore, message: string, label: string, icon: string,
  valid: () => boolean, restore: () => Promise<void>): void {
  if (!valid()) return;
  let used = false;
  store.showToast(message, label, (): void => {
    if (used) return;
    used = true;
    if (valid()) void restore();
  }, icon);

  // The page may already be gone. Check only while this four-second toast
  // owns the global slot, and never dismiss a later notification.
  const id = AppStorage.get<AppToastPayload>(APP_TOAST_KEY)?.id;
  if (!id) return;
  const check = (): void => {
    if (used || AppStorage.get<AppToastPayload>(APP_TOAST_KEY)?.id !== id) return;
    if (!valid()) {
      used = true;
      dismissAppToast(id);
      return;
    }
    setTimeout(check, 200);
  };
  setTimeout(check, 200);
}
