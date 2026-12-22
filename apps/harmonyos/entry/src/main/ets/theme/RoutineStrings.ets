// Complete bilingual (English / Simplified Chinese) copy and formatting helpers
// for Kettu Routines, RoutineChangeCards (iOS PR #95), ScheduleEditor, RoutinePage,
// NewRoutinePage, and RoutineRunBanner.
// Ported 1:1 from Kettu for iOS RoutineFormat.swift, RoutineChangeCards.swift,
// RoutineForm.swift, ScheduleEditor.swift, RoutineRows.swift, RoutinesEmpty.swift.

import {
  nextScheduleRuns,
  routineRowStatus,
  scheduleProblem,
} from '@yuyu/kit';
import type {
  PermissionScope,
  PermissionScopeLevel,
  Routine,
  RoutineChangeAction,
  RoutineChangeEntry,
  RoutineRun,
  RoutineSchedule,
  ScheduledRun,
  ScheduleProblem,
} from '@yuyu/kit';
import type { AppLanguage } from './Strings';

export interface RoutineCopy {
  routinesTitle: string;
  newRoutine: string;
  newRoutineTitle: string;
  create: string;
  creating: string;
  save: string;
  cancel: string;
  done: string;
  delete: string;
  deleting: string;
  runNow: string;
  starting: string;
  stopRun: string;
  openRun: string;
  openSession: string;
  viewInRoutines: string;
  openRoutine: string;
  duplicate: string;
  copySuffix: string;
  rename: string;
  turnOn: string;
  turnOff: string;
  sectionOn: string;
  sectionOff: string;
  noComputerTitle: string;
  noComputerDetail: string;
  emptyHeadline: string;
  emptyDetail: string;
  emptyTemplateHeading: string;
  emptyAction: string;
  filterAll: string;
  // Form & detail labels
  sectionBasics: string;
  sectionPrompt: string;
  sectionSchedule: string;
  sectionWhere: string;
  sectionPermissions: string;
  sectionLimits: string;
  sectionRuns: string;
  fieldName: string;
  fieldNamePlaceholder: string;
  fieldPromptPlaceholder: string;
  fieldComputer: string;
  fieldProject: string;
  fieldNoProject: string;
  fieldAgent: string;
  fieldModel: string;
  fieldEffort: string;
  fieldDefault: string;
  fieldScope: string;
  fieldWebAccess: string;
  fieldWebAccessHint: string;
  fullAccess: string;
  fullAccessDetail: string;
  fullAccessWarning: string;
  fullAccessLimits: string;
  fullAccessQuestion: string;
  allowFullAccess: string;
  fieldTimeLimit: string;
  fieldEnabled: string;
  fieldSchedule: string;
  // Schedule kinds
  schedOnce: string;
  schedDaily: string;
  schedWeekly: string;
  schedEvery: string;
  schedCron: string;
  schedDate: string;
  schedTime: string;
  schedDays: string;
  schedEveryAmount: string;
  schedEveryMinutes: string;
  schedEveryHours: string;
  schedEveryDays: string;
  schedCronPlaceholder: string;
  schedCronHelp: string;
  schedNextRuns: string;
  schedNoUpcoming: string;
  schedHostNote: string;
  schedEditTitle: string;
  // Run history
  runsEmpty: string;
  runsEmptyHint: string;
  runsLoadOlder: string;
  runsLoadingOlder: string;
  runBannerManual: string;
  runBannerScheduled: string;
  runTriggerManual: string;
  runTriggerSchedule: string;
  runTriggerCatchUp: string;
  runNextScheduled: string;
  runFinishedNoAnswer: string;
  runTimedOutReason: string;
  runStatusQueued: string;
  runStatusStarting: string;
  runStatusRunning: string;
  runStatusWaiting: string;
  runStatusDone: string;
  runStatusFailed: string;
  runStatusTimedOut: string;
  runStatusCancelled: string;
  runStatusInterrupted: string;
  runStatusSkipped: string;
  // Additional g9-pages parity labels
  reload: string;
  renameEllipsis: string;
  renameRoutineTitle: string;
  deleteEllipsis: string;
  nameOptionalPlaceholder: string;
  promptFootnote: string;
  newPromptFootnote: string;
  schedEveryEllipsis: string;
  schedCountedFrom: string;
  schedRunsOnce: string;
  schedNextThreeRuns: string;
  schedUnknownKind: string;
  schedNotSavedPrefix: string;
  // Delete confirmation
  deleteConfirmTitle: string;
  deleteConfirmBody: string;
  // Routine change approval cards (PR #95)
  rcCreateHeading: string;
  rcUpdateHeading: string;
  rcDeleteHeading: string;
  rcRunHeading: string;
  rcConfirmCreate: string;
  rcConfirmUpdate: string;
  rcConfirmDelete: string;
  rcConfirmRun: string;
  rcDecline: string;
  rcFullAccessBadge: string;
  rcFullAccessNotice: string;
  rcPromptLabel: string;
  rcPromptShowMore: string;
  rcPromptShowLess: string;
  rcAllowSubsessions: string;
  rcYes: string;
  rcNo: string;
  rcSettledCreated: string;
  rcSettledUpdated: string;
  rcSettledDeleted: string;
  rcSettledStarted: string;
  rcSettledDeclined: string;
  rcSettledExpired: string;
  rcSettledEnded: string;
  rcSettledFailed: string;
  rcDeleteSessionsZero: string;
  rcRunNote: string;
  // Routine needs
  needWaitingSubtitle: string;
  offlineNote: string;
  pausedUsageNote: string;
  problemBannerTitle: string;
}

