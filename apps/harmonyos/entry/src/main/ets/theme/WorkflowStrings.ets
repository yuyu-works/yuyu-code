// Complete bilingual (English / Simplified Chinese) copy and display helpers
// for Workflow Tasks, Interactive Flowchart, Deliverables, Document Review,
// Workflow Library & Approved Snapshot Diff (iOS PR #88), Worktree & Workflow
// NewSession pickers, AgentGuide, and OverviewDetail.
// Ported 1:1 from Kettu for iOS TaskWords.swift, WorkflowParts.swift,
// WorkflowPage.swift, WorktreeSheet.swift, WorkflowSheet.swift, AgentGuide.swift,
// and OverviewDetail.swift.

import type {
  BlockedReason,
  StuckReason,
  TaskStepSummary,
  TaskSummary,
  TaskViewSummary,
  WorkflowApproval,
  WorkflowDefinition,
  WorkflowGroupKind,
  WorkflowPace,
  WorkflowSource,
} from '@yuyu/kit';
import {
  workflowStepDisplayName,
  workflowStepName,
} from '@yuyu/kit';
import type { AppLanguage } from './Strings';
import { pad2 } from './RoutineStrings';

export interface WorkflowCopy {
  // Task Screen & Flowchart
  viewFlowchart: string;
  viewTimeline: string;
  panelFiles: string;
  panelChanges: string;
  panelDocuments: string;
  originConversation: string;
  requirementTitle: string;
  showMore: string;
  showLess: string;
  notePlaceholder: string;
  sendNote: string;
  noteWillDeliver: string;
  // Task menu
  pinTask: string;
  unpinTask: string;
  markUnread: string;
  markRead: string;
  renameTask: string;
  archiveTask: string;
  unarchiveTask: string;
  cancelTask: string;
  stopWorkflowMenu: string;
  deleteTask: string;
  cancelTaskConfirm: string;
  stopWorkflowConfirmTitle: string;
  stopWorkflowConfirmTitleFallback: string;
  stopWorkflowConfirmBodyWithStep: string;
  stopWorkflowKeepRunning: string;
  deleteTaskConfirm: string;
  // Step hold bar & origin conversation workflow row
  holdStoppedPrompt: string;
  holdTalkingPrompt: string;
  holdWorkflowStoppedPrompt: string;
  holdKeepGoing: string;
  holdBackToOrigin: string;
  originWorkflowTitle: string;
  originWorkflowStoppedTitle: string;
  originRunningDetail: string;
  originHeldDetail: string;
  originFinishedSteps: string;
  originNoStepsFinished: string;
  originViewChanges: string;
  saveWorkflow: string;
  publishWorkflow: string;
  workflowSaved: string;
  // Task states & statuses
  statusRunning: string;
  statusWaiting: string;
  statusDone: string;
  statusCancelled: string;
  statusFailed: string;
  statusPending: string;
  statusSkipped: string;
  statusPicking: string;
  // Task dock & actions
  reviewApprove: string;
  reviewSendBack: string;
  reviewNotePlaceholder: string;
  reviewOpenDocument: string;
  personRespond: string;
  personNotePlaceholder: string;
  askingOpenSession: string;
  askingDetail: string;
  blockedRetry: string;
  blockedNotePlaceholder: string;
  stuckRetry: string;
  stuckCancel: string;
  stuckDetail: string;
  stuckHeading: string;
  stuckNotePlaceholder: string;
  stuckOpenSession: string;
  stuckReplyInstead: string;
  stuckBackToCard: string;
  endMergeOpen: string;
  endMergeDetail: string;
  // Task deliverables & delivery card
  deliverablesTitle: string;
  deliverablePullRequest: string;
  deliverableDocument: string;
  deliverableFile: string;
  deliverableLink: string;
  deliveryOpenTask: string;
  deliverySaveWorkflow: string;
  deliveryCompleted: string;
  deliveryCancelled: string;
  deliveryDropped: string;
  // Task document screen
  documentCompare: string;
  documentVersionLabel: string;
  documentCommentsTitle: string;
  documentNoComments: string;
  documentResolved: string;
  documentOpenComments: string;
  documentDiffTitle: string;
  documentNoChanges: string;
  reviewVersionCompare: string;
  reviewVersionOnly: string;
  commentsSendOne: string;
  commentsSendMany: string;
  writtenByAgent: string;
  youPrefix: string;
  sentBackLabel: string;
  // Step pick sheet
  pickStepTitle: string;
  pickAuto: string;
  pickAutoDetail: string;
  pickEffort: string;
  pickDefault: string;
  pickPinEveryTask: string;
  pickPinEveryTaskHint: string;
  pickConflictReviewer: string;
  pickQuotaWarn: string;
  pickClearPin: string;
  // Workflow Library & Detail (PR #88)
  workflowsTitle: string;
  workflowsSearchPlaceholder: string;
  workflowsEmptyTitle: string;
  workflowsEmptyDetail: string;
  workflowsAdd: string;
  workflowsAddTitle: string;
  workflowsAddUrlTab: string;
  workflowsAddYamlTab: string;
  workflowsUrlPlaceholder: string;
  workflowsFileNamePlaceholder: string;
  workflowsYamlPlaceholder: string;
  workflowsAddSubmit: string;
  sourceOfficial: string;
  sourceCommunity: string;
  sourceAdded: string;
  sourceMine: string;
  approvalNeedsApproval: string;
  approvalChanged: string;
  approvalApproved: string;
  approvalBuiltin: string;
  approvalChangedBannerTitle: string;
  approvalChangedBannerBody: string;
  approvalNewBannerTitle: string;
  approvalNewBannerBody: string;
  workflowViewChanges: string;
  workflowViewFile: string;
  workflowTabChanges: string;
  workflowTabFullFile: string;
  workflowApprove: string;
  workflowApproving: string;
  workflowCheckUpdate: string;
  workflowUpToDate: string;
  workflowUpdated: string;
  workflowDelete: string;
  workflowDeleteConfirm: string;
  workflowStepsSection: string;
  workflowToolsSection: string;
  workflowProblemsSection: string;
  workflowRunNow: string;
  workflowNoDiff: string;
  workflowApprovedLabel: string;
  workflowChangedLabel: string;
  // NewSession Worktree & Workflow pickers
  worktreeTitle: string;
  worktreeLocal: string;
  worktreeLocalDetail: string;
  worktreeNew: string;
  worktreeNewDetail: string;
  worktreeBasedOn: string;
  worktreeBranchName: string;
  worktreeBranchAutoPlaceholder: string;
  worktreeDirtyWarning: string;
  worktreeUnsupported: string;
  worktreeNoBranches: string;
  worktreeChipLocal: string;
  worktreeChipNew: string;
  workflowPickerTitle: string;
  workflowPickerChat: string;
  workflowPickerChatDetail: string;
  workflowPickerLibrary: string;
  workflowPaceTitle: string;
  paceQuick: string;
  paceBalanced: string;
  paceThorough: string;
  taskStepsHeading: string;
  taskStepsAuto: string;
  // AgentGuide
  agentGuideTitle: string;
  agentGuideDetail: string;
  agentGuideInstall: string;
  agentGuideInstalling: string;
  agentGuideInstalled: string;
  agentGuideRedetect: string;
  agentGuideRedetecting: string;
  agentGuideNoneFound: string;
  // Overview & OverviewDetail
  overviewTitle: string;
  overviewEmpty: string;
  overviewSectionNeeds: string;
  overviewSectionRunning: string;
  overviewSectionDone: string;
  overviewToTake: string;
  overviewSteps: string;
  overviewSubsessions: string;
  overviewOpenTask: string;
  overviewOpenSession: string;
  overviewPRs: string;
  overviewArtifacts: string;
  overviewPlan: string;
  // Common
  save: string;
  cancel: string;
  done: string;
  close: string;
  retry: string;
  copy: string;
  copied: string;
  open: string;
  offline: string;
}

