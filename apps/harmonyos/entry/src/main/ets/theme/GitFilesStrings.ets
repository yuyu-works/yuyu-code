// Bilingual EN / zh-CN copy for Git Changes, Git Write Sheets, and Files Write Actions,
// ported 1:1 from Kettu for iOS Localizable.xcstrings & Desktop files.json.

import type { AppLanguage } from './Strings';

export interface GitFilesCopy {
  changesTitle: string;
  noUncommitted: string;
  notGitRepo: string;
  notGitRepoHint: string;
  gitMissing: string;
  fetch: string;
  pull: string;
  push: string;
  publish: string;
  publishBranch: string;
  publishToGitHub: string;
  commit: string;
  commitEllipsis: string;
  commitAndPush: string;
  commitAndPublishBranch: string;
  summaryPlaceholder: string;
  descriptionPlaceholder: string;
  draftAgain: string;
  drafting: string;
  draftedFromFiles: string;
  draftedFromCommits: string;
  selectAll: string;
  discardEllipsis: string;
  discard: string;
  discardWarning: string;
  createPr: string;
  createPrEllipsis: string;
  prTitleLabel: string;
  prBaseLabel: string;
  openAsDraft: string;
  switchBranch: string;
  findOrCreateBranch: string;
  thisSession: string;
  recent: string;
  newBranchFromHere: string;
  newBranch: string;
  branchNameLabel: string;
  createBranch: string;
  defaultTag: string;
  inWorktreeTag: string;
  repoNameLabel: string;
  privateLabel: string;
  publicLabel: string;
  publishRepoHint: string;
  onThisBranch: string;
  newestFirst: string;
  noRemoteYet: string;
  inSync: string;
  notPulledYet: string;
  couldNotDoThat: string;
  handoffFootnote: string;
  askResolve: string;
  askRebase: string;
  askFix: string;
  openOnGitHub: string;
  mergeOnGitHub: string;
  viewPr: string;
  allUpToDate: string;
  pushToDefaultHint: string;
  publishBranchHint: string;
  // Files write copy
  newFile: string;
  newFolder: string;
  collapseAll: string;
  showHidden: string;
  allFiles: string;
  changesFilter: string;
  searchFilesPlaceholder: string;
  newFilePlaceholder: string;
  newFolderPlaceholder: string;
  rename: string;
  duplicate: string;
  cut: string;
  copy: string;
  paste: string;
  deleteAction: string;
  copyPath: string;
  copyRelativePath: string;
  mentionInChat: string;
  openInTerminal: string;
  invalidName: string;
  alreadyExists: string;
  moveToTrash: string;
  trashHint: string;
  deleteForGood: string;
  deleteForGoodHint: string;
  cancel: string;
  create: string;
  save: string;
  // File Preview & Editor (D3)
  editAction: string;
  readingView: string;
  sourceView: string;
  unsavedChanges: string;
  saveChangesTitle: string;
  saveChangesMessage: string;
  dontSave: string;
  conflictTitle: string;
  conflictMessage: string;
  reloadFromHost: string;
  keepMine: string;
  findPlaceholder: string;
  replacePlaceholder: string;
  replaceOne: string;
  replaceAll: string;
  matchCase: string;
  wholeWord: string;
  regex: string;
  undo: string;
  redo: string;
  indent: string;
  outdent: string;
  findAndReplace: string;
  readOnlyNonUtf8: string;
  readOnlyTooLarge: string;
  tooLargeSaveError: string;
  fileEmpty: string;
  fileSaved: string;
  fileReloaded: string;
  plainText: string;
  changedSinceLastCommit: string;
  expandCommitFiles: string;
  collapseCommitFiles: string;
  viewFullCommit: string;
  prChecksSummary: string;
}

