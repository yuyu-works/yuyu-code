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
  unavailable: string;
  plans: string;
  usage: string;
  overview: string;
  noPlans: string;
  noUsage: string;
  update: string;
  noUpdates: string;
  tokens: string;
  fortnight: string;
  resets: string;
  plan: string;
  bot: string;
  done: string;
  paused: string;
  waiting: string;
  running: string;
  idle: string;
  error: string;
}

const english: SessionCardText = {
  unavailable: 'This item is no longer available.', plans: 'Plan limits', usage: 'Usage', overview: 'Overview',
  update: 'Open Yuyu Code to update', noPlans: 'No limits yet', noUsage: 'No usage yet', noUpdates: 'Nothing needs you',
  tokens: 'tokens', fortnight: '14 days', resets: 'Resets', plan: 'Plan', bot: 'Bot', done: 'Done', paused: 'Paused',
  heading: 'Sessions', untitled: 'Session', empty: 'No sessions yet', offline: 'Computers offline',
  noHosts: 'No computers paired', open: 'Open Yuyu Code to see sessions',
  missing: 'This session is no longer available.',
  reconnect: 'The computer is offline. Try again when it reconnects.',
  waiting: 'Needs you', running: 'Running', idle: 'Idle', error: 'Error',
};

const chinese: SessionCardText = {
  unavailable: '找不到这一项了。', plans: '套餐限额', usage: '用量', overview: '总览',
  update: '打开鱼鱼 Code 更新', noPlans: '还没有套餐限额', noUsage: '还没有用量', noUpdates: '暂时没有待处理的事',
  tokens: '词元', fortnight: '近两周', resets: '重置', plan: '套餐', bot: 'Bot', done: '待查看', paused: '已暂停',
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

export function cardDate(time: number): string {
  const date = new Date(time);
  return two(date.getMonth() + 1) + '/' + two(date.getDate());
}

export function cardTime(time: number): string {
  const date = new Date(time);
  return cardDate(time) + ' ' + two(date.getHours()) + ':' + two(date.getMinutes());
}
