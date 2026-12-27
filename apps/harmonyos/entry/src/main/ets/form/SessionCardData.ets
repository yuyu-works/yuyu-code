import type { BusinessError } from '@kit.BasicServicesKit';
import { formBindingData } from '@kit.FormKit';
import { fileIo } from '@kit.CoreFileKit';
import { i18n } from '@kit.LocalizationKit';
import { homeData } from './HomeData';
import { utf8Encode } from '@yuyu/kit';
import { readChoice, readHome } from './HomeSnapshot';
import type { CardChoice, HomeSnapshot } from './HomeSnapshot';
import { readSnapshot } from './SessionSnapshot';
import { cardHint, cardLabel, cardUpdated, sessionCardText } from '../yuyu/YuyuSessionCardText';
import type { SessionSnapshot } from './SessionSnapshot';

export function snapshotPath(filesDir: string, name: string = 'Sessions'): string {
  return filesDir + (name === 'Sessions' ? '/session-card.json' : '/' + name + '-card.json');
}

function choicePath(filesDir: string, formId: string): string {
  return filesDir + '/card-choice-' + formId + '.json';
}

// Null selects the automatic view. Undefined means the target is unknown.
export function selection(filesDir: string, formId: string, snapshot: HomeSnapshot | null = null): CardChoice | null | undefined {
  if (!/^[0-9]{1,20}$/.test(formId)) return null;
  try {
    const choice = readChoice(fileIo.readTextSync(choicePath(filesDir, formId)));
    if (choice) return choice;
  } catch (error) {
    if ((error as BusinessError).code === 13900002) return null;
  }
  const pick = snapshot?.picks.find(item => item.formIds?.includes(formId));
  if (snapshot && pick) return { id: pick.id, ownerId: snapshot.ownerId };
  return undefined;
}

export function removeSelection(filesDir: string, formId: string): boolean {
  if (!/^[0-9]{1,20}$/.test(formId)) return false;
  const path = choicePath(filesDir, formId);
  try {
    if (fileIo.accessSync(path)) fileIo.unlinkSync(path);
    return true;
  } catch { return false; }
}

export function writeSelection(filesDir: string, formId: string, choice: CardChoice): boolean {
  if (!/^[0-9]{1,20}$/.test(formId)) return false;
  const path = choicePath(filesDir, formId);
  const next = path + '.tmp';
  try {
    const bytes = utf8Encode(JSON.stringify(choice));
    const file = fileIo.openSync(next, fileIo.OpenMode.CREATE | fileIo.OpenMode.TRUNC | fileIo.OpenMode.WRITE_ONLY);
    try {
      if (fileIo.writeSync(file.fd, bytes.buffer as ArrayBuffer) !== bytes.length) return false;
    } finally {
      fileIo.closeSync(file);
    }
    fileIo.renameSync(next, path);
    return true;
  } catch {
    return false;
  } finally {
    try { if (fileIo.accessSync(next)) fileIo.unlinkSync(next); } catch { /* No pending write. */ }
  }
}

function homeForm(name: string): boolean {
  return name === 'Usage' || name === 'PlanLimits' || name === 'Overview' ||
    name === 'Bot' || name === 'Bots' || name === 'Project' || name === 'Projects';
}

function homeBinding(name: string, snapshot: HomeSnapshot | null, dimension: number, scale: number,
  choice: CardChoice | null | undefined): formBindingData.FormBindingData {
  const display = homeData(name, choice === undefined ? null : snapshot, cardUsesChinese(), Date.now(),
    dimension, scale, choice ?? null);
  if (choice === undefined) display.link = 'app';
  return formBindingData.createFormBindingData(display);
}

export function formData(name: string, value: Object | null, dimension: number,
  scale: number, choice: CardChoice | null | undefined): formBindingData.FormBindingData | null {
  if (name === 'Sessions') return cardData(value as SessionSnapshot | null);
  if (!homeForm(name)) return null;
  return homeBinding(name, value as HomeSnapshot | null, dimension, scale, choice);
}

function storedText(filesDir: string, name: string): string {
  try { return fileIo.readTextSync(snapshotPath(filesDir, name)); } catch { return ''; }
}

export function storedSessions(filesDir: string): SessionSnapshot | null {
  return readSnapshot(storedText(filesDir, 'Sessions'));
}

export function storedHome(filesDir: string, name: string): HomeSnapshot | null {
  const raw = storedText(filesDir, name);
  return raw ? readHome(raw) : null;
}

export function storedSessionCard(filesDir: string, name: string = 'Sessions', dimension: number = 3,
  scale: number = 1, formId: string = ''): formBindingData.FormBindingData {
  if (name !== 'Sessions' && !homeForm(name)) return formBindingData.createFormBindingData({});
  if (name === 'Sessions') return cardData(storedSessions(filesDir));
  const snapshot = storedHome(filesDir, name);
  const choice = name === 'Bot' || name === 'Project' || name === 'Overview' ? selection(filesDir, formId, snapshot) : null;
  return homeBinding(name, snapshot, dimension, scale, choice);
}

interface DisplayRow {
  id: string;
  title: string;
  label: string;
  waiting: boolean;
}

export function cardUsesChinese(): boolean {
  const language = i18n.System.getAppPreferredLanguage();
  return (language && language !== 'default' ? language : i18n.System.getSystemLanguage()).startsWith('zh');
}

export function cardData(snapshot: SessionSnapshot | null): formBindingData.FormBindingData {
  const zh = cardUsesChinese();
  const words = sessionCardText(zh);
  const rows: DisplayRow[] = [];
  if (snapshot !== null) {
    for (const row of snapshot.rows) {
      rows.push({
        id: row.id,
        title: row.title || words.untitled,
        label: cardLabel(words, row.status),
        waiting: row.status === 'waiting',
      });
    }
  }
  const hint = cardHint(words, snapshot);
  let updated = snapshot === null ? '' : cardUpdated(snapshot.updatedAt, zh);
  if (snapshot?.status === 'reading' && !rows.length) updated = '';
  if (snapshot?.status === 'failed') updated = rows.length ? hint : '';
  if (snapshot?.status === 'offline' && rows.length) updated = hint;
  return formBindingData.createFormBindingData({
    heading: words.heading,
    updated,
    hint,
    retry: snapshot?.status === 'failed',
    rows,
  });
}
