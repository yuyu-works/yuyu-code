import type { AppLanguage } from '../theme/Strings';

export interface HostStorageStrings {
  storage: string;
  imports: string;
  used: string;
  cleanable: string;
  clean: string;
  rebuild: string;
  remove: string;
  confirm: string;
  cleaning: string;
  scanning: string;
  freed: string;
  scanFailed: string;
  cleanNotSent: string;
  unconfirmed: string;
  itemFailed: string;
  finding: string;
  failed: string;
  incomplete: string;
  none: string;
  noMatch: string;
  search: string;
  selectAll: string;
  clear: string;
  importSelected: string;
  retry: string;
  progress: string;
  stop: string;
  stopping: string;
  note: string;
  large: string;
  copy: string;
  uncertain: string;
  notSent: string;
  interrupted: string;
  earlier: string;
}

interface CategoryCopy {
  name: string;
  description: string;
}

const en: HostStorageStrings = {
  storage: 'Storage',
  imports: 'External sessions',
  used: 'Space used',
  cleanable: 'Can be cleaned or rebuilt',
  clean: 'Clean selected',
  rebuild: 'Rebuild',
  remove: 'Remove',
  confirm: 'Clean the selected data on this computer?',
  cleaning: 'Cleaning…',
  scanning: 'Scanning…',
  freed: 'Freed {size}',
  scanFailed: 'Couldn’t scan storage. Try again.',
  cleanNotSent: 'Cleanup request was not sent. Nothing was removed. Confirm again to retry.',
  unconfirmed: 'Cleanup couldn’t be confirmed. Scan again before trying again.',
  itemFailed: 'Couldn’t clean this category.',
  finding: 'Looking for external sessions…',
  failed: 'Couldn’t read the entire list. Refresh before importing.',
  incomplete: 'Some sessions couldn’t be read this time. The list may be incomplete.',
  none: 'No external sessions to import.',
  noMatch: 'No matching sessions.',
  search: 'Search sessions, agents or folders',
  selectAll: 'Select all',
  clear: 'Deselect all',
  importSelected: 'Import {count}',
  retry: 'Retry failed only ({count})',
  progress: 'Imported {done} of {total}',
  stop: 'Stop after this batch',
  stopping: 'Finishing this batch…',
  note: 'Missing projects will be added automatically.',
  large: 'This session is too large to import.',
  copy: 'Open in another tool. Importing creates a copy.',
  uncertain: 'A copy may already exist. Check your session list before selecting this again.',
  notSent: 'This batch was not sent. Try again when connected.',
  interrupted: 'Some results are unknown. Review the refreshed selection before continuing.',
  earlier: 'Earlier version',
};

const enCategories = new Map<string, CategoryCopy>([
  ['rotatedLogs', {
    name: 'Historical rotated logs',
    description: 'Closed rotated log archives (*.1.log, etc.). Active log files remain untouched.',
  }],
  ['caches', {
    name: 'Chromium & HTTP caches',
    description: 'Browser disk, code, shader and release-notes caches. Cookies and signed-in sites stay intact.',
  }],
  ['staleUpdates', {
    name: 'Stale update installers',
    description: 'Old downloaded installers and partial downloads already superseded by the current version. Pending updates stay intact, and so does the installer of the current version, which lets the next update download only what changed.',
  }],
  ['searchIndex', {
    name: 'Full-text search index (search.db)',
    description: 'Removes legacy index files and rebuilds a compact search index online from threads.db.',
  }],
  ['threads', {
    name: 'Session history (threads.db)',
    description: 'Conversation messages and tool call history. Read-only size report — protected and never modified or truncated.',
  }],
]);

