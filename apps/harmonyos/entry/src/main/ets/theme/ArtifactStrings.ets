// Bilingual EN / zh-CN copy for Artifacts Viewer, Collaboration Comments, Version History,
// Export, Share, Consents / Page Permissions, and Recently Deleted.

import type { AppLanguage } from './Strings';

export interface ArtifactCopy {
  comments: string;
  noComments: string;
  addCommentPlaceholder: string;
  reply: string;
  replyPlaceholder: string;
  markResolved: string;
  reopen: string;
  sentToAgent: string;
  showResolved: string;
  hideResolved: string;
  sendOpenTo: string;
  send: string;
  versionHistory: string;
  latestTag: string;
  restoreVersion: string;
  restoreVersionNote: string;
  tapVersionHint: string;
  youLabel: string;
  desktopView: string;
  exportWord: string;
  exportMarkdown: string;
  exportPowerPoint: string;
  exportExcel: string;
  exportCsv: string;
  exportPdf: string;
  sheetKindLabel: string;
  emptySheet: string;
  emptySheetHint: string;
  formulaBarEmpty: string;
  createSheetPrompt: string;
  share: string;
  published: string;
  publish: string;
  unpublish: string;
  updatePublished: string;
  accessPrivate: string;
  accessCode: string;
  accessPublic: string;
  newCode: string;
  copyLink: string;
  openInBrowser: string;
  moveToTrash: string;
  restore: string;
  recentlyDeleted: string;
  trashFooter: string;
  deletedNotice: string;
  emptyCanvas: string;
  emptyCanvasHint: string;
  focusMode: string;
  canvasMode: string;
  presenterNotes: string;
  fitPage: string;
  pagePermissions: string;
  noPagePermissions: string;
  noPagePermissionsHint: string;
  revoke: string;
  readFilesCap: string;
  askAgentCap: string;
  allow: string;
  dontAllow: string;
  searchByTitle: string;
  createDocPrompt: string;
  createSlidesPrompt: string;
  createPagePrompt: string;
  createCanvasPrompt: string;
  noArtifactsYet: string;
  newSession: string;
  exportSaved: string;
  exportFailed: string;
  conflictRestore: string;
  // Sort, layout, filter, multi-select, menus, and permanent delete (g9-pages hi-fi parity)
  sortTitle: string;
  layoutTitle: string;
  sortRecentlyOpened: string;
  sortRecentlyUpdated: string;
  sortName: string;
  layoutFlat: string;
  layoutByProject: string;
  filterAgent: string;
  anyAgent: string;
  filterProject: string;
  allProjects: string;
  clearFilters: string;
  select: string;
  done: string;
  selectAll: string;
  deselectAll: string;
  selectGroup: string;
  deselectGroup: string;
  showSource: string;
  rename: string;
  renameArtifact: string;
  renamePlaceholder: string;
  openItsSession: string;
  reload: string;
  open: string;
  deletePermanently: string;
  deletePermanentlyAction: string;
  deletePermanentlyBody: string;
  copiedLink: string;
  copyPath: string;
  copiedPath: string;
  nothingInRecentlyDeleted: string;
  artifactRestored: string;
  undo: string;
  writing: string;
  noMatchingArtifacts: string;
  couldNotLoadRetry: string;
  save: string;
  cancel: string;
  deleteAction: string;
  titleRangeError: string;
  deletedPermanentlyToast: string;
  couldNotCompleteChange: string;
  shareEllipsis: string;
  deleteSelectedBody: string;
  versionNumber: string;
  imageFallback: string;
}

