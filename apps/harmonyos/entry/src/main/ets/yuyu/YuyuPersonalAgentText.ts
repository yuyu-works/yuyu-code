// Yuyu Code's own Personal Agent (#408) bilingual copy on HarmonyOS.
// Kept under entry/src/main/ets/yuyu/ so upstream string table syncs never overwrite it.
// Pure TypeScript with no .ets imports so Node.js unit tests can verify completeness directly.

import type { QueuedBotShare } from '@yuyu/kit';
import { botActionErrorText } from './YuyuBotRefusalText';

export interface YuyuPersonalAgentCopy {
  assistantBadge: string;
  assistantDefaultName: string;
  assistantSetupTitle: string;
  assistantSetupBody: string;
  assistantSetupPickExisting: string;
  assistantSetupCreateNew: string;
  setAsPersonalAction: string;
  unsetPersonalAction: string;
  personalBotUpdatedToast: string;
  personalBotClearedToast: string;
  personalBotOfflineHint: string;
  personalSetupSetPersonalFailed: string;

  // Empty Personal Agent chat
  personalEmptyHeadline: string;
  personalEmptyDelegatesPrefix: string;
  personalEmptyDelegatesSuffix: string;
  personalEmptyNoOtherBots: string;
  personalComposerPlaceholder: string;
  personalStarterPasteChat: string;
  personalStarterSendFile: string;
  personalStarterCheckProgress: string;

  // Routing receipt & status labels (v2 user-first words)
  handedToPrefix: string;
  handledBySelf: string;
  statusWorking: string;
  statusQueued: string;
  statusWaitingHost: string;
  statusWaitingUser: string;
  statusReturned: string;
  statusFailed: string;
  statusExpired: string;
  statusReassigned: string;
  statusReassignedTo: string;
  statusCancelled: string;
  reassignAction: string;
  moreAction: string;
  detailsAction: string;
  hideDetailsAction: string;
  openSessionAction: string;
  cancelTaskAction: string;
  retryTaskAction: string;
  handToSomeoneElse: string;
  detailsWhereLabel: string;
  detailsWhyLabel: string;
  detailsCanSeeLabel: string;
  detailsWorkspaceValue: string;
  waitingHostOfflineNote: string;
  expiredHostNote: string;

  // Reassign bottom sheet
  reassignSheetTitle: string;
  reassignCurrentLabel: string;
  reassignSelfTitle: string;
  reassignSelfSubtitle: string;
  reassignRememberTitle: string;
  reassignRememberSubtitle: string;
  reassignSubmitting: string;
  reassignSuccessToast: string;
  reassignConflictToast: string;
  reassignFailedFallback: string;
  reassignNoTargets: string;
  reassignHostOffline: string;
  reassignPausedBadge: string;
  reassignNoHandoffsBadge: string;
  reassignForbiddenPrivate: string;
  reassignForbiddenNoHandoffs: string;
  reassignForbiddenGeneric: string;
  reassignConflictPaused: string;
  reassignConflictRelocated: string;
  reassignConflictAlreadyAssigned: string;
  reassignConflictDailyLimit: string;
  reassignPromptRequiredHint: string;
  reassignPromptPlaceholder: string;
  reassignPromptSubmit: string;

  // Deliverables / Result card & Send back sheet
  resultReturnedSuffix: string;
  resultSelfDoneSuffix: string;
  resultFailedSuffix: string;
  resultTookPrefix: string;
  resultLoadingFiles: string;
  resultOpenAction: string;
  resultAskToRevise: string;
  resultSendBack: string;
  resultSourceOffline: string;
  resultSuggestedReplyDefault: string;
  resultSuggestedReplyTo: string;
  resultCopyReply: string;
  resultCopiedReplyToast: string;
  resultFileKindSheet: string;
  resultFileKindDoc: string;
  resultFileKindSlides: string;
  resultFileKindPage: string;
  resultFileKindCanvas: string;
  resultFileKindPdf: string;
  resultFileKindImage: string;
  resultFileKindFile: string;