const EN_WORKFLOW: WorkflowCopy = {
  viewFlowchart: 'Flowchart',
  viewTimeline: 'Timeline',
  panelFiles: 'Files',
  panelChanges: 'Changes',
  panelDocuments: 'Documents',
  originConversation: 'Started from conversation',
  requirementTitle: 'Requirement',
  showMore: 'Show more',
  showLess: 'Show less',
  notePlaceholder: 'Add a note for the next step…',
  sendNote: 'Send',
  noteWillDeliver: 'Included in upcoming step context',
  pinTask: 'Pin',
  unpinTask: 'Unpin',
  markUnread: 'Mark unread',
  markRead: 'Mark read',
  renameTask: 'Rename',
  archiveTask: 'Archive',
  unarchiveTask: 'Unarchive',
  cancelTask: 'Stop workflow',
  stopWorkflowMenu: 'Stop workflow…',
  deleteTask: 'Delete task',
  cancelTaskConfirm: 'The running step stops, and the steps after it are not done. The changed files and every step\'s session stay.',
  stopWorkflowConfirmTitle: 'Stop workflow “{title}”?',
  stopWorkflowConfirmTitleFallback: 'Stop workflow?',
  stopWorkflowConfirmBodyWithStep: '“{step}” stops, and the steps after it are not done. The changed files and every step\'s session stay.',
  stopWorkflowKeepRunning: 'Keep running',
  deleteTaskConfirm: 'Delete this task and its workflow record? Step sessions stay in history.',
  holdStoppedPrompt: 'Stop the whole workflow too?',
  holdTalkingPrompt: '“{step}” is waiting for you',
  holdWorkflowStoppedPrompt: 'Workflow stopped',
  holdKeepGoing: 'Keep going',
  holdBackToOrigin: 'Back to the conversation',
  originWorkflowTitle: 'Workflow',
  originWorkflowStoppedTitle: 'Workflow stopped',
  originRunningDetail: 'On step {n} of {total}: {step}',
  originHeldDetail: 'Step {n}, “{step}”, has stopped',
  originFinishedSteps: 'Finished {steps}',
  originNoStepsFinished: 'No steps finished',
  originViewChanges: 'View changes',
  saveWorkflow: 'Save workflow',
  publishWorkflow: 'Publish workflow',
  workflowSaved: 'Saved to your workflows',
  statusRunning: 'Running',
  statusWaiting: 'Needs you',
  statusDone: 'Done',
  statusCancelled: 'Stopped',
  statusFailed: 'Failed',
  statusPending: 'Up next',
  statusSkipped: 'Skipped',
  statusPicking: 'Picking agent…',
  reviewApprove: 'Approve',
  reviewSendBack: 'Send back',
  reviewNotePlaceholder: 'Optional note or requested changes…',
  reviewOpenDocument: 'Read document',
  personRespond: 'Continue',
  personNotePlaceholder: 'Add a note for the next step…',
  askingOpenSession: 'Answer in session',
  askingDetail: 'This step is waiting for your approval or answer inside its session.',
  blockedRetry: 'Retry step',
  blockedNotePlaceholder: 'Optional note for retry…',
  stuckRetry: 'Retry',
  stuckCancel: 'Stop workflow',
  stuckDetail: 'The step stopped unexpectedly and needs your decision.',
  stuckHeading: '{step} is stuck',
  stuckNotePlaceholder: 'Note for this step\'s agent (optional)',
  stuckOpenSession: 'Open session',
  stuckReplyInstead: 'Reply instead',
  stuckBackToCard: 'Show step issue',
  endMergeOpen: 'Open session',
  endMergeDetail: 'Finish merging changes in the task session.',
  deliverablesTitle: 'Deliverables',
  deliverablePullRequest: 'Pull request',
  deliverableDocument: 'Document',
  deliverableFile: 'File',
  deliverableLink: 'Link',
  deliveryOpenTask: 'Open task',
  deliverySaveWorkflow: 'Save workflow',
  deliveryCompleted: 'Task completed',
  deliveryCancelled: 'Workflow stopped',
  deliveryDropped: 'Task dropped',
  documentCompare: 'Compare',
  documentVersionLabel: 'v',
  documentCommentsTitle: 'Comments',
  documentNoComments: 'No comments yet',
  documentResolved: 'Resolved',
  documentOpenComments: 'Open',
  documentDiffTitle: 'Version changes',
  documentNoChanges: 'No line changes between these versions.',
  reviewVersionCompare: 'Version {v} · Compare with version {prev}',
  reviewVersionOnly: 'Version {v}',
  commentsSendOne: 'Send 1 open comment to',
  commentsSendMany: 'Send {n} open comments to',
  writtenByAgent: 'Written by {agent}',
  youPrefix: 'You',
  sentBackLabel: 'Sent back',
  pickStepTitle: 'Choose agent',
  pickAuto: 'Auto',
  pickAutoDetail: 'Let Yuyu Code pick the best available agent and model for this step.',
  pickEffort: 'Effort',
  pickDefault: 'Default',
  pickPinEveryTask: 'Use for every task',
  pickPinEveryTaskHint: 'Save this choice as the default pin on the workflow.',
  pickConflictReviewer: 'Same agent as reviewed step',
  pickQuotaWarn: 'Plan quota near limit',
  pickClearPin: 'Reset to Auto',
  workflowsTitle: 'Workflows',
  workflowsSearchPlaceholder: 'Search workflows',
  workflowsEmptyTitle: 'No workflows on this computer',
  workflowsEmptyDetail: 'Add a workflow from a GitHub URL or YAML file to run multi-step agent pipelines.',
  workflowsAdd: 'Add workflow',
  workflowsAddTitle: 'Add workflow',
  workflowsAddUrlTab: 'GitHub URL',
  workflowsAddYamlTab: 'YAML',
  workflowsUrlPlaceholder: 'https://github.com/owner/repo/blob/main/workflow.yaml',
  workflowsFileNamePlaceholder: 'my-workflow.yaml',
  workflowsYamlPlaceholder: 'name: My Workflow\nsteps:\n  - id: plan\n    name: Plan\n',
  workflowsAddSubmit: 'Add',
  sourceOfficial: 'Official',
  sourceCommunity: 'Community',
  sourceAdded: 'Added',
  sourceMine: 'Yours',
  approvalNeedsApproval: 'Needs approval',
  approvalChanged: 'Changed since approval',
  approvalApproved: 'Approved',
  approvalBuiltin: 'Built-in',
  approvalChangedBannerTitle: 'Workflow changed after approval',
  approvalChangedBannerBody: 'Review the diff against your last approved version before running.',
  approvalNewBannerTitle: 'Review before running',
  approvalNewBannerBody: 'This workflow has not been approved on this computer yet.',
  workflowViewChanges: 'View changes',
  workflowViewFile: 'View YAML',
  workflowTabChanges: 'Changes',
  workflowTabFullFile: 'Full file',
  workflowApprove: 'Approve',
  workflowApproving: 'Approving…',
  workflowCheckUpdate: 'Check for update',
  workflowUpToDate: 'Already up to date',
  workflowUpdated: 'Updated from source',
  workflowDelete: 'Remove',
  workflowDeleteConfirm: 'Remove this workflow from the computer?',
  workflowStepsSection: 'Steps',
  workflowToolsSection: 'Tools used',
  workflowProblemsSection: 'Problems',
  workflowRunNow: 'Start task',
  workflowNoDiff: 'No textual differences from the approved snapshot.',
  workflowApprovedLabel: 'Approved',
  workflowChangedLabel: 'Changed',
  worktreeTitle: 'Working copy',
  worktreeLocal: 'Local folder',
  worktreeLocalDetail: 'Work directly in the current project checkout.',
  worktreeNew: 'New worktree',
  worktreeNewDetail: 'Isolate changes on a new git branch and worktree.',
  worktreeBasedOn: 'Based on',
  worktreeBranchName: 'Branch name',
  worktreeBranchAutoPlaceholder: 'Auto-generated from task',
  worktreeDirtyWarning: 'Uncommitted changes stay in your local folder and will not be copied into the new worktree.',
  worktreeUnsupported: 'Select a git project to create a worktree.',
  worktreeNoBranches: 'No branches found',
  worktreeChipLocal: 'Local',
  worktreeChipNew: 'Worktree',
  workflowPickerTitle: 'Start as',
  workflowPickerChat: 'Chat session',
  workflowPickerChatDetail: 'One conversation with a single agent.',
  workflowPickerLibrary: 'Manage workflows',
  workflowPaceTitle: 'Pace',
  paceQuick: 'Quick',
  paceBalanced: 'Balanced',
  paceThorough: 'Thorough',
  taskStepsHeading: 'Who does each step',
  taskStepsAuto: 'Auto',
  agentGuideTitle: 'Set up an agent on this computer',
  agentGuideDetail: 'Install a supported coding agent CLI so Yuyu Code can start sessions here.',
  agentGuideInstall: 'Install',
  agentGuideInstalling: 'Installing…',
  agentGuideInstalled: 'Installed',
  agentGuideRedetect: 'Re-detect',
  agentGuideRedetecting: 'Detecting…',
  agentGuideNoneFound: 'No agents detected yet',
  overviewTitle: 'Overview',
  overviewEmpty: 'Everything is quiet right now.',
  overviewSectionNeeds: 'Needs you',
  overviewSectionRunning: 'Working',
  overviewSectionDone: 'Ready to review',
  overviewToTake: 'To take',
  overviewSteps: 'Steps',
  overviewSubsessions: 'Sub-sessions',
  overviewOpenTask: 'Open task',
  overviewOpenSession: 'Open session',
  overviewPRs: 'Pull requests',
  overviewArtifacts: 'Artifacts',
  overviewPlan: 'Plan',
  save: 'Save',
  cancel: 'Cancel',
  done: 'Done',
  close: 'Close',
  retry: 'Retry',
  copy: 'Copy',
  copied: 'Copied',
  open: 'Open',
  offline: 'Offline',
};

