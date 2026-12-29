export interface NeedWords {
  look: string;
  empty: string;
  explanation: string;
  failed: string;
  allow: string;
  deny: string;
  scroll: string;
  unread: string;
  sources: string;
  runs: string;
  stopped: string;
  elsewhere: string;
  skipped: string;
  writeFailed: string;
  taskChanged: string;
  archiveMoved: string;
  unsupported: string;
  gone: string;
}

const zh: NeedWords = {
  look: '可以看看', empty: '都处理完了', explanation: '需要你决定、批准，或交回给你处理的事，都会出现在这里。',
  failed: '没读到总览', allow: '允许 {n} 个安全请求一次', deny: '拒绝 {n} 个安全请求',
  scroll: '滚动查看全部 {n} 项。',
  unread: '未读', sources: '按来源筛选', runs: '查看运行',
  elsewhere: '已在别处处理。',
  stopped: '已停止。电脑已确认 {n}/{total} 项，请刷新后查看。',
  skipped: '部分请求已变化或电脑已断开，已跳过。', writeFailed: '未能确认操作结果，请刷新查看。',
  archiveMoved: '文件夹所属的项目已变化，未归档。请在新项目中重试。',
  taskChanged: '流程或连接已变化，请重新打开流程后再试。',
  unsupported: '这台电脑不支持全部标为已读，请更新电脑上的应用。', gone: '这一项已经不在了。',
};

const en: NeedWords = {
  look: 'To look at', empty: 'All caught up',
  explanation: 'When an agent needs a decision, approval, or hands something back, it lands here.',
  failed: 'Couldn’t read the overview', allow: 'Allow {n} safe requests once', deny: 'Deny {n} safe requests',
  scroll: 'Scroll to see all {n}.',
  unread: 'Unread', sources: 'Filter by source', runs: 'View runs',
  elsewhere: 'Already handled elsewhere.',
  stopped: 'Stopped. The computer confirmed {n} of {total} requests. Refresh to check.',
  skipped: 'Skipped requests that changed or went offline.', writeFailed: 'Could not confirm the result. Refresh to check.',
  archiveMoved: 'The folder moved to another project. Nothing was archived. Try again in the new project.',
  taskChanged: 'The task or connection changed. Reopen the task and try again.',
  unsupported: 'This computer does not support marking all as read. Update the computer app.', gone: 'This item is no longer available.',
};

export function needWords(language: string): NeedWords {
  return language === 'zh-CN' ? zh : en;
}
