// Yuyu Code's own worktree loose-commits copy on HarmonyOS.
// Upstream sync replaces entry/src/main/ets/theme/*Strings.ets whole, so copy
// owned by Yuyu Code lives here and selects language by the same zh prefix rule.

import type { LooseWorktreeCommits } from '../../../../../yuyu_kit/src/main/ets/model/WorktreeRemoval';
import type { WorktreeHold } from '../../../../../yuyu_kit/src/main/ets/model/WorkflowModels';

function isZh(language: string): boolean {
  return language.toLowerCase().startsWith('zh');
}

/** Warning line for commits checked out on no branch, matching the desktop wording. */
export function looseWorktreeCommitText(language: string, entry: LooseWorktreeCommits): string {
  const repo = entry.repoName !== undefined && entry.repoName.length > 0 ? entry.repoName : undefined;
  if (isZh(language)) {
    if (repo !== undefined) {
      return `${repo} 里有 ${entry.count} 个提交不在任何分支上。先给它们新建分支，才能删除工作树。`;
    }
    return `${entry.count} 个提交不在任何分支上。先给它们新建分支，才能删除工作树。`;
  }
  if (repo !== undefined) {
    return entry.count === 1
      ? `1 commit in ${repo} isn’t on any branch. Create a branch for it before you delete the worktree.`
      : `${entry.count} commits in ${repo} aren’t on any branch. Create a branch for them before you delete the worktree.`;
  }
  return entry.count === 1
    ? '1 commit isn’t on any branch. Create a branch for it before you delete the worktree.'
    : `${entry.count} commits aren’t on any branch. Create a branch for them before you delete the worktree.`;
}

/** Primary action button label in the remove-worktree sheet when loose commits block removal. */
export function newBranchEllipsisText(language: string): string {
  return isZh(language) ? '新建分支…' : 'New branch…';
}

/** Inline new-branch form heading. */
export function newBranchTitleText(language: string): string {
  return isZh(language) ? '新建分支' : 'New branch';
}

/** Inline new-branch form subtitle naming the commit the branch starts from. */
export function newBranchFromCommitText(language: string, shortHead: string): string {
  return isZh(language)
    ? `从 ${shortHead} 开始并切换过去；未提交的更改会一起带上。`
    : `Starts from ${shortHead} and switches to it; uncommitted changes come along.`;
}

/** Placeholder for the new branch name input. */
export function newBranchNamePlaceholderText(language: string): string {
  return isZh(language) ? '名称' : 'Name';
}

/** Confirm button for creating the branch. */
export function createBranchActionText(language: string): string {
  return isZh(language) ? '新建分支' : 'Create branch';
}

/** Cancel button for dismissing the inline new-branch form. */
export function cancelActionText(language: string): string {
  return isZh(language) ? '取消' : 'Cancel';
}

interface SetupText {
  creating: string;
  preparing: string;
  failed: string;
  copyFailed: string;
  timedOut: string;
  stopped: string;
  exitCode: string;
  retry: string;
  skip: string;
  cancel: string;
  question: string;
  consequence: string;
  confirm: string;
  waiting: string;
  refused: string;
  unconfirmed: string;
  offline: string;
  unsupported: string;
  output: string;
  outputTitle: string;
  loading: string;
  empty: string;
  readError: string;
  reload: string;
  done: string;
}

const setupEn: SetupText = {
  creating: 'Creating the worktree…',
  preparing: 'Preparing the worktree…',
  failed: "Couldn't prepare the worktree",
  copyFailed: 'Copying local files failed.',
  timedOut: 'The setup command timed out.',
  stopped: 'The setup command stopped before finishing.',
  exitCode: 'The setup command exited with code {code}.',
  retry: 'Retry',
  skip: 'Skip',
  cancel: 'Cancel',
  question: 'Skip worktree setup?',
  consequence: 'The session will continue without waiting for setup to finish. Queued messages may be sent immediately. If your first message gets no reply, send it again. Missing files or dependencies may cause errors.',
  confirm: 'Skip and continue',
  waiting: 'Waiting for the computer…',
  refused: 'The computer refused the request.',
  unconfirmed: "Couldn't confirm the request. Check the worktree before trying again.",
  offline: 'Computer disconnected.',
  unsupported: 'Update the computer to manage setup here.',
  output: 'Show output',
  outputTitle: 'Worktree setup output',
  loading: 'Loading output…',
  empty: 'No output yet.',
  readError: "Couldn't load the output.",
  reload: 'Reload output',
  done: 'Done',
};

const setupZh: SetupText = {
  creating: '正在创建工作树…',
  preparing: '正在准备工作树…',
  failed: '工作树准备失败',
  copyFailed: '复制本地文件失败。',
  timedOut: '准备命令运行超时。',
  stopped: '准备命令在完成前停止了。',
  exitCode: '准备命令的退出码为 {code}。',
  retry: '重试',
  skip: '跳过',
  cancel: '取消',
  question: '跳过工作树准备？',
  consequence: '会话将继续，不再等待准备完成。排队中的消息可能会立即发出。如果第一条消息没有回应，请再发一次。缺少文件或依赖可能会导致错误。',
  confirm: '跳过并继续',
  waiting: '正在等待电脑确认…',
  refused: '电脑拒绝了请求，操作未完成。',
  unconfirmed: '未能确认操作结果，请先检查工作树状态再试。',
  offline: '与电脑的连接已断开。',
  unsupported: '更新电脑端后，可在这里查看输出和处理准备失败。',
  output: '查看输出',
  outputTitle: '工作树准备输出',
  loading: '正在读取输出…',
  empty: '暂无输出。',
  readError: '无法读取输出。',
  reload: '重新读取输出',
  done: '完成',
};

export function worktreeSetupText(language: string): SetupText {
  return isZh(language) ? setupZh : setupEn;
}

/** Lines shown in the removal sheet for a task worktree: removed checkouts, kept holds, and host notices. */
export function taskWorktreeOutcomeLines(
  holds: WorktreeHold[],
  holdWords: (items: WorktreeHold[]) => string[],
  removedPaths: string[] | undefined,
  notices: string[] | undefined,
  language: string,
): string[] {
  const zh = isZh(language);
  const sep = zh ? '：' : ': ';
  const lines: string[] = [];
  const removed: string[] = [];
  if (removedPaths !== undefined) {
    for (let i = 0; i < removedPaths.length; i++) {
      const item = removedPaths[i].trim();
      if (item.length > 0) removed.push(item);
    }
  }
  if (removed.length > 0) {
    const label = zh ? '已移除一部分工作树' : 'Some worktrees were removed';
    lines.push(`${label}${sep}${removed.join(' · ')}`);
    for (let i = 0; i < holds.length; i++) {
      const hold = holds[i];
      const why = holdWords([hold])[0] ?? '';
      const target = hold.path.length > 0 ? hold.path : hold.repo;
      lines.push(target.length > 0 ? `${target}${sep}${why}` : why);
    }
  } else {
    const reasons = holdWords(holds);
    for (let i = 0; i < reasons.length; i++) {
      lines.push(reasons[i]);
    }
  }
  if (notices !== undefined) {
    for (let i = 0; i < notices.length; i++) {
      const note = notices[i].trim();
      if (note.length > 0) lines.push(note);
    }
  }
  return lines;
}