const EN_ROUTINE: RoutineCopy = {
  routinesTitle: 'Routines',
  newRoutine: 'New routine',
  newRoutineTitle: 'New routine',
  create: 'Create',
  creating: 'Creating…',
  save: 'Save',
  cancel: 'Cancel',
  done: 'Done',
  delete: 'Delete',
  deleting: 'Deleting…',
  runNow: 'Run now',
  starting: 'Starting…',
  stopRun: 'Stop run',
  openRun: 'Open run',
  openSession: 'Open session',
  viewInRoutines: 'View in Routines',
  openRoutine: 'Open routine',
  duplicate: 'Duplicate',
  copySuffix: 'copy',
  rename: 'Rename',
  turnOn: 'Turn on',
  turnOff: 'Turn off',
  sectionOn: 'On',
  sectionOff: 'Off',
  noComputerTitle: 'Connect a computer',
  noComputerDetail: 'Routines run on your paired Mac, Linux, or Windows computer while Yuyu Code is running there.',
  emptyHeadline: 'Set up your first routine',
  emptyDetail: 'Run an agent automatically on a schedule — digest PRs, check dependencies, or triage issues while you focus.',
  emptyTemplateHeading: 'Start from an example',
  emptyAction: 'New routine',
  filterAll: 'All computers',
  sectionBasics: 'Name',
  sectionPrompt: 'Prompt',
  sectionSchedule: 'Schedule',
  sectionWhere: 'Where it runs',
  sectionPermissions: 'Permissions',
  sectionLimits: 'Time limit',
  sectionRuns: 'Recent runs',
  fieldName: 'Name',
  fieldNamePlaceholder: 'e.g. Morning PR digest',
  fieldPromptPlaceholder: 'What should the agent do each time this routine runs?',
  fieldComputer: 'Computer',
  fieldProject: 'Project',
  fieldNoProject: 'No project',
  fieldAgent: 'Agent',
  fieldModel: 'Model',
  fieldEffort: 'Effort',
  fieldDefault: 'Default',
  fieldScope: 'Access',
  fieldWebAccess: 'Web access',
  fieldWebAccessHint: 'Allow fetching web pages and searching online.',
  fullAccess: 'Full access',
  fullAccessDetail: 'Allow edits, commands and reads outside the project without asking where the Bot has Full access.',
  fullAccessWarning: 'Scheduled runs and Run now can use Full access. Requests that require your approval still wait for you.',
  fullAccessLimits: 'Each project session uses the lower of this Routine’s permissions and the Bot’s grant for that target. The Bot’s own workspace is limited to editing and running commands.',
  fullAccessQuestion: 'Grant Full access?',
  allowFullAccess: 'Allow Full access',
  fieldTimeLimit: 'Stop after',
  fieldEnabled: 'Enabled',
  fieldSchedule: 'Schedule',
  schedOnce: 'Once',
  schedDaily: 'Daily',
  schedWeekly: 'Weekly',
  schedEvery: 'Every',
  schedCron: 'Cron',
  schedDate: 'Date',
  schedTime: 'Time',
  schedDays: 'Days',
  schedEveryAmount: 'Repeat every',
  schedEveryMinutes: 'Minutes',
  schedEveryHours: 'Hours',
  schedEveryDays: 'Days',
  schedCronPlaceholder: '0 9 * * 1-5',
  schedCronHelp: '5 fields: minute hour day month weekday (or @daily, @hourly, @weekly)',
  schedNextRuns: 'Next runs',
  schedNoUpcoming: 'No upcoming runs',
  schedHostNote: 'Runs on the computer\'s local clock while Yuyu Code is open there.',
  schedEditTitle: 'Schedule',
  runsEmpty: 'No runs yet',
  runsEmptyHint: 'No runs yet. Run now tries it.',
  runsLoadOlder: 'Load earlier runs',
  runsLoadingOlder: 'Loading earlier runs…',
  runBannerManual: 'Manual run',
  runBannerScheduled: 'Scheduled run',
  runTriggerManual: 'Run now',
  runTriggerSchedule: 'Scheduled',
  runTriggerCatchUp: 'Catch-up',
  runNextScheduled: 'Next · Scheduled',
  runFinishedNoAnswer: 'Finished with no answer.',
  runTimedOutReason: 'it reached its time limit',
  runStatusQueued: 'Queued',
  runStatusStarting: 'Starting',
  runStatusRunning: 'Running',
  runStatusWaiting: 'Waiting for you',
  runStatusDone: 'Done',
  runStatusFailed: 'Failed',
  runStatusTimedOut: 'Timed out',
  runStatusCancelled: 'Cancelled',
  runStatusInterrupted: 'Interrupted',
  runStatusSkipped: 'Skipped',
  reload: 'Reload',
  renameEllipsis: 'Rename…',
  renameRoutineTitle: 'Rename the routine',
  deleteEllipsis: 'Delete…',
  nameOptionalPlaceholder: 'Name (optional)',
  promptFootnote: 'Sent as written each time the routine runs.',
  newPromptFootnote: 'Sent as written each time the routine runs. Without a name, the routine is named from its prompt.',
  schedEveryEllipsis: 'Every…',
  schedCountedFrom: 'Counted from',
  schedRunsOnce: 'Runs once',
  schedNextThreeRuns: 'Next three runs',
  schedUnknownKind: "This schedule's kind is newer than the app.",
  schedNotSavedPrefix: 'Not saved. The routine still runs on its last valid schedule:',
  deleteConfirmTitle: 'Delete routine?',
  deleteConfirmBody: 'Its run sessions are deleted with it.',
  rcCreateHeading: 'Create routine',
  rcUpdateHeading: 'Update routine',
  rcDeleteHeading: 'Delete routine',
  rcRunHeading: 'Run routine now',
  rcConfirmCreate: 'Create routine',
  rcConfirmUpdate: 'Save changes',
  rcConfirmDelete: 'Delete routine',
  rcConfirmRun: 'Run now',
  rcDecline: 'Decline',
  rcFullAccessBadge: 'Full access',
  rcFullAccessNotice: 'Runs unattended with full permissions on this computer.',
  rcPromptLabel: 'Prompt',
  rcPromptShowMore: 'Show full prompt',
  rcPromptShowLess: 'Show less',
  rcAllowSubsessions: 'Sub-sessions',
  rcYes: 'Allowed',
  rcNo: 'Off',
  rcSettledCreated: 'Routine created',
  rcSettledUpdated: 'Routine updated',
  rcSettledDeleted: 'Routine deleted',
  rcSettledStarted: 'Run started',
  rcSettledDeclined: 'Declined',
  rcSettledExpired: 'Expired',
  rcSettledEnded: 'Session ended',
  rcSettledFailed: 'Failed',
  rcDeleteSessionsZero: 'No saved run sessions.',
  rcRunNote: 'Starts a new unattended session immediately.',
  needWaitingSubtitle: 'Routine run waiting for your input',
  offlineNote: 'Computer is offline — connect it to edit or run.',
  pausedUsageNote: 'Paused until agent plan quota resets.',
  problemBannerTitle: 'Routines file problem',
};

