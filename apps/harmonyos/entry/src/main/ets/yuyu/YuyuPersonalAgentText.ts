// Yuyu Code's own Personal Agent (#408) bilingual copy on HarmonyOS.
// Kept under entry/src/main/ets/yuyu/ so upstream string table syncs never overwrite it.
// Pure TypeScript with no .ets imports so Node.js unit tests can verify completeness directly.

import type { AskingBot, BotJobStatus, QueuedBotShare } from '../../../../../yuyu_kit/src/main/ets/index';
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
  personalEmptyDelegates: string;
  personalEmptyNoOtherBots: string;
  personalComposerPlaceholder: string;
  personalStarterPasteChat: string;
  personalStarterSendFile: string;
  personalStarterCheckProgress: string;

  // A job's receipt
  handedTo: string;
  handledBySelf: string;
  statusWorking: string;
  statusQueued: string;
  statusWaitingHost: string;
  statusWaitingUser: string;
  statusInterrupted: string;
  statusReturned: string;
  statusFailed: string;
  statusExpired: string;
  statusCancelled: string;
  statusStopped: string;
  statusReassignedTo: string;
  reassignAction: string;
  moreAction: string;
  detailsAction: string;
  hideDetailsAction: string;
  openSessionAction: string;
  cancelTaskAction: string;
  retryTaskAction: string;
  handToSomeoneElse: string;
  waitingForAnswer: string;
  interruptedNote: string;
  resumeAction: string;
  respondAction: string;
  waitingHostNote: string;
  switchComputerAction: string;
  switchComputerTitle: string;
  switchComputerNone: string;
  detailsWhereLabel: string;
  detailsWhyLabel: string;
  detailsCanSeeLabel: string;
  detailsWorkspaceValue: string;
  detailsByUserValue: string;
  detailsRequestOnlyValue: string;
  jobActionFailed: string;

  // What another Bot asks in the assistant's chat
  asksYou: string;
  asksYouAbout: string;
  askedQuestion: string;
  youAnswered: string;
  youSkipped: string;

  // Reassign bottom sheet
  reassignSheetTitle: string;
  reassignIntro: string;
  reassignIntroActive: string;
  reassignCurrentLabel: string;
  reassignPausedBadge: string;
  reassignSelfTitle: string;
  reassignSelfSubtitle: string;
  reassignRememberTitle: string;
  reassignPromptTitle: string;
  reassignPromptPlaceholder: string;
  reassignPromptRequiredHint: string;
  reassignConfirm: string;
  reassignSubmitting: string;
  reassignHostOffline: string;
  reassignFailedFallback: string;
  reassignNoTargetsTitle: string;
  reassignNoTargetsBody: string;
  reassignSuccessToast: string;
  reassignRememberedToast: string;
  reassignUndoAction: string;
  reassignUndoneToast: string;
  reassignUndoFailedToast: string;
  reassignElsewhereToast: string;

  // What came back, and sending it on
  resultTook: string;
  resultEmpty: string;
  resultAskToRevise: string;
  resultSendBack: string;
  resultRevisePrompt: string;
  resultRevisePromptUntitled: string;
  resultCopySummary: string;
  resultCopiedSummaryToast: string;
  resultCopyReply: string;
  resultCopiedReplyToast: string;
  resultSourceOffline: string;
  resultCodeChange: string;
  resultFileKindSheet: string;
  resultFileKindDoc: string;
  resultFileKindSlides: string;
  resultFileKindPage: string;
  resultFileKindCanvas: string;
  resultFileKindPdf: string;
  resultFileKindImage: string;
  resultFileKindFile: string;
  resultFileOpenFailed: string;

  sendBackSheetTitle: string;
  sendBackShareFiles: string;
  sendBackSharePdf: string;
  sendBackSharePdfSub: string;
  sendBackCopySummarySub: string;
  sendBackCopyReplySub: string;
  sendBackSaveToFiles: string;
  sendBackExporting: string;
  sendBackShareUnavailable: string;
  sendBackExportFailed: string;
  sendBackNothing: string;
  sendBackHostOffline: string;
  sendBackSomeUnreachable: string;
  closeAction: string;

  // Artifact viewer bottom actions & host_offline state
  artifactForwardOrExport: string;
  artifactOfflineTitle: string;
  artifactOfflineBody: string;
  artifactOfflineSourceLabel: string;
  artifactOfflineRetry: string;
  artifactPdfRemoteUnsupported: string;

  // System Share sheet
  shareSheetTitle: string;
  shareCancel: string;
  shareNewSession: string;
  shareNewSessionIn: string;
  shareAllProjects: string;
  shareAgent: string;
  shareEdit: string;
  sharePickHost: string;
  shareChooseOther: string;
  shareNoProjects: string;
  shareProjectsUnsupported: string;
  shareProjectsFailed: string;
  shareHostOffline: string;
  shareMissingProject: string;
  shareRetry: string;
  shareResume: string;
  shareDiscard: string;
  shareDiscardEdited: string;
  shareImportFailed: string;
  shareReupload: string;
  shareReuploadFailed: string;
  shareUploadUnconfirmed: string;
  shareSendUnconfirmed: string;
  newSessionUnconfirmed: string;
  newSessionTargetMissing: string;
  newSessionChoiceMissing: string;
  newSessionCannotCheck: string;
  newSessionConfirmed: string;
  shareDraftNotSent: string;
  shareNotSent: string;
  shareSendRejected: string;
  shareExtraFiles: string;
  shareOpening: string;
  shareTargetLabel: string;
  shareHintPersonal: string;
  shareHintSpecialist: string;
  shareNotePlaceholder: string;
  sharePrimaryHandToIt: string;
  shareSecondaryDraft: string;
  shareConnectingBanner: string;
  shareOfflineBanner: string;
  sharePausedBanner: string;
  shareOversizedNotice: string;
  shareLimitDroppedNotice: string;
  shareLoadingItems: string;
  shareNothingUsable: string;
  shareReadFailed: string;
  shareNoComputersTitle: string;
  shareNoComputersBody: string;
  sharePairComputerAction: string;
  shareNoSessionsBody: string;
  shareNoBotsOnSupportedHostBody: string;
  shareDraftNeedsComputer: string;
  shareDraftFull: string;
  shareDraftUnread: string;
  closeDraftBody: string;
  keepDraft: string;
  closedChatToast: string;
  draftInvalid: string;
  draftOnOtherComputer: string;
  draftUploading: string;
  shareRecentSessionsLabel: string;
  shareCountItems: string;
  shareImagesCount: string;
  shareFilesCount: string;
  shareTextLabel: string;
  shareLinkLabel: string;
  shareSentToast: string;
  shareQueuedOfflineToast: string;
  shareQueuedConnectingToast: string;
  shareSavedDraftToast: string;
  shareFailedToast: string;
  shareSendingLabel: string;

  // What was shared and has not reached its Bot yet
  shareQueueWaitingOne: string;
  shareQueueWaitingMany: string;
  shareQueueSending: string;
  shareQueueUncertain: string;
  shareQueueUncertainHint: string;
  shareAttachmentUncertain: string;
  shareAttachmentUncertainHint: string;
  shareQueueNotSent: string;
  shareNotDelivered: string;
  sharePairingChanged: string;
  shareAccountChanged: string;
  sharePairingUnknown: string;
  shareQueueCancel: string;
  shareCancelFailed: string;
  shareCancelStopped: string;
  shareQueueRemove: string;
  shareQueueRetry: string;
  shareQueueSendNow: string;
  shareQueueCopyText: string;
  shareQueueCopiedToast: string;
  shareQueueFull: string;
  shareClaimChanged: string;
  shareNotStored: string;
  shareSignInFirst: string;
  shareFileMissing: string;
  shareUploadUnsupported: string;
  shareBotGoneToast: string;

  // Notifications
  notifViewArtifactAction: string;

  // Bot Settings personal agent section
  settingsPersonalToggleTitle: string;
  settingsPersonalToggleDesc: string;
  settingsRoutingModeTitle: string;
  settingsRoutingModeAuto: string;
  settingsRoutingModeAutoDesc: string;
  settingsRoutingModeConfirm: string;
  settingsRoutingModeConfirmDesc: string;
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
  unsetPersonalAction: '取消个人助理身份',
  personalBotUpdatedToast: '已将 {name} 设为个人助理',
  personalBotClearedToast: '已取消个人助理设置',
  personalBotOfflineHint: '电脑离线时无法修改个人助理设置',
  personalSetupSetPersonalFailed: '已创建，但没能设为个人助理，可以在 Bot 设置里再设一次',

  personalEmptyHeadline: '收你转来的活，交给对口的 Bot 或自己开会话做完，把结果带回来。',
  personalEmptyDelegates: '可自动交给',
  personalEmptyNoOtherBots: '现在还没有别的 Bot，活都由它自己开会话做。',
  personalComposerPlaceholder: '把要办的事丢给我：聊天、截图、文件都行',
  personalStarterPasteChat: '粘贴一段客户的聊天，帮我整理成待办',
  personalStarterSendFile: '发一张截图或文件，按上次的模板处理',
  personalStarterCheckProgress: '今天交出去的活都做到哪了？',

  handedTo: '交给 {name}',
  handledBySelf: '自己做',
  statusWorking: '在做',
  statusQueued: '排队',
  statusWaitingHost: '等电脑',
  statusWaitingUser: '等你',
  statusInterrupted: '已中断',
  statusReturned: '交回了',
  statusFailed: '没做成',
  statusExpired: '过期了',
  statusCancelled: '已取消',
  statusStopped: '已停止',
  statusReassignedTo: '已改派给 {name}',
  reassignAction: '改派',
  moreAction: '更多',
  detailsAction: '详情',
  hideDetailsAction: '收起详情',
  openSessionAction: '查看工作过程',
  cancelTaskAction: '取消',
  retryTaskAction: '再试一次',
  handToSomeoneElse: '交给别人',
  waitingForAnswer: '在等你答复',
  interruptedNote: '做过的都还在，可以接着做',
  resumeAction: '继续',
  respondAction: '去处理',
  waitingHostNote: '{host} 上线后自动开始',
  switchComputerAction: '换台电脑',
  switchComputerTitle: '选择另一台电脑',
  switchComputerNone: '暂无其他在线电脑',
  detailsWhereLabel: '在哪做',
  detailsWhyLabel: '为什么交给它',
  detailsCanSeeLabel: '它能看到',
  detailsWorkspaceValue: '{name} 的工作区',
  detailsByUserValue: '由你改派到这里',
  detailsRequestOnlyValue: '本次发来的消息和文件',
  jobActionFailed: '没能完成，请重试。',

  asksYou: '{name} 问你',
  asksYouAbout: '{name} 问你：{title}',
  askedQuestion: '{name} 问：{question}',
  youAnswered: '你答了：{answer}',
  youSkipped: '你跳过了',

  reassignSheetTitle: '改派这件事',
  reassignIntro: '换一个去向来重新处理「{title}」。',
  reassignIntroActive: '换一个去向来接手「{title}」，新任务启动后才会停掉原来的会话。',
  reassignCurrentLabel: '现在是它',
  reassignPausedBadge: '已暂停',
  reassignSelfTitle: '由「{name}」自己做',
  reassignSelfSubtitle: '开一个独立新会话，干完把结果带回来',
  reassignRememberTitle: '以后类似的活也这样派',
  reassignPromptTitle: '任务说明',
  reassignPromptPlaceholder: '说明要交给对方做什么',
  reassignPromptRequiredHint: '原任务说明已不可用，请补充任务内容后再改派。',
  reassignConfirm: '确认改派',
  reassignSubmitting: '正在改派…',
  reassignHostOffline: '{host} 当前离线，恢复连接后才能改派。',
  reassignFailedFallback: '无法改派该任务，请重试。',
  reassignNoTargetsTitle: '还没有别的 Bot',
  reassignNoTargetsBody: '新建别的 Bot 后，个人助理就能把专门的活转给它们。',
  reassignSuccessToast: '已改派给 {name}',
  reassignRememberedToast: '已改派给 {name}，并记住以后类似的活也这样派',
  reassignUndoAction: '撤销',
  reassignUndoneToast: '已撤销改派。',
  reassignUndoFailedToast: '没能撤销改派，当前任务仍在继续运行。',
  reassignElsewhereToast: '这件事刚在别处改派过了，已为你更新最新状态。',

  resultTook: '用了 {time}',
  resultEmpty: '没有留下结果',
  resultAskToRevise: '让它再改改',
  resultSendBack: '发回去',
  resultRevisePrompt: '把「{title}」再改一下：',
  resultRevisePromptUntitled: '把刚交回的结果再改一下：',
  resultCopySummary: '复制总结',
  resultCopiedSummaryToast: '已复制总结',
  resultCopyReply: '复制回话',
  resultCopiedReplyToast: '已复制回话',
  resultSourceOffline: '所在电脑离线',
  resultCodeChange: '代码改动',
  resultFileKindSheet: '表格',
  resultFileKindDoc: '文档',
  resultFileKindSlides: '演示文稿',
  resultFileKindPage: '网页',
  resultFileKindCanvas: '画布',
  resultFileKindPdf: 'PDF',
  resultFileKindImage: '图片',
  resultFileKindFile: '文件',
  resultFileOpenFailed: '没能打开这个文件，请重试。',

  sendBackSheetTitle: '发回去',
  sendBackShareFiles: '分享文件…',
  sendBackSharePdf: '只发 PDF 版本',
  sendBackSharePdfSub: '对方在手机上也好打开',
  sendBackCopySummarySub: '发完文件，在聊天里粘贴这段话',
  sendBackCopyReplySub: '发完文件后直接粘贴这段话',
  sendBackSaveToFiles: '存到「文件」',
  sendBackExporting: '正在准备文件…',
  sendBackShareUnavailable: '当前设备暂不支持系统分享，已改为保存到文件',
  sendBackExportFailed: '没能准备好要转发的文件',
  sendBackNothing: '暂无可导出的文件',
  sendBackHostOffline: '连接 {host} 后即可导出这份产物。',
  sendBackSomeUnreachable: '部分内容位于当前离线的另一台电脑，暂无法导出。',
  closeAction: '关闭',

  artifactForwardOrExport: '转发 / 导出',
  artifactOfflineTitle: '源电脑当前离线',
  artifactOfflineBody: '这份产物保存在源电脑上，等它连上网后就能预览和导出。',
  artifactOfflineSourceLabel: '来源电脑',
  artifactOfflineRetry: '再试一次',
  artifactPdfRemoteUnsupported: '网页和画布在别的电脑上时还不能导出 PDF，请在那台电脑上导出。',

  shareSheetTitle: '交给鱼鱼 Code',
  shareCancel: '取消',
  shareNewSession: '新会话',
  shareNewSessionIn: '新会话开在',
  shareAllProjects: '全部项目',
  shareAgent: '智能体',
  shareEdit: '去编辑草稿',
  sharePickHost: '选择电脑和项目',
  shareChooseOther: '返回选择其他去向',
  shareNoProjects: '这台电脑上没有可用项目。',
  shareProjectsUnsupported: '请先更新这台电脑上的鱼鱼 Code，再选择项目。',
  shareProjectsFailed: '无法读取项目，请重试或换一台电脑。',
  shareHostOffline: '这台电脑已离线。连接后重试，或选择其他电脑。',
  shareMissingProject: '项目已不可用，请重新选择。',
  shareRetry: '重试',
  shareResume: '继续编辑分享',
  shareDiscard: '丢弃这次分享',
  shareDiscardEdited: '要丢弃下面这份分享和你做的修改吗？丢弃后无法恢复。',
  shareReupload: '重新上传 {name}',
  shareReuploadFailed: '重新上传失败，原件已保留。请重试或重新选择文件。',
  shareImportFailed: '草稿未打开，原件已保留。请检查电脑上的附件后重试。',
  shareUploadUnconfirmed: '不知道电脑有没有收到附件。原件已保留，请先在电脑上核对，再决定要不要重新上传。',
  shareSendUnconfirmed: '还不确定电脑有没有收到上次发的内容。请先查看会话列表，再决定是否重发。',
  newSessionUnconfirmed: '还不确定电脑有没有收到。再点发送时会先向电脑核实，确认没收到才会重发。',
  newSessionTargetMissing: '暂时无法访问原项目或电脑，草稿已保留。请重新连接，或手动选择其他项目再发。',
  newSessionChoiceMissing: '原智能体或模型提供商暂不可用。草稿已保留，请等恢复后再核实，或手动改选后发送。',
  newSessionCannotCheck: '无法核实',
  newSessionConfirmed: '电脑已收到，请在会话列表中查看。',
  shareDraftNotSent: '这次没发出去，因为草稿没能保存。请检查设备存储空间后重试。',
  shareNotSent: '这次没发出去。{reason}',
  shareSendRejected: '电脑拒绝了这次请求。',
  shareExtraFiles: '请先在原电脑的草稿中移除后来添加的附件，再换电脑。',
  shareOpening: '正在准备草稿…',
  shareTargetLabel: '交给',
  shareHintPersonal: '它会挑对口的 Bot 去做，做完通知你',
  shareHintSpecialist: '直接交给这个常驻 Bot 处理，做完通知你',
  shareNotePlaceholder: '补一句（可不填）：比如今天下班前要',
  sharePrimaryHandToIt: '交给它',
  shareSecondaryDraft: '放进草稿',
  shareConnectingBanner: '正在连接 {host}…',
  shareOfflineBanner: '电脑当前离线，等它上线且鱼鱼 Code 打开时会自动交出去',
  sharePausedBanner: '这个 Bot 已暂停，请先选别的 Bot 或放进草稿',
  shareOversizedNotice: '{name} 超过 20 MB，已跳过',
  shareLimitDroppedNotice: '单次最多附带 20 个文件，已略去其余 {n} 个',
  shareLoadingItems: '正在读取分享内容…',
  shareNothingUsable: '没有识别到可发送的文字、图片或文件',
  shareReadFailed: '没能读取分享过来的内容，请再分享一次',
  shareNoComputersTitle: '先配对一台电脑',
  shareNoComputersBody: '配对电脑后，就可以把别的应用里的文字、图片和文件分享到鱼鱼 Code。',
  sharePairComputerAction: '去配对电脑',
  shareNoSessionsBody: '暂时没有可选的会话。等电脑连上、有了会话，就能放进它的草稿。',
  shareNoBotsOnSupportedHostBody: '暂时没有可选的 Bot 和会话。可以先去 Bot 页建一个「我的助理」，再分享一次。',
  shareDraftNeedsComputer: '图片和文件要等电脑连上，才能放进草稿',
  shareDraftFull: '一份草稿最多放 20 个文件，这份草稿放不下了',
  shareDraftUnread: '没能读到原来的草稿，请再试一次。',
  closeDraftBody: '这个对话里还有没发出的草稿。要留下对话，还是丢掉草稿并关闭？',
  keepDraft: '留下对话',
  closedChatToast: '已关闭“{title}”',
  draftInvalid: '原来的草稿打不开了，可以重新编辑。',
  draftOnOtherComputer: '另一份草稿的附件在「{host}」上。切换到这台电脑就能查看。',
  draftUploading: '附件正在上传，请等上传完成后再切换电脑。',
  shareRecentSessionsLabel: '选择要放入草稿的会话',
  shareCountItems: '共 {n} 项内容',
  shareImagesCount: '{n} 张图片',
  shareFilesCount: '{n} 个文件',
  shareTextLabel: '文字内容',
  shareLinkLabel: '链接',
  shareSentToast: '已交给 {name}',
  shareQueuedOfflineToast: '{host} 当前离线，等它上线且鱼鱼 Code 打开时会自动交给 {name}',
  shareQueuedConnectingToast: '连上 {host} 后就交给 {name}',
  shareSavedDraftToast: '已放进 {name} 的草稿',
  shareFailedToast: '发送失败，请重试',
  shareSendingLabel: '正在交给它…',

  shareQueueWaitingOne: '等 {host} 上线后交给 {name}',
  shareQueueWaitingMany: '有 {n} 条分享等着交出去',
  shareQueueSending: '正在交给 {name}…',
  shareQueueUncertain: '可能已经交给 {name} 了',
  shareQueueUncertainHint: '再发之前，先看看对话里有没有这条。',
  shareAttachmentUncertain: '不确定电脑是否收到了给 {name} 的附件',
  shareAttachmentUncertainHint: '文件还在这台设备上，不会自动重传。请先在电脑上核实，再决定是否重发。',
  shareQueueNotSent: '没交给 {name}',
  shareNotDelivered: '没送到',
  sharePairingChanged: '这台电脑重新配对过，请重新分享。',
  shareAccountChanged: '这台电脑换了账号，请重新分享。',
  sharePairingUnknown: '无法确认这台电脑原来的配对，请重新分享。',
  shareQueueCancel: '取消',
  shareCancelFailed: '取消操作未保存。重启应用后，这条分享可能会自动发送。请再次点按「移除」。',
  shareCancelStopped: '已停止自动发送，但未能移除这条分享。请再次点按「移除」。',
  shareQueueRemove: '移除',
  shareQueueRetry: '再发一次',
  shareQueueSendNow: '立即发出',
  shareQueueCopyText: '复制文本',
  shareQueueCopiedToast: '已复制文字',
  shareQueueFull: '等着交出去的分享已经有 {n} 条了，先发出或移除几条再试。',
  shareClaimChanged: '这份分享已按原来的选择提交。改动没有发送，请重新分享。',
  shareNotStored: '没能在这台设备上存下来，还没有交出去。请检查存储空间后再试。',
  shareSignInFirst: '登录好以后，再分享一次。',
  shareFileMissing: '这台设备上的文件读不出来了，请重新分享一次。',
  shareUploadUnsupported: '这台电脑还不能接收文件，请先更新电脑上的鱼鱼 Code。',
  shareBotGoneToast: '找不到「{name}」了，给它的分享没有交出去。',

  notifViewArtifactAction: '查看产物',

  settingsPersonalToggleTitle: '设为个人助理',
  settingsPersonalToggleDesc: '它会排在 Bot 列表和手机分享页的第一位，并能把活自动转给别的 Bot。',
  settingsRoutingModeTitle: '派活方式',
  settingsRoutingModeAuto: '有把握就直接派',
  settingsRoutingModeAutoDesc: '判断明确时直接派出任务，并给你一张可随时改派的回执卡。',
  settingsRoutingModeConfirm: '派前先问我',
  settingsRoutingModeConfirmDesc: '每次派活前都会先向你确认交给谁处理。',
  settingsAutoRouteTitle: '可自动交给它',
  settingsAutoRouteDesc: '遇到对口的活，个人助理会直接交给这个 Bot。',
  settingsSpecialtiesTitle: '擅长标签（逗号分隔，最多 8 个）',
  settingsSpecialtiesPlaceholder: '例如：周报, 客户报价, 线上排错',
  settingsSpecialtiesHint: '个人助理靠它判断哪些活该交给这个 Bot。',
};

