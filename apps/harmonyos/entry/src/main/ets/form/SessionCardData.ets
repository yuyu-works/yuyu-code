import { formBindingData } from '@kit.FormKit';
import { fileIo } from '@kit.CoreFileKit';
import { i18n } from '@kit.LocalizationKit';
import { homeData } from './HomeData';
import { readHome } from './HomeSnapshot';
import type { HomeSnapshot } from './HomeSnapshot';
import { readSnapshot } from './SessionSnapshot';
import { cardHint, cardLabel, cardUpdated, sessionCardText } from '../yuyu/YuyuSessionCardText';
import type { SessionSnapshot } from './SessionSnapshot';

export function snapshotPath(filesDir: string, name: string = 'Sessions'): string {
  return filesDir + (name === 'Sessions' ? '/session-card.json' : '/' + name + '-card.json');
}

function homeForm(name: string): boolean {
  return name === 'Usage' || name === 'PlanLimits' || name === 'Overview';
}

export function formData(name: string, value: Object | null, dimension: number = 3,
  scale: number = 1): formBindingData.FormBindingData | null {
  if (name === 'Sessions') return cardData(value as SessionSnapshot | null);
  if (!homeForm(name)) return null;
  return formBindingData.createFormBindingData(homeData(name, value as HomeSnapshot | null, cardUsesChinese(),
    Date.now(), dimension, scale));
}

export function storedSessionCard(filesDir: string, name: string = 'Sessions', dimension: number = 3,
  scale: number = 1): formBindingData.FormBindingData {
  if (name !== 'Sessions' && !homeForm(name)) return formBindingData.createFormBindingData({});
  let raw = '';
  try {
    raw = fileIo.readTextSync(snapshotPath(filesDir, name));
  } catch { /* No reading for this owner yet. */ }
  if (name === 'Sessions') return cardData(readSnapshot(raw));
  return formBindingData.createFormBindingData(homeData(name, readHome(raw), cardUsesChinese(), Date.now(), dimension, scale));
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
  return formBindingData.createFormBindingData({
    heading: words.heading,
    updated: snapshot === null ? '' : cardUpdated(snapshot.updatedAt, zh),
    hint: cardHint(words, snapshot),
    rows,
  });
}
