import type { WorktreeHold } from '@yuyu/kit';
import { WORKTREE_SAVED_DAYS, WORKTREE_SAVED_REFS } from '@yuyu/kit';
import type { AppLanguage } from './Strings';

/** What the questions about removing a worktree say, for a session, a Bot's work and a task. */
export interface WorktreeStrings {
  sessionTitle: string;
  sessionNote: string;
  taskTitle: string;
  discardTitle: string;
  discardNote: string;
  discard: string;
  keptNote: string;
  removeBoth: string;
  removeOnly: string;
  remove: string;
  keep: string;
  done: string;
  checking: string;
  checkAgain: string;
  changed: string;
  readError: string;
  otherOne: string;
  otherMany: string;
  stopOne: string;
  stopMany: string;
  uncommittedOne: string;
  uncommittedMany: string;
  andMore: string;
  lostOne: string;
  lostMany: string;
  lostStay: string;
  onBranchOne: string;
  onBranchMany: string;
  elsewhereOne: string;
  elsewhereMany: string;
  unknownPart: string;
  unreachable: string;
  nothingLost: string;
  baseBranch: string;
  alreadyMerged: string;
  notMerged: string;
  removedBoth: string;
  removedKeptBranch: string;
  removedOnly: string;
  partKept: string;
  discardedCleaned: string;
  discardedKept: string;
  restoreOne: string;
  restoreMany: string;
  copyRestore: string;
  copied: string;
  copyRef: string;
  taskKeptOne: string;
  taskKeptMany: string;
  deleteAction: string;
  holdFileOne: string;
  holdFileMany: string;
  holdCommitOne: string;
  holdCommitMany: string;
  holdFailed: string;
}

const en: WorktreeStrings = {
  sessionTitle: 'Delete worktree for “{title}”?',
  sessionNote: 'The conversation stays. While the branch remains, the next message recreates the worktree.',
  taskTitle: 'Delete the worktree of {branch}?',
  discardTitle: 'Discard “{title}”?',
  discardNote: 'Its worktree and branch are deleted.',
  discard: 'Discard',
  keptNote: 'The worktree is kept.',
  removeBoth: 'Delete worktree and branch',
  removeOnly: 'Delete worktree only',
  remove: 'Delete worktree',
  keep: 'Keep',
  done: 'Done',
  checking: 'Checking the worktree…',
  checkAgain: 'Check again',
  changed: 'The worktree changed since you looked.',
  readError: 'Couldn’t check the worktree: {error}',
  otherOne: 'Another session still works in it.',
  otherMany: '{count} other sessions still work in it.',
  stopOne: 'Stop it and remove the worktree anyway',
  stopMany: 'Stop them and remove the worktree anyway',
  uncommittedOne: '1 uncommitted file will be lost.',
  uncommittedMany: '{count} uncommitted files will be lost.',
  andMore: 'and {count} more',
  lostOne: '1 commit will be on no branch any more:',
  lostMany: '{count} commits will be on no branch any more:',
  lostStay: 'They stay in the repository under {refs} for {days} days, so you can get them back.',
  onBranchOne: '1 commit isn’t pushed. It stays on the branch, which is kept.',
  onBranchMany: '{count} commits aren’t pushed. They stay on the branch, which is kept.',
  elsewhereOne: '1 commit isn’t pushed. It stays on the branch {branch}.',
  elsewhereMany: '{count} commits aren’t pushed. They stay on the branch {branch}.',
  unknownPart: 'Part of it could not be read, so there may be more in it than this.',
  unreachable: 'Could not be checked. Its drive may not be connected.',
  nothingLost: 'Holds nothing that is saved nowhere else',
  baseBranch: 'the base branch',
  alreadyMerged: 'Its changes are already in {base}.',
  notMerged: 'Its changes aren’t in {base} yet, so the branch is kept.',
  removedBoth: 'Removed the worktree and the branch {branch}',
  removedKeptBranch: 'Removed the worktree. Kept the branch {branch}, since Git couldn’t confirm it was merged.',
  removedOnly: 'Removed the worktree of {title}',
  partKept: 'Part of the worktree of {branch} was kept',
  discardedCleaned: 'Discarded · worktree cleaned up',
  discardedKept: 'Discarded · worktree kept',
  restoreOne: '1 commit can be restored for {days} days',
  restoreMany: '{count} commits can be restored for {days} days',
  copyRestore: 'Copy restore command',
  copied: 'Copied',
  copyRef: 'Copy {ref}',
  taskKeptOne: '1 worktree was kept',
  taskKeptMany: '{count} worktrees were kept',
  deleteAction: 'Delete…',
  holdFileOne: '1 uncommitted file',
  holdFileMany: '{count} uncommitted files',
  holdCommitOne: '1 commit not pushed or merged',
  holdCommitMany: '{count} commits not pushed or merged',
  holdFailed: 'Could not be removed: {error}',
};