const EN_COPY: YuyuPersonalAgentCopy = {
  assistantBadge: 'Assistant',
  assistantDefaultName: 'My Assistant',
  assistantSetupTitle: 'Set a Personal Assistant',
  assistantSetupBody: 'Drop chats, screenshots, or files here. It routes to the right Bot or handles the job in a fresh session.',
  assistantSetupPickExisting: 'Pick existing Bot',
  assistantSetupCreateNew: 'Create "My Assistant"',
  setAsPersonalAction: 'Set as Personal Assistant',
  unsetPersonalAction: 'Remove Personal Assistant role',
  personalBotUpdatedToast: '{name} is now your Personal Assistant',
  personalBotClearedToast: 'Personal Assistant role removed',
  personalBotOfflineHint: 'Connect this computer to change Personal Assistant settings',
  personalSetupSetPersonalFailed: 'Created, but setting it as Personal Assistant failed. You can enable it in Bot settings.',

  personalEmptyHeadline: 'Forward anything here. It delegates to specialist Bots or opens a clean session and brings results back.',
  personalEmptyDelegates: 'Can hand off to',
  personalEmptyNoOtherBots: 'No other Bots yet—it will handle tasks in its own fresh sessions.',
  personalComposerPlaceholder: 'Drop anything here: chats, screenshots, or files',
  personalStarterPasteChat: 'Turn a forwarded chat into action items',
  personalStarterSendFile: 'Process a screenshot or file using our last format',
  personalStarterCheckProgress: 'Where do today’s handed-off tasks stand?',

  handedTo: 'Handed to {name}',
  handledBySelf: 'Doing it itself',
  statusWorking: 'Working',
  statusQueued: 'Queued',
  statusWaitingHost: 'Waiting for computer',
  statusWaitingUser: 'Needs you',
  statusInterrupted: 'Interrupted',
  statusReturned: 'Returned',
  statusFailed: 'Couldn’t finish',
  statusExpired: 'Expired',
  statusCancelled: 'Cancelled',
  statusStopped: 'Stopped',
  statusReassignedTo: 'Reassigned to {name}',
  reassignAction: 'Reassign',
  moreAction: 'More',
  detailsAction: 'Details',
  hideDetailsAction: 'Hide details',
  openSessionAction: 'Open work chat',
  cancelTaskAction: 'Cancel',
  retryTaskAction: 'Try again',
  handToSomeoneElse: 'Hand to another Bot',
  waitingForAnswer: 'Waiting for your answer',
  interruptedNote: 'What it did so far is kept',
  resumeAction: 'Resume',
  respondAction: 'Respond',
  waitingHostNote: 'Starts automatically when {host} comes online',
  switchComputerAction: 'Switch computer',
  switchComputerTitle: 'Pick another computer',
  switchComputerNone: 'No other online computers',
  detailsWhereLabel: 'Where',
  detailsWhyLabel: 'Why this pick',
  detailsCanSeeLabel: 'Can see',
  detailsWorkspaceValue: '{name}’s workspace',
  detailsByUserValue: 'Reassigned by you',
  detailsRequestOnlyValue: 'Messages and files in this request',
  jobActionFailed: 'That didn’t work. Please try again.',

  asksYou: '{name} asks you',
  asksYouAbout: '{name} asks you: {title}',
  askedQuestion: '{name} asked: {question}',
  youAnswered: 'You answered: {answer}',
  youSkipped: 'You skipped it',

  reassignSheetTitle: 'Reassign this job',
  reassignIntro: 'Pick who should handle “{title}” instead.',
  reassignIntroActive:
    'Pick who should handle “{title}” instead. Active work on the previous pick only stops once the new one starts.',
  reassignCurrentLabel: 'Current',
  reassignPausedBadge: 'Paused',
  reassignSelfTitle: 'Let {name} handle it directly',
  reassignSelfSubtitle: 'Starts a fresh session and brings the result back here',
  reassignRememberTitle: 'Route similar jobs this way next time',
  reassignPromptTitle: 'Task instructions',
  reassignPromptPlaceholder: 'Describe the task to hand off',
  reassignPromptRequiredHint:
    'The original task instructions are no longer available. Describe what to do to reassign.',
  reassignConfirm: 'Reassign',
  reassignSubmitting: 'Reassigning…',
  reassignHostOffline: '{host} is offline. Reassign once it reconnects.',
  reassignFailedFallback: 'Couldn’t reassign this task. Try again.',
  reassignNoTargetsTitle: 'No other Bots yet',
  reassignNoTargetsBody: 'Create another Bot when you want your Personal Assistant to hand off specialized tasks.',
  reassignSuccessToast: 'Reassigned to {name}',
  reassignRememberedToast: 'Reassigned to {name} and remembered for similar tasks',
  reassignUndoAction: 'Undo',
  reassignUndoneToast: 'Restored previous assignment.',
  reassignUndoFailedToast: 'Could not undo reassignment — the current job was kept running.',
  reassignElsewhereToast: 'This job was already reassigned elsewhere. Showing the latest status.',

  resultTook: 'took {time}',
  resultEmpty: 'It left no result.',
  resultAskToRevise: 'Ask for changes',
  resultSendBack: 'Send back',
  resultRevisePrompt: 'Please update “{title}”: ',
  resultRevisePromptUntitled: 'Please update what you just returned: ',
  resultCopySummary: 'Copy summary',
  resultCopiedSummaryToast: 'Copied summary',
  resultCopyReply: 'Copy reply',
  resultCopiedReplyToast: 'Copied reply',
  resultSourceOffline: 'Source computer offline',
  resultCodeChange: 'Code changes',
  resultFileKindSheet: 'Spreadsheet',
  resultFileKindDoc: 'Document',
  resultFileKindSlides: 'Slides',
  resultFileKindPage: 'Page',
  resultFileKindCanvas: 'Canvas',
  resultFileKindPdf: 'PDF',
  resultFileKindImage: 'Image',
  resultFileKindFile: 'File',
  resultFileOpenFailed: 'Couldn’t open this file. Please try again.',

  sendBackSheetTitle: 'Send back',
  sendBackShareFiles: 'Share files…',
  sendBackSharePdf: 'Send PDF only',
  sendBackSharePdfSub: 'Easy to open on any phone',
  sendBackCopySummarySub: 'Paste this right after sending the files',
  sendBackCopyReplySub: 'Paste this after sending the file',
  sendBackSaveToFiles: 'Save to Files',
  sendBackExporting: 'Preparing file…',
  sendBackShareUnavailable: 'System share unavailable; saving to Files instead',
  sendBackExportFailed: 'Couldn’t prepare file for sharing',
  sendBackNothing: 'Nothing to export yet',
  sendBackHostOffline: 'Connect {host} to export this deliverable.',
  sendBackSomeUnreachable:
    'Some items are on another computer that is currently offline and can’t be exported right now.',
  closeAction: 'Close',

  artifactForwardOrExport: 'Share / Export',
  artifactOfflineTitle: 'Source computer is offline',
  artifactOfflineBody: 'This deliverable lives on the source computer. Preview and export will work once it reconnects.',
  artifactOfflineSourceLabel: 'Source computer',
  artifactOfflineRetry: 'Try again',
  artifactPdfRemoteUnsupported: 'Pages and canvases on another computer can’t be exported as PDF from here yet.',

  shareSheetTitle: 'Hand to Yuyu Code',
  shareCancel: 'Cancel',
  shareNewSession: 'New session',
  shareNewSessionIn: 'New session in',
  shareAllProjects: 'All projects',
  shareAgent: 'Agent',
  shareEdit: 'Edit draft',
  sharePickHost: 'Choose a computer and project',
  shareChooseOther: 'Choose another destination',
  shareNoProjects: 'No available projects on this computer.',
  shareProjectsUnsupported: 'Update Yuyu Code on this computer before choosing a project.',
  shareProjectsFailed: 'Couldn’t load projects. Try again or choose another computer.',
  shareHostOffline: 'This computer is offline. Reconnect and retry or choose another computer.',
  shareMissingProject: 'This project is unavailable. Choose another.',
  shareRetry: 'Retry',
  shareResume: 'Resume share',
  shareDiscard: 'Discard share',
  shareDiscardEdited: 'Discard this share and your edits? This can’t be undone.',
  shareReupload: 'Upload {name} again',
  shareReuploadFailed: 'Couldn’t upload the file again. The original is still here. Retry or choose another file.',
  shareImportFailed: 'The draft didn’t open. Your files are still here. Check the attachments on the computer before retrying.',
  shareUploadUnconfirmed: 'The computer may have received the attachment. The original is still here. Check the computer before uploading again.',
  shareSendUnconfirmed: 'The computer may have received your earlier message. Check the session list before sending it again.',
  newSessionUnconfirmed: 'No receipt yet. Tap Send to check with the computer before retrying. Only missing messages will be sent again.',
  newSessionTargetMissing: 'The original project or computer is unavailable. Your draft is saved. Reconnect or choose another project to send it there.',
  newSessionChoiceMissing: 'The original agent or model provider is unavailable. Your draft is saved. Wait to check delivery or choose another agent or provider to send a new request.',
  newSessionCannotCheck: "Can't check",
  newSessionConfirmed: 'The computer received your message. Check the session list.',
  shareDraftNotSent: 'This message wasn’t sent because the draft couldn’t be saved. Check your device storage and try again.',
  shareNotSent: 'This message wasn’t sent. {reason}',
  shareSendRejected: 'The computer declined this request.',
  shareExtraFiles: 'Remove any files added in the editor on the original computer before switching.',
  shareOpening: 'Preparing draft…',
  shareTargetLabel: 'Hand to',
  shareHintPersonal: 'Routes to the right Bot and notifies you when done',
  shareHintSpecialist: 'Sends directly to this Bot and notifies you when done',
  shareNotePlaceholder: 'Add a note (optional): e.g. needed by 5 PM',
  sharePrimaryHandToIt: 'Hand it over',
  shareSecondaryDraft: 'Save to draft',
  shareConnectingBanner: 'Connecting to {host}…',
  shareOfflineBanner: 'This computer is offline. It will be handed over once it’s online and Yuyu Code is open.',
  sharePausedBanner: 'This Bot is paused. Pick another Bot or save to draft.',
  shareOversizedNotice: '{name} exceeds 20 MB and was skipped',
  shareLimitDroppedNotice: 'Up to 20 files per share; skipped {n} more',
  shareLoadingItems: 'Reading shared content…',
  shareNothingUsable: 'No shareable text, images, or files found',
  shareReadFailed: 'Could not read what was shared. Please share it again.',
  shareNoComputersTitle: 'Pair a computer first',
  shareNoComputersBody: 'Pair a computer to share text, images, and files from other apps to Yuyu Code.',
  sharePairComputerAction: 'Pair a computer',
  shareNoSessionsBody: 'No session to choose yet. Once your computer is connected and has one, this can go into its draft.',
  shareNoBotsOnSupportedHostBody: 'No Bots or sessions to choose yet. You can create “My Assistant” in Bots, then share again.',
  shareDraftNeedsComputer: 'Images and files can go into a draft once this computer is connected.',
  shareDraftFull: 'A draft holds up to 20 files, and this one has no room for these.',
  shareDraftUnread: 'Couldn’t read the existing draft. Please try again.',
  closeDraftBody: 'Closing this chat discards your unsent draft. Keep the chat or discard the draft?',
  keepDraft: 'Keep chat',
  closedChatToast: 'Closed “{title}”',
  draftInvalid: 'The previous draft couldn’t be opened. You can start a new draft.',
  draftOnOtherComputer: 'Switch to {host} to see your other draft and its attachments.',
  draftUploading: 'Wait for the attachments to finish uploading before switching computers.',
  shareRecentSessionsLabel: 'Pick a session for this draft',
  shareCountItems: '{n} shared items',
  shareImagesCount: '{n} images',
  shareFilesCount: '{n} files',
  shareTextLabel: 'Shared text',
  shareLinkLabel: 'Link',
  shareSentToast: 'Handed to {name}',
  shareQueuedOfflineToast: '{host} is offline. This will go to {name} once it’s online and Yuyu Code is open.',
  shareQueuedConnectingToast: 'This goes to {name} once {host} is connected.',
  shareSavedDraftToast: 'Saved to {name}’s draft',
  shareFailedToast: 'Could not send. Please try again.',
  shareSendingLabel: 'Sending…',

  shareQueueWaitingOne: 'Goes to {name} once {host} is online',
  shareQueueWaitingMany: '{n} shared items waiting to be handed over',
  shareQueueSending: 'Handing over to {name}…',
  shareQueueUncertain: '{name} may already have this',
  shareQueueUncertainHint: 'Check the conversation before you send it again.',
  shareAttachmentUncertain: 'The computer may have received the attachments for {name}',
  shareAttachmentUncertainHint: 'The files are still on this device and won’t upload again automatically. Check the computer before deciding whether to resend.',
  shareQueueNotSent: 'Couldn’t hand this to {name}',
  shareNotDelivered: 'Not delivered',
  sharePairingChanged: 'This computer was paired again. Please share this item again.',
  shareAccountChanged: 'The account on this computer changed. Please share this item again.',
  sharePairingUnknown: 'The original pairing could not be verified. Please share this item again.',
  shareQueueCancel: 'Cancel',
  shareCancelFailed: 'The cancellation wasn’t saved. This share may be sent automatically when the app restarts. Tap Remove again.',
  shareCancelStopped: 'Automatic sending has stopped, but this share couldn’t be removed. Tap Remove again.',
  shareQueueRemove: 'Remove',
  shareQueueRetry: 'Send again',
  shareQueueSendNow: 'Send now',
  shareQueueCopyText: 'Copy text',
  shareQueueCopiedToast: 'Copied text',
  shareQueueFull: '{n} shared items are waiting already. Send or remove some, then try again.',
  shareClaimChanged: 'This share was submitted with your original choices. Share again to send your changes.',
  shareNotStored: 'This couldn’t be saved on this device, so it was not handed over. Check its storage, then try again.',
  shareSignInFirst: 'Sign in, then share again.',
  shareFileMissing: 'A file can no longer be read on this device. Share it again.',
  shareUploadUnsupported: 'This computer cannot take files yet. Update Yuyu Code there first.',
  shareBotGoneToast: '“{name}” is no longer there, so what you shared with it was not handed over.',

  notifViewArtifactAction: 'View artifact',

  settingsPersonalToggleTitle: 'Set as Personal Assistant',
  settingsPersonalToggleDesc: 'It comes first in Bots and in the share sheet, and can hand tasks off to your other Bots.',
  settingsRoutingModeTitle: 'Dispatch style',
  settingsRoutingModeAuto: 'Hand off automatically',
  settingsRoutingModeAutoDesc: 'When confident, your Personal Assistant dispatches right away and shows a card you can reassign.',
  settingsRoutingModeConfirm: 'Ask before handing off',
  settingsRoutingModeConfirmDesc: 'Your Personal Assistant always confirms who should take the job before starting.',
  settingsAutoRouteTitle: 'Can be handed tasks',
  settingsAutoRouteDesc: 'Your Personal Assistant hands matching tasks to this Bot on its own.',
  settingsSpecialtiesTitle: 'Specialties (comma-separated, up to 8)',
  settingsSpecialtiesPlaceholder: 'e.g. weekly reports, quotes, triage',
  settingsSpecialtiesHint: 'Your Personal Assistant uses these to tell which tasks belong to this Bot.',
};

