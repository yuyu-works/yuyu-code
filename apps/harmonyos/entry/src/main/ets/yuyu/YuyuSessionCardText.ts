import type { CardStatus, SessionSnapshot } from '../form/SessionSnapshot';

export interface SessionCardText {
  heading: string;
  untitled: string;
  empty: string;
  offline: string;
  noHosts: string;
  open: string;
  missing: string;
  reconnect: string;
  waiting: string;
  running: string;
  idle: string;
  error: string;
}

const english: SessionCardText = {
  heading: 'Sessions', untitled: 'Session', empty: 'No sessions yet', offline: 'Computers offline',
  noHosts: 'No computers paired', open: 'Open Yuyu Code to see sessions',
  missing: 'This session is no longer available.',
  reconnect: 'The computer is offline. Try again when it reconnects.',
  waiting: 'Needs you', running: 'Running', idle: 'Idle', error: 'Error',
};

const chinese: SessionCardText = {
  heading: '会话', untitled: '会话', empty: '还没有会话', offline: '电脑已离线',
  noHosts: '还没有配对的电脑', open: '打开鱼鱼 Code 查看会话',
  missing: '找不到这个会话，可能已被删除。', reconnect: '电脑已离线，请在重新连接后打开会话。',
  waiting: '等你处理', running: '运行中', idle: '空闲', error: '出错',
};

export function sessionCardText(zh: boolean): SessionCardText {
  return zh ? chinese : english;
}

export function cardHint(words: SessionCardText, snapshot: SessionSnapshot | null): string {
  if (snapshot === null) return words.open;
  if (snapshot.status === 'noHosts') return words.noHosts;
  if (snapshot.status === 'offline') return words.offline;
  return words.empty;
}

export function cardLabel(words: SessionCardText, status: CardStatus): string {
  if (status === 'waiting') return words.waiting;
  if (status === 'running') return words.running;
  if (status === 'error') return words.error;
  return words.idle;
}

function two(value: number): string {
  return value.toString().padStart(2, '0');
}

export function cardUpdated(time: number, zh: boolean): string {
  const date = new Date(time);
  const value = two(date.getMonth() + 1) + '/' + two(date.getDate()) + ' ' +
    two(date.getHours()) + ':' + two(date.getMinutes());
  return zh ? value + ' 更新' : 'Updated ' + value;
}