const ZH_WORKFLOW: WorkflowCopy = {
  viewFlowchart: '流程图',
  viewTimeline: '时间线',
  panelFiles: '文件',
  panelChanges: '变更',
  panelDocuments: '文档',
  originConversation: '来自原会话',
  requirementTitle: '任务需求',
  showMore: '展开',
  showLess: '收起',
  notePlaceholder: '给下一步补充说明…',
  sendNote: '发送',
  noteWillDeliver: '将注入后续步骤上下文',
  pinTask: '置顶',
  unpinTask: '取消置顶',
  markUnread: '标为未读',
  markRead: '标为已读',
  renameTask: '重命名',
  archiveTask: '归档',
  unarchiveTask: '取消归档',
  cancelTask: '停止工作流',
  stopWorkflowMenu: '停止工作流…',
  deleteTask: '删除任务',
  cancelTaskConfirm: '正在做的步骤会停下，后面的步骤不再做。改好的文件和每一步的会话都留着。',
  stopWorkflowConfirmTitle: '停止工作流「{title}」？',
  stopWorkflowConfirmTitleFallback: '停止工作流？',
  stopWorkflowConfirmBodyWithStep: '正在做的「{step}」会停下，后面的步骤不再做。改好的文件和每一步的会话都留着。',
  stopWorkflowKeepRunning: '继续做',
  deleteTaskConfirm: '删除该任务及其编排记录？已运行的步骤会话会留在历史中。',
  holdStoppedPrompt: '整个工作流也停吗？',
  holdTalkingPrompt: '「{step}」在等你',
  holdWorkflowStoppedPrompt: '工作流已停止',
  holdKeepGoing: '接着做',
  holdBackToOrigin: '回到原来的对话',
  originWorkflowTitle: '工作流',
  originWorkflowStoppedTitle: '工作流已停止',
  originRunningDetail: '正在做第 {n} 步，共 {total} 步：{step}',
  originHeldDetail: '第 {n} 步「{step}」已停下',
  originFinishedSteps: '做完了{steps}',
  originNoStepsFinished: '还没有完成步骤',
  originViewChanges: '看改动',
  saveWorkflow: '保存工作流',
  publishWorkflow: '发布工作流',
  workflowSaved: '已保存到你的工作流',
  statusRunning: '运行中',
  statusWaiting: '需要你',
  statusDone: '已完成',
  statusCancelled: '已停止',
  statusFailed: '失败',
  statusPending: '等待执行',
  statusSkipped: '已跳过',
  statusPicking: '正在选派智能体…',
  reviewApprove: '批准继续',
  reviewSendBack: '打回修改',
  reviewNotePlaceholder: '可选：补充评审意见或修改要求…',
  reviewOpenDocument: '查看文档',
  personRespond: '继续',
  personNotePlaceholder: '补充给下一步的说明…',
  askingOpenSession: '前往会话回复',
  askingDetail: '当前步骤正在会话中等待你的授权或回答。',
  blockedRetry: '重试步骤',
  blockedNotePlaceholder: '可选：补充重试说明…',
  stuckRetry: '重试',
  stuckCancel: '停止工作流',
  stuckDetail: '该步骤意外中止，等待你的处理。',
  stuckHeading: '{step} 卡住了',
  stuckNotePlaceholder: '给这一步智能体的说明（可选）',
  stuckOpenSession: '打开会话',
  stuckReplyInstead: '去回复',
  stuckBackToCard: '查看步骤状态',
  endMergeOpen: '打开会话',
  endMergeDetail: '在任务会话中完成最终合入。',
  deliverablesTitle: '交付物',
  deliverablePullRequest: 'Pull Request',
  deliverableDocument: '文档',
  deliverableFile: '文件',
  deliverableLink: '链接',
  deliveryOpenTask: '打开任务',
  deliverySaveWorkflow: '保存工作流',
  deliveryCompleted: '任务已完成',
  deliveryCancelled: '工作流已停止',
  deliveryDropped: '任务已放弃',
  documentCompare: '对比版本',
  documentVersionLabel: 'v',
  documentCommentsTitle: '评论',
  documentNoComments: '暂无评论',
  documentResolved: '已解决',
  documentOpenComments: '未解决',
  documentDiffTitle: '版本对比',
  documentNoChanges: '两个版本之间没有行级差异。',
  reviewVersionCompare: '第 {v} 版 · 与第 {prev} 版对比',
  reviewVersionOnly: '第 {v} 版',
  commentsSendOne: '将 1 条未解决评论发送给',
  commentsSendMany: '将 {n} 条未解决评论发送给',
  writtenByAgent: '由 {agent} 编写',
  youPrefix: '你',
  sentBackLabel: '已打回',
  pickStepTitle: '选择执行智能体',
  pickAuto: '自动分配',
  pickAutoDetail: '由鱼鱼 Code 为该步骤自动选择最合适的智能体与模型。',
  pickEffort: '思考强度',
  pickDefault: '默认',
  pickPinEveryTask: '应用到所有任务',
  pickPinEveryTaskHint: '将该选择保存为该工作流步骤的默认指派。',
  pickConflictReviewer: '与被评审步骤使用同一智能体',
  pickQuotaWarn: '套餐额度接近上限',
  pickClearPin: '恢复自动',
  workflowsTitle: '工作流',
  workflowsSearchPlaceholder: '搜索工作流',
  workflowsEmptyTitle: '该电脑暂无工作流',
  workflowsEmptyDetail: '通过 GitHub 链接或 YAML 文件添加工作流，编排多步骤智能体任务。',
  workflowsAdd: '添加工作流',
  workflowsAddTitle: '添加工作流',
  workflowsAddUrlTab: 'GitHub 链接',
  workflowsAddYamlTab: 'YAML 文件',
  workflowsUrlPlaceholder: 'https://github.com/owner/repo/blob/main/workflow.yaml',
  workflowsFileNamePlaceholder: 'my-workflow.yaml',
  workflowsYamlPlaceholder: 'name: 我的工作流\nsteps:\n  - id: plan\n    name: 规划\n',
  workflowsAddSubmit: '添加',
  sourceOfficial: '官方',
  sourceCommunity: '社区',
  sourceAdded: '已添加',
  sourceMine: '我的',
  approvalNeedsApproval: '待批准',
  approvalChanged: '批准后已变更',
  approvalApproved: '已批准',
  approvalBuiltin: '内置',
  approvalChangedBannerTitle: '工作流在批准后发生变更',
  approvalChangedBannerBody: '运行前请先对照上次批准版本审阅变更差异。',
  approvalNewBannerTitle: '运行前需要批准',
  approvalNewBannerBody: '该工作流尚未在此电脑上获得批准。',
  workflowViewChanges: '查看变更',
  workflowViewFile: '查看 YAML',
  workflowTabChanges: '变更对比',
  workflowTabFullFile: '完整文件',
  workflowApprove: '批准',
  workflowApproving: '批准中…',
  workflowCheckUpdate: '检查更新',
  workflowUpToDate: '已是最新版本',
  workflowUpdated: '已拉取最新变更',
  workflowDelete: '移除',
  workflowDeleteConfirm: '确定从该电脑移除此工作流？',
  workflowStepsSection: '步骤',
  workflowToolsSection: '涉及工具',
  workflowProblemsSection: '问题',
  workflowRunNow: '发起任务',
  workflowNoDiff: '与上次批准快照无文本差异。',
  workflowApprovedLabel: '批准于',
  workflowChangedLabel: '变更于',
  worktreeTitle: '工作目录',
  worktreeLocal: '本地目录',
  worktreeLocalDetail: '直接在当前项目工作区中修改。',
  worktreeNew: '新建 Worktree',
  worktreeNewDetail: '在独立 Git 分支与工作树中隔离开发。',
  worktreeBasedOn: '基于分支',
  worktreeBranchName: '分支名称',
  worktreeBranchAutoPlaceholder: '按任务内容自动生成',
  worktreeDirtyWarning: '本地未提交改动会保留在原目录，不会复制到新的 Worktree。',
  worktreeUnsupported: '请先选择 Git 项目以创建 Worktree。',
  worktreeNoBranches: '未找到分支',
  worktreeChipLocal: '本地',
  worktreeChipNew: '新工作树',
  workflowPickerTitle: '启动方式',
  workflowPickerChat: '普通对话',
  workflowPickerChatDetail: '与单个智能体进行单线对话。',
  workflowPickerLibrary: '管理工作流',
  workflowPaceTitle: '执行节奏',
  paceQuick: '快速',
  paceBalanced: '均衡',
  paceThorough: '深入',
  taskStepsHeading: '各步骤执行者',
  taskStepsAuto: '自动',
  agentGuideTitle: '在这台电脑上安装智能体',
  agentGuideDetail: '安装任一受支持的智能体 CLI 后，即可在此电脑发起会话。',
  agentGuideInstall: '安装',
  agentGuideInstalling: '正在安装…',
  agentGuideInstalled: '已安装',
  agentGuideRedetect: '重新检测',
  agentGuideRedetecting: '正在检测…',
  agentGuideNoneFound: '暂未检测到可用智能体',
  overviewTitle: '总览',
  overviewEmpty: '当前一切平静，没有进行中或待处理项。',
  overviewSectionNeeds: '需要你',
  overviewSectionRunning: '进行中',
  overviewSectionDone: '待查收',
  overviewToTake: '成果',
  overviewSteps: '步骤',
  overviewSubsessions: '子会话',
  overviewOpenTask: '打开任务',
  overviewOpenSession: '打开会话',
  overviewPRs: 'Pull Requests',
  overviewArtifacts: '产物',
  overviewPlan: '计划',
  save: '保存',
  cancel: '取消',
  done: '完成',
  close: '关闭',
  retry: '重试',
  copy: '复制',
  copied: '已复制',
  open: '打开',
  offline: '离线',
};