export function personalAgentCopy(language: string): YuyuPersonalAgentCopy {
  return language.toLowerCase().startsWith('zh') ? ZH_COPY : EN_COPY;
}

/** What the queue says about a share that stopped: what happened, then why or what to do. */
export function shareFailureTitle(item: QueuedBotShare, botName: string, language: string): string {
  const c = personalAgentCopy(language);
  if (item.failure?.kind === 'attachment_uncertain') return c.shareAttachmentUncertain.replace('{name}', botName);
  if (item.recipientChange && item.failure?.kind !== 'uncertain') return c.shareNotDelivered;
  const title = item.failure?.kind === 'uncertain' ? c.shareQueueUncertain : c.shareQueueNotSent;
  return title.replace('{name}', botName);
}

export function shareFailureReason(item: QueuedBotShare, botName: string, language: string): string {
  const c = personalAgentCopy(language);
  const failure = item.failure;
  if (failure?.kind === 'attachment_uncertain') return c.shareAttachmentUncertainHint;
  if (failure?.kind === 'uncertain') return c.shareQueueUncertainHint;
  if (item.recipientChange === 'pairing') return c.sharePairingChanged;
  if (item.recipientChange === 'account') return c.shareAccountChanged;
  if (item.recipientChange === 'legacy') return c.sharePairingUnknown;
  if (failure?.kind === 'file_missing') return c.shareFileMissing;
  if (failure?.kind === 'not_saved') return c.shareNotStored;
  if (failure?.kind === 'cancel_failed') return failure.stopSaved ? c.shareCancelStopped : c.shareCancelFailed;
  if (failure?.code === 'unsupported' && item.fileUris.length > 0) return c.shareUploadUnsupported;
  return botActionErrorText(
    failure?.code ?? '', failure?.reason, failure?.message ?? '', botName, c.shareFailedToast, language,
    undefined, failure?.words);
}

