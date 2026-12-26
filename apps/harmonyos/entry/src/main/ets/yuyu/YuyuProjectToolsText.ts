export interface ProjectFilesText {
  showIgnored: string;
  partialList: string;
  retry: string;
}

export function projectFilesText(language: string): ProjectFilesText {
  return language === 'zh-CN' ? {
    showIgnored: '显示忽略的',
    partialList: '只列出了前面一部分。',
    retry: '重试',
  } : {
    showIgnored: 'Show ignored',
    partialList: 'Only the first entries are shown.',
    retry: 'Retry',
  };
}

export interface TerminalPageText {
  terminal: string;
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
  retry: string;
}

const EN: TerminalPageText = {
  terminal: 'Terminal',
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
  retry: 'Retry',
};

const ZH: TerminalPageText = {
  terminal: '终端',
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
  retry: '重试',
};

export function terminalPageText(language: string): TerminalPageText {
  return language === 'zh-CN' ? ZH : EN;
}