const EN: GitFilesCopy = {
  changesTitle: 'Changes',
  noUncommitted: 'No uncommitted changes',
  notGitRepo: 'Not a Git repository',
  notGitRepoHint: 'Run git init in the terminal, or ask the agent to.',
  gitMissing: 'Install Git on the computer to see what changed here.',
  fetch: 'Fetch',
  pull: 'Pull',
  push: 'Push',
  publish: 'Publish',
  publishBranch: 'Publish branch',
  publishToGitHub: 'Publish to GitHub',
  commit: 'Commit',
  commitEllipsis: 'Commit…',
  commitAndPush: 'Commit and push',
  commitAndPublishBranch: 'Commit and publish branch',
  summaryPlaceholder: 'Summary',
  descriptionPlaceholder: 'Description (optional)',
  draftAgain: 'Draft message with AI',
  drafting: 'Drafting…',
  draftedFromFiles: 'Drafted from the ticked files',
  draftedFromCommits: "Drafted from the branch's commits",
  selectAll: 'Select all',
  discardEllipsis: 'Discard…',
  discard: 'Discard',
  discardWarning: 'The files go back to how the last commit has them, or are deleted if they are new. This can’t be undone.',
  createPr: 'Create pull request',
  createPrEllipsis: 'Create pull request…',
  prTitleLabel: 'Title',
  prBaseLabel: 'Base',
  openAsDraft: 'Open as a draft',
  switchBranch: 'Switch branch',
  findOrCreateBranch: 'Find or create a branch',
  thisSession: 'This session',
  recent: 'Recent',
  newBranchFromHere: 'New branch from here…',
  newBranch: 'New branch',
  branchNameLabel: 'Name',
  createBranch: 'Create branch',
  defaultTag: 'default',
  inWorktreeTag: 'in a worktree',
  repoNameLabel: 'Repository name',
  privateLabel: 'Private',
  publicLabel: 'Public',
  publishRepoHint: 'Publish creates a GitHub repository and pushes this branch.',
  onThisBranch: 'On this branch',
  newestFirst: 'newest first',
  noRemoteYet: 'No remote yet',
  inSync: 'in sync',
  notPulledYet: 'not pulled yet',
  couldNotDoThat: "Couldn't do that",
  handoffFootnote: 'Puts a sentence in the composer. Sends nothing.',
  askResolve: 'Ask the agent to resolve',
  askRebase: 'Ask the agent to rebase',
  askFix: 'Ask the agent to fix',
  openOnGitHub: 'Open on GitHub',
  mergeOnGitHub: 'Merge on GitHub',
  viewPr: 'View pull request',
  allUpToDate: 'All up to date',
  pushToDefaultHint: "This is the repository's default branch. The commits go straight to it on the remote.",
  publishBranchHint: 'This branch isn’t on a remote yet. Yuyu Code will push it and track it.',
  newFile: 'New file',
  newFolder: 'New folder',
  collapseAll: 'Collapse all',
  showHidden: 'Show hidden',
  allFiles: 'All files',
  changesFilter: 'Changes',
  searchFilesPlaceholder: 'Filter files or start with ? to search text',
  newFilePlaceholder: 'e.g. src/notes.md',
  newFolderPlaceholder: 'e.g. src/components',
  rename: 'Rename',
  duplicate: 'Duplicate',
  cut: 'Cut',
  copy: 'Copy',
  paste: 'Paste here',
  deleteAction: 'Delete',
  copyPath: 'Copy path',
  copyRelativePath: 'Copy relative path',
  mentionInChat: 'Mention in conversation',
  openInTerminal: 'Open in terminal',
  invalidName: "This name can't be used.",
  alreadyExists: 'Something with that name is already there.',
  moveToTrash: 'Move to Trash',
  trashHint: 'You can put it back from the Trash.',
  deleteForGood: 'Delete for good',
  deleteForGoodHint: "It couldn't go to the trash on this computer, so this can't be undone.",
  cancel: 'Cancel',
  create: 'Create',
  save: 'Save',
  editAction: 'Edit',
  readingView: 'Reading',
  sourceView: 'Source',
  unsavedChanges: 'Unsaved changes',
  saveChangesTitle: 'Save changes to {file}?',
  saveChangesMessage: "Your changes are lost if you don't save them.",
  dontSave: "Don't save",
  conflictTitle: '{file} changed',
  conflictMessage: 'This file changed on {host} after you started editing. Reload shows the latest version and drops your edits. Keep mine saves yours over it.',
  reloadFromHost: 'Reload',
  keepMine: 'Keep mine',
  findPlaceholder: 'Find',
  replacePlaceholder: 'Replace',
  replaceOne: 'Replace',
  replaceAll: 'All',
  matchCase: 'Match case',
  wholeWord: 'Whole word',
  regex: 'Regex',
  undo: 'Undo',
  redo: 'Redo',
  indent: 'Indent',
  outdent: 'Outdent',
  findAndReplace: 'Find and replace',
  readOnlyNonUtf8: 'Read-only · not valid UTF-8',
  readOnlyTooLarge: 'Read-only · over 1 MB',
  tooLargeSaveError: "This file is larger than 1 MB and can't be saved from here.",
  fileEmpty: 'This file is empty.',
  fileSaved: 'Saved',
  fileReloaded: 'Reloaded latest version',
  plainText: 'Plain text',
  changedSinceLastCommit: '{count} lines changed since the last commit',
  expandCommitFiles: 'Show files',
  collapseCommitFiles: 'Hide files',
  viewFullCommit: 'View commit',
  prChecksSummary: '{passed} passed / {failed} failed',
};

