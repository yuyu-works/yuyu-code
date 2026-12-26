import { formBindingData } from '@kit.FormKit';
import { fileIo } from '@kit.CoreFileKit';
import { i18n } from '@kit.LocalizationKit';
import { readSnapshot } from './SessionSnapshot';
import { cardHint, cardLabel, cardUpdated, sessionCardText } from '../yuyu/YuyuSessionCardText';
import type { SessionSnapshot } from './SessionSnapshot';

export function snapshotPath(filesDir: string): string {
  return filesDir + '/session-card.json';
}

export function storedSessionCard(filesDir: string): formBindingData.FormBindingData {
  try {
    return cardData(readSnapshot(fileIo.readTextSync(snapshotPath(filesDir))));
  } catch {
    return cardData(null);
  }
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