const zh: WorktreeStrings = {
  sessionTitle: '删除「{title}」的工作树？',
  sessionNote: '对话会保留。只要分支还在，下一条消息会重新建出工作树。',
  taskTitle: '删除 {branch} 的工作树？',
  discardTitle: '丢弃「{title}」？',
  discardNote: '会删除它的工作树和分支。',
  discard: '丢弃',
  keptNote: '工作树会保留。',
  removeBoth: '删除工作树和分支',
  removeOnly: '只删工作树',
  remove: '删除工作树',
  keep: '保留',
  done: '完成',
  checking: '正在检查工作树…',
  checkAgain: '重新检查',
  changed: '你查看之后工作树有了变化。',
  readError: '无法检查工作树：{error}',
  otherOne: '还有另一个会话正在其中工作。',
  otherMany: '还有 {count} 个其他会话正在其中工作。',
  stopOne: '停止它并继续删除工作树',
  stopMany: '停止它们并继续删除工作树',
  uncommittedOne: '1 个未提交的文件将会丢失。',
  uncommittedMany: '{count} 个未提交的文件将会丢失。',
  andMore: '以及另外 {count} 个',
  lostOne: '1 个提交将不在任何分支上：',
  lostMany: '{count} 个提交将不在任何分支上：',
  lostStay: '它们会在仓库的 {refs} 下保留 {days} 天，期间可以找回。',
  onBranchOne: '1 个提交还没推送。它留在分支上，分支会保留。',
  onBranchMany: '{count} 个提交还没推送。它们留在分支上，分支会保留。',
  elsewhereOne: '1 个提交还没推送。它留在分支 {branch} 上。',
  elsewhereMany: '{count} 个提交还没推送。它们留在分支 {branch} 上。',
  unknownPart: '有一部分读不到，里面可能还有别的东西。',
  unreachable: '没能检查，它所在的磁盘可能没有连接。',
  nothingLost: '里面的内容别处都有',
  baseBranch: '基准分支',
  alreadyMerged: '它的改动已经在 {base} 中了。',
  notMerged: '它的改动尚未合入 {base}，因此会保留分支。',
  removedBoth: '已删除工作树及分支 {branch}',
  removedKeptBranch: '已删除工作树。由于 Git 无法确认已合并，保留了分支 {branch}。',
  removedOnly: '已删除 {title} 的工作树',
  partKept: '{branch} 的工作树保留了一部分',
  discardedCleaned: '已丢弃 · 工作树已清理',
  discardedKept: '已丢弃 · 工作树保留',
  restoreOne: '1 个提交在 {days} 天内可以找回',
  restoreMany: '{count} 个提交在 {days} 天内可以找回',
  copyRestore: '复制找回命令',
  copied: '已复制',
  copyRef: '复制 {ref}',
  taskKeptOne: '保留了 1 个工作树',
  taskKeptMany: '保留了 {count} 个工作树',
  deleteAction: '删除…',
  holdFileOne: '1 个未提交的文件',
  holdFileMany: '{count} 个未提交的文件',
  holdCommitOne: '1 个提交没推送也没合并',
  holdCommitMany: '{count} 个提交没推送也没合并',
  holdFailed: '没能删除：{error}',
};

export function worktreeStrings(language: AppLanguage): WorktreeStrings {
  return language === 'zh-CN' ? zh : en;
}

/** Puts a value into its place in the words, whatever characters it has. */
export function fillWords(words: string, name: string, value: string): string {
  return words.split(`{${name}}`).join(value);
}

export function countedWords(count: number, one: string, many: string): string {
  return count === 1 ? one : fillWords(many, 'count', `${count}`);
}

export function lostStayWords(language: AppLanguage): string {
  return fillWords(fillWords(worktreeStrings(language).lostStay, 'refs', WORKTREE_SAVED_REFS), 'days',
    `${WORKTREE_SAVED_DAYS}`);
}

export function folderNameOf(path: string): string {
  const parts = path.replace(/[\\/]+$/, '').split(/[\\/]/);
  return parts.length > 0 ? parts[parts.length - 1] : path;
}

/** Why a worktree stays, a reason each; each names its repository when there are several. */
export function worktreeHoldWords(holds: WorktreeHold[], language: AppLanguage): string[] {
  const copy = worktreeStrings(language);
  const several = holds.some((hold: WorktreeHold): boolean => hold.path !== holds[0].path);
  return holds.map((hold: WorktreeHold): string => {
    let why = copy.unreachable;
    if (hold.why === 'uncommitted') why = countedWords(hold.count ?? 1, copy.holdFileOne, copy.holdFileMany);
    else if (hold.why === 'unpushed') why = countedWords(hold.count ?? 1, copy.holdCommitOne, copy.holdCommitMany);
    else if (hold.why === 'failed') why = fillWords(copy.holdFailed, 'error', hold.message ?? '');
    return several ? `${folderNameOf(hold.repo)}${language === 'zh-CN' ? '：' : ': '}${why}` : why;
  });
}
