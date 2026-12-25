// Bilingual (English & Simplified Chinese) strings for the Overview v2 Adaptive Decision Desk
// & Panorama Workbench (`Needs review / Panorama / Resolved`), aligned with Kettu desktop
// (`en/overview.json` & `zh-CN/overview.json`).

import type { AppLanguage } from './Strings';

export interface OverviewStrings {
  title: string;
  subtitleClear: string;
  subtitleReviewCount: string;
  subtitleRunningCount: string;
  separator: string;

  // Top bar menu
  menuMore: string;
  menuBatchSelect: string;
  menuMarkAllRead: string;
  menuArchiveReports: string;
  menuArchiveReportsCount: string;
  menuRefresh: string;
  menuAllComputers: string;
  menuComputerScope: string;
  toastArchivedReports: string;
  toastMarkedAllRead: string;
  toastRefreshed: string;
  toastReopened: string;
  toastMovedToEnd: string;
  toastStopped: string;
  toastRoutineStarted: string;
  toastUndone: string;
  toastUndoFailed: string;
  toastBotDeliveryDone: string;

  // Segmented tabs
  tabReview: string;
  tabPanorama: string;
  tabResolved: string;

  // On-demand system alert strip
  alertSignInOne: string;
  alertSignInMany: string;
  alertSignInAction: string;
  alertHostOfflineOne: string;
  alertHostOfflineMany: string;
  alertHostReconnect: string;
  alertQuotaHigh: string;
  alertQuotaHighReset: string;
  alertQuotaReached: string;
  alertQuotaAction: string;
  alertUpdateReady: string;
  alertUpdateAction: string;
  alertDismiss: string;

  // Review view filters & 3-tier groups
  filterAll: string;
  filterPermission: string;
  filterPlan: string;
  filterDelivery: string;
  filterFailure: string;

  groupBlocking: string;
  groupDelivery: string;
  groupFailure: string;

  // Queue footer & empty states
  queueRunningFooter: string;
  queueQuietFooter: string;
  queueEmptyFiltered: string;
  queueBatchSelected: string;
  queueSelectAllSafe: string;
  queueClearSelection: string;
  queueBatchAllowAll: string;
  queueBatchDenyAll: string;
  queueCancelBatch: string;
  queueNotBatchEligible: string;
  queueCaughtUpTitle: string;
  queueCaughtUpDesc: string;
  queueGoToPanorama: string;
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

  // Detail stage (`OverviewDetailPage`)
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
  detailSinceThen: string;
  detailNotePlaceholder: string;
  detailNotePlaceholderPlan: string;
  detailAnswerPlaceholder: string;
  detailAllowOnce: string;
  detailAllowAlways: string;
  detailAllowSession: string;
  detailDeny: string;
  detailApprovePlan: string;
  detailRequestChanges: string;
  detailSend: string;
  detailApprove: string;
  detailDecline: string;
  detailLater: string;
  detailArchive: string;
  detailKeepDefault: string;
  detailReopen: string;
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
  detailFactHost: string;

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
  sheetClose: string;

  // Panorama view
  pulseReview: string;
  pulseReviewUnit: string;
  pulseReviewClear: string;
  pulseReviewBreakdown: string;
  pulseLive: string;
  pulseLiveUnit: string;
  pulseLiveIdle: string;
  pulseLiveWorkflow: string;
  pulseLiveBot: string;
  pulseLiveSession: string;
  pulseLiveRoutine: string;
  pulseHosts: string;
  pulseHostsOnline: string;
  pulseHostsOffline: string;
  pulseCpu: string;
  pulseMem: string;
  pulseLoadReading: string;
  pulseQuota: string;
  pulseQuotaClear: string;
  pulseQuotaResets: string;
  pulseQuotaReached: string;
  pulseQuotaGoUsage: string;

