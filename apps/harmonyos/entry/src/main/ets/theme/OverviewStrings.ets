import type { AppLanguage } from './Strings';

export interface OverviewStrings {
  menuRefresh: string;
  toastMarkedAllRead: string;
  toastReopened: string;
  toastMovedToEnd: string;
  toastUndone: string;
  toastUndoFailed: string;
  toastBotDeliveryDone: string;

  queueCaughtUpTitle: string;
  queueEmptyNoSelection: string;

  // Tag labels
  tagPermission: string;
  tagPermissionRisky: string;
  tagPermissionDestructive: string;
  tagPlan: string;
  tagDecision: string;
  tagQuestion: string;
  tagForm: string;
  tagWorkflow: string;
  tagAccess: string;
  tagTask: string;
  tagBotDelivery: string;
  tagHandOff: string;
  tagDefaultChosen: string;
  tagReport: string;
  tagFailed: string;
  tagDeferred: string;

  detailItemGone: string;
  detailItemGoneNext: string;
  detailItemChanged: string;
  detailOpenSession: string;
  detailOpenBot: string;
  detailOpenTask: string;
  detailDestructiveTitle: string;
  detailDestructiveBody: string;
  detailBotDeliveryTitle: string;
  detailBotDeliveryStuck: string;
  detailBotDeliveryMergeStopped: string;
  detailBotDeliveryPrStopped: string;
  detailBotDeliveryNoRule: string;
  detailBotDeliveryHeld: string;
  detailBotDeliveryBase: string;
  detailBotDeliveryStats: string;
  detailBotDeliveryFiles: string;
  detailBotDeliveryChecks: string;
  detailBotDeliveryMerge: string;
  detailBotDeliveryMergeAny: string;
  detailBotDeliveryPushPr: string;
  detailBotDeliveryDiscard: string;
  detailBotDeliveryContinue: string;
  detailRecommended: string;
  detailSuggestions: string;
  detailDefaultChosenHint: string;
  detailNotePlaceholder: string;
  detailNotePlaceholderPlan: string;
  detailAnswerPlaceholder: string;
  detailAllowOnce: string;
  detailAllowAlways: string;
  detailAllowSession: string;
  detailDeny: string;
  detailDenyAlways: string;
  detailApprovePlan: string;
  detailRequestChanges: string;
  detailSend: string;
  detailApprove: string;
  detailDecline: string;
  detailLater: string;
  detailArchive: string;
  detailKeepDefault: string;
  detailUndo: string;
  detailSentTitle: string;
  detailSentKeptDefault: string;
  detailSentArchived: string;
  detailSentDeclined: string;
  detailAnsweredAllowed: string;
  detailAnsweredDenied: string;
  detailAnsweredDone: string;
  detailUndoPrompt: string;
  detailNudgeWriteAnswer: string;
  detailNudgePickOption: string;
  detailFactDirectory: string;

  // Context preview chips & half-screen bindSheet
  ctxDiff: string;
  ctxDiffFiles: string;
  ctxArtifact: string;
  ctxArtifacts: string;
  ctxThread: string;
  sheetTitle: string;
  sheetTabDiff: string;
  sheetTabArtifact: string;
  sheetTabThread: string;
  sheetNoDiff: string;
  sheetNoArtifact: string;
  sheetNoThread: string;
  sheetLoadingDiff: string;
  sheetOpenFullViewer: string;
  sheetYou: string;
  sheetAgent: string;

  liveStatusWaiting: string;
}

