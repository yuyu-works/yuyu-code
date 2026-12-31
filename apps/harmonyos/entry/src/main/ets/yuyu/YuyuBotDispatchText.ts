export interface BotDispatchWords {
  accessHeader: string;
  levelNote: string;
  worktreeNote: string;
  reviewFirstDirectNote: string;
}

const zh: BotDispatchWords = {
  accessHeader: '权限',
  levelNote: '按对话权限和项目授权中较高的一个执行。',
  worktreeNote: '在 Git 项目里，它的改动放在单独的分支上，不影响你的工作目录。',
  reviewFirstDirectNote: '你问的，和你在电脑上设成「直接做」的人问的，答完就直接发回去。',
};

const en: BotDispatchWords = {
  accessHeader: 'Access',
  levelNote: 'Runs at the higher of the chat level and the project’s grant.',
  worktreeNote: 'In a Git project, its changes go on a branch of their own, away from your checkout.',
  reviewFirstDirectNote: 'You, and people you set to “Act without asking” on the computer, are answered right away.',
};

export function botDispatchWords(language: string): BotDispatchWords {
  return language === 'zh-CN' ? zh : en;
}