  liveTitle: string;
  liveFilterAll: string;
  liveFilterWorkflow: string;
  liveFilterBot: string;
  liveFilterSession: string;
  liveFilterRoutine: string;
  liveEmpty: string;
  liveEmptyFiltered: string;
  liveNewSession: string;
  liveStop: string;
  liveOpen: string;
  liveStatusRunning: string;
  liveStatusWaiting: string;
  liveStatusStarting: string;
  liveStatusPaused: string;

  deliveryTitle: string;
  deliverySubtitle: string;
  deliveryEmpty: string;
  deliveryEmptyPr: string;
  deliveryEmptyArtifacts: string;
  deliveryPrMerged: string;
  deliveryPrOpen: string;
  deliveryPrDraft: string;
  deliveryTaskDone: string;
  deliveryBotDone: string;
  deliveryKindDoc: string;
  deliveryKindSlides: string;
  deliveryKindSheet: string;
  deliveryKindWeb: string;
  deliveryKindCanvas: string;

  botsTitle: string;
  botsActiveCount: string;
  botsBusy: string;
  botsIdle: string;
  botsNeedsYou: string;
  botsPaused: string;
  botsActiveJobs: string;
  botsStandby: string;

  routinesTitle: string;
  routinesUpcomingCount: string;
  routinesManage: string;
  routinesRunNow: string;
  routinesInTime: string;

  // Resolved view
  resolvedTitle: string;
  resolvedSubtitle: string;
  resolvedEmptyTitle: string;
  resolvedEmptyDesc: string;
  resolvedDayToday: string;
  resolvedDayYesterday: string;
  resolvedNotePrefix: string;
  resolvedViewSession: string;
}

