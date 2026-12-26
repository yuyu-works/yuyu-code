import { formBindingData } from '@kit.FormKit';
import { fileIo } from '@kit.CoreFileKit';
import { i18n } from '@kit.LocalizationKit';
import { readSnapshot } from './SessionSnapshot';
import type { CardStatus, SessionSnapshot } from './SessionSnapshot';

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

function label(status: CardStatus, zh: boolean): string {
  if (status === 'waiting') return zh ? '等你处理' : 'Needs you';
  if (status === 'running') return zh ? '运行中' : 'Running';
  if (status === 'error') return zh ? '出错' : 'Error';
  return zh ? '空闲' : 'Idle';
}

function two(value: number): string {
  return value.toString().padStart(2, '0');
}

function updated(time: number, zh: boolean): string {
  const date = new Date(time);
  const value = two(date.getMonth() + 1) + '/' + two(date.getDate()) + ' ' +
    two(date.getHours()) + ':' + two(date.getMinutes());
  return zh ? value + ' 更新' : 'Updated ' + value;
}

export function cardData(snapshot: SessionSnapshot | null): formBindingData.FormBindingData {
  const zh = i18n.System.getAppPreferredLanguage().startsWith('zh');
  const rows: DisplayRow[] = [];
  let hint = zh ? '打开鱼鱼 Code 查看会话' : 'Open Yuyu Code to see sessions';
  if (snapshot !== null) {
    if (snapshot.status === 'noHosts') hint = zh ? '还没有配对的电脑' : 'No computers paired';
    if (snapshot.status === 'offline') hint = zh ? '电脑已离线' : 'Computers offline';
    if (snapshot.status === 'empty') hint = zh ? '还没有会话' : 'No sessions yet';
    for (const row of snapshot.rows) {
      rows.push({
        id: row.id,
        title: row.title || (zh ? '会话' : 'Session'),
        label: label(row.status, zh),
        waiting: row.status === 'waiting',
      });
    }
  }
  return formBindingData.createFormBindingData({
    heading: zh ? '会话' : 'Sessions',
    updated: snapshot === null ? '' : updated(snapshot.updatedAt, zh),
    hint,
    rows,
  });
}
