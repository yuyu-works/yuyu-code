import { fileIo } from '@kit.CoreFileKit';
import { formProvider } from '@kit.FormKit';
import { utf8Encode } from '@yuyu/kit';
import type { AccountViewState } from '@yuyu/kit';
import type { AppStore } from '../state/AppStore';
import { notificationController } from '../state/NotificationController';
import { securityLock } from '../state/SecurityLockStore';
import { SessionCardFeed, SessionCardSink } from './SessionCardFeed';
import { formData, cardUsesChinese, snapshotPath } from './SessionCardData';

class Launcher implements SessionCardSink {
  filesDir: string = '';
  scale: number = 1;

  save(snapshot: Object | null, name: string): boolean {
    const path = snapshotPath(this.filesDir, name);
    const next = path + '.tmp';
    try {
      if (snapshot === null) {
        if (fileIo.accessSync(path)) fileIo.unlinkSync(path);
        return true;
      }
      const bytes = utf8Encode(JSON.stringify(snapshot));
      const file = fileIo.openSync(next, fileIo.OpenMode.CREATE | fileIo.OpenMode.TRUNC | fileIo.OpenMode.WRITE_ONLY);
      try {
        if (fileIo.writeSync(file.fd, bytes.buffer as ArrayBuffer) !== bytes.length) throw new Error('Short write');
      } finally {
        fileIo.closeSync(file);
      }
      fileIo.renameSync(next, path);
      return true;
    } catch {
      // Do not leave a more revealing snapshot available if replacing it failed.
      try { fileIo.unlinkSync(path); } catch { /* Already absent. */ }
      return false;
    } finally {
      try { if (fileIo.accessSync(next)) fileIo.unlinkSync(next); } catch { /* No pending write. */ }
    }
  }

  async refresh(latest: (name?: string) => Object | null): Promise<void> {
    const forms = await formProvider.getPublishedRunningFormInfos();
    const updates: Promise<void>[] = [];
    for (const form of forms) {
      const data = formData(form.formName, latest(form.formName), form.dimension, this.scale);
      if (data !== null) updates.push(formProvider.updateForm(form.formId, data));
    }
    const results = await Promise.allSettled(updates);
    for (const result of results) {
      if (result.status === 'rejected') throw new Error('Widget update failed');
    }
  }
}

const launcher = new Launcher();
export const sessionCardFeed = new SessionCardFeed(launcher);

export function observeCardAccount(filesDir: string, scope: string, state: AccountViewState,
  scale: number = 1): void {
  launcher.scale = scale;
  launcher.filesDir = filesDir;
  sessionCardFeed.observe(scope, state);
}

export function updateSessionCard(store: AppStore, freshHost?: string): void {
  const lock = securityLock.snapshot();
  const details = lock.loaded && !lock.enabled && !lock.locked && notificationController.snapshot().prefs.showDetails;
  sessionCardFeed.update(store.sessionCardHosts(), store.sessions, details, freshHost, cardUsesChinese(), store.bots);
}

export async function readCardUsage(store: AppStore): Promise<void> {
  if (!store.cardForeground() || store.usagePageOpen) return;
  try {
    const forms = await formProvider.getPublishedRunningFormInfos();
    const names: string[] = [];
    for (const form of forms) names.push(form.formName);
    if (!store.cardForeground()) return;
    await sessionCardFeed.readUsage(names, store.usagePageOpen,
      (id: string, method: string, params: Object | null): Promise<Object | null> => store.requestHost(id, method, params));
    updateSessionCard(store);
  } catch { /* The launcher may be unavailable. */ }
}
