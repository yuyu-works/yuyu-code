// Yuyu Code's own worktree loose-commits copy on HarmonyOS.
// Upstream sync replaces entry/src/main/ets/theme/*Strings.ets whole, so copy
// owned by Yuyu Code lives here and selects language by the same zh prefix rule.

import type { LooseWorktreeCommits } from '../../../../../yuyu_kit/src/main/ets/model/WorktreeRemoval';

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