  sendBackSheetTitle: string;
  sendBackSheetTitleTo: string;
  sendBackShareFiles: string;
  sendBackShareFilesSub: string;
  sendBackSharePdf: string;
  sendBackSharePdfSub: string;
  sendBackCopyReply: string;
  sendBackCopyReplySub: string;
  sendBackSaveToFiles: string;
  sendBackSaveToFilesSub: string;
  sendBackExporting: string;
  sendBackShareUnavailable: string;
  sendBackExportFailed: string;

  // Artifact viewer bottom actions & host_offline state
  artifactForwardOrExport: string;
  artifactContinueWithAssistant: string;
  artifactOfflineTitle: string;
  artifactOfflineBody: string;
  artifactOfflineSourceLabel: string;
  artifactOfflineRetry: string;
  artifactPdfRemoteUnsupported: string;

  // System Share sheet
  shareSheetTitle: string;
  shareCancel: string;
  shareTargetLabel: string;
  shareHintPersonal: string;
  shareHintSpecialist: string;
  shareHintSessionFallback: string;
  shareNotePlaceholder: string;
  sharePrimaryHandToIt: string;
  shareSecondaryDraft: string;
  shareOfflineBanner: string;
  sharePausedBanner: string;
  shareOversizedNotice: string;
  shareLimitDroppedNotice: string;
  shareLoadingItems: string;
  shareNothingUsable: string;
  shareNoComputersTitle: string;
  shareNoComputersBody: string;
  sharePairComputerAction: string;
  shareNoPersonalHostTitle: string;
  shareNoPersonalHostBody: string;
  shareNoBotsOnSupportedHostBody: string;
  shareDraftAttachmentsOfflineError: string;
  shareRecentSessionsLabel: string;
  shareCountItems: string;
  shareImagesCount: string;
  shareFilesCount: string;
  shareTextLabel: string;
  shareLinkLabel: string;
  shareSentToast: string;
  shareQueuedOfflineToast: string;
  shareSavedDraftToast: string;
  shareFailedToast: string;
  shareSendingLabel: string;

  // What was shared and has not reached its Bot yet
  shareQueueWaitingOne: string;
  shareQueueWaitingMany: string;
  shareQueueSending: string;
  shareQueueUncertain: string;
  shareQueueUncertainHint: string;
  shareQueueNotSent: string;
  shareQueueCancel: string;
  shareQueueRemove: string;
  shareQueueRetry: string;
  shareQueueSendNow: string;
  shareQueueCopyText: string;
  shareQueueCopiedToast: string;
  shareQueueFull: string;
  shareNotStored: string;
  shareFileMissing: string;
  shareUploadUnsupported: string;
  shareBotGoneToast: string;

  // Notifications
  notifViewArtifactAction: string;
  notifOpenBotChatAction: string;

  // Bot Settings personal agent section
  settingsPersonalSectionTitle: string;
  settingsPersonalToggleTitle: string;
  settingsPersonalToggleDesc: string;
  settingsAutoRouteTitle: string;
  settingsAutoRouteDesc: string;
  settingsSpecialtiesTitle: string;
  settingsSpecialtiesPlaceholder: string;
  settingsSpecialtiesHint: string;
}

