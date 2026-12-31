export interface HostFilesCopy {
  hostManageFiles: string;
  hostDownloading: string;
  hostFolderZip: string;
  hostSaveZip: string;
  hostPacking: string;
  hostArchiveFailed: string;
  hostMissing: string;
  hostFileChanged: string;
  hostReadBusy: string;
  hostReadTimeout: string;
  hostReadOffline: string;
  hostReadUnsupported: string;
  hostLocalWrite: string;
  hostShareFailed: string;
  hostSaveFailed: string;
  hostNewSession: string;
  hostChanged: string;
  hostProjectFailed: string;
  hostIncomplete: string;
  hostUnconfirmed: string;
  hostSaveUnconfirmed: string;
  hostLocalDraft: string;
  hostReviewDrafts: string;
  hostDiscardDrafts: string;
  hostDraftWarning: string;
  hostCopyDraft: string;
  hostDraftCopied: string;
  hostNotSaved: string;
  hostRetrySave: string;
  hostVersion: string;
  hostReadOnly: string;
  hostForbidden: string;
  hostFailed: string;
  hostFilter: string;
  hostNoMatch: string;
  hostEmpty: string;
  hostTruncated: string;
  hostTruncatedTotal: string;
  hostUpload: string;
  hostUploadLimit: string;
  hostUploadEmpty: string;
  hostReplace: string;
  hostReplaceHint: string;
  hostCancel: string;
  hostDeleteHint: string;
  hostPreview: string;
  hostDownload: string;
  hostShare: string;
  hostMore: string;
  hostUp: string;
  hostDesktop: string;
  hostDownloads: string;
  hostDocuments: string;
  hostWorking: string;
  hostConflict: string;
}

const EN: HostFilesCopy = {
  hostManageFiles: 'Files',
  hostDownloading: 'Downloading',
  hostFolderZip: 'Save folder as ZIP',
  hostSaveZip: 'Save as ZIP…',
  hostPacking: 'Packing ZIP…',
  hostArchiveFailed: 'Couldn’t archive this folder on the host.',
  hostMissing: 'The file no longer exists. Refresh the folder.',
  hostFileChanged: 'The file changed during download. Refresh and try again.',
  hostReadBusy: 'The computer is busy transferring files. Try again later.',
  hostReadTimeout: 'The download timed out. Check the connection and try again.',
  hostReadOffline: 'The computer is offline. Reconnect and try again.',
  hostReadUnsupported: 'Update the computer app to download this file.',
  hostLocalWrite: 'Couldn’t create a temporary copy. Check available storage.',
  hostShareFailed: 'Couldn’t open the share sheet. Try saving the file instead.',
  hostSaveFailed: 'Couldn’t save the file. Check the destination and available storage.',
  hostNewSession: 'New session here',
  hostChanged: 'Check the current account and computer, then try again.',
  hostProjectFailed: 'Couldn’t open this folder as a project.',
  hostIncomplete: 'Download incomplete. The partial file was discarded.',
  hostUnconfirmed: 'It’s unclear whether the computer finished. Check the folder after reconnecting before trying again.',
  hostLocalDraft: 'Local draft (read only)',
  hostReviewDrafts: 'View drafts first',
  hostDiscardDrafts: 'Discard drafts and continue',
  hostDraftWarning: 'These files have local drafts. Continuing will discard them if the operation succeeds.',
  hostCopyDraft: 'Copy draft',
  hostDraftCopied: 'Draft copied',
  hostNotSaved: 'Not connected. Your changes haven’t been saved.',
  hostSaveUnconfirmed: 'It’s unclear whether the file was saved. Check it after reconnecting before saving again. Discarding the local draft won’t undo a write on the computer.',
  hostRetrySave: 'The connection changed. Tap Save again to check the file version.',
  hostVersion: 'Reload the file before saving again.',
  hostReadOnly: 'Only editable UTF-8 text files can be changed here.',
  hostForbidden: 'You don’t have permission to open this item.',
  hostFailed: 'Couldn’t complete the file operation.',
  hostFilter: 'Filter this folder',
  hostNoMatch: 'Nothing here has that name.',
  hostEmpty: 'This folder is empty.',
  hostTruncated: 'Only the first {count} items are shown.',
  hostTruncatedTotal: 'Only the first {count} of {total} items are shown.',
  hostUpload: 'Upload',
  hostUploadLimit: 'Choose a file up to 20 MiB.',
  hostUploadEmpty: 'Empty files cannot be uploaded.',
  hostReplace: 'Overwrite',
  hostReplaceHint: 'A file with this name already exists. Overwrite it?',
  hostCancel: 'Cancel',
  hostDeleteHint: 'Couldn’t move this item to the Trash.{reason}\n\nPermanently delete it? You can’t get it back.',
  hostPreview: 'Preview',
  hostDownload: 'Save to device',
  hostShare: 'Share',
  hostMore: 'More actions',
  hostUp: 'Up one level',
  hostDesktop: 'Desktop',
  hostDownloads: 'Downloads',
  hostDocuments: 'Documents',
  hostWorking: 'Working…',
  hostConflict: 'The file changed on {host}. Reload discards your edits. Overwrite replaces the computer’s version with your text.',
};