const OVERVIEW_EN: OverviewStrings = {
  menuRefresh: 'Refresh inbox',
  toastMarkedAllRead: 'Marked all read',
  toastReopened: 'Returned to your inbox',
  toastMovedToEnd: 'Moved to the end of the queue',
  toastUndone: 'Undone — asked the agent to hold off',
  toastUndoFailed: 'Could not undo last action',
  toastBotDeliveryDone: 'Delivery action submitted',

  queueCaughtUpTitle: 'All caught up',
  queueEmptyNoSelection: 'Select an item to see details',

  tagPermission: 'Permission',
  tagPermissionRisky: 'Permission · Risky',
  tagPermissionDestructive: 'Permission · Destructive',
  tagPlan: 'Confirm plan',
  tagDecision: 'Decision',
  tagQuestion: 'Question',
  tagForm: 'Form',
  tagWorkflow: 'Workflow',
  tagAccess: 'Access',
  tagTask: 'Task',
  tagBotDelivery: 'Bot delivery',
  tagHandOff: 'Your turn',
  tagDefaultChosen: 'Picked a default',
  tagReport: 'Report',
  tagFailed: 'Failed',
  tagDeferred: 'Later',

  detailItemGone: 'This item no longer waits for you',
  detailItemGoneNext: 'Next item',
  detailItemChanged: 'This item changed, so nothing was sent. Check it again.',
  detailOpenSession: 'Open session',
  detailOpenBot: 'Open Bot',
  detailOpenTask: 'Open task',
  detailDestructiveTitle: 'Destructive action',
  detailDestructiveBody: 'This action cannot be undone and cannot be batch-allowed. Review the command and target carefully before approving.',
  detailBotDeliveryTitle: '{project} worktree ready to deliver',
  detailBotDeliveryStuck: '{project} delivery stopped short',
  detailBotDeliveryMergeStopped: 'The merge stopped before it was done. The change is still in its worktree. Choose again how to deliver it.',
  detailBotDeliveryPrStopped: 'Opening the pull request stopped before it was done. The change is still in its worktree. Choose again how to deliver it.',
  detailBotDeliveryNoRule: 'No automatic delivery rule is configured for this project. Choose how to deliver the worktree changes.',
  detailBotDeliveryHeld: 'Held before merging. Continue to merge or pick another delivery option.',
  detailBotDeliveryBase: 'Base branch',
  detailBotDeliveryStats: 'Changes',
  detailBotDeliveryFiles: '{n} files',
  detailBotDeliveryChecks: 'Checks',
  detailBotDeliveryMerge: 'Merge into {base}',
  detailBotDeliveryMergeAny: 'Merge',
  detailBotDeliveryPushPr: 'Push & open PR',
  detailBotDeliveryDiscard: 'Discard worktree',
  detailBotDeliveryContinue: 'Continue merge',
  detailRecommended: 'Recommended',
  detailSuggestions: 'Quick replies',
  detailDefaultChosenHint: 'The agent already continued with the recommended default. Keep it as is, or pick another option to redirect it.',
  detailNotePlaceholder: 'Optional note or revision feedback…',
  detailNotePlaceholderPlan: 'Optional revision notes, or leave blank to approve…',
  detailAnswerPlaceholder: 'Write your answer…',
  detailAllowOnce: 'Allow once',
  detailAllowAlways: 'Always allow',
  detailAllowSession: 'Allow for session',
  detailDeny: 'Deny',
  detailDenyAlways: 'Always deny',
  detailApprovePlan: 'Approve plan',
  detailRequestChanges: 'Request changes',
  detailSend: 'Send',
  detailApprove: 'Approve',
  detailDecline: 'Decline',
  detailLater: 'Later',
  detailArchive: 'Archive',
  detailKeepDefault: 'Keep default',
  detailUndo: 'Undo',
  detailSentTitle: 'Sent — agent will continue',
  detailSentKeptDefault: 'Kept the default',
  detailSentArchived: 'Archived',
  detailSentDeclined: 'Declined',
  detailAnsweredAllowed: 'Allowed once',
  detailAnsweredDenied: 'Denied',
  detailAnsweredDone: 'Answered',
  detailUndoPrompt: 'Hold on — I undid my last approval. Pause before proceeding with that action and wait for my next instruction.',
  detailNudgeWriteAnswer: 'Write an answer first',
  detailNudgePickOption: 'Pick an option first',
  detailFactDirectory: 'Directory',

  ctxDiff: 'Changes diff',
  ctxDiffFiles: 'Diff ({n})',
  ctxArtifact: 'Artifact · {title}',
  ctxArtifacts: 'Artifacts ({n})',
  ctxThread: 'Recent thread',
  sheetTitle: 'Context preview',
  sheetTabDiff: 'Changes diff',
  sheetTabArtifact: 'Artifacts',
  sheetTabThread: 'Recent thread',
  sheetNoDiff: 'No changes for this item',
  sheetNoArtifact: 'No artifacts for this item',
  sheetNoThread: 'No recent conversation messages yet',
  sheetLoadingDiff: 'Loading diff…',
  sheetOpenFullViewer: 'Open artifact',
  sheetYou: 'You',
  sheetAgent: 'Agent',

  liveStatusWaiting: 'Needs you',
};