const EN: ArtifactCopy = {
  comments: 'Comments',
  noComments: 'No comments yet. Leave one on the page, and send it to an agent when you are ready.',
  addCommentPlaceholder: 'Add a comment on this page…',
  reply: 'Reply',
  replyPlaceholder: 'Write a reply…',
  markResolved: 'Mark resolved',
  reopen: 'Reopen',
  sentToAgent: 'Sent to the agent',
  showResolved: 'Show resolved',
  hideResolved: 'Hide resolved',
  sendOpenTo: 'Send open comments to',
  send: 'Send',
  versionHistory: 'Version history',
  latestTag: 'Latest',
  restoreVersion: 'Restore this version',
  restoreVersionNote: 'Restoring writes this version again as the latest version. History is never rewritten.',
  tapVersionHint: 'Tap a version to preview it above.',
  youLabel: 'You',
  desktopView: 'Desktop view',
  exportWord: 'Export as Word…',
  exportMarkdown: 'Export as Markdown…',
  exportPowerPoint: 'Export as PowerPoint…',
  exportExcel: 'Export as Excel…',
  exportCsv: 'Export as CSV…',
  exportPdf: 'Export as PDF…',
  sheetKindLabel: 'Sheet',
  emptySheet: 'This sheet is empty',
  emptySheetHint: 'Ask an agent in a session to add rows or formulas.',
  formulaBarEmpty: 'Tap a cell to inspect its value or formula',
  createSheetPrompt: 'Make a spreadsheet artifact: ',
  share: 'Share',
  published: 'Published',
  publish: 'Publish',
  unpublish: 'Unpublish',
  updatePublished: 'Update published version',
  accessPrivate: 'Private',
  accessCode: 'Access code',
  accessPublic: 'Public',
  newCode: 'New code',
  copyLink: 'Copy link',
  openInBrowser: 'Open in browser',
  moveToTrash: 'Move to Recently deleted',
  restore: 'Restore',
  recentlyDeleted: 'Recently deleted',
  trashFooter: 'Deleted artifacts stay here for 30 days, then they and every version of them are removed for good.',
  deletedNotice: 'In Recently deleted',
  emptyCanvas: 'This canvas has no frames yet',
  emptyCanvasHint: 'Ask an agent in a session to draw one.',
  focusMode: 'Focus',
  canvasMode: 'Canvas',
  presenterNotes: 'Presenter notes',
  fitPage: 'Fit',
  pagePermissions: 'Artifacts',
  noPagePermissions: 'No page permissions',
  noPagePermissionsHint: 'When a page asks to read project files or ask your agent and you allow it, it shows here.',
  revoke: 'Revoke',
  readFilesCap: 'Read files',
  askAgentCap: 'Ask agent',
  allow: 'Allow',
  dontAllow: "Don't allow",
  searchByTitle: 'Filter by title',
  createDocPrompt: 'Make a document artifact: ',
  createSlidesPrompt: 'Make a slides artifact: ',
  createPagePrompt: 'Make a web page artifact: ',
  createCanvasPrompt: 'Make a canvas artifact: ',
  noArtifactsYet: 'No artifacts yet',
  newSession: 'New session',
  exportSaved: 'Exported',
  exportFailed: 'Could not export artifact',
  conflictRestore: 'A newer version was written first. Refresh and try again.',
  sortTitle: 'Sort',
  layoutTitle: 'Layout',
  sortRecentlyOpened: 'Recently opened',
  sortRecentlyUpdated: 'Recently updated',
  sortName: 'Name',
  layoutFlat: 'Flat',
  layoutByProject: 'By project',
  filterAgent: 'Agent',
  anyAgent: 'Any agent',
  filterProject: 'Project',
  allProjects: 'All projects',
  clearFilters: 'Clear filters',
  select: 'Select',
  done: 'Done',
  selectAll: 'Select all',
  deselectAll: 'Deselect all',
  selectGroup: 'Select group',
  deselectGroup: 'Deselect group',
  showSource: 'Show source',
  rename: 'Rename…',
  renameArtifact: 'Rename artifact',
  renamePlaceholder: 'Title',
  openItsSession: 'Open its session',
  reload: 'Reload',
  open: 'Open',
  deletePermanently: 'Delete permanently…',
  deletePermanentlyAction: 'Delete permanently',
  deletePermanentlyBody: 'This removes the artifact and all its versions immediately and cannot be undone.',
  copiedLink: 'Copied link',
  copyPath: 'Copy path',
  copiedPath: 'Copied path',
  nothingInRecentlyDeleted: 'Nothing in Recently deleted',
  artifactRestored: 'Artifact restored',
  undo: 'Undo',
  writing: 'Writing…',
  noMatchingArtifacts: 'No matching artifacts',
  couldNotLoadRetry: 'Could not load · Retry',
  save: 'Save',
  cancel: 'Cancel',
  deleteAction: 'Delete',
  titleRangeError: 'Use a title of 1 to 120 characters.',
  deletedPermanentlyToast: 'Deleted permanently',
  couldNotCompleteChange: 'The computer could not complete the change',
  shareEllipsis: 'Share…',
  deleteSelectedBody: 'They move to Recently deleted and stay there for 30 days before being removed for good.',
  versionNumber: 'Version {n}',
  imageFallback: 'Image',
};

