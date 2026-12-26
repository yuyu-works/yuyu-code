import { fileIo } from '@kit.CoreFileKit';
import { formProvider } from '@kit.FormKit';
import { utf8Encode } from '@yuyu/kit';
import type { AccountViewState } from '@yuyu/kit';
import type { AppStore } from '../state/AppStore';
import { notificationController } from '../state/NotificationController';
import { securityLock } from '../state/SecurityLockStore';
import { SessionCardFeed, SessionCardSink } from './SessionCardFeed';
import { cardData, cardUsesChinese, snapshotPath } from './SessionCardData';
import type { SessionSnapshot } from './SessionSnapshot';

class Launcher implements SessionCardSink {
  filesDir: string = '';

  save(snapshot: SessionSnapshot | null): boolean {
    const path = snapshotPath(this.filesDir);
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

  async refresh(latest: () => SessionSnapshot | null): Promise<void> {
    const forms = await formProvider.getPublishedRunningFormInfos();
    const updates: Promise<void>[] = [];
    for (const form of forms) {
      if (form.formName === 'Sessions') updates.push(formProvider.updateForm(form.formId, cardData(latest())));
    }
    const results = await Promise.allSettled(updates);
    for (const result of results) {
      if (result.status === 'rejected') throw new Error('Widget update failed');
    }
  }
}

const launcher = new Launcher();
export const sessionCardFeed = new SessionCardFeed(launcher);

export function observeCardAccount(filesDir: string, scope: string, state: AccountViewState): void {
  launcher.filesDir = filesDir;
  sessionCardFeed.observe(scope, state);
}

export function updateSessionCard(store: AppStore, freshHost?: string): void {
  const lock = securityLock.snapshot();
  const details = !lock.enabled && !lock.locked && notificationController.snapshot().prefs.showDetails;
  sessionCardFeed.update(store.sessionCardHosts(), store.sessions, details, freshHost, cardUsesChinese());
}
