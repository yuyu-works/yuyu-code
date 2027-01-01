export interface HomeWords {
  less: string;
  more: string;
  notReached: string;
  read: string;
  pin: string;
  unpin: string;
  archive: string;
  remove: string;
  onlyHost: string;
  display: string;
  idleBots: string;
  mainChat: string;
  ownerPending: string;
  pullRequest: string;
  pinned: string;
  projects: string;
  noProject: string;
  main: string;
  chat: string;
  newChat: string;
  newSession: string;
  loading: string;
  failed: string;
  empty: string;
  hidden: string;
  pair: string;
  pairingFailed: string;
  offline: string;
  unreachable: string;
  unreachableDirectPhone: string;
  unreachableDirectDevice: string;
  reconnecting: string;
  direct: string;
  relay: string;
  update: string;
  retry: string;
  busy: string;
  approve: string;
  error: string;
  done: string;
  unread: string;
}

const zh: HomeWords = {
  ownerPending: 'Bot 归属还没读到',
  read: '已读', pin: '置顶', unpin: '取消置顶', archive: '归档', remove: '删除',
  onlyHost: '仅查看这台电脑', display: '显示选项', idleBots: '清理闲置 Bot', mainChat: '设为主对话', pullRequest: '打开 PR',
  notReached: '还没到', less: '收短', more: '展开', pinned: '已置顶', projects: '项目', noProject: '无项目', main: '主对话', chat: '对话',
  newChat: '新建对话', newSession: '新建会话', loading: '正在读取', failed: '没读到会话',
  empty: '还没有会话', hidden: '显示空项目', pair: '添加电脑', pairingFailed: '没读到配对信息',
  offline: '离线', unreachable: '连不上这台电脑',
  unreachableDirectPhone: '它没开中继，手机要和它在同一个 Wi-Fi。',
  unreachableDirectDevice: '它没开中继，这台设备要和它在同一个 Wi-Fi。',
  reconnecting: '正在重连', direct: '内网', relay: '中继',
  update: '更新电脑端', retry: '重试', busy: '正在运行', approve: '等你批准',
  error: '出错了', done: '完成', unread: '未读',
};

const en: HomeWords = {
  ownerPending: 'Bot owner unavailable',
  read: 'Read', pin: 'Pin', unpin: 'Unpin', archive: 'Archive', remove: 'Delete',
  onlyHost: 'Only this computer', display: 'Display options', idleBots: 'Clean up idle Bots',
  mainChat: 'Make main chat', pullRequest: 'Open PR',
  notReached: 'Not reached', less: 'Show fewer', more: 'Show more', pinned: 'Pinned', projects: 'Projects', noProject: 'No project', main: 'Main chat', chat: 'Chat',
  newChat: 'New chat', newSession: 'New session', loading: 'Loading', failed: 'Couldn’t read sessions',
  empty: 'No sessions yet', hidden: 'Show empty projects', pair: 'Add computer', pairingFailed: 'Couldn’t read pairings',
  offline: 'Offline', unreachable: 'Can’t connect to this computer',
  unreachableDirectPhone: 'Its relay is off, so your phone needs to be on the same Wi-Fi.',
  unreachableDirectDevice: 'Its relay is off, so this device needs to be on the same Wi-Fi.',
  reconnecting: 'Reconnecting',
  direct: 'Local', relay: 'Relay', update: 'Update computer', retry: 'Retry', busy: 'Running',
  approve: 'Needs approval', error: 'Error', done: 'Done', unread: 'Unread',
};

export function homeWords(language: string): HomeWords {
  return language === 'zh-CN' ? zh : en;
}

export function homeRunning(n: number, language: string): string {
  return language === 'zh-CN' ? n + ' 个运行中' : n + ' running';
}

export function homeWaiting(n: number, language: string): string {
  return language === 'zh-CN' ? n + ' 个等你' : n + (n === 1 ? ' needs you' : ' need you');
}

export function homeTotal(n: number, chats: boolean, language: string): string {
  if (language === 'zh-CN') return '共 ' + n + (chats ? ' 个对话' : ' 个会话');
  return n + (chats ? ' chat' : ' session') + (n === 1 ? '' : 's');
}

export function homeAll(n: number, chats: boolean, language: string): string {
  if (language === 'zh-CN') return '全部 ' + n + (chats ? ' 个对话' : ' 个会话');
  return 'All ' + homeTotal(n, chats, language);
}

export function homeSent(n: number, language: string): string {
  return language === 'zh-CN' ? '派出去的 ' + n + ' 个会话' : n + ' dispatched session' + (n === 1 ? '' : 's');
}

export function homeOther(running: number, waiting: number, fresh: number, language: string,
  additional: boolean = true): string[] {
  const labels: string[] = [];
  const zh = language === 'zh-CN';
  if (running) {
    const label = homeRunning(running, language);
    labels.push(additional ? (zh ? '另有 ' + label : running + ' more running') : label);
  }
  if (waiting) labels.push(homeWaiting(waiting, language));
  if (fresh) labels.push(zh ? fresh + ' 个有新结果' : fresh + ' new');
  return labels;
}

export function homeChildren(n: number, language: string, kind: 'session' | 'member' | 'agent',
  activity: 'wait' | 'run' | 'all' = 'all'): string {
  if (language === 'zh-CN') {
    const name = kind === 'agent' ? '子智能体' : kind === 'member' ? '成员' : '子会话';
    return n + ' 个' + name + (activity === 'wait' ? '等你' : activity === 'run' ? '在跑' : '');
  }
  const noun = kind === 'agent' ? ' subagent' : kind === 'member' ? ' member' : ' sub-session';
  const needs = n === 1 ? ' needs you' : ' need you';
  return n + noun + (n === 1 ? '' : 's') + (activity === 'wait' ? needs : activity === 'run' ? ' running' : '');
}

export function homeRound(n: number, language: string): string {
  return language === 'zh-CN' ? '第 ' + n + ' 轮' : 'Round ' + n;
}