const OVERVIEW_EN: OverviewStrings = {
  title: 'Overview',
  subtitleClear: 'All clear',
  subtitleReviewCount: '{n} to review',
  subtitleRunningCount: '{n} running',
  separator: ' · ',

  menuMore: 'More',
  menuBatchSelect: 'Batch select safe permissions',
  menuMarkAllRead: 'Mark all read',
  menuArchiveReports: 'Archive notices',
  menuArchiveReportsCount: 'Archive notices ({n})',
  menuRefresh: 'Refresh overview',
  menuAllComputers: 'All computers',
  menuComputerScope: 'Computer scope',
  toastArchivedReports: 'Archived {n} notices',
  toastMarkedAllRead: 'Marked all read',
  toastRefreshed: 'Overview refreshed',
  toastReopened: 'Reopened in Needs review',
  toastMovedToEnd: 'Moved to the end of the queue',
  toastStopped: 'Stopped "{name}"',
  toastRoutineStarted: 'Started "{name}"',
  toastUndone: 'Undone — asked the agent to hold off',
  toastUndoFailed: 'Could not undo last action',
  toastBotDeliveryDone: 'Delivery action submitted',

  tabReview: 'Needs review',
  tabPanorama: 'Panorama',
  tabResolved: 'Resolved',

  alertSignInOne: '{name} needs you to sign in again',
  alertSignInMany: '{n} agents need you to sign in again',
  alertSignInAction: 'Sign in',
  alertHostOfflineOne: '{name} is offline with work waiting',
  alertHostOfflineMany: '{n} computers are offline with work waiting',
  alertHostReconnect: 'Reconnect',
  alertQuotaHigh: '{name} plan limit at {pct}%',
  alertQuotaHighReset: '{name} plan limit at {pct}% (resets in {reset})',
  alertQuotaReached: '{name} plan limit reached',
  alertQuotaAction: 'Usage',
  alertUpdateReady: 'Yuyu Code {version} is available',
  alertUpdateAction: 'Update',
  alertDismiss: 'Dismiss',

  filterAll: 'All',
  filterPermission: 'Permissions',
  filterPlan: 'Plans & decisions',
  filterDelivery: 'Deliveries',
  filterFailure: 'Failures',

  groupBlocking: 'Blocking',
  groupDelivery: 'Delivery & review',
  groupFailure: 'Failures',

  queueRunningFooter: '{n} jobs running',
  queueQuietFooter: 'View panorama & recent deliveries',
  queueEmptyFiltered: 'No review items match this filter',
  queueBatchSelected: '{n} safe permissions selected',
  queueSelectAllSafe: 'Select all safe',
  queueClearSelection: 'Clear',
  queueBatchAllowAll: 'Allow all once',
  queueBatchDenyAll: 'Deny all',
  queueCancelBatch: 'Cancel',
  queueNotBatchEligible: 'Review individually',
  queueCaughtUpTitle: 'All caught up',
  queueCaughtUpDesc: 'All review items are cleared. Switch to Panorama to inspect running jobs and recent deliveries.',
  queueGoToPanorama: 'Go to panorama',
  queueEmptyNoSelection: 'Select an item to review',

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
  detailSinceThen: 'Outcome',
  detailNotePlaceholder: 'Optional note or revision feedback…',
  detailNotePlaceholderPlan: 'Optional revision notes, or leave blank to approve…',
  detailAnswerPlaceholder: 'Write your answer…',
  detailAllowOnce: 'Allow once',
  detailAllowAlways: 'Always allow',
  detailAllowSession: 'Allow for session',
  detailDeny: 'Deny',
  detailApprovePlan: 'Approve plan',
  detailRequestChanges: 'Request changes',
  detailSend: 'Send',
  detailApprove: 'Approve',
  detailDecline: 'Decline',
  detailLater: 'Later',
  detailArchive: 'Archive',
  detailKeepDefault: 'Keep default',
  detailReopen: 'Reopen',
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
  detailFactHost: 'Computer',

  ctxDiff: 'Changes diff',
  ctxDiffFiles: 'Diff ({n})',
  ctxArtifact: 'Artifact · {title}',
  ctxArtifacts: 'Artifacts ({n})',
  ctxThread: 'Recent thread',
  sheetTitle: 'Context preview',
  sheetTabDiff: 'Changes diff',
  sheetTabArtifact: 'Artifacts',
  sheetTabThread: 'Recent thread',
  sheetNoDiff: 'No code diff available for this item',
  sheetNoArtifact: 'No artifacts linked to this item',
  sheetNoThread: 'No recent conversation messages yet',
  sheetLoadingDiff: 'Loading diff…',
  sheetOpenFullViewer: 'Open artifact',
  sheetYou: 'You',
  sheetAgent: 'Agent',
  sheetClose: 'Close',

  pulseReview: 'Needs review',
  pulseReviewUnit: 'to decide',
  pulseReviewClear: 'All clear & quiet',
  pulseReviewBreakdown: '{b} blocking · {d} review · {f} failed',
  pulseLive: 'Running',
  pulseLiveUnit: 'jobs',
  pulseLiveIdle: 'All agents idle',
  pulseLiveWorkflow: '{n} workflow',
  pulseLiveBot: '{n} Bot',
  pulseLiveSession: '{n} session',
  pulseLiveRoutine: '{n} routine',
  pulseHosts: 'Computers',
  pulseHostsOnline: 'online',
  pulseHostsOffline: '{n} offline',
  pulseCpu: 'CPU {pct}%',
  pulseMem: 'Mem {pct}%',
  pulseLoadReading: 'Reading live load…',
  pulseQuota: 'Plan quota',
  pulseQuotaClear: 'No active plan windows',
  pulseQuotaResets: 'Resets in {time}',
  pulseQuotaReached: 'Limit reached',
  pulseQuotaGoUsage: 'View usage',

  liveTitle: 'Live work',
  liveFilterAll: 'All',
  liveFilterWorkflow: 'Workflows',
  liveFilterBot: 'Bots',
  liveFilterSession: 'Sessions',
  liveFilterRoutine: 'Routines',
  liveEmpty: 'No jobs running right now',
  liveEmptyFiltered: 'No running jobs in this category',
  liveNewSession: 'New session',
  liveStop: 'Stop',
  liveOpen: 'Open',
  liveStatusRunning: 'Running',
  liveStatusWaiting: 'Needs you',
  liveStatusStarting: 'Starting',
  liveStatusPaused: 'Paused',

  deliveryTitle: 'Recent deliveries',
  deliverySubtitle: 'Last 24 hours · read-only',
  deliveryEmpty: 'No pull requests, completed deliveries, or artifacts in the last 24 hours',
  deliveryEmptyPr: 'No pull requests or deliveries in the last 24 hours',
  deliveryEmptyArtifacts: 'No new artifacts in the last 24 hours',
  deliveryPrMerged: 'Merged',
  deliveryPrOpen: 'Open',
  deliveryPrDraft: 'Draft',
  deliveryTaskDone: 'Task completed',
  deliveryBotDone: 'Bot delivered',
  deliveryKindDoc: 'Doc',
  deliveryKindSlides: 'Slides',
  deliveryKindSheet: 'Sheet',
  deliveryKindWeb: 'Web',
  deliveryKindCanvas: 'Canvas',

  botsTitle: 'Bots',
  botsActiveCount: '{n} active',
  botsBusy: 'Busy',
  botsIdle: 'Idle',
  botsNeedsYou: 'Needs you',
  botsPaused: 'Paused',
  botsActiveJobs: '{n} active',
  botsStandby: 'Standing by',

  routinesTitle: 'Upcoming routines',
  routinesUpcomingCount: 'Next {n}',
  routinesManage: 'Manage',
  routinesRunNow: 'Run now',
  routinesInTime: 'in {time}',

  resolvedTitle: 'Resolved history',
  resolvedSubtitle: '{n} decisions recorded',
  resolvedEmptyTitle: 'Nothing resolved yet',
  resolvedEmptyDesc: 'Permissions, decisions, and deliveries you resolve appear here with what you chose.',
  resolvedDayToday: 'Today',
  resolvedDayYesterday: 'Yesterday',
  resolvedNotePrefix: 'Note: ',
  resolvedViewSession: 'Open session',
};