const ZH_COPY: YuyuPersonalAgentCopy = {
  assistantBadge: '助理',
  assistantDefaultName: '我的助理',
  assistantSetupTitle: '设一个个人助理',
  assistantSetupBody: '把聊天、截图和文件直接丢给它，它会挑对口的 Bot 或自己开会话做完，把结果带回来。',
  assistantSetupPickExisting: '选已有 Bot',
  assistantSetupCreateNew: '建一个「我的助理」',
  setAsPersonalAction: '设为个人助理',
  unsetPersonalAction: '取消个人助理',
  personalBotUpdatedToast: '已将 {name} 设为个人助理',
  personalBotClearedToast: '已取消默认个人助理',
  personalBotOfflineHint: '电脑离线时无法修改个人助理设置',
  personalSetupSetPersonalFailed: '已创建，但设为默认个人助理失败，可在 Bot 设置中开启',

  personalEmptyHeadline: '收你转来的活，交给对口的 Bot 或自己开会话做完，把结果带回来。',
  personalEmptyDelegatesPrefix: '它会交给',
  personalEmptyDelegatesSuffix: '，没有对口的就自己开会话做',
  personalEmptyNoOtherBots: '现在还没有别的 Bot，活都由它自己开会话做。',
  personalComposerPlaceholder: '把要办的事丢给我：聊天、截图、文件都行',
  personalStarterPasteChat: '粘贴一段客户的聊天，帮我整理成待办',
  personalStarterSendFile: '发一张截图或文件，按上次的模板处理',
  personalStarterCheckProgress: '今天交出去的活都做到哪了？',

  handedToPrefix: '交给',
  handledBySelf: '自己做',
  statusWorking: '在做',
  statusQueued: '排队',
  statusWaitingHost: '等电脑',
  statusWaitingUser: '等你',
  statusReturned: '交回了',
  statusFailed: '没做成',
  statusExpired: '过期了',
  statusReassigned: '已改派',
  statusReassignedTo: '已改派给 {name}',
  statusCancelled: '已取消',
  reassignAction: '改派',
  moreAction: '更多',
  detailsAction: '详情',
  hideDetailsAction: '收起详情',
  openSessionAction: '打开过程',
  cancelTaskAction: '取消',
  retryTaskAction: '再试一次',
  handToSomeoneElse: '交给别人',
  detailsWhereLabel: '在哪做',
  detailsWhyLabel: '为什么交给它',
  detailsCanSeeLabel: '它能看到',
  detailsWorkspaceValue: '助理工作区',
  waitingHostOfflineNote: '{host} 上线后自动开始',
  expiredHostNote: '{host} 24 小时未上线，已过期',

  reassignSheetTitle: '改派给',
  reassignCurrentLabel: '现在是它',
  reassignSelfTitle: '{name}自己做',
  reassignSelfSubtitle: '开一个独立会话，干完把结果带回来',
  reassignRememberTitle: '以后类似的活也这样派',
  reassignRememberSubtitle: '记住这次改派，以后同类任务优先交给你选的 Bot',
  reassignSubmitting: '正在改派…',
  reassignSuccessToast: '已改派给 {name}',
  reassignConflictToast: '这项活已经被改派过了，已刷新最新状态',
  reassignFailedFallback: '改派失败，请重试',
  reassignNoTargets: '当前电脑上没有其他可改派的 Bot',
  reassignHostOffline: '电脑当前离线，连上后再改派',
  reassignPausedBadge: '已暂停',
  reassignNoHandoffsBadge: '暂不接收转交',
  reassignForbiddenPrivate: '{name} 是私密 Bot，不接收其他 Bot 转交的活',
  reassignForbiddenNoHandoffs: '{name} 已关闭接收转交，不能改派给它',
  reassignForbiddenGeneric: '暂时无法改派给 {name}',
  reassignConflictPaused: '{name} 已暂停，先恢复它再改派',
  reassignConflictRelocated: '{name} 已迁移到另一台电脑，无法在这里改派',
  reassignConflictAlreadyAssigned: '这项活现在已经由 {name} 负责了',
  reassignConflictDailyLimit: '{name} 今天接活次数已达上限',
  reassignPromptRequiredHint: '电脑重启后未保留原任务说明，请补一句要交给它的要求：',
  reassignPromptPlaceholder: '写一句要让它接着做或重做的要求',
  reassignPromptSubmit: '确认改派',

  resultReturnedSuffix: '交回了',
  resultSelfDoneSuffix: '做好了',
  resultFailedSuffix: '没做成',
  resultTookPrefix: '用了',
  resultLoadingFiles: '正在读取交付文件…',
  resultOpenAction: '打开',
  resultAskToRevise: '让它再改改',
  resultSendBack: '发回去',
  resultSourceOffline: '源电脑离线，上线后可查看',
  resultSuggestedReplyDefault: '可以直接这样回对方',
  resultSuggestedReplyTo: '可以这样回{to}',
  resultCopyReply: '复制这段话',
  resultCopiedReplyToast: '已复制回话内容',
  resultFileKindSheet: '表格',
  resultFileKindDoc: '文档',
  resultFileKindSlides: '演示文稿',
  resultFileKindPage: '网页',
  resultFileKindCanvas: '画布',
  resultFileKindPdf: 'PDF',
  resultFileKindImage: '图片',
  resultFileKindFile: '文件',

  sendBackSheetTitle: '发回去',
  sendBackSheetTitleTo: '发回给{to}',
  sendBackShareFiles: '分享文件…',
  sendBackShareFilesSub: '调起系统分享，直接发回微信或飞书',
  sendBackSharePdf: '只发 PDF',
  sendBackSharePdfSub: '对方在手机上也好打开',
  sendBackCopyReply: '复制回话',
  sendBackCopyReplySub: '发完文件，在聊天里粘贴这段话',
  sendBackSaveToFiles: '存到「文件」',
  sendBackSaveToFilesSub: '导出并保存到本机文件夹',
  sendBackExporting: '正在准备文件…',
  sendBackShareUnavailable: '当前设备暂不支持系统分享，已改为保存到文件',
  sendBackExportFailed: '文件导出失败，请重试',

  artifactForwardOrExport: '转发 / 导出',
  artifactContinueWithAssistant: '继续让助手改',
  artifactOfflineTitle: '源电脑当前离线',
  artifactOfflineBody: '这份产物保存在源电脑上，等它连上网后就能预览和导出。',
  artifactOfflineSourceLabel: '来源电脑',
  artifactOfflineRetry: '再试一次',
  artifactPdfRemoteUnsupported: '跨机网页/画布暂不支持直接导出 PDF，请在源电脑在线时打开原件查看',

  shareSheetTitle: '交给鱼鱼 Code',
  shareCancel: '取消',
  shareTargetLabel: '交给',
  shareHintPersonal: '它会挑对口的 Bot 去做，做完通知你',
  shareHintSpecialist: '直接交给这个常驻 Bot 处理，做完通知你',
  shareHintSessionFallback: '放进草稿后，回到对话确认再发送',
  shareNotePlaceholder: '补一句（可不填）：比如今天下班前要',
  sharePrimaryHandToIt: '交给它',
  shareSecondaryDraft: '放进草稿',
  shareOfflineBanner: '电脑当前离线，等它上线且鱼鱼 Code 打开时会自动交出去',
  sharePausedBanner: '这个 Bot 已暂停，请先选别的 Bot 或放进草稿',
  shareOversizedNotice: '{name} 超过 20 MB，已跳过',
  shareLimitDroppedNotice: '单次最多附带 20 个文件，已略去其余 {n} 个',
  shareLoadingItems: '正在读取分享内容…',
  shareNothingUsable: '没有识别到可发送的文字、图片或文件',
  shareNoComputersTitle: '先配对一台电脑',
  shareNoComputersBody: '配对电脑后，就可以把微信、飞书里的消息和文件直接交给个人助理。',
  sharePairComputerAction: '去配对电脑',
  shareNoPersonalHostTitle: '暂未开启个人助理',
  shareNoPersonalHostBody: '当前电脑版本暂不支持直接派活，可先将内容放入会话草稿。',
  shareNoBotsOnSupportedHostBody: '这台电脑还没有创建 Bot，可以先去 Bot 页建一个「我的助理」，或先放入会话草稿。',
  shareDraftAttachmentsOfflineError: '目标电脑当前离线，图片和文件暂无法存入草稿。你可以点「交给它」先排队，电脑上线后会自动发出。',
  shareRecentSessionsLabel: '选择要放入草稿的会话',
  shareCountItems: '共 {n} 项内容',
  shareImagesCount: '{n} 张图片',
  shareFilesCount: '{n} 个文件',
  shareTextLabel: '文字内容',
  shareLinkLabel: '链接',
  shareSentToast: '已交给 {name}',
  shareQueuedOfflineToast: '{host} 当前离线，等它上线且鱼鱼 Code 打开时会自动交给 {name}',
  shareSavedDraftToast: '已放进 {name} 的草稿',
  shareFailedToast: '发送失败，请重试',
  shareSendingLabel: '正在交给它…',

  shareQueueWaitingOne: '等 {host} 上线后交给 {name}',
  shareQueueWaitingMany: '有 {n} 条分享等着交出去',
  shareQueueSending: '正在交给 {name}…',
  shareQueueUncertain: '可能已经交给 {name} 了',
  shareQueueUncertainHint: '再发之前，先看看对话里有没有这条。',
  shareQueueNotSent: '没交给 {name}',
  shareQueueCancel: '取消',
  shareQueueRemove: '移除',
  shareQueueRetry: '再发一次',
  shareQueueSendNow: '立即发出',
  shareQueueCopyText: '复制文字',
  shareQueueCopiedToast: '已复制文字',
  shareQueueFull: '等着交出去的分享已经有 {n} 条了，先发出或移除几条再试。',
  shareNotStored: '没能在这台设备上存下来，还没有交出去。请检查存储空间后再试。',
  shareFileMissing: '这台设备上的文件读不出来了，请重新分享一次。',
  shareUploadUnsupported: '这台电脑还不能接收文件，请先更新电脑上的鱼鱼 Code。',
  shareBotGoneToast: '找不到「{name}」了，给它的分享没有交出去。',

  notifViewArtifactAction: '查看产物',
  notifOpenBotChatAction: '打开对话',

  settingsPersonalSectionTitle: '个人助理与路由',
  settingsPersonalToggleTitle: '设为默认个人助理',
  settingsPersonalToggleDesc: '固定在 Bot 列表第一行，作为手机分享与收件的默认入口',
  settingsAutoRouteTitle: '允许自动转交同类活',
  settingsAutoRouteDesc: '允许个人助理在识别到对口任务时自动转交给这个 Bot',
  settingsSpecialtiesTitle: '擅长标签（逗号分隔，最多 8 个）',
  settingsSpecialtiesPlaceholder: '例如：周报, 客户报价, 线上排错',
  settingsSpecialtiesHint: '帮助个人助理更准确地把同类活转交给它',
};