const ZH: ArtifactCopy = {
  comments: '批注',
  noComments: '还没有批注。在页面上留言后，可一键发给智能体修改。',
  addCommentPlaceholder: '为此页面添加批注…',
  reply: '回复',
  replyPlaceholder: '写一条回复…',
  markResolved: '标为已解决',
  reopen: '重新打开',
  sentToAgent: '已发送给智能体',
  showResolved: '显示已解决',
  hideResolved: '隐藏已解决',
  sendOpenTo: '将未解决批注发送给',
  send: '发送',
  versionHistory: '版本历史',
  latestTag: '最新',
  restoreVersion: '恢复此版本',
  restoreVersionNote: '恢复会将此版本另存为最新版本号，历史记录不会被覆盖。',
  tapVersionHint: '点击任意版本可在上方预览。',
  youLabel: '你',
  desktopView: '桌面视图',
  exportWord: '导出为 Word…',
  exportMarkdown: '导出为 Markdown…',
  exportPowerPoint: '导出为 PowerPoint…',
  exportExcel: '导出为 Excel…',
  exportCsv: '导出为 CSV…',
  exportPdf: '导出为 PDF…',
  sheetKindLabel: '表格',
  emptySheet: '此工作表为空',
  emptySheetHint: '可以在会话中让智能体填入数据或公式。',
  formulaBarEmpty: '点按任意单元格查看内容或公式',
  createSheetPrompt: '制作一个表格产物：',
  share: '分享',
  published: '已发布',
  publish: '发布',
  unpublish: '取消发布',
  updatePublished: '更新到最新版本',
  accessPrivate: '仅自己可见',
  accessCode: '访问密码',
  accessPublic: '公开',
  newCode: '更换访问密码',
  copyLink: '复制链接',
  openInBrowser: '在浏览器中打开',
  moveToTrash: '移至最近删除',
  restore: '恢复',
  recentlyDeleted: '最近删除',
  trashFooter: '已删除的产物会在此保留 30 天，之后连同所有历史版本一并永久清除。',
  deletedNotice: '在最近删除中',
  emptyCanvas: '此画布还没有画面',
  emptyCanvasHint: '可以在会话中让智能体绘制页面。',
  focusMode: '聚焦',
  canvasMode: '画布',
  presenterNotes: '演讲者备注',
  fitPage: '适应',
  pagePermissions: '产物权限',
  noPagePermissions: '暂无页面权限',
  noPagePermissionsHint: '当交互页面请求读取项目文件或向智能体提问并获你允许后，会显示在这里。',
  revoke: '撤销',
  readFilesCap: '读取文件',
  askAgentCap: '询问智能体',
  allow: '允许',
  dontAllow: '不允许',
  searchByTitle: '按标题筛选',
  createDocPrompt: '制作一个文档产物：',
  createSlidesPrompt: '制作一个幻灯片产物：',
  createPagePrompt: '制作一个交互网页产物：',
  createCanvasPrompt: '制作一个多页画布产物：',
  noArtifactsYet: '暂无产物',
  newSession: '新建会话',
  exportSaved: '已导出',
  exportFailed: '导出失败',
  conflictRestore: '已有更新版本写入，请刷新后重试。',
  sortTitle: '排序',
  layoutTitle: '布局',
  sortRecentlyOpened: '最近打开',
  sortRecentlyUpdated: '最近更新',
  sortName: '名称',
  layoutFlat: '平铺',
  layoutByProject: '按项目分组',
  filterAgent: '智能体',
  anyAgent: '全部智能体',
  filterProject: '项目',
  allProjects: '全部项目',
  clearFilters: '清除筛选',
  select: '选择',
  done: '完成',
  selectAll: '全选',
  deselectAll: '取消全选',
  selectGroup: '全选本组',
  deselectGroup: '取消本组',
  showSource: '查看源码',
  rename: '重命名…',
  renameArtifact: '重命名产物',
  renamePlaceholder: '标题',
  openItsSession: '打开所属会话',
  reload: '重新加载',
  open: '打开',
  deletePermanently: '永久删除…',
  deletePermanentlyAction: '永久删除',
  deletePermanentlyBody: '将立即删除此产物及其全部历史版本，且无法撤销。',
  copiedLink: '已复制链接',
  copyPath: '复制路径',
  copiedPath: '已复制路径',
  nothingInRecentlyDeleted: '最近删除为空',
  artifactRestored: '已恢复产物',
  undo: '撤销',
  writing: '写入中…',
  noMatchingArtifacts: '没有匹配的产物',
  couldNotLoadRetry: '读取失败 · 重试',
  save: '保存',
  cancel: '取消',
  deleteAction: '删除',
  titleRangeError: '标题需为 1 到 120 个字符。',
  deletedPermanentlyToast: '已永久删除',
  couldNotCompleteChange: '电脑未能完成操作',
  shareEllipsis: '分享…',
  deleteSelectedBody: '它们将移至最近删除并保留 30 天，之后将被永久移除。',
  versionNumber: '第 {n} 版',
  imageFallback: '图片',
};

