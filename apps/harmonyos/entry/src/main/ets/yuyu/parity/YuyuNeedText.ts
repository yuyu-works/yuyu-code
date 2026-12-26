export interface NeedWords {
  look: string;
  empty: string;
  explanation: string;
  failed: string;
  allow: string;
  deny: string;
  unread: string;
  sources: string;
  runs: string;
}

const zh: NeedWords = {
  look: '可以看看', empty: '都处理完了', explanation: '需要你决定、批准，或交回给你处理的事，都会出现在这里。',
  failed: '没读到总览', allow: '允许 {n} 个安全请求一次', deny: '拒绝 {n} 个安全请求',
  unread: '未读', sources: '按来源筛选', runs: '查看运行',
};

const en: NeedWords = {
  look: 'To look at', empty: 'All caught up',
  explanation: 'When an agent needs a decision, approval, or hands something back, it lands here.',
  failed: 'Couldn’t read the overview', allow: 'Allow {n} safe requests once', deny: 'Deny {n} safe requests',
  unread: 'Unread', sources: 'Filter by source', runs: 'View runs',
};

export function needWords(language: string): NeedWords {
  return language === 'zh-CN' ? zh : en;
}