export function workflowCopy(lang: AppLanguage): WorkflowCopy {
  return lang === 'zh-CN' ? ZH_WORKFLOW : EN_WORKFLOW;
}

export function paceLabel(pace: WorkflowPace, lang: AppLanguage): string {
  const c = workflowCopy(lang);
  if (pace === 'quick') return c.paceQuick;
  if (pace === 'thorough') return c.paceThorough;
  return c.paceBalanced;
}

export function workflowGroupLabel(group: WorkflowGroupKind, lang: AppLanguage): string {
  const c = workflowCopy(lang);
  if (group === 'official') return c.sourceOfficial;
  if (group === 'community') return c.sourceCommunity;
  if (group === 'added') return c.sourceAdded;
  return c.sourceMine;
}

export function workflowSourceLabel(source: WorkflowSource, lang: AppLanguage): string {
  const c = workflowCopy(lang);
  if (source === 'official') return c.sourceOfficial;
  if (source === 'community') return c.sourceCommunity;
  if (source === 'github' || source === 'file') return c.sourceAdded;
  return c.sourceMine;
}

export function workflowApprovalLabel(approval: WorkflowApproval, lang: AppLanguage): string {
  const c = workflowCopy(lang);
  if (approval === 'changed') return c.approvalChanged;
  if (approval === 'pending') return c.approvalNeedsApproval;
  if (approval === 'official') return c.approvalBuiltin;
  return c.approvalApproved;
}