export function shareFailureText(item: QueuedBotShare, botName: string, language: string): string {
  const gap = language.toLowerCase().startsWith('zh') ? '：' : '. ';
  return `${shareFailureTitle(item, botName, language)}${gap}${shareFailureReason(item, botName, language)}`;
}

/** How a job stands, in a word. Undefined for a state this version has no word for. */
export function botJobStateText(status: BotJobStatus, stopped: boolean, language: string): string | undefined {
  const c = personalAgentCopy(language);
  switch (status) {
    case 'running': return c.statusWorking;
    case 'queued': return c.statusQueued;
    case 'waiting_host': return c.statusWaitingHost;
    case 'waiting_user': return c.statusWaitingUser;
    case 'delivered': return c.statusReturned;
    case 'failed': return c.statusFailed;
    case 'expired': return c.statusExpired;
    case 'cancelled': return stopped ? c.statusStopped : c.statusCancelled;
    default: return undefined;
  }
}

/** What a Bot's work asks, after the name of the Bot where that is not the chat's own. */
export function botAsksText(askedBy: AskingBot | undefined, asked: string, language: string): string {
  if (askedBy === undefined) return asked;
  const c = personalAgentCopy(language);
  const words = asked.length > 0 ? c.asksYouAbout : c.asksYou;
  return words.replace('{name}', (): string => askedBy.botName).replace('{title}', (): string => asked);
}

/** What goes into the draft when the user wants a result changed. */
export function revisionPrompt(title: string, language: string): string {
  const c = personalAgentCopy(language);
  const named = title.trim();
  return named.length > 0 ? c.resultRevisePrompt.split('{title}').join(named) : c.resultRevisePromptUntitled;
}