const ZH_ROUTINE: RoutineCopy = {
  routinesTitle: '定时任务',
  newRoutine: '新建定时任务',
  newRoutineTitle: '新建定时任务',
  create: '创建',
  creating: '正在创建…',
  save: '保存',
  cancel: '取消',
  done: '完成',
  delete: '删除',
  deleting: '正在删除…',
  runNow: '立即运行',
  starting: '正在启动…',
  stopRun: '停止运行',
  openRun: '打开本次运行',
  openSession: '打开会话',
  viewInRoutines: '在定时任务中查看',
  openRoutine: '打开定时任务',
  duplicate: '复制一份',
  copySuffix: '副本',
  rename: '重命名',
  turnOn: '开启',
  turnOff: '关闭',
  sectionOn: '已开启',
  sectionOff: '已关闭',
  noComputerTitle: '请先连接电脑',
  noComputerDetail: '定时任务会在已配对的 Mac、Linux 或 Windows 电脑上自动运行。',
  emptyHeadline: '创建你的第一个定时任务',
  emptyDetail: '按计划自动运行 Agent —— 每日汇总 PR、检查依赖更新或在后台定期巡检。',
  emptyTemplateHeading: '从示例开始',
  emptyAction: '新建定时任务',
  filterAll: '全部电脑',
  sectionBasics: '名称',
  sectionPrompt: '提示词',
  sectionSchedule: '计划',
  sectionWhere: '运行位置',
  sectionPermissions: '权限',
  sectionLimits: '时长上限',
  sectionRuns: '最近运行',
  fieldName: '名称',
  fieldNamePlaceholder: '例如：每日 PR 摘要',
  fieldPromptPlaceholder: '每次触发定时任务时，Agent 应该做什么？',
  fieldComputer: '电脑',
  fieldProject: '项目',
  fieldNoProject: '不绑定项目',
  fieldAgent: '智能体',
  fieldModel: '模型',
  fieldEffort: '思考强度',
  fieldDefault: '默认',
  fieldScope: '权限范围',
  fieldWebAccess: '联网访问',
  fieldWebAccessHint: '允许抓取网页与在线检索。',
  fullAccess: '完全访问',
  fullAccessDetail: '在 Bot 获得完全访问授权的目标上，允许直接编辑、运行命令和读取项目外的文件。',
  fullAccessWarning: '定时运行和「立即运行」均可使用完全访问。需要你本人确认的请求仍会等待你审批。',
  fullAccessLimits: '每个项目会话都按本任务的权限和 Bot 对该目标的授权中较低的一档运行。Bot 自己的工作目录最高只允许编辑并运行命令。',
  fullAccessQuestion: '授予完全访问权限？',
  allowFullAccess: '允许完全访问',
  fieldTimeLimit: '超时停止',
  fieldEnabled: '已启用',
  fieldSchedule: '计划',
  schedOnce: '单次',
  schedDaily: '每天',
  schedWeekly: '每周',
  schedEvery: '间隔',
  schedCron: 'Cron',
  schedDate: '日期',
  schedTime: '时间',
  schedDays: '星期',
  schedEveryAmount: '每隔',
  schedEveryMinutes: '分钟',
  schedEveryHours: '小时',
  schedEveryDays: '天',
  schedCronPlaceholder: '0 9 * * 1-5',
  schedCronHelp: '5 段表达式：分 时 日 月 星期（支持 @daily、@hourly、@weekly）',
  schedNextRuns: '接下来运行',
  schedNoUpcoming: '暂无后续运行',
  schedHostNote: '按该电脑本地时钟运行，需保持电脑端鱼鱼 Code 处于开启状态。',
  schedEditTitle: '运行计划',
  runsEmpty: '暂无运行记录',
  runsEmptyHint: '暂无运行记录，点“立即运行”试试。',
  runsLoadOlder: '加载更早的运行',
  runsLoadingOlder: '正在加载更早的运行…',
  runBannerManual: '手动运行',
  runBannerScheduled: '定时运行',
  runTriggerManual: '立即运行',
  runTriggerSchedule: '定时',
  runTriggerCatchUp: '补跑',
  runNextScheduled: '下次 · 定时',
  runFinishedNoAnswer: '已完成，无回复内容。',
  runTimedOutReason: '已达时长上限',
  runStatusQueued: '排队中',
  runStatusStarting: '启动中',
  runStatusRunning: '运行中',
  runStatusWaiting: '等待你的确认',
  runStatusDone: '已完成',
  runStatusFailed: '失败',
  runStatusTimedOut: '已超时',
  runStatusCancelled: '已取消',
  runStatusInterrupted: '已中断',
  runStatusSkipped: '已跳过',
  reload: '重新加载',
  renameEllipsis: '重命名…',
  renameRoutineTitle: '重命名定时任务',
  deleteEllipsis: '删除…',
  nameOptionalPlaceholder: '名称（可选）',
  promptFootnote: '每次触发定时任务时将按原样发送。',
  newPromptFootnote: '每次触发定时任务时将按原样发送。未填写名称时将根据提示词自动命名。',
  schedEveryEllipsis: '每隔…',
  schedCountedFrom: '起始时刻',
  schedRunsOnce: '单次运行',
  schedNextThreeRuns: '接下来三次运行',
  schedUnknownKind: '此计划类型比当前应用版本更新。',
  schedNotSavedPrefix: '未保存。定时任务仍按上次有效计划运行：',
  deleteConfirmTitle: '删除该定时任务？',
  deleteConfirmBody: '它的历史运行会话将一并删除。',
  rcCreateHeading: '创建定时任务',
  rcUpdateHeading: '修改定时任务',
  rcDeleteHeading: '删除定时任务',
  rcRunHeading: '立即运行定时任务',
  rcConfirmCreate: '创建定时任务',
  rcConfirmUpdate: '保存修改',
  rcConfirmDelete: '删除定时任务',
  rcConfirmRun: '立即运行',
  rcDecline: '拒绝',
  rcFullAccessBadge: '完全权限',
  rcFullAccessNotice: '将在无人值守模式下以完全权限运行。',
  rcPromptLabel: '提示词',
  rcPromptShowMore: '展开完整提示词',
  rcPromptShowLess: '收起',
  rcAllowSubsessions: '子会话',
  rcYes: '允许',
  rcNo: '关闭',
  rcSettledCreated: '已创建定时任务',
  rcSettledUpdated: '已更新定时任务',
  rcSettledDeleted: '已删除定时任务',
  rcSettledStarted: '已开始运行',
  rcSettledDeclined: '已拒绝',
  rcSettledExpired: '已过期',
  rcSettledEnded: '会话已结束',
  rcSettledFailed: '执行失败',
  rcDeleteSessionsZero: '无已保存的运行会话。',
  rcRunNote: '将立即启动一次无人值守会话。',
  needWaitingSubtitle: '定时任务正在等待你的确认',
  offlineNote: '电脑已离线，请先连接后再编辑或运行。',
  pausedUsageNote: '已因 Agent 额度用尽暂停，将在重置后恢复。',
  problemBannerTitle: '定时任务配置异常',
};