export function taskStatusLabel(status: string, lang: AppLanguage): string {
  const c = workflowCopy(lang);
  if (status === 'running' || status === 'working' || status === 'starting' || status === 'queued') return c.statusRunning;
  if (status === 'waiting' || status === 'needs_you' || status === 'reviewing' || status === 'person') return c.statusWaiting;
  if (status === 'done') return c.statusDone;
  if (status === 'cancelled' || status === 'stopped' || status === 'dropped') return c.statusCancelled;
  if (status === 'error' || status === 'failed' || status === 'stuck') return c.statusFailed;
  if (status === 'picking') return c.statusPicking;
  return c.statusPending;
}

export function blockedReasonText(reason: BlockedReason, lang: AppLanguage): string {
  if (reason.kind === 'no_agent') {
    return lang === 'zh-CN'
      ? '当前没有可用于该步骤的智能体。'
      : 'No available agent for this step.';
  }
  if (reason.kind === 'limit') {
    return lang === 'zh-CN'
      ? `智能体额度已达上限${reason.agentId !== undefined ? `（${reason.agentId}）` : ''}，等待重置或切换智能体。`
      : `Agent plan limit reached${reason.agentId !== undefined ? ` (${reason.agentId})` : ''}. Wait for reset or pick another agent.`;
  }
  if (reason.kind === 'unusable') {
    return reason.why !== undefined && reason.why.length > 0
      ? reason.why
      : (lang === 'zh-CN' ? '选定的智能体当前不可用。' : 'Selected agent is currently unavailable.');
  }
  if (reason.kind === 'no_picker') {
    return lang === 'zh-CN' ? '当前没有可用于分配步骤的智能体。' : 'No agent available to pick a runner for this step.';
  }
  if (reason.kind === 'picking') {
    return lang === 'zh-CN' ? '正在为该步骤选择智能体…' : 'Picking an agent for this step…';
  }
  return reason.why !== undefined && reason.why.length > 0
    ? reason.why
    : (lang === 'zh-CN' ? '步骤受阻。' : 'Step is blocked.');
}