const EN_COPY: YuyuPersonalAgentCopy = {
  assistantBadge: 'Assistant',
  assistantDefaultName: 'My Assistant',
  assistantSetupTitle: 'Set a Personal Assistant',
  assistantSetupBody: 'Drop chats, screenshots, or files here. It routes to the right Bot or handles the job in a fresh session.',
  assistantSetupPickExisting: 'Pick existing Bot',
  assistantSetupCreateNew: 'Create "My Assistant"',
  setAsPersonalAction: 'Set as Personal Assistant',
  unsetPersonalAction: 'Clear Personal Assistant',
  personalBotUpdatedToast: '{name} is now your Personal Assistant',
  personalBotClearedToast: 'Cleared default Personal Assistant',
  personalBotOfflineHint: 'Connect this computer to change Personal Assistant settings',
  personalSetupSetPersonalFailed: 'Created, but setting it as Personal Assistant failed. You can enable it in Bot settings.',

  personalEmptyHeadline: 'Forward anything here. It delegates to specialist Bots or opens a clean session and brings results back.',
  personalEmptyDelegatesPrefix: 'Can delegate to',
  personalEmptyDelegatesSuffix: ', or handle other tasks itself',
  personalEmptyNoOtherBots: 'No other Bots yet—it will handle tasks in its own fresh sessions.',
  personalComposerPlaceholder: 'Drop anything here: chats, screenshots, or files',
  personalStarterPasteChat: 'Turn a forwarded chat into action items',
  personalStarterSendFile: 'Process a screenshot or file using our last format',
  personalStarterCheckProgress: 'Where do today’s handed-off tasks stand?',

  handedToPrefix: 'To',
  handledBySelf: 'Doing it itself',
  statusWorking: 'Working',
  statusQueued: 'Queued',
  statusWaitingHost: 'Waiting for computer',
  statusWaitingUser: 'Waiting for you',
  statusReturned: 'Returned',
  statusFailed: 'Failed',
  statusExpired: 'Expired',
  statusReassigned: 'Reassigned',
  statusReassignedTo: 'Reassigned to {name}',
  statusCancelled: 'Cancelled',
  reassignAction: 'Reassign',
  moreAction: 'More',
  detailsAction: 'Details',
  hideDetailsAction: 'Hide details',
  openSessionAction: 'Open progress',
  cancelTaskAction: 'Cancel',
  retryTaskAction: 'Try again',
  handToSomeoneElse: 'Hand to another',
  detailsWhereLabel: 'Where',
  detailsWhyLabel: 'Why this Bot',
  detailsCanSeeLabel: 'Access',
  detailsWorkspaceValue: 'Assistant workspace',
  waitingHostOfflineNote: 'Starts automatically when {host} comes online',
  expiredHostNote: '{host} stayed offline for 24 hours',

  reassignSheetTitle: 'Reassign to',
  reassignCurrentLabel: 'Assigned now',
  reassignSelfTitle: '{name} handles it',
  reassignSelfSubtitle: 'Start a fresh session and bring the result back',
  reassignRememberTitle: 'Route similar tasks this way',
  reassignRememberSubtitle: 'Remember this preference for future matching requests',
  reassignSubmitting: 'Reassigning…',
  reassignSuccessToast: 'Reassigned to {name}',
  reassignConflictToast: 'This task was already reassigned. Status refreshed.',
  reassignFailedFallback: 'Could not reassign. Please try again.',
  reassignNoTargets: 'No other Bots available on this computer',
  reassignHostOffline: 'Computer is offline—reconnect to reassign',
  reassignPausedBadge: 'Paused',
  reassignNoHandoffsBadge: 'No hand-offs',
  reassignForbiddenPrivate: '{name} is private and does not accept reassigned work.',
  reassignForbiddenNoHandoffs: '{name} is not accepting hand-offs right now.',
  reassignForbiddenGeneric: 'Cannot reassign this task to {name}.',
  reassignConflictPaused: '{name} is paused. Resume it before reassigning work to it.',
  reassignConflictRelocated: '{name} moved to another computer and cannot be reassigned here.',
  reassignConflictAlreadyAssigned: 'This task is already assigned to {name}.',
  reassignConflictDailyLimit: '{name} reached its daily task limit.',
  reassignPromptRequiredHint: 'The original request text was cleared after a host restart. Add a quick instruction to continue:',
  reassignPromptPlaceholder: 'Describe what you want this Bot to do',
  reassignPromptSubmit: 'Confirm reassign',

  resultReturnedSuffix: 'returned',
  resultSelfDoneSuffix: 'finished',
  resultFailedSuffix: 'could not finish',
  resultTookPrefix: 'Took',
  resultLoadingFiles: 'Loading deliverables…',
  resultOpenAction: 'Open',
  resultAskToRevise: 'Ask for changes',
  resultSendBack: 'Send back',
  resultSourceOffline: 'Source computer offline—available when online',
  resultSuggestedReplyDefault: 'Suggested reply',
  resultSuggestedReplyTo: 'Reply to {to}',
  resultCopyReply: 'Copy reply',
  resultCopiedReplyToast: 'Copied reply text',
  resultFileKindSheet: 'Spreadsheet',
  resultFileKindDoc: 'Document',
  resultFileKindSlides: 'Slides',
  resultFileKindPage: 'Page',
  resultFileKindCanvas: 'Canvas',
  resultFileKindPdf: 'PDF',
  resultFileKindImage: 'Image',
  resultFileKindFile: 'File',

  sendBackSheetTitle: 'Send back',
  sendBackSheetTitleTo: 'Send back to {to}',
  sendBackShareFiles: 'Share files…',
  sendBackShareFilesSub: 'Open system share sheet to send back to your chat app',
  sendBackSharePdf: 'Send PDF only',
  sendBackSharePdfSub: 'Easy to open on any phone',
  sendBackCopyReply: 'Copy reply text',
  sendBackCopyReplySub: 'Paste this right after sending the files',
  sendBackSaveToFiles: 'Save to Files',
  sendBackSaveToFilesSub: 'Export and save locally on this device',
  sendBackExporting: 'Preparing file…',
  sendBackShareUnavailable: 'System share unavailable; saving to Files instead',
  sendBackExportFailed: 'Could not export file. Please try again.',

  artifactForwardOrExport: 'Share / Export',
  artifactContinueWithAssistant: 'Ask assistant to revise',
  artifactOfflineTitle: 'Source computer is offline',
  artifactOfflineBody: 'This deliverable lives on the source computer. Preview and export will work once it reconnects.',
  artifactOfflineSourceLabel: 'Source computer',
  artifactOfflineRetry: 'Try again',
  artifactPdfRemoteUnsupported: 'Remote page and canvas artifacts cannot be exported as PDF directly yet.',

  shareSheetTitle: 'Hand to Yuyu Code',
  shareCancel: 'Cancel',
  shareTargetLabel: 'Hand to',
  shareHintPersonal: 'Routes to the right Bot and notifies you when done',
  shareHintSpecialist: 'Sends directly to this Bot and notifies you when done',
  shareHintSessionFallback: 'Saves to draft so you can review before sending',
  shareNotePlaceholder: 'Add a note (optional): e.g. needed by 5 PM',
  sharePrimaryHandToIt: 'Hand it over',
  shareSecondaryDraft: 'Save to draft',
  shareOfflineBanner: 'This computer is offline. It will be handed over once it’s online and Yuyu Code is open.',
  sharePausedBanner: 'This Bot is paused. Pick another Bot or save to draft.',
  shareOversizedNotice: '{name} exceeds 20 MB and was skipped',
  shareLimitDroppedNotice: 'Up to 20 files per share; skipped {n} more',
  shareLoadingItems: 'Reading shared content…',
  shareNothingUsable: 'No shareable text, images, or files found',
  shareNoComputersTitle: 'Pair a computer first',
  shareNoComputersBody: 'Pair a computer to send messages, screenshots, and files straight to your Personal Assistant.',
  sharePairComputerAction: 'Pair a computer',
  shareNoPersonalHostTitle: 'Personal Assistant unavailable',
  shareNoPersonalHostBody: 'Connected computers do not support Personal Assistant yet. You can save to a session draft.',
  shareNoBotsOnSupportedHostBody: 'No Bots have been created on this computer yet. Create one in Bots, or save to a session draft.',
  shareDraftAttachmentsOfflineError: 'This computer is offline, so images and files cannot be saved to a draft yet. Tap "Hand it over" to queue them for when it comes back online.',
  shareRecentSessionsLabel: 'Pick a session for this draft',
  shareCountItems: '{n} shared items',
  shareImagesCount: '{n} images',
  shareFilesCount: '{n} files',
  shareTextLabel: 'Shared text',
  shareLinkLabel: 'Link',
  shareSentToast: 'Handed to {name}',
  shareQueuedOfflineToast: '{host} is offline. This will go to {name} once it’s online and Yuyu Code is open.',
  shareSavedDraftToast: 'Saved to {name}’s draft',
  shareFailedToast: 'Could not send. Please try again.',
  shareSendingLabel: 'Sending…',

  shareQueueWaitingOne: 'Goes to {name} once {host} is online',
  shareQueueWaitingMany: '{n} shared items waiting to be handed over',
  shareQueueSending: 'Handing over to {name}…',
  shareQueueUncertain: '{name} may already have this',
  shareQueueUncertainHint: 'Check the conversation before you send it again.',
  shareQueueNotSent: 'Couldn’t hand this to {name}',
  shareQueueCancel: 'Cancel',
  shareQueueRemove: 'Remove',
  shareQueueRetry: 'Send again',
  shareQueueSendNow: 'Send now',
  shareQueueCopyText: 'Copy text',
  shareQueueCopiedToast: 'Copied text',
  shareQueueFull: '{n} shared items are waiting already. Send or remove some, then try again.',
  shareNotStored: 'This couldn’t be saved on this device, so it was not handed over. Check its storage, then try again.',
  shareFileMissing: 'A file can no longer be read on this device. Share it again.',
  shareUploadUnsupported: 'This computer cannot take files yet. Update Yuyu Code there first.',
  shareBotGoneToast: '“{name}” is no longer there, so what you shared with it was not handed over.',

  notifViewArtifactAction: 'View artifact',
  notifOpenBotChatAction: 'Open chat',

  settingsPersonalSectionTitle: 'Personal Assistant & Routing',
  settingsPersonalToggleTitle: 'Default Personal Assistant',
  settingsPersonalToggleDesc: 'Pinned at the top of Bots and pre-selected in system share',
  settingsAutoRouteTitle: 'Allow automatic routing',
  settingsAutoRouteDesc: 'Let your Personal Assistant forward matching tasks to this Bot',
  settingsSpecialtiesTitle: 'Specialties (comma-separated, up to 8)',
  settingsSpecialtiesPlaceholder: 'e.g. weekly reports, quotes, triage',
  settingsSpecialtiesHint: 'Helps the Personal Assistant route recurring tasks accurately',
};

