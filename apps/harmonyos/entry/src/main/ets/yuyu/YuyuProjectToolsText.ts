export interface ProjectFilesText {
  openInTerminal: string;
  downloadZip: string;
  empty: string;
  noNames: string;
  hidden: string;
  ignored: string;
  changesFailed: string;
  showIgnored: string;
  partialList: string;
  searchHint: string;
  searchFailed: string;
  filterLoaded: string;
  changedOnHost: string;
  offlinePreview: string;
  offlineCache: string;
  offlineSearch: string;
  offlineEmpty: string;
  noMatches: string;
  partialSearch: string;
  retry: string;
}

export function projectFilesText(language: string): ProjectFilesText {
  return language === 'zh-CN' ? {
    openInTerminal: '在终端里打开',
    downloadZip: '打包下载 ZIP…',
    empty: '这个项目里没有文件。',
    noNames: '没有匹配的文件。',
    hidden: '显示隐藏文件',
    ignored: '显示忽略的文件',
    changesFailed: '未能载入改动。',
    showIgnored: '显示忽略的',
    searchHint: '在问号后输入要搜索的文件内容。',
    searchFailed: '搜索文件失败。',
    filterLoaded: '筛选已载入的文件',
    changedOnHost: '电脑上的文件变了',
    offlinePreview: '电脑已离线，重新连接后可预览文件。',
    offlineCache: '电脑已离线。只显示之前载入的文件，列表可能已过期。',
    offlineSearch: '电脑已离线。搜索文件内容需要连接电脑。',
    offlineEmpty: '电脑已离线。这台设备还没载入过此项目的文件，电脑上线后会显示。',
    noMatches: '没有匹配的内容。',
    partialSearch: '只显示了前面一部分搜索结果。',
    partialList: '只列出了前面一部分。',
    retry: '重试',
  } : {
    openInTerminal: 'Open in terminal',
    downloadZip: 'Download as ZIP…',
    empty: 'No files in this project.',
    noNames: 'No matching files.',
    hidden: 'Show hidden files',
    ignored: 'Show ignored files',
    changesFailed: 'Could not load changes.',
    showIgnored: 'Show ignored',
    searchHint: 'Type after ? to search inside the files.',
    searchFailed: 'Could not search files.',
    filterLoaded: 'Filter loaded files',
    changedOnHost: 'Files changed on the computer.',
    offlinePreview: 'Computer offline. Reconnect to preview the file.',
    offlineCache: 'Computer offline. Only previously loaded files are shown. This list may be out of date.',
    offlineSearch: 'Computer offline. Searching contents needs the computer.',
    offlineEmpty: 'Computer offline. This device hasn’t loaded this project’s files yet. They’ll appear when the computer is online.',
    noMatches: 'No matches.',
    partialSearch: 'Only the first matches are shown.',
    partialList: 'Only the first entries are shown.',
    retry: 'Retry',
  };
}

export interface TerminalPageText {
  terminal: string;
  newOutput: string;
  openLink: string;
  open: string;
  linkOpenFailed: string;
  fontSize: string;
  authCanceled: string;
  authFailed: string;
  noProject: string;
  accessRequired: string;
  remoteAccess: string;
  startedAt: string;
  noSession: string;
  offline: string;
  nothingOpen: string;
  revokeFailed: string;
  notSent: string;
  unconfirmed: string;
  retry: string;
}

const EN: TerminalPageText = {
  terminal: 'Terminal',
  newOutput: 'New output',
  openLink: 'Open this link?',
  open: 'Open',
  linkOpenFailed: 'Could not open the link in the browser.',
  fontSize: 'Font size',
  authCanceled: 'Verification canceled. Unlock to try again.',
  authFailed: 'Could not verify your identity. Try again.',
  noProject: 'No projects are available on this computer.',
  accessRequired: 'To use terminals, enable terminal access in Remote access on this computer.',
  remoteAccess: 'Remote access',
  startedAt: 'Started in {path}',
  noSession: 'New terminals here are not tied to a session.',
  offline: 'Waiting for the computer to reconnect…',
  nothingOpen: 'No terminals open',
  revokeFailed: 'Couldn’t revoke the agent’s terminal access. Revoke it on the computer running the terminal.',
  notSent: 'The terminal request was not sent. Check the connection and try again.',
  unconfirmed: 'Could not confirm whether the action ran. Check the terminals and their output before retrying.',
  retry: 'Retry',
};

const ZH: TerminalPageText = {
  terminal: '终端',
  newOutput: '有新输出',
  openLink: '打开这个链接？',
  open: '打开',
  linkOpenFailed: '无法在浏览器中打开这个链接。',
  fontSize: '字号',
  authCanceled: '已取消验证，点“解锁”可重试。',
  authFailed: '未能验证身份，请重试。',
  noProject: '这台电脑还没有项目可用。',
  accessRequired: '要使用终端，请在电脑的“远程访问”里打开终端权限。',
  remoteAccess: '远程访问',
  startedAt: '终端开在 {path}',
  noSession: '在此新建的终端不属于任何会话。',
  offline: '正在等待电脑重新连接…',
  nothingOpen: '没有打开的终端',
  revokeFailed: '未能收回智能体的终端权限，请到运行终端的那台电脑上收回。',
  notSent: '终端请求未发出，请检查连接后重试。',
  unconfirmed: '连接中断，不确定有没有执行。请查看终端列表和输出，再决定是否重试。',
  retry: '重试',
};

export function terminalPageText(language: string): TerminalPageText {
  return language === 'zh-CN' ? ZH : EN;
}

export function projectRemovalSummary(lang: string, count: number, archived: number): string {
  if (lang === 'zh-CN') return '将移除 ' + count + ' 个会话，其中 ' + archived + ' 个已归档。';
  return 'This removes ' + count + (count === 1 ? ' session' : ' sessions') + ', including ' + archived + ' archived.';
}

export function removeProjectReading(lang: string): string {
  return lang === 'zh-CN' ? '项目和会话还没读全，正在重新读取。' :
    'The project and session lists are incomplete. Reading them again.';
}

export function removeProjectIncomplete(lang: string): string {
  return lang === 'zh-CN' ? '会话还没读全，请稍后重试。' :
    'The session list is incomplete. Try again shortly.';
}

export function removeProjectChanged(lang: string): string {
  return lang === 'zh-CN' ? '要移除或停止的会话有变化，请重新确认。' :
    'The sessions or running work changed. Review the counts and confirm again.';
}