export function formatExactTimestamp(ms: number, lang: AppLanguage): string {
  const dt = new Date(ms);
  const y = dt.getFullYear();
  const mo = pad2(dt.getMonth() + 1);
  const d = pad2(dt.getDate());
  const h = pad2(dt.getHours());
  const mi = pad2(dt.getMinutes());
  return lang === 'zh-CN' ? `${y}年${mo}月${d}日 ${h}:${mi}` : `${y}-${mo}-${d} ${h}:${mi}`;
}

export function formatRelativeTimestamp(ms: number, lang: AppLanguage, nowMs: number = Date.now()): string {
  const sec = Math.max(0, Math.round((nowMs - ms) / 1000));
  if (sec < 60) return lang === 'zh-CN' ? '刚刚' : 'just now';
  const min = Math.floor(sec / 60);
  if (min < 60) return lang === 'zh-CN' ? `${min} 分钟前` : `${min}m ago`;
  const hr = Math.floor(min / 60);
  if (hr < 24) return lang === 'zh-CN' ? `${hr} 小时前` : `${hr}h ago`;
  const days = Math.floor(hr / 24);
  if (days < 30) return lang === 'zh-CN' ? `${days} 天前` : `${days}d ago`;
  return formatExactTimestamp(ms, lang);
}

export function formatStepDisplayName(wf: WorkflowDefinition | undefined, stepId: string, lang: AppLanguage): string {
  if (wf === undefined) return stepId;
  return workflowStepDisplayName(wf, stepId, lang);
}

