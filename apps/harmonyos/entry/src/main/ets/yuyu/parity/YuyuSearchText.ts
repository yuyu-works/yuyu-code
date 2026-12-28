export interface SearchWords {
  searchProject: string;
  library: string;
  recentSearches: string;
  noResults: string;
  artifactGone: string;
  noOfflinePreview: string;
  needTwo: string;
  indexing: string;
  failed: string;
  offline: string;
  loading: string;
  actions: string;
  remote: string;
  appLock: string;
  rename: string;
  licenses: string;
  alertSounds: string;
  nextRun: string;
  stopped: string;
  appearance: string;
  connection: string;
  about: string;
  input: string;
}

const ZH: SearchWords = {
  artifactGone: '这份产物已经不在了。',
  noOfflinePreview: '本机没有这份产物的预览，电脑离线时无法查看。',
  searchProject: '在项目中搜索',
  library: '资料库', recentSearches: '最近搜索', noResults: '没有找到“%@”',
  needTwo: '输入至少两个字符可搜索对话', indexing: '正在建立索引，结果可能不完整',
  failed: '未能读取，点按重试', offline: '离线，仅搜索本机保存的记录。', loading: '正在搜索…',
  rename: '改名', licenses: '开源许可',
  nextRun: '下次', stopped: '停着',
  actions: '操作', remote: '远程控制', appLock: '应用锁定', alertSounds: '通知声音',
  appearance: '主题、颜色模式、文字大小、首页的会话、展开时最多显示、收短后显示', connection: '从任意网络连接电脑，或只使用自己的网络',
  about: '版本、源码与隐私', input: '回车键和运行时发送消息',
};

const EN: SearchWords = {
  artifactGone: 'This artifact is no longer available.',
  noOfflinePreview: 'No saved preview is available while this computer is offline.',
  searchProject: 'Search in project',
  library: 'Library', recentSearches: 'Recent searches',
  noResults: 'No results for “%@”', needTwo: 'Enter two characters to search conversations',
  indexing: 'Indexing, results may be incomplete', failed: 'Could not read. Tap to retry.',
  offline: 'Offline. Only saved records were searched.', loading: 'Searching…', actions: 'Actions',
  rename: 'Rename device', licenses: 'Open source licenses',
  nextRun: 'Next', stopped: 'Paused',
  remote: 'Remote control', appLock: 'App lock', alertSounds: 'Notification sounds',
  appearance: 'Theme, color mode, text size, sessions on Home, show at most, show when shortened', connection: 'Reach your computers from any network, or keep to your own',
  about: 'The version, the source and privacy', input: 'Return key and sending while a turn runs',
};

export function searchWords(language: string): SearchWords {
  return language.startsWith('zh') ? ZH : EN;
}