export function personalAgentCopy(language: string): YuyuPersonalAgentCopy {
  return language.toLowerCase().startsWith('zh') ? ZH_COPY : EN_COPY;
}

/** What the queue says about a share that stopped: what happened, then why or what to do. */
export function shareFailureTitle(item: QueuedBotShare, botName: string, language: string): string {
  const c = personalAgentCopy(language);
  const title = item.failure?.kind === 'uncertain' ? c.shareQueueUncertain : c.shareQueueNotSent;
  return title.replace('{name}', botName);
}

export function shareFailureReason(item: QueuedBotShare, botName: string, language: string): string {
  const c = personalAgentCopy(language);
  const failure = item.failure;
  if (failure?.kind === 'uncertain') return c.shareQueueUncertainHint;
  if (failure?.kind === 'file_missing') return c.shareFileMissing;
  if (failure?.kind === 'not_saved') return c.shareNotStored;
  if (failure?.code === 'unsupported' && item.fileUris.length > 0) return c.shareUploadUnsupported;
  return botActionErrorText(
    failure?.code ?? '', failure?.reason, failure?.message ?? '', botName, c.shareFailedToast, language);
}

export function shareFailureText(item: QueuedBotShare, botName: string, language: string): string {
  const gap = language.toLowerCase().startsWith('zh') ? '：' : '. ';
  return `${shareFailureTitle(item, botName, language)}${gap}${shareFailureReason(item, botName, language)}`;
}