export function formatCompactDuration(ms: number, lang: AppLanguage): string {
  const totalSec = Math.max(0, Math.round(ms / 1000));
  if (totalSec < 60) return `${totalSec}s`;
  const min = Math.floor(totalSec / 60);
  const sec = totalSec % 60;
  if (min < 60) return sec > 0 ? `${min}m ${sec}s` : `${min}m`;
  const hr = Math.floor(min / 60);
  const rem = min % 60;
  return lang === 'zh-CN' ? `${hr}h ${rem}m` : `${hr}h ${rem}m`;
}

export function stuckReasonText(reason: StuckReason | undefined, detail: string | undefined, lang: AppLanguage): string {
  const extra = detail !== undefined ? detail.trim() : '';
  if (reason === 'no_report') {
    return extra.length > 0
      ? extra
      : (lang === 'zh-CN' ? '它的会话没上报就停了。' : 'Its session stopped without reporting.');
  }
  if (reason === 'send_back_limit') {
    return extra.length > 0
      ? extra
      : (lang === 'zh-CN' ? '打回次数已达上限。' : 'Sent back too many times.');
  }
  if (reason === 'session_gone') {
    return extra.length > 0
      ? extra
      : (lang === 'zh-CN' ? '这一步的会话已经不存在。' : 'This step\'s session is gone.');
  }
  if (reason === 'start_failed') {
    return extra.length > 0
      ? extra
      : (lang === 'zh-CN' ? '无法启动这一步的会话。' : 'Could not start this step\'s session.');
  }
  if (reason === 'merge_failed') {
    return extra.length > 0
      ? extra
      : (lang === 'zh-CN' ? '分支合并失败。' : 'Could not merge branches.');
  }
  if (reason === 'no_pick' || reason === 'picks_refused') {
    return extra.length > 0
      ? extra
      : (lang === 'zh-CN' ? '没能选出下一步的执行者。' : 'Could not pick an agent for the next step.');
  }
  if (extra.length > 0) return extra;
  return workflowCopy(lang).stuckDetail;
}