const ZH: HostFilesCopy = {
  hostManageFiles: '文件',
  hostDownloading: '正在下载',
  hostFolderZip: '把文件夹存为 ZIP',
  hostSaveZip: '存为 ZIP…',
  hostPacking: '正在打包 ZIP…',
  hostArchiveFailed: '没能在电脑上打包这个文件夹。',
  hostMissing: '文件已不存在，请刷新文件夹。',
  hostFileChanged: '下载期间文件有变动，请刷新后重试。',
  hostReadBusy: '电脑正在传输其他文件，请稍后重试。',
  hostReadTimeout: '下载超时，请检查连接后重试。',
  hostReadOffline: '电脑已离线，请重新连接后再试。',
  hostReadUnsupported: '请更新电脑端后再下载这个文件。',
  hostLocalWrite: '无法写入临时文件，请检查本机剩余空间。',
  hostShareFailed: '无法打开分享面板，可尝试保存到本机。',
  hostSaveFailed: '文件保存失败，请检查保存位置和剩余空间。',
  hostNewSession: '在这台电脑上新建会话',
  hostChanged: '请确认当前账号和电脑后再试。',
  hostProjectFailed: '无法将这个文件夹作为项目打开。',
  hostIncomplete: '文件没下完，已丢弃不完整的文件。',
  hostUnconfirmed: '不知道电脑做没做完。重新连上后，请先检查这个文件夹，再决定是否重试。',
  hostLocalDraft: '本地草稿（只读）',
  hostReviewDrafts: '先看草稿',
  hostDiscardDrafts: '放弃草稿并继续',
  hostDraftWarning: '以下文件有本地草稿。继续操作并成功后，这些草稿会被丢弃。',
  hostCopyDraft: '复制草稿',
  hostDraftCopied: '已复制草稿',
  hostNotSaved: '没连上，还没存。',
  hostSaveUnconfirmed: '不知道存没存成。重新连上后，请先检查文件，再决定是否重试。放弃本地草稿不会撤销电脑上的写入。',
  hostRetrySave: '连接已更改。请再点一次「保存」，重新检查文件版本。',
  hostVersion: '请重新载入文件后再保存。',
  hostReadOnly: '这里只能修改可编辑的 UTF-8 文本文件。',
  hostForbidden: '没有权限打开此项。',
  hostFailed: '文件操作未完成。',
  hostFilter: '筛选当前文件夹',
  hostNoMatch: '没有名称相符的文件或文件夹。',
  hostEmpty: '这个文件夹是空的。',
  hostTruncated: '只列了前 {count} 项。',
  hostTruncatedTotal: '只显示前 {count} 项，共 {total} 项。',
  hostUpload: '上传',
  hostUploadLimit: '请选择不超过 20 MiB 的文件。',
  hostUploadEmpty: '空文件不能上传。',
  hostReplace: '盖掉',
  hostReplaceHint: '已经有同名文件，要盖掉它吗？',
  hostCancel: '算了',
  hostDeleteHint: '没能放进废纸篓。{reason}\n\n要彻底删除吗？删除后找不回来。',
  hostPreview: '预览',
  hostDownload: '保存到本机',
  hostShare: '分享',
  hostMore: '更多操作',
  hostUp: '上一级',
  hostDesktop: '桌面',
  hostDownloads: '下载',
  hostDocuments: '文稿',
  hostWorking: '正在处理…',
  hostConflict: '{host} 上的文件已经变了。「重新载入」会丢弃你的修改，「盖掉」会用你的内容替换电脑上的文件。',
};

export function hostFilesCopy(language: string): HostFilesCopy {
  return language.toLowerCase().startsWith('zh') ? ZH : EN;
}

export function fileExportError(language: string, error: string): string {
  const words = hostFilesCopy(language);
  switch (error) {
    case 'archiveFailed': return words.hostArchiveFailed;
    case 'hostChanged': return words.hostChanged;
    case 'forbidden': return words.hostForbidden;
    case 'offline': return words.hostReadOffline;
    case 'not_found': return words.hostMissing;
    case 'busy': return words.hostReadBusy;
    case 'timeout': return words.hostReadTimeout;
    case 'unknown_method':
    case 'method_not_found': return words.hostReadUnsupported;
    case 'fileChanged': return words.hostFileChanged;
    case 'localWrite': return words.hostLocalWrite;
    case 'shareFailed': return words.hostShareFailed;
    case 'saveFailed': return words.hostSaveFailed;
    case 'incomplete': return words.hostIncomplete;
    default: return words.hostFailed;
  }
}