export function routineCopy(lang: AppLanguage): RoutineCopy {
  return lang === 'zh-CN' ? ZH_ROUTINE : EN_ROUTINE;
}

const WEEKDAY_SHORT_EN: string[] = ['Sun', 'Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat'];
const WEEKDAY_SHORT_ZH: string[] = ['周日', '周一', '周二', '周三', '周四', '周五', '周六'];
const WEEKDAY_SINGLE_EN: string[] = ['S', 'M', 'T', 'W', 'T', 'F', 'S'];
const WEEKDAY_SINGLE_ZH: string[] = ['日', '一', '二', '三', '四', '五', '六'];

export function weekdayShortLabel(day: number, lang: AppLanguage): string {
  const idx = ((day % 7) + 7) % 7;
  return lang === 'zh-CN' ? WEEKDAY_SHORT_ZH[idx] : WEEKDAY_SHORT_EN[idx];
}

export function weekdaySingleLabel(day: number, lang: AppLanguage): string {
  const idx = ((day % 7) + 7) % 7;
  return lang === 'zh-CN' ? WEEKDAY_SINGLE_ZH[idx] : WEEKDAY_SINGLE_EN[idx];
}

export function pad2(n: number): string {
  return n < 10 ? `0${n}` : `${n}`;
}

export function formatRoutineClock(hhmm: string): string {
  const parts = hhmm.split(':');
  if (parts.length !== 2) return hhmm;
  const h = Number.parseInt(parts[0], 10);
  const m = Number.parseInt(parts[1], 10);
  if (!Number.isFinite(h) || !Number.isFinite(m)) return hhmm;
  return `${pad2(h)}:${pad2(m)}`;
}