const zh: HostStorageStrings = {
  storage: '存储',
  imports: '外部会话',
  used: '已占用',
  cleanable: '可清理或重建',
  clean: '清理所选项',
  rebuild: '重建',
  remove: '清理',
  confirm: '要清理这台电脑上的所选数据吗？',
  cleaning: '正在清理…',
  scanning: '正在扫描…',
  freed: '已释放 {size}',
  scanFailed: '扫描存储空间失败，请重试。',
  cleanNotSent: '清理请求没有发出去，什么都没清。请重新确认后再试。',
  unconfirmed: '未收到完整的清理结果，请重新扫描后再试。',
  itemFailed: '此项清理失败。',
  finding: '正在查找外部会话…',
  failed: '未能读取完整列表，请刷新后再导入。',
  incomplete: '有些会话这次没读出来，列表可能不全。',
  none: '没有可导入的外部会话。',
  noMatch: '没有匹配的会话。',
  search: '搜索会话、智能体或文件夹',
  selectAll: '全选',
  clear: '取消全选',
  importSelected: '导入 {count} 条',
  retry: '仅重试失败项（{count}）',
  progress: '已导入 {done} / 共 {total}',
  stop: '本批完成后停止',
  stopping: '正在完成本批…',
  note: '尚未添加的项目会自动加入。',
  large: '会话太大，无法导入。',
  copy: '在别的工具里开着，导入时会新建副本。',
  uncertain: '可能已经导过一份，先去会话列表看看。确认后可重新勾选。',
  notSent: '这一批没有发出去，请连上电脑后再试。',
  interrupted: '部分结果未确认，请核对刷新后的选择再继续。',
  earlier: '较早的版本',
};

const zhCategories = new Map<string, CategoryCopy>([
  ['rotatedLogs', {
    name: '历史轮转日志',
    description: '已关闭的轮转归档日志（如 *.1.log），不影响正在写入的当前日志文件。',
  }],
  ['caches', {
    name: 'Chromium 与 HTTP 缓存',
    description: '浏览器磁盘、代码、着色器与更新日志缓存，保留所有 Cookie 与网站登录态。',
  }],
  ['staleUpdates', {
    name: '旧版安装与更新残留包',
    description: '已被当前版本替代的旧安装包与残缺下载文件。保留待安装的新版本，也保留当前版本的安装包，下次更新只需下载有变化的部分。',
  }],
  ['searchIndex', {
    name: '全文检索索引（search.db）',
    description: '清理旧版索引残留并基于 threads.db 在线无损重建压缩搜索库。',
  }],
  ['threads', {
    name: '会话历史数据库（threads.db）',
    description: '保存会话正文与工具调用历史。仅只读统计体积，受保护绝不删改或截断。',
  }],
]);

export function hostStorageStrings(language: AppLanguage): HostStorageStrings {
  return language === 'zh-CN' ? zh : en;
}

export function categoryCopy(id: string, language: AppLanguage): CategoryCopy {
  return (language === 'zh-CN' ? zhCategories : enCategories).get(id) ?? { name: id, description: '' };
}

export function importFailure(code: string, language: AppLanguage): string {
  const chinese = language === 'zh-CN';
  switch (code) {
    case 'cwd_missing':
      return chinese ? '工作目录不存在，请先恢复原文件夹。' : 'Restore the missing working folder first.';
    case 'held_outside':
      return chinese ? '会话仍被其他工具占用，请关闭后重试。' : 'Close the session in the other tool and try again.';
    case 'unregistered_config_dir':
      return chinese ? '请先在电脑上为这个配置目录添加智能体。' : 'Add an agent for this configuration folder on the computer first.';
    case 'not_found':
      return chinese ? '找不到原会话，请刷新列表。' : 'The original session couldn’t be found. Refresh the list.';
    case 'busy':
      return chinese ? '会话正忙，请稍后重试。' : 'This session is busy. Try again later.';
    case 'agent_unavailable':
      return chinese ? '智能体不可用，请检查电脑上的安装和配置。' : 'The agent is unavailable. Check its setup on the computer.';
    case 'invalid_params':
      return chinese ? '会话信息无效，请刷新列表后重试。' : 'The session details are invalid. Refresh and try again.';
    case 'internal':
    default:
      return chinese ? '电脑导入会话时出错，请稍后重试。' : 'The computer couldn’t import this session. Try again later.';
  }
}
