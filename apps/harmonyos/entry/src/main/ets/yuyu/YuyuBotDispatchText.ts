export interface BotDispatchWords {
  accessHeader: string;
  levelNote: string;
  worktreeNote: string;
}

const zh: BotDispatchWords = {
  accessHeader: '权限',
  levelNote: '按对话权限和项目授权中较高的一个执行。',
  worktreeNote: '在 Git 项目里，它的改动放在单独的分支上，不影响你的工作目录。',
};

const en: BotDispatchWords = {
  accessHeader: 'Access',
  levelNote: 'Runs at the higher of the chat level and the project’s grant.',
  worktreeNote: 'In a Git project, its changes go on a branch of their own, away from your checkout.',
};

export function botDispatchWords(language: string): BotDispatchWords {
  return language === 'zh-CN' ? zh : en;
}