export function formatRoutineSchedule(schedule: RoutineSchedule, lang: AppLanguage): string {
  if (schedule.kind === 'once') {
    const dt = new Date(schedule.at);
    if (!Number.isFinite(dt.getTime())) return schedule.at;
    const dateStr = `${dt.getFullYear()}-${pad2(dt.getMonth() + 1)}-${pad2(dt.getDate())} ${pad2(dt.getHours())}:${pad2(dt.getMinutes())}`;
    return lang === 'zh-CN' ? `单次 · ${dateStr}` : `Once · ${dateStr}`;
  }
  if (schedule.kind === 'every') {
    const mins = Math.max(1, schedule.minutes);
    if (mins % 1440 === 0) {
      const d = Math.round(mins / 1440);
      return lang === 'zh-CN' ? (d === 1 ? '每天' : `每 ${d} 天`) : (d === 1 ? 'Every day' : `Every ${d} days`);
    }
    if (mins % 60 === 0) {
      const h = Math.round(mins / 60);
      return lang === 'zh-CN' ? (h === 1 ? '每小时' : `每 ${h} 小时`) : (h === 1 ? 'Every hour' : `Every ${h} hours`);
    }
    return lang === 'zh-CN' ? `每 ${mins} 分钟` : (mins === 1 ? 'Every minute' : `Every ${mins} min`);
  }
  if (schedule.kind === 'weekly') {
    const t = formatRoutineClock(schedule.time);
    const uniq = Array.from(new Set(schedule.days)).sort((a: number, b: number): number => a - b);
    if (uniq.length === 7) {
      return lang === 'zh-CN' ? `每天 ${t}` : `Daily at ${t}`;
    }
    if (uniq.length === 5 && uniq[0] === 1 && uniq[4] === 5) {
      return lang === 'zh-CN' ? `工作日 ${t}` : `Weekdays at ${t}`;
    }
    if (uniq.length === 2 && uniq[0] === 0 && uniq[1] === 6) {
      return lang === 'zh-CN' ? `周末 ${t}` : `Weekends at ${t}`;
    }
    const labels = uniq.map((d: number): string => weekdayShortLabel(d, lang)).join(lang === 'zh-CN' ? '、' : ', ');
    return lang === 'zh-CN' ? `${labels} ${t}` : `${labels} at ${t}`;
  }
  if (schedule.kind === 'cron') {
    return schedule.expression.trim().length > 0 ? schedule.expression.trim() : 'Cron';
  }
  return schedule.rawKind.length > 0 ? schedule.rawKind : 'Custom';
}

