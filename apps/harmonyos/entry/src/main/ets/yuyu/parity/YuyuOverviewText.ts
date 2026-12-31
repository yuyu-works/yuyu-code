// Localized words shared by the project list, the flow diagram and the work inspector.
export interface OverviewWords {
  all: string;
  workflow: string;
  session: string;
  bot: string;
  routine: string;
  noProject: string;
  quietProjects: string;
  quietSessions: string;
  quiet: string;
  waiting: string;
  stopped: string;
  running: string;
  finished: string;
  failed: string;
  interrupted: string;
  dropped: string;
  unread: string;
  notReached: string;
  pending: string;
  queued: string;
  round: string;
  child: string;
  childWaiting: string;
  select: string;
  selectAll: string;
  deselect: string;
  close: string;
  cancel: string;
  selectItem: string;
  newSession: string;
  empty: string;
  noMatches: string;
  offline: string;
  refresh: string;
  loading: string;
  fetchFailed: string;
  connect: string;
  add: string;
  away: string;
  minutes: string;
  hours: string;
  dismiss: string;
  review: string;
  received: string;
  stop: string;
  stopWarning: string;
  archive: string;
  undo: string;
  archived: string;
  restored: string;
  stoppedCount: string;
  failedCount: string;
  changed: string;
  updated: string;
  rename: string;
  save: string;
  pin: string;
  unpin: string;
  read: string;
  markUnread: string;
  remove: string;
  removeWarning: string;
  resume: string;
  continue: string;
  send: string;
  reply: string;
  note: string;
  pendingReply: string;
  sent: string;
  openSession: string;
  openWorkflow: string;
  openRoutine: string;
  openBot: string;
  plan: string;
  steps: string;
  results: string;
  latest: string;
  agent: string;
  branch: string;
  project: string;
  computer: string;
  details: string;
}

const zh: OverviewWords = {
  all: '全部', workflow: '工作流', session: '会话', bot: 'Bot', routine: '定时任务', noProject: '无项目',
  quietProjects: '另有 {n} 个项目没有动静', quietSessions: '没有动静的会话', quiet: '没有动静',
  waiting: '等你', stopped: '已停止', running: '进行中', finished: '已完成', failed: '出错了', interrupted: '已中断',
  dropped: '已放弃', unread: '未读', notReached: '还没到', pending: '等待中', queued: '排队中', round: '第 {n} 轮',
  child: '子会话', childWaiting: '子会话在等你', select: '选择', selectAll: '全选', deselect: '取消全选',
  close: '关闭', cancel: '取消', selectItem: '选择一项查看详情', newSession: '新建会话',
  empty: '现在没有进行中的工作', noMatches: '这一类暂无动态', offline: '离线', refresh: '刷新', loading: '正在读取',
  fetchFailed: '有些工作没读到', connect: '连接电脑后，在这里查看各个项目的工作进展。', add: '添加电脑',
  away: '你不在的时候', minutes: '{n} 分钟', hours: '{n} 小时', dismiss: '知道了', review: '去处理',
  received: '收到了新消息', stop: '停止', stopWarning: '停止后，会话可以继续，工作流将永久结束。会话、工作树和分支都会保留。',
  archive: '归档', undo: '撤销', archived: '已归档 {n} 项', restored: '已恢复 {n} 项', stoppedCount: '已停止 {n} 项',
  failedCount: '{n} 项未完成', changed: '内容或连接已变化，请重新确认', updated: '已更新',
  rename: '重命名', save: '保存', pin: '置顶', unpin: '取消置顶', read: '标为已读', markUnread: '标为未读',
  remove: '删除', removeWarning: '将从电脑删除，无法撤销。', resume: '继续', continue: '继续',
  send: '发送', reply: '回复智能体', note: '给工作流留条消息', pendingReply: '正在确认上次发送结果', sent: '已发送',
  openSession: '打开会话', openWorkflow: '打开工作流', openRoutine: '打开定时任务', openBot: '打开 Bot',
  plan: '计划', steps: '步骤', results: '产出', latest: '最新回复', agent: '智能体', branch: '分支',
  project: '项目', computer: '电脑', details: '详情',
};

const en: OverviewWords = {
  all: 'All', workflow: 'Workflows', session: 'Sessions', bot: 'Bots', routine: 'Routines', noProject: 'No project',
  quietProjects: 'Other quiet projects ({n})', quietSessions: 'Quiet sessions', quiet: 'Quiet',
  waiting: 'Needs you', stopped: 'Stopped', running: 'Running', finished: 'Finished', failed: 'Failed',
  interrupted: 'Interrupted', dropped: 'Dropped', unread: 'Unread', notReached: 'Not reached', pending: 'Waiting', queued: 'Queued',
  round: 'Round {n}', child: 'Subsessions', childWaiting: 'A subsession needs you', select: 'Select',
  selectAll: 'Select all', deselect: 'Deselect all', close: 'Close', cancel: 'Cancel', selectItem: 'Select an item to see details',
  newSession: 'New session', empty: 'No work in progress', noMatches: 'Nothing active here', offline: 'Offline',
  refresh: 'Refresh', loading: 'Loading', fetchFailed: 'Some work could not be loaded',
  connect: 'Connect a computer to follow your projects here.', add: 'Add computer', away: 'While you were away',
  minutes: '{n} min', hours: '{n} hr', dismiss: 'Got it', review: 'Review', received: 'New message',
  stop: 'Stop', stopWarning: 'Sessions can resume later. Workflows will end permanently. Sessions, worktrees and branches are kept.',
  archive: 'Archive', undo: 'Undo', archived: 'Archived ({n})', restored: 'Restored ({n})', stoppedCount: 'Stopped ({n})',
  failedCount: 'Failed ({n})', changed: 'The item or connection changed. Check it again.', updated: 'Updated',
  rename: 'Rename', save: 'Save', pin: 'Pin', unpin: 'Unpin', read: 'Mark as read', markUnread: 'Mark as unread',
  remove: 'Delete', removeWarning: 'This removes the item from the computer and cannot be undone.',
  resume: 'Resume', continue: 'Continue', send: 'Send', reply: 'Reply to the agent', note: 'Leave a workflow note',
  pendingReply: 'Checking the last send', sent: 'Sent', openSession: 'Open session', openWorkflow: 'Open workflow',
  openRoutine: 'Open routine', openBot: 'Open Bot', plan: 'Plan', steps: 'Steps', results: 'Outputs',
  latest: 'Latest reply', agent: 'Agent', branch: 'Branch', project: 'Project', computer: 'Computer', details: 'Details',
};

export function overviewWords(language: string): OverviewWords {
  return language === 'zh-CN' ? zh : en;
}

export function overviewCount(text: string, value: number): string {
  return text.replace('{n}', String(value));
}

export function overviewDuration(ms: number, language: string): string {
  const copy = overviewWords(language);
  const minutes = Math.floor(ms / 60000);
  const remaining = minutes % 60;
  if (minutes < 60) return overviewCount(copy.minutes, minutes);
  return overviewCount(copy.hours, Math.floor(minutes / 60)) + (remaining ? ' ' + overviewCount(copy.minutes, remaining) : '');
}