const OVERVIEW_ZH: OverviewStrings = {
  title: '总览',
  subtitleClear: '待评审已清空',
  subtitleReviewCount: '{n} 项待评审',
  subtitleRunningCount: '{n} 个作业运行中',
  separator: ' · ',

  menuMore: '更多',
  menuBatchSelect: '批量选安全授权',
  menuMarkAllRead: '全部已读',
  menuArchiveReports: '一键归档通知',
  menuArchiveReportsCount: '一键归档通知 ({n})',
  menuRefresh: '刷新态势',
  menuAllComputers: '全部电脑',
  menuComputerScope: '电脑范围',
  toastArchivedReports: '已归档 {n} 条通知',
  toastMarkedAllRead: '已全部标为已读',
  toastRefreshed: '已刷新运行态势',
  toastReopened: '已重新放回待评审',
  toastMovedToEnd: '已移到队列末尾',
  toastStopped: '已停止「{name}」',
  toastRoutineStarted: '已立即运行「{name}」',
  toastUndone: '已撤回，已通知智能体先暂停',
  toastUndoFailed: '未能撤回上次操作',
  toastBotDeliveryDone: '已提交交付操作',

  tabReview: '待评审',
  tabPanorama: '全景',
  tabResolved: '已处理',

  alertSignInOne: '{name} 登录已过期，需要重新登录',
  alertSignInMany: '{n} 个智能体登录已过期，需要重新登录',
  alertSignInAction: '前往登录',
  alertHostOfflineOne: '{name} 已断连，有任务正在等待',
  alertHostOfflineMany: '{n} 台配对电脑已断连，有任务正在等待',
  alertHostReconnect: '重连电脑',
  alertQuotaHigh: '{name} 额度已用 {pct}%',
  alertQuotaHighReset: '{name} 额度已用 {pct}%（{reset}后重置）',
  alertQuotaReached: '{name} 额度已达上限',
  alertQuotaAction: '查看用量',
  alertUpdateReady: '鱼鱼 Code {version} 新版本已就绪',
  alertUpdateAction: '前往更新',
  alertDismiss: '暂时收起',

  filterAll: '全部',
  filterPermission: '授权',
  filterPlan: '方案与计划',
  filterDelivery: '交付验收',
  filterFailure: '异常',

  groupBlocking: '阻塞待批',
  groupDelivery: '交付与评审',
  groupFailure: '异常待决策',

  queueRunningFooter: '正在跑 {n} 个作业',
  queueQuietFooter: '查看全景与近期交付',
  queueEmptyFiltered: '当前筛选下没有待评审项',
  queueBatchSelected: '已选 {n} 项安全授权',
  queueSelectAllSafe: '全选安全授权',
  queueClearSelection: '清空',
  queueBatchAllowAll: '全部允许一次',
  queueBatchDenyAll: '全部拒绝',
  queueCancelBatch: '取消',
  queueNotBatchEligible: '需单独处理',
  queueCaughtUpTitle: '待评审已清空',
  queueCaughtUpDesc: '全部待评审项已处理完毕。你可以前往全景视角查看后台在跑作业与近期交付。',
  queueGoToPanorama: '前往全景视角',
  queueEmptyNoSelection: '选择一条待评审项查看详情',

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
  detailSinceThen: '后续结果',
  detailNotePlaceholder: '可选附言或打回说明…',
  detailNotePlaceholderPlan: '填写修改意见，留空则直接批准…',
  detailAnswerPlaceholder: '写下你的回答…',
  detailAllowOnce: '允许一次',
  detailAllowAlways: '总是允许',
  detailAllowSession: '本会话允许',
  detailDeny: '拒绝',
  detailApprovePlan: '批准并执行计划',
  detailRequestChanges: '打回修改',
  detailSend: '发送',
  detailApprove: '允许',
  detailDecline: '拒绝',
  detailLater: '稍后',
  detailArchive: '归档',
  detailKeepDefault: '保持默认',
  detailReopen: '重新打开',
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
  detailFactHost: '电脑',

  ctxDiff: '改动 Diff',
  ctxDiffFiles: '改动 Diff ({n})',
  ctxArtifact: '产物 · {title}',
  ctxArtifacts: '关联产物 ({n})',
  ctxThread: '最近对话',
  sheetTitle: '上下文预览',
  sheetTabDiff: '改动 Diff',
  sheetTabArtifact: '产物预览',
  sheetTabThread: '最近对话',
  sheetNoDiff: '此项待评审暂无代码 Diff',
  sheetNoArtifact: '此项待评审没有关联产物',
  sheetNoThread: '暂无最近对话上下文',
  sheetLoadingDiff: '正在读取 Diff…',
  sheetOpenFullViewer: '打开产物预览',
  sheetYou: '你',
  sheetAgent: '智能体',
  sheetClose: '收起',

  pulseReview: '待评审',
  pulseReviewUnit: '项待拍板',
  pulseReviewClear: '已全部清空，保持安静',
  pulseReviewBreakdown: '{b} 阻塞 · {d} 评审 · {f} 异常',
  pulseLive: '正在并行',
  pulseLiveUnit: '个作业',
  pulseLiveIdle: '所有智能体当前空闲',
  pulseLiveWorkflow: '{n} 需求',
  pulseLiveBot: '{n} Bot',
  pulseLiveSession: '{n} 会话',
  pulseLiveRoutine: '{n} 定时',
  pulseHosts: '电脑集群',
  pulseHostsOnline: '在线',
  pulseHostsOffline: '{n} 台离线',
  pulseCpu: 'CPU {pct}%',
  pulseMem: '内存 {pct}%',
  pulseLoadReading: '正在采集实时负载…',
  pulseQuota: '额度水位',
  pulseQuotaClear: '暂无套餐窗口读数',
  pulseQuotaResets: '{time}后重置',
  pulseQuotaReached: '已达上限',
  pulseQuotaGoUsage: '前往用量',

  liveTitle: '正在进行',
  liveFilterAll: '全部',
  liveFilterWorkflow: '需求',
  liveFilterBot: 'Bot',
  liveFilterSession: '会话',
  liveFilterRoutine: '定时',
  liveEmpty: '当前没有正在运行的作业',
  liveEmptyFiltered: '当前分类下没有正在运行的作业',
  liveNewSession: '新建会话',
  liveStop: '停止',
  liveOpen: '打开',
  liveStatusRunning: '运行中',
  liveStatusWaiting: '等你处理',
  liveStatusStarting: '启动中',
  liveStatusPaused: '已暂停',

  deliveryTitle: '近期交付',
  deliverySubtitle: '近 24 小时 · 只读脉络',
  deliveryEmpty: '近 24 小时暂无新交付的 PR、任务或产物',
  deliveryEmptyPr: '近 24 小时暂无 PR 或完成交付',
  deliveryEmptyArtifacts: '近 24 小时暂无新增产物',
  deliveryPrMerged: '已合并',
  deliveryPrOpen: '开放中',
  deliveryPrDraft: '草稿',
  deliveryTaskDone: '需求已完成',
  deliveryBotDone: 'Bot 交付完成',
  deliveryKindDoc: '文档',
  deliveryKindSlides: '演示',
  deliveryKindSheet: '表格',
  deliveryKindWeb: '网页',
  deliveryKindCanvas: '画布',

  botsTitle: 'Bot 状态',
  botsActiveCount: '{n} 个已启用',
  botsBusy: '忙碌',
  botsIdle: '空闲',
  botsNeedsYou: '待处理',
  botsPaused: '已暂停',
  botsActiveJobs: '{n} 个作业进行中',
  botsStandby: '待命中',

  routinesTitle: '即将触发的定时任务',
  routinesUpcomingCount: '最近 {n} 条',
  routinesManage: '管理排程',
  routinesRunNow: '立即运行',
  routinesInTime: '{time}后',

  resolvedTitle: '已处理记录',
  resolvedSubtitle: '{n} 条拍板留痕，支持重新打开',
  resolvedEmptyTitle: '还没有已处理的条目',
  resolvedEmptyDesc: '你处理过的授权、方案和交付评审会留在这里，并记录当时的选择。',
  resolvedDayToday: '今天',
  resolvedDayYesterday: '昨天',
  resolvedNotePrefix: '附言：',
  resolvedViewSession: '查看会话',
};