export function formatRoutineDateTime(ms: number, lang: AppLanguage, nowMs: number = Date.now()): string {
  const dt = new Date(ms);
  const now = new Date(nowMs);
  const timeStr = `${pad2(dt.getHours())}:${pad2(dt.getMinutes())}`;
  const sameDay = dt.getFullYear() === now.getFullYear() &&
    dt.getMonth() === now.getMonth() &&
    dt.getDate() === now.getDate();
  if (sameDay) {
    return lang === 'zh-CN' ? `今天 ${timeStr}` : `Today ${timeStr}`;
  }
  const tomorrow = new Date(nowMs + 86400000);
  const isTomorrow = dt.getFullYear() === tomorrow.getFullYear() &&
    dt.getMonth() === tomorrow.getMonth() &&
    dt.getDate() === tomorrow.getDate();
  if (isTomorrow) {
    return lang === 'zh-CN' ? `明天 ${timeStr}` : `Tomorrow ${timeStr}`;
  }
  const yesterday = new Date(nowMs - 86400000);
  const isYesterday = dt.getFullYear() === yesterday.getFullYear() &&
    dt.getMonth() === yesterday.getMonth() &&
    dt.getDate() === yesterday.getDate();
  if (isYesterday) {
    return lang === 'zh-CN' ? `昨天 ${timeStr}` : `Yesterday ${timeStr}`;
  }
  const m = dt.getMonth() + 1;
  const d = dt.getDate();
  if (dt.getFullYear() === now.getFullYear()) {
    return lang === 'zh-CN' ? `${m}月${d}日 ${timeStr}` : `${m}/${d} ${timeStr}`;
  }
  return `${dt.getFullYear()}-${pad2(m)}-${pad2(d)} ${timeStr}`;
}

export function formatRoutineRelativeUntil(targetMs: number, lang: AppLanguage, nowMs: number = Date.now()): string {
  const diffSec = Math.round((targetMs - nowMs) / 1000);
  if (diffSec <= 45) return lang === 'zh-CN' ? '即将运行' : 'soon';
  const mins = Math.round(diffSec / 60);
  if (mins < 60) return lang === 'zh-CN' ? `${mins} 分钟后` : `in ${mins}m`;
  const hrs = Math.round(mins / 60);
  if (hrs < 36) return lang === 'zh-CN' ? `${hrs} 小时后` : `in ${hrs}h`;
  const days = Math.round(hrs / 24);
  return lang === 'zh-CN' ? `${days} 天后` : `in ${days}d`;
}

export function formatRoutineAgo(ms: number, lang: AppLanguage, nowMs: number = Date.now()): string {
  const diffSec = Math.max(0, Math.round((nowMs - ms) / 1000));
  if (diffSec < 60) return lang === 'zh-CN' ? '刚刚' : 'just now';
  const mins = Math.floor(diffSec / 60);
  if (mins < 60) return lang === 'zh-CN' ? `${mins} 分钟前` : `${mins}m ago`;
  const hrs = Math.floor(mins / 60);
  if (hrs < 24) return lang === 'zh-CN' ? `${hrs} 小时前` : `${hrs}h ago`;
  const days = Math.floor(hrs / 24);
  return lang === 'zh-CN' ? `${days} 天前` : `${days}d ago`;
}

export function formatRoutineDuration(ms: number, lang: AppLanguage): string {
  const totalSec = Math.max(0, Math.round(ms / 1000));
  if (totalSec < 60) return lang === 'zh-CN' ? `${totalSec} 秒` : `${totalSec}s`;
  const mins = Math.floor(totalSec / 60);
  const secs = totalSec % 60;
  if (mins < 60) {
    if (secs === 0) return lang === 'zh-CN' ? `${mins} 分钟` : `${mins}m`;
    return lang === 'zh-CN' ? `${mins} 分 ${secs} 秒` : `${mins}m ${secs}s`;
  }
  const hrs = Math.floor(mins / 60);
  const remMin = mins % 60;
  return lang === 'zh-CN' ? `${hrs} 小时 ${remMin} 分` : `${hrs}h ${remMin}m`;
}

export function formatTimeLimitMinutes(minutes: number, lang: AppLanguage): string {
  if (minutes < 60) return lang === 'zh-CN' ? `${minutes} 分钟` : `${minutes} min`;
  const hrs = minutes / 60;
  if (minutes % 60 === 0) {
    return lang === 'zh-CN' ? `${hrs} 小时` : (hrs === 1 ? '1 hour' : `${hrs} hours`);
  }
  return lang === 'zh-CN' ? `${Math.floor(hrs)} 小时 ${minutes % 60} 分` : `${Math.floor(hrs)}h ${minutes % 60}m`;
}

export function routineScopeTitle(level: PermissionScopeLevel, lang: AppLanguage): string {
  if (level === 'read') return lang === 'zh-CN' ? '只读' : 'Read only';
  if (level === 'edit') return lang === 'zh-CN' ? '编辑文件' : 'Edit files';
  return lang === 'zh-CN' ? '执行命令' : 'Run commands';
}

