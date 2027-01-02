import { homeRunning, homeTotal, homeWaiting } from './YuyuHomeText';

export interface HomeListWords {
  settings: string;
  maximum: string;
  shortened: string;
  note: string;
  switchedToManual: string;
  projectsSwitchedToManual: string;
}

const zh: HomeListWords = {
  settings: '首页的会话', maximum: '展开时最多显示', shortened: '收短后显示',
  note: '一个 Bot、一个项目在首页列几个，其余的收在最后一叠。等你处理的没列进来时，会多列一个。',
  switchedToManual: '已改成手动排序',
  projectsSwitchedToManual: '项目已改成手动排序',
};

const en: HomeListWords = {
  settings: 'Sessions on Home', maximum: 'Show at most', shortened: 'Show when shortened',
  note: 'How many each Bot or project lists on Home. The rest go into the last stack. ' +
    'If none of the listed ones needs you, one that does is added.',
  switchedToManual: 'Switched to manual order',
  projectsSwitchedToManual: 'Projects now use manual order',
};

export function homeListWords(language: string): HomeListWords {
  return language === 'zh-CN' ? zh : en;
}

export function homeCountLabel(language: string, value: number): string {
  return language === 'zh-CN' ? value + ' 个' : String(value);
}

export interface SessionListWords {
  back: string;
  more: string;
  running: string;
  earlier: string;
  failed: string;
  error: string;
  finished: string;
  noResults: string;
  empty: string;
  archived: string;
  changes: string;
  terminal: string;
  routines: string;
  newSession: string;
  create: string;
  undo: string;
  search: string;
}

const sessionZh: SessionListWords = {
  back: '返回', more: '更多', running: '正在运行', earlier: '本周早些时候', failed: '没读到会话', error: '出错了', finished: '完成',
  noResults: '没有匹配的会话', empty: '还没有会话', archived: '已归档', changes: '更改', terminal: '终端',
  routines: '定时任务', newSession: '在 {name} 里新建会话', create: '新建会话', undo: '撤销', search: '搜索会话',
};

const sessionEn: SessionListWords = {
  back: 'Back', more: 'More', running: 'Running', earlier: 'Earlier this week', failed: 'Couldn’t read sessions', error: 'Failed', finished: 'Done',
  noResults: 'No matching sessions', empty: 'No sessions yet', archived: 'Archived', changes: 'Changes',
  terminal: 'Terminal', routines: 'Routines', newSession: 'New session in {name}', create: 'New session',
  undo: 'Undo', search: 'Search sessions',
};

export function sessionListWords(language: string): SessionListWords {
  return language === 'zh-CN' ? sessionZh : sessionEn;
}

export function listSearch(language: string, count: number, chats: boolean): string {
  if (language === 'zh-CN') return '搜索 ' + count + (chats ? ' 个对话' : ' 个会话');
  return 'Search ' + count + (chats ? ' chat' : ' session') + (count === 1 ? '' : 's');
}

export function batchSummary(language: string, running: number, waiting: number, count: number): string {
  const parts: string[] = [];
  if (running) parts.push(homeRunning(running, language));
  if (waiting) parts.push(homeWaiting(waiting, language));
  parts.push(homeTotal(count, false, language));
  return parts.join(' · ');
}

export interface BotListWords {
  chats: string;
  sent: string;
  byBot: string;
  start: string;
  emptyChats: string;
  emptySent: string;
  emptyArchived: string;
  makeMain: string;
  search: string;
  select: string;
  loadMore: string;
  loadingMore: string;
}

const botZh: BotListWords = {
  chats: '对话', sent: '派出去的', byBot: '{name}派出去的', start: '跟{name}开新对话',
  emptyChats: '还没有对话', emptySent: '还没有派出去的会话', emptyArchived: '这里还没有内容',
  makeMain: '设为主对话', search: '搜索对话', select: '选择',
  loadMore: '加载更多', loadingMore: '正在读…',
};

const botEn: BotListWords = {
  chats: 'Chats', sent: 'Dispatched', byBot: 'Dispatched by {name}', start: 'New chat with {name}',
  emptyChats: 'No chats yet', emptySent: 'No dispatched sessions yet', emptyArchived: 'Nothing here yet',
  makeMain: 'Set as main chat', search: 'Search chats', select: 'Select',
  loadMore: 'Load more', loadingMore: 'Loading…',
};

export function botListWords(language: string): BotListWords {
  return language === 'zh-CN' ? botZh : botEn;
}

export function botChatsListedText(language: string, listed: number, total: number): string {
  if (language === 'zh-CN') return '已列出 ' + listed + ' 个，共 ' + total + ' 个';
  return listed + ' of ' + total + ' chats listed';
}

export interface HomeTailStatus {
  text: string;
  urgent: boolean;
}

export function homeShowMore(count: number, language: string): string {
  return language === 'zh-CN' ? '再显示 ' + count + ' 个' : 'Show ' + count + ' more';
}

export function homeShowLess(language: string): string {
  return language === 'zh-CN' ? '收起' : 'Show less';
}

export function homeAllWord(language: string): string {
  return language === 'zh-CN' ? '全部' : 'All';
}

export function homeTailStatus(waiting: number, running: number, fresh: number,
  language: string): HomeTailStatus | undefined {
  if (waiting > 0) return { text: homeWaiting(waiting, language), urgent: true };
  if (running > 0) return { text: homeRunning(running, language), urgent: false };
  if (fresh > 0) {
    return { text: language === 'zh-CN' ? fresh + ' 个有新结果' : fresh + ' new', urgent: false };
  }
  return undefined;
}