const ZH: GitFilesCopy = {
  changesTitle: '更改',
  noUncommitted: '没有未提交的更改',
  notGitRepo: '不是 Git 仓库',
  notGitRepoHint: '可在终端中运行 git init，或让智能体来初始化。',
  gitMissing: '请先在电脑上安装 Git 以查看更改。',
  fetch: '获取',
  pull: '拉取',
  push: '推送',
  publish: '发布',
  publishBranch: '推送分支',
  publishToGitHub: '发布到 GitHub',
  commit: '提交',
  commitEllipsis: '提交…',
  commitAndPush: '提交并推送',
  commitAndPublishBranch: '提交并发布分支',
  summaryPlaceholder: '摘要',
  descriptionPlaceholder: '描述（可选）',
  draftAgain: 'AI 重新起草说明',
  drafting: '正在起草…',
  draftedFromFiles: '根据勾选的文件起草',
  draftedFromCommits: '根据分支上的提交起草',
  selectAll: '全选',
  discardEllipsis: '放弃…',
  discard: '丢弃',
  discardWarning: '这些文件会回到上一次提交时的样子，新文件会被删除。这一步无法撤销。',
  createPr: '创建拉取请求',
  createPrEllipsis: '创建拉取请求…',
  prTitleLabel: '标题',
  prBaseLabel: '目标分支',
  openAsDraft: '作为草稿创建',
  switchBranch: '切换分支',
  findOrCreateBranch: '查找或新建分支',
  thisSession: '本会话',
  recent: '最近',
  newBranchFromHere: '从此处新建分支…',
  newBranch: '新建分支',
  branchNameLabel: '名称',
  createBranch: '新建分支',
  defaultTag: '默认',
  inWorktreeTag: '在工作树中',
  repoNameLabel: '仓库名',
  privateLabel: '私密',
  publicLabel: '公开',
  publishRepoHint: '发布会创建一个 GitHub 仓库，并推送这个分支。',
  onThisBranch: '此分支上',
  newestFirst: '新的在上',
  noRemoteYet: '还没有远程仓库',
  inSync: '已同步',
  notPulledYet: '还没拉取',
  couldNotDoThat: '没能完成',
  handoffFootnote: '只往输入框里放一句话，不会发送。',
  askResolve: '让智能体解决冲突',
  askRebase: '让智能体变基',
  askFix: '让智能体修复',
  openOnGitHub: '在 GitHub 上打开',
  mergeOnGitHub: '在 GitHub 上合并',
  viewPr: '查看 pull request',
  allUpToDate: '已是最新',
  pushToDefaultHint: '这是仓库的默认分支，提交会直接推送到远程的这个分支。',
  publishBranchHint: '此分支还不在远程仓库上。鱼鱼 Code 会把它推送到远程并跟踪它。',
  newFile: '新建文件',
  newFolder: '新建文件夹',
  collapseAll: '折叠所有',
  showHidden: '显示隐藏文件',
  allFiles: '全部文件',
  changesFilter: '更改',
  searchFilesPlaceholder: '筛选文件名，或以 ? 开头搜索内容',
  newFilePlaceholder: '例如 src/notes.md',
  newFolderPlaceholder: '例如 src/components',
  rename: '重命名',
  duplicate: '创建副本',
  cut: '剪切',
  copy: '复制',
  paste: '粘贴到此',
  deleteAction: '删除',
  copyPath: '复制路径',
  copyRelativePath: '复制相对路径',
  mentionInChat: '引用到对话',
  openInTerminal: '在终端中打开',
  invalidName: '不能用这个名字。',
  alreadyExists: '那里已经有同名的文件或文件夹。',
  moveToTrash: '移到废纸篓',
  trashHint: '之后可以从废纸篓里找回。',
  deleteForGood: '永久删除',
  deleteForGoodHint: '这台电脑上没法放进废纸篓，删除后无法撤销。',
  cancel: '取消',
  create: '创建',
  save: '保存',
  editAction: '编辑',
  readingView: '阅读',
  sourceView: '源码',
  unsavedChanges: '未保存的更改',
  saveChangesTitle: '保存对 {file} 的更改？',
  saveChangesMessage: '如果不保存，你的修改将会丢失。',
  dontSave: '不保存',
  conflictTitle: '{file} 已被修改',
  conflictMessage: '你在编辑期间，{host} 上的此文件发生了变化。「重新载入」会显示最新版本并丢弃你的修改；「保留我的」会用你的内容覆盖它。',
  reloadFromHost: '重新载入',
  keepMine: '保留我的',
  findPlaceholder: '查找',
  replacePlaceholder: '替换',
  replaceOne: '替换',
  replaceAll: '全部',
  matchCase: '区分大小写',
  wholeWord: '全词匹配',
  regex: '正则',
  undo: '撤销',
  redo: '重做',
  indent: '增加缩进',
  outdent: '减少缩进',
  findAndReplace: '查找与替换',
  readOnlyNonUtf8: '只读 · 非有效 UTF-8',
  readOnlyTooLarge: '只读 · 超过 1 MB',
  tooLargeSaveError: '此文件超过 1 MB，无法在这里直接保存。',
  fileEmpty: '此文件为空。',
  fileSaved: '已保存',
  fileReloaded: '已重新载入最新版本',
  plainText: '纯文本',
  changedSinceLastCommit: '距上次提交改动 {count} 行',
  expandCommitFiles: '展开文件',
  collapseCommitFiles: '收起文件',
  viewFullCommit: '查看提交',
  prChecksSummary: '{passed} 项通过 / {failed} 项失败',
};

export function gitFilesCopy(language: AppLanguage): GitFilesCopy {
  return language === 'zh-CN' ? ZH : EN;
}