export function artifactCopy(language: AppLanguage): ArtifactCopy {
  return language === 'zh-CN' ? ZH : EN;
}

export function artifactSelectedCountLabel(count: number, language: AppLanguage): string {
  return language === 'zh-CN' ? `已选 ${count} 项` : `${count} selected`;
}

export function artifactDeleteSelectedTitle(count: number, language: AppLanguage): string {
  if (language === 'zh-CN') return `删除 ${count} 个产物？`;
  return count === 1 ? 'Delete 1 artifact?' : `Delete ${count} artifacts?`;
}

export function artifactDeleteSelectedPublishedBody(publishedCount: number, language: AppLanguage): string {
  if (language === 'zh-CN') {
    return `它们将移至最近删除并保留 30 天。其中 ${publishedCount} 个已发布链接在删除期间将失效。`;
  }
  const linkPhrase = publishedCount === 1 ? '1 published link' : `${publishedCount} published links`;
  return `They move to Recently deleted for 30 days. ${linkPhrase} will stop working while deleted.`;
}

export function artifactDeletePermanentTitle(title: string, language: AppLanguage): string {
  return language === 'zh-CN' ? `永久删除“${title}”？` : `Delete “${title}” permanently?`;
}

export function artifactMovedToTrashMessage(title: string, language: AppLanguage): string {
  return language === 'zh-CN'
    ? `已将“${title}”移至最近删除`
    : `Moved “${title}” to Recently deleted`;
}

export function artifactMovedManyToTrashMessage(count: number, language: AppLanguage): string {
  if (language === 'zh-CN') return `已将 ${count} 个产物移至最近删除`;
  return count === 1 ? 'Moved 1 artifact to Recently deleted' : `Moved ${count} artifacts to Recently deleted`;
}