export function formatWorkflowStepList(names: string[], lang: AppLanguage): string {
  if (names.length === 0) return '';
  if (names.length === 1) return names[0];
  if (lang === 'zh-CN') {
    if (names.length === 2) return `${names[0]}和${names[1]}`;
    return `${names.slice(0, names.length - 1).join('、')}和${names[names.length - 1]}`;
  }
  if (names.length === 2) return `${names[0]} and ${names[1]}`;
  return `${names.slice(0, names.length - 1).join(', ')} and ${names[names.length - 1]}`;
}

export interface WorkflowStopPrompt {
  title: string;
  message: string;
}

export function buildWorkflowStopPrompt(
  workflowTitle: string,
  stepName: string | undefined,
  lang: AppLanguage,
): WorkflowStopPrompt {
  const c = workflowCopy(lang);
  const trimmedTitle = workflowTitle.trim();
  const title = trimmedTitle.length > 0
    ? c.stopWorkflowConfirmTitle.replace('{title}', trimmedTitle)
    : c.stopWorkflowConfirmTitleFallback;
  const trimmedStep = stepName !== undefined ? stepName.trim() : '';
  const message = trimmedStep.length > 0
    ? c.stopWorkflowConfirmBodyWithStep.replace('{step}', trimmedStep)
    : c.cancelTaskConfirm;
  return { title, message };
}

export function workflowStopPromptFromTask(
  task: TaskSummary,
  view: TaskViewSummary | undefined,
  lang: AppLanguage,
  preferredStepId?: string,
): WorkflowStopPrompt {
  const locale = lang === 'zh-CN' ? 'zh-CN' : 'en';
  let step: TaskStepSummary | undefined = undefined;
  if (preferredStepId !== undefined && preferredStepId.length > 0) {
    step = task.steps.find((s: TaskStepSummary): boolean => s.id === preferredStepId);
  }
  if (step === undefined) {
    step = task.steps.find((s: TaskStepSummary): boolean =>
      s.state === 'running' || s.heldByUser !== undefined || s.state === 'needs_you' || s.state === 'error');
  }
  if (step === undefined) {
    step = task.steps.find((s: TaskStepSummary): boolean => s.state === 'waiting');
  }
  let stepName: string | undefined = undefined;
  if (step !== undefined) {
    stepName = workflowStepName(view, step, locale);
  } else if (preferredStepId !== undefined && preferredStepId.length > 0) {
    stepName = view?.fullWorkflow !== undefined
      ? workflowStepDisplayName(view.fullWorkflow, preferredStepId, locale)
      : preferredStepId;
  } else if (view !== undefined) {
    const fullRounds = view.fullRounds ?? [];
    for (let i = fullRounds.length - 1; i >= 0; i--) {
      if (fullRounds[i].state !== 'done' && fullRounds[i].state !== 'stopped') {
        stepName = view.fullWorkflow !== undefined
          ? workflowStepDisplayName(view.fullWorkflow, fullRounds[i].stepId, locale)
          : fullRounds[i].stepId;
        break;
      }
    }
  }
  return buildWorkflowStopPrompt(task.title, stepName, lang);
}