const OVERVIEW_ZH: OverviewStrings = {
  menuRefresh: '刷新收件箱',
  toastMarkedAllRead: '已全部标为已读',
  toastReopened: '已放回收件箱',
  toastMovedToEnd: '已移到队列末尾',
  toastUndone: '已撤回，已通知智能体先暂停',
  toastUndoFailed: '未能撤回上次操作',
  toastBotDeliveryDone: '已提交交付操作',

  queueCaughtUpTitle: '没有等你处理的事了',
  queueEmptyNoSelection: '选择一项查看详情',

  tagPermission: '授权',
  tagPermissionRisky: '授权 · 有风险',
  tagPermissionDestructive: '授权 · 破坏性',
  tagPlan: '确认计划',
  tagDecision: '方案抉择',
  tagQuestion: '提问',
  tagForm: '表单',
  tagWorkflow: '工作流',
  tagAccess: '访问授权',
  tagTask: '需求',
  tagBotDelivery: 'Bot 交付',
  tagHandOff: '交给你',
  tagDefaultChosen: '按默认先行',
  tagReport: '汇报',
  tagFailed: '异常恢复',
  tagDeferred: '稍后',

  detailItemGone: '这一条已经不用你处理了',
  detailItemGoneNext: '看下一条',
  detailItemChanged: '这一条有变化，没有发送。请重新看一下。',
  detailOpenSession: '打开会话',
  detailOpenBot: '打开 Bot',
  detailOpenTask: '打开需求',
  detailDestructiveTitle: '高危破坏性操作',
  detailDestructiveBody: '此操作不可撤回，不能批量允许，请逐项核对命令与目标后再决定。',
  detailBotDeliveryTitle: '{project} 工作树改动待交付',
  detailBotDeliveryStuck: '{project} 交付步骤中断，请决定下一步',
  detailBotDeliveryMergeStopped: '合并中途停住了，没有完成。改动还在工作树里，请重新选择怎么交付。',
  detailBotDeliveryPrStopped: '开 PR 中途停住了，没有完成。改动还在工作树里，请重新选择怎么交付。',
  detailBotDeliveryNoRule: '该 Bot 未配置此项目的自动交付规则，请决定如何处理工作树改动。',
  detailBotDeliveryHeld: '已在合并前暂停等待你确认，可继续合入或改走其他方式。',
  detailBotDeliveryBase: '基线分支',
  detailBotDeliveryStats: '改动规模',
  detailBotDeliveryFiles: '{n} 个文件',
  detailBotDeliveryChecks: '检查结果',
  detailBotDeliveryMerge: '合并到 {base}',
  detailBotDeliveryMergeAny: '直接合并',
  detailBotDeliveryPushPr: '推送并开 PR',
  detailBotDeliveryDiscard: '丢弃工作树',
  detailBotDeliveryContinue: '继续合入',
  detailRecommended: '推荐',
  detailSuggestions: '快捷回复',
  detailDefaultChosenHint: '智能体已先按推荐默认继续执行。确认无误可保持默认，换选或补充说明会通知它调整。',
  detailNotePlaceholder: '可选附言或打回说明…',
  detailNotePlaceholderPlan: '填写修改意见，留空则直接批准…',
  detailAnswerPlaceholder: '写下你的回答…',
  detailAllowOnce: '允许一次',
  detailAllowAlways: '总是允许',
  detailAllowSession: '本会话允许',
  detailDeny: '拒绝',
  detailDenyAlways: '始终拒绝',
  detailApprovePlan: '批准并执行计划',
  detailRequestChanges: '打回修改',
  detailSend: '发送',
  detailApprove: '允许',
  detailDecline: '拒绝',
  detailLater: '稍后',
  detailArchive: '归档',
  detailKeepDefault: '保持默认',
  detailUndo: '撤回',
  detailSentTitle: '已发送，它会接着做',
  detailSentKeptDefault: '已保持默认',
  detailSentArchived: '已归档',
  detailSentDeclined: '已拒绝',
  detailAnsweredAllowed: '已允许一次',
  detailAnsweredDenied: '已拒绝',
  detailAnsweredDone: '已回答',
  detailUndoPrompt: '先别做，我撤回了刚才的批准，请暂停该操作并等待我下一步指示。',
  detailNudgeWriteAnswer: '请先写下回答',
  detailNudgePickOption: '请先选一个选项',
  detailFactDirectory: '目录',

  ctxDiff: '改动 Diff',
  ctxDiffFiles: '改动 Diff ({n})',
  ctxArtifact: '产物 · {title}',
  ctxArtifacts: '关联产物 ({n})',
  ctxThread: '最近对话',
  sheetTitle: '上下文预览',
  sheetTabDiff: '改动 Diff',
  sheetTabArtifact: '产物预览',
  sheetTabThread: '最近对话',
  sheetNoDiff: '这一项暂无代码改动',
  sheetNoArtifact: '这一项没有关联产物',
  sheetNoThread: '暂无最近对话上下文',
  sheetLoadingDiff: '正在读取 Diff…',
  sheetOpenFullViewer: '打开产物预览',
  sheetYou: '你',
  sheetAgent: '智能体',

  liveStatusWaiting: '等你处理',
};

export function overviewStrings(lang: AppLanguage): OverviewStrings {
  return lang === 'zh-CN' ? OVERVIEW_ZH : OVERVIEW_EN;
}

export function fmtOverviewCount(template: string, n: number): string {
  return template.replace('{n}', `${n}`);
}