export interface FormattedReassignError {
  message: string;
  shouldRefreshBots: boolean;
  shouldDismissSheet: boolean;
}

/**
 * Maps structured `bots.reassign` HostCallError codes/reasons (#620) into plain user-facing copy
 * so `forbidden` (`bot_private` / `handoffs_disabled`) and `conflict` sub-reasons never leak raw
 * snake_case identifiers or look like a generic failure.
 */
export function formatReassignHostError(
  code: string,
  reason: string | undefined,
  fallbackMessage: string,
  targetName: string,
  language: string,
): FormattedReassignError {
  const c = personalAgentCopy(language);
  const name = targetName.trim().length > 0 ? targetName.trim() : c.assistantDefaultName;
  if (code === 'forbidden') {
    if (reason === 'bot_private') {
      return {
        message: c.reassignForbiddenPrivate.replace('{name}', name),
        shouldRefreshBots: true,
        shouldDismissSheet: false,
      };
    }
    if (reason === 'handoffs_disabled') {
      return {
        message: c.reassignForbiddenNoHandoffs.replace('{name}', name),
        shouldRefreshBots: true,
        shouldDismissSheet: false,
      };
    }
    return {
      message: c.reassignForbiddenGeneric.replace('{name}', name),
      shouldRefreshBots: true,
      shouldDismissSheet: false,
    };
  }
  if (code === 'conflict') {
    if (reason === 'bot_paused') {
      return {
        message: c.reassignConflictPaused.replace('{name}', name),
        shouldRefreshBots: true,
        shouldDismissSheet: false,
      };
    }
    if (reason === 'bot_relocated') {
      return {
        message: c.reassignConflictRelocated.replace('{name}', name),
        shouldRefreshBots: true,
        shouldDismissSheet: false,
      };
    }
    if (reason === 'already_assigned' || reason === 'same_target') {
      return {
        message: c.reassignConflictAlreadyAssigned.replace('{name}', name),
        shouldRefreshBots: true,
        shouldDismissSheet: false,
      };
    }
    if (reason === 'daily_limit') {
      return {
        message: c.reassignConflictDailyLimit.replace('{name}', name),
        shouldRefreshBots: true,
        shouldDismissSheet: false,
      };
    }
    // `already_reassigned` or legacy host conflict without structured reason
    return {
      message: c.reassignConflictToast,
      shouldRefreshBots: true,
      shouldDismissSheet: true,
    };
  }
  const cleanFallback = fallbackMessage.trim();
  const isRawCode = /^[a-z0-9_]+$/.test(cleanFallback);
  return {
    message: cleanFallback.length > 0 && !isRawCode ? cleanFallback : c.reassignFailedFallback,
    shouldRefreshBots: false,
    shouldDismissSheet: false,
  };
}
