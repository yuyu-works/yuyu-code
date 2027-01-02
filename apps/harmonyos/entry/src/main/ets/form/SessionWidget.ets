import { fileIo } from '@kit.CoreFileKit';
import { formProvider } from '@kit.FormKit';
import { utf8Encode } from '@yuyu/kit';
import type { AccountViewState, BotHomeHostSnapshot, Project, SessionSummary } from '@yuyu/kit';
import type { AppStore } from '../state/AppStore';
import { notificationController } from '../state/NotificationController';
import { securityLock } from '../state/SecurityLockStore';
import type { SessionSnapshot } from './SessionSnapshot';
import type { CardChoice, HomeSnapshot } from './HomeSnapshot';
import { cardKey } from './HomeItems';
import { SessionCardFeed, SessionCardSink } from './SessionCardFeed';
import { formData, cardUsesChinese, snapshotPath, storedHome, storedSessions, selection, removeSelection, writeSelection } from './SessionCardData';

class Launcher implements SessionCardSink {
  filesDir: string = '';
  scale: number = 1;

  restoreSessions(): SessionSnapshot | null {
    return storedSessions(this.filesDir);
  }

  restore(name: string): HomeSnapshot | null {
    return storedHome(this.filesDir, name);
  }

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
    const perForm: Map<string, CardChoice | null | undefined> = new Map();
    const choices: Map<string, CardChoice[]> = new Map();
    for (const form of forms) {
      const name = form.formName;
      if (name !== 'Bot' && name !== 'Project' && name !== 'Overview') continue;
      const choice = selection(this.filesDir, form.formId, latest(name) as HomeSnapshot | null);
      perForm.set(form.formId, choice);
      if (!choice) continue;
      const list: CardChoice[] = choices.get(name) ?? [];
      list.push({ formId: form.formId, id: choice.id, ownerId: choice.ownerId });
      choices.set(name, list);
    }
    sessionCardFeed.setChoices(choices);
    const updates: Promise<void>[] = [];
    for (const form of forms) {
      const name = form.formName;
      const choice = perForm.has(form.formId) ? perForm.get(form.formId) : null;
      const data = formData(name, latest(name), form.dimension, this.scale, choice);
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
  sessionCardFeed.observe(scope, state, showCardDetails());
}

function showCardDetails(): boolean {
  const lock = securityLock.snapshot();
  return lock.loaded && !lock.enabled && !lock.locked && notificationController.snapshot().prefs.showDetails;
}

export function updateSessionCard(store: AppStore, freshHost?: string): void {
  const hosts = store.sessionCardHosts();
  for (const host of hosts) {
    if (store.sessionCardListReady?.(host.id) === false) sessionCardFeed.waitForSessionList(host.id);
  }
  let snapshots: BotHomeHostSnapshot[] | undefined = undefined;
  const botHomeHost = (session: SessionSummary): string => {
    if (!session.bot) return session.hostId;
    const rawHome = session.bot.homeHostId?.trim() ?? '';
    if (rawHome.length === 0) return session.hostId;
    if (snapshots === undefined) snapshots = store.botHomeHostSnapshots?.() ?? [];
    return store.resolveBotHomeHost?.(session.hostId, session.bot, snapshots) ?? rawHome;
  };
  sessionCardFeed.update(hosts, store.sessions, showCardDetails(), freshHost, cardUsesChinese(), store.bots,
    (id: string): Project[] => store.projectsForHost(id), store.failedListHosts, store.planLimitDisplayMode,
    store.sessionCardHostsReady, store.botSessions, botHomeHost);
}

export async function readCardUsage(store: AppStore): Promise<void> {
  if (!store.cardForeground() || store.usagePageOpen) return;
  // The page can detach this store while discovering forms or waiting for a computer.
  const listener = store.onCardUsage;
  try {
    const forms = await formProvider.getPublishedRunningFormInfos();
    const names: string[] = [];
    for (const form of forms) names.push(form.formName);
    if (listener !== store.onCardUsage || !store.cardForeground()) return;
    await sessionCardFeed.readUsage(names, store.usagePageOpen,
      (id: string, method: string, params: Object | null): Promise<Object | null> => store.requestHost(id, method, params));
    if (listener === store.onCardUsage) updateSessionCard(store);
  } catch { /* The launcher may be unavailable. */ }
}

export interface CardEditor {
  formId: string;
  name: string;
  owner: number;
  selected: string;
}

// A Want can ask to open this screen. Only a user tap, checked against the current live
// list and an installed editable form, can change a selection.
export async function cardEditor(formId: string, owner: number): Promise<CardEditor | null> {
  if (!/^[0-9]{1,20}$/.test(formId)) return null;
  try {
    const forms = await formProvider.getPublishedRunningFormInfos();
    if (!sessionCardFeed.belongsTo(owner) || securityLock.snapshot().locked) return null;
    for (const form of forms) {
      const name = form.formName;
      if (form.formId === formId && (name === 'Bot' || name === 'Project' || name === 'Overview')) {
        const choice = selection(launcher.filesDir, formId, storedHome(launcher.filesDir, name));
        return { formId, name, owner, selected: choice?.id ?? '' };
      }
    }
  } catch { /* A missing form cannot be edited. */ }
  return null;
}

export async function chooseCard(editor: CardEditor, id: string, active: () => boolean = (): boolean => true): Promise<boolean> {
  const current = await cardEditor(editor.formId, editor.owner);
  if (!active() || current === null || current.name !== editor.name || !sessionCardFeed.belongsTo(editor.owner) ||
    securityLock.snapshot().locked) return false;
  const snapshot = sessionCardFeed.current(editor.name);
  if (!id) {
    if (!removeSelection(launcher.filesDir, editor.formId)) return false;
  } else {
    if (!snapshot) return false;
    const exists = editor.name === 'Bot' ? snapshot.bots.some(row => row.id === id) :
      editor.name === 'Project' ? snapshot.projects.some(row => row.id === id) : snapshot.hosts.some(row => row.id === id);
    if (!exists || !writeSelection(launcher.filesDir, editor.formId, { id, ownerId: snapshot.ownerId })) return false;
  }
  sessionCardFeed.refreshSelection();
  return true;
}

export interface CardOption {
  id: string;
  title: string;
  computer: string;
}

// In the unlocked application, resolve the names again. Hidden launcher labels stay hidden on disk.
export function cardOptions(store: AppStore, editor: CardEditor): CardOption[] {
  const options: CardOption[] = [];
  const snapshot = sessionCardFeed.current(editor.name);
  if (!snapshot || !sessionCardFeed.belongsTo(editor.owner)) return options;
  for (const host of store.sessionCardHosts()) {
    const computer = snapshot.hosts.find(row => row.id === host.id);
    if (!computer) continue;
    if (editor.name === 'Overview') {
      options.push({ id: host.id, title: host.name, computer: '' });
    } else if (editor.name === 'Bot') {
      for (const bot of store.bots) {
        const id = host.id + '/' + bot.id;
        if (bot.hostId !== host.id || !snapshot.bots.some(row => row.id === id)) continue;
        options.push({ id, title: bot.name, computer: host.name });
      }
    } else {
      for (const folder of store.projectsForHost(host.id)) {
        const id = host.id + '/' + cardKey(folder.path);
        if (snapshot.projects.some(row => row.id === id)) options.push({ id, title: folder.name, computer: host.name });
      }
    }
  }
  return options;
}