export function routineScopeDetail(level: PermissionScopeLevel, lang: AppLanguage): string {
  if (level === 'read') {
    return lang === 'zh-CN' ? '可读取项目文件与状态，不能修改文件或运行命令。' : 'Can read files and inspect state, without modifying files or running commands.';
  }
  if (level === 'edit') {
    return lang === 'zh-CN' ? '可读取并编辑项目文件，运行命令仍会被拦截。' : 'Can read and edit files, without executing shell commands.';
  }
  return lang === 'zh-CN' ? '可编辑文件并执行终端命令。' : 'Can edit files and run shell commands.';
}

export function routinePermissionLabel(scope: PermissionScope, permissionMode: string | undefined, lang: AppLanguage): string {
  if (permissionMode === 'full-access' || permissionMode === 'full' || permissionMode === 'bypassPermissions') {
    return lang === 'zh-CN' ? '完全权限' : 'Full access';
  }
  const base = routineScopeTitle(scope.level, lang);
  if (scope.web) {
    return lang === 'zh-CN' ? `${base} + 联网` : `${base} + web`;
  }
  return base;
}

export function routineScheduleProblemText(problem: ScheduleProblem | undefined, lang: AppLanguage): string | null {
  if (problem === undefined) return null;
  if (problem.kind === 'past') return lang === 'zh-CN' ? '请选择将来的时间。' : 'Choose a date and time in the future.';
  if (problem.kind === 'range') {
    return lang === 'zh-CN'
      ? `数值超出范围（${problem.min ?? 5}–${problem.max ?? 999}）。`
      : `Value out of range (${problem.min ?? 5}–${problem.max ?? 999}).`;
  }
  if (problem.kind === 'empty') {
    if (problem.field === 'days') return lang === 'zh-CN' ? '请至少选择一天。' : 'Pick at least one day of the week.';
    return lang === 'zh-CN' ? '请填写完整计划。' : 'Fill in the schedule.';
  }
  if (problem.kind === 'frequent') return lang === 'zh-CN' ? '触发间隔不能短于 5 分钟。' : 'Runs cannot be less than 5 minutes apart.';
  if (problem.kind === 'never') return lang === 'zh-CN' ? '接下来一年内没有匹配的运行时间。' : 'No matching run time in the next year.';
  if (problem.field === 'time') return lang === 'zh-CN' ? '时间格式无效（HH:MM）。' : 'Enter a valid time (HH:MM).';
  return lang === 'zh-CN' ? '计划格式有误。' : (problem.detail ?? 'Invalid schedule expression.');
}

export function routineRowStatusLabel(routine: Routine, lang: AppLanguage, nowMs: number = Date.now()): string {
  const st = routineRowStatus(routine);
  if (st.kind === 'waiting') {
    return lang === 'zh-CN' ? '需要你的确认' : 'Waiting for you';
  }
  if (st.kind === 'running') {
    return lang === 'zh-CN' ? '正在运行…' : 'Running…';
  }
  if (st.kind === 'starting') {
    return lang === 'zh-CN' ? '正在启动…' : 'Starting…';
  }
  if (st.kind === 'queued') {
    return lang === 'zh-CN' ? '排队中…' : 'Queued…';
  }
  if (st.kind === 'paused') {
    const resetsAt = routine.pause?.resetsAt;
    if (resetsAt !== undefined && resetsAt > nowMs) {
      return lang === 'zh-CN'
        ? `额度暂停 · ${formatRoutineDateTime(resetsAt, lang, nowMs)} 恢复`
        : `Paused · resets ${formatRoutineDateTime(resetsAt, lang, nowMs)}`;
    }
    return lang === 'zh-CN' ? '因额度暂停' : 'Paused on usage limit';
  }
  if (!routine.enabled) {
    return lang === 'zh-CN' ? '已关闭' : 'Off';
  }
  if (st.kind === 'failed') {
    if (st.at !== undefined) {
      return lang === 'zh-CN'
        ? `上次失败 · ${formatRoutineAgo(st.at, lang, nowMs)}`
        : `Last run failed · ${formatRoutineAgo(st.at, lang, nowMs)}`;
    }
    return lang === 'zh-CN' ? '上次失败' : 'Last run failed';
  }
  if (st.kind === 'next' && st.at !== undefined) {
    return lang === 'zh-CN'
      ? `下次 ${formatRoutineDateTime(st.at, lang, nowMs)}`
      : `Next ${formatRoutineDateTime(st.at, lang, nowMs)}`;
  }
  return formatRoutineSchedule(routine.trigger.schedule, lang);
}

export function routineRunStatusLabel(status: string, lang: AppLanguage): string {
  const c = routineCopy(lang);
  if (status === 'queued') return c.runStatusQueued;
  if (status === 'starting') return c.runStatusStarting;
  if (status === 'running') return c.runStatusRunning;
  if (status === 'waiting') return c.runStatusWaiting;
  if (status === 'succeeded' || status === 'done') return c.runStatusDone;
  if (status === 'failed') return c.runStatusFailed;
  if (status === 'timed_out') return c.runStatusTimedOut;
  if (status === 'cancelled') return c.runStatusCancelled;
  if (status === 'interrupted') return c.runStatusInterrupted;
  if (status === 'skipped') return c.runStatusSkipped;
  return status;
}