export function overviewStrings(lang: AppLanguage): OverviewStrings {
  return lang === 'zh-CN' ? OVERVIEW_ZH : OVERVIEW_EN;
}

export function fmtOverviewCount(template: string, n: number): string {
  return template.replace('{n}', `${n}`);
}

export function fmtOverviewDayHeading(
  kind: 'today' | 'yesterday' | 'day',
  dayStartMs: number,
  lang: AppLanguage,
): string {
  const s = overviewStrings(lang);
  if (kind === 'today') return s.resolvedDayToday;
  if (kind === 'yesterday') return s.resolvedDayYesterday;
  const d = new Date(dayStartMs);
  const month = d.getMonth() + 1;
  const day = d.getDate();
  if (lang === 'zh-CN') {
    return `${month}月${day}日`;
  }
  const months: string[] = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];
  return `${months[d.getMonth()] ?? ''} ${day}`;
}

export function fmtShortCountdown(targetMs: number, nowMs: number, lang: AppLanguage): string {
  const diffSec = Math.max(0, Math.floor((targetMs - nowMs) / 1000));
  if (diffSec < 60) return lang === 'zh-CN' ? '不到 1 分钟' : '<1m';
  const mins = Math.floor(diffSec / 60);
  if (mins < 60) return lang === 'zh-CN' ? `${mins} 分钟` : `${mins}m`;
  const hrs = Math.floor(mins / 60);
  const remMins = mins % 60;
  if (hrs < 24) {
    if (remMins > 0 && hrs < 6) {
      return lang === 'zh-CN' ? `${hrs} 小时 ${remMins} 分` : `${hrs}h ${remMins}m`;
    }
    return lang === 'zh-CN' ? `${hrs} 小时` : `${hrs}h`;
  }
  const days = Math.floor(hrs / 24);
  return lang === 'zh-CN' ? `${days} 天` : `${days}d`;
}