export function routineSkippedRunSummary(run: RoutineRun, lang: AppLanguage): string {
  const zh = lang === 'zh-CN';
  if (run.reason === 'plan_limit') {
    if (run.count > 1) {
      return zh ? `已跳过 ${run.count} 次 · 接近套餐限额而暂停` : `Skipped ${run.count} times · Paused near plan limit`;
    }
    return zh ? '接近套餐限额而暂停' : 'Paused near plan limit';
  }
  if (run.count > 1) {
    return zh ? `已跳过 ${run.count} 次 · 上一次运行尚未结束` : `Skipped ${run.count} times · The last run was still working`;
  }
  return zh ? '已跳过 · 上一次运行尚未结束' : 'Skipped · The last run was still working';
}

export function formatEveryChoiceMinutes(minutes: number, lang: AppLanguage): string {
  const m = Math.max(1, Math.round(minutes));
  if (m % 60 === 0) {
    const h = Math.round(m / 60);
    if (lang === 'zh-CN') return `${h} 小时`;
    return h === 1 ? '1 hour' : `${h} hours`;
  }
  if (lang === 'zh-CN') return `${m} 分钟`;
  return m === 1 ? '1 min' : `${m} min`;
}

export function routineDeleteTitle(name: string, lang: AppLanguage): string {
  const trimmed = name.trim();
  if (trimmed.length === 0) return routineCopy(lang).deleteConfirmTitle;
  return lang === 'zh-CN' ? `删除“${trimmed}”？` : `Delete ${trimmed}?`;
}

export function routineChangeActionHeading(action: RoutineChangeAction, lang: AppLanguage): string {
  const c = routineCopy(lang);
  if (action === 'create') return c.rcCreateHeading;
  if (action === 'update') return c.rcUpdateHeading;
  if (action === 'delete') return c.rcDeleteHeading;
  return c.rcRunHeading;
}

export function routineChangeConfirmLabel(action: RoutineChangeAction, lang: AppLanguage): string {
  const c = routineCopy(lang);
  if (action === 'create') return c.rcConfirmCreate;
  if (action === 'update') return c.rcConfirmUpdate;
  if (action === 'delete') return c.rcConfirmDelete;
  return c.rcConfirmRun;
}

export function routineChangeSettledLabel(entry: RoutineChangeEntry, lang: AppLanguage): string {
  const c = routineCopy(lang);
  const outcome = entry.outcome;
  if (outcome === undefined) return routineChangeActionHeading(entry.action, lang);
  if (outcome.kind === 'done') {
    if (entry.action === 'create') return c.rcSettledCreated;
    if (entry.action === 'update') return c.rcSettledUpdated;
    if (entry.action === 'delete') return c.rcSettledDeleted;
    return c.rcSettledStarted;
  }
  if (outcome.kind === 'declined') return c.rcSettledDeclined;
  if (outcome.kind === 'expired') return c.rcSettledExpired;
  if (outcome.kind === 'ended') return c.rcSettledEnded;
  const msg = outcome.message ?? '';
  return msg.length > 0 ? `${c.rcSettledFailed}: ${msg}` : c.rcSettledFailed;
}

export function routineDeleteSessionsNote(count: number, lang: AppLanguage): string {
  if (count <= 0) {
    return lang === 'zh-CN' ? '它没有运行会话。' : 'It has no run sessions.';
  }
  if (lang === 'zh-CN') return `它的 ${count} 个运行会话将一并删除。`;
  return count === 1 ? 'Its 1 run session is deleted with it.' : `Its ${count} run sessions are deleted with it.`;
}

export function scheduleNextPreviewLabels(schedule: RoutineSchedule, lang: AppLanguage, nowMs: number = Date.now()): string[] {
  if (scheduleProblem(schedule, nowMs) !== undefined) return [];
  const runs: ScheduledRun[] = nextScheduleRuns(schedule, nowMs, 3);
  return runs.map((run: ScheduledRun): string => {
    const dt = formatRoutineDateTime(run.at, lang, nowMs);
    const rel = formatRoutineRelativeUntil(run.at, lang, nowMs);
    return `${dt} · ${rel}`;
  });
}

export function routineRunDurationText(run: RoutineRun, lang: AppLanguage): string {
  if (run.workingMs > 0) return formatRoutineDuration(run.workingMs, lang);
  if (run.startedAt !== undefined && run.endedAt !== undefined && run.endedAt > run.startedAt) {
    return formatRoutineDuration(run.endedAt - run.startedAt, lang);
  }
  return '';
}
