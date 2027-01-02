import {
  actionableTaskNeeds,
  displayWorkflowServerName,
  displayWorkflowSkillName,
  isWorkflowBackArrow,
  normalizedWorkflowStepHost,
  pendingVersionChoosesVersion,
  visibleInlineText,
  workflowAwaitsApproval,
  workflowBackArrows,
  workflowOutcomeDisplayName,
  workflowPendingBannerKind,
  workflowPendingEditNoteKind,
  workflowStepDisplayName,
  workflowStepPromptPreview,
} from '../../../../../yuyu_kit/src/main/ets/index';
import type {
  HostMessage,
  TaskNeedSummary,
  TaskViewSummary,
  HostMessageParam,
  PendingWorkflowRead,
  PendingWorkflowVersion,
  UnreadableWorkflow,
  WorkflowDefinition,
  WorkflowEntry,
  WorkflowFile,
  WorkflowModifiedStep,
  WorkflowOutcome,
  WorkflowProblem,
  WorkflowStep,
  WorkflowStepChangeKind,
  WorkflowVersionDiff,
} from '../../../../../yuyu_kit/src/main/ets/index';
import { HostCallError, HostRequestNotStarted } from '../state/HostSessions';
import type { HostSessions } from '../state/HostSessions';
import { yuyuSecurityText } from './YuyuSecurityText';

export function workflowLimitsText(workflow: WorkflowDefinition, lang: string): string {
  const zh = lang.toLowerCase().startsWith('zh');
  const parts: string[] = [];
  const rounds = workflow.maxRounds;
  const minutes = workflow.maxDurationMinutes;
  if (rounds !== undefined) {
    parts.push(zh ? `总计最多 ${rounds} 轮` : `Up to ${rounds} ${rounds === 1 ? 'round' : 'rounds'} in total`);
  }
  if (minutes !== undefined) {
    parts.push(zh ? `最多运行 ${minutes} 分钟` : `Up to ${minutes} ${minutes === 1 ? 'minute' : 'minutes'} of active time`);
  }
  if (workflowBackArrows(workflow).length > 0) {
    parts.push(zh ? `默认最多退回 ${workflow.sendBackLimit} 次` : `Default send-back limit · ${workflow.sendBackLimit}`);
  }
  return parts.join(' · ');
}

function outcomeLine(workflow: WorkflowDefinition, step: WorkflowStep, outcome: WorkflowOutcome, lang: string): string {
  const zh = lang.toLowerCase().startsWith('zh');
  let result: string;
  if (outcome.end === 'done') {
    result = zh ? '任务完成' : 'Ends the task as Done';
  } else if (outcome.end === 'dropped') {
    result = zh ? '任务结束，标为不值得做' : 'Ends the task as Not worth doing';
  } else if (outcome.end !== undefined) {
    result = zh ? '提前结束任务' : 'Ends the task early';
  } else if (isWorkflowBackArrow(workflow, step.id, outcome)) {
    const limit = outcome.limit ?? workflow.sendBackLimit;
    const targets = outcome.to.map((id: string): string =>
      visibleInlineText(workflowStepDisplayName(workflow, id, lang))).join(zh ? '、' : ', ');
    result = zh ? `退回到${targets}，最多 ${limit} 次` :
      `Send back to ${targets} up to ${limit} ${limit === 1 ? 'time' : 'times'}`;
  } else {
    return '';
  }
  const label = visibleInlineText(workflowOutcomeDisplayName(workflow, step.id, outcome.name, lang).trim());
  return label.length > 0 ? `${label} · ${result}` : result;
}

export function workflowEndingsText(workflow: WorkflowDefinition, lang: string): string {
  const lines: string[] = [];
  for (const step of workflow.steps) {
    for (const outcome of step.outcomes) {
      if (outcome.end === undefined) continue;
      const name = visibleInlineText(workflowStepDisplayName(workflow, step.id, lang));
      lines.push(`${name} · ${outcomeLine(workflow, step, outcome, lang)}`);
    }
  }
  return lines.join('\n');
}

export function workflowStepReviewText(entry: WorkflowEntry, step: WorkflowStep, lang: string): string {
  if (entry.workflow === undefined) return '';
  const lines: string[] = [];
  if (workflowAwaitsApproval(entry)) {
    const first = step.prompt.trim().split(/[\r\n\u0085\u2028\u2029]/, 1)[0].trim();
    if (first.length > 0) lines.push(visibleInlineText(first));
  }
  for (const outcome of step.outcomes) {
    const line = outcomeLine(entry.workflow, step, outcome, lang);
    if (line.length > 0) lines.push(line);
  }
  return lines.join('\n');
}

export function unreadableWorkflowText(lang: string): string {
  return lang.toLowerCase().startsWith('zh') ? '无法读取这条流程。' : 'This workflow couldn’t be read.';
}

export function workflowRetryText(lang: string, list: boolean): string {
  const zh = lang.toLowerCase().startsWith('zh');
  if (list) return zh ? '重读列表' : 'Reload list';
  return zh ? '重试' : 'Retry';
}

export function deliveryPathCopyFailed(language: string): string {
  return language.toLowerCase().startsWith('zh') ? '未能复制文件路径，请重试。' : 'Could not copy the file path. Try again.';
}

export function taskReadFailed(language: string): string {
  return language.startsWith('zh') ? '未能打开这条需求' : "Couldn't open this task";
}

export function workflowsReadFailed(language: string): string {
  return language.startsWith('zh') ? '未能读取工作流' : "Couldn't load workflows";
}

export function targetComputerNotPairedText(language: string): string {
  return language.toLowerCase().startsWith('zh')
    ? '目标电脑尚未与此设备配对。'
    : 'Target computer is not paired on this device.';
}

export type MissingTargetComputerKind = 'unread' | 'damaged' | 'unpaired';

export function missingTargetComputerKind(
  hostId: string,
  hostsUnread?: boolean,
  unreadableHostIds?: string[],
): MissingTargetComputerKind {
  if (hostsUnread === true) return 'unread';
  if (hostId.length > 0 && unreadableHostIds !== undefined && unreadableHostIds.includes(hostId)) return 'damaged';
  return 'unpaired';
}

export function workflowUsage(language: string, count: number, enabled: boolean): string {
  const zh = language.startsWith('zh');
  if (!enabled) return zh ? '已关闭' : 'Off';
  if (count === 0) return '';
  if (zh) return `已用 ${count} 次`;
  return count === 1 ? 'Used once' : `Used ${count} times`;
}

export function noMatchingWorkflows(language: string): string {
  return language.startsWith('zh') ? '没有匹配的工作流' : 'No matching workflows';
}

export function workflowFromMarketplace(language: string): string {
  return language.startsWith('zh') ? '从市场找' : 'From the Marketplace';
}

export interface BrokenWorkflowTarget {
  id: string;
  hostId: string;
  filePath: string;
  hash: string;
  problems: WorkflowProblem[];
}

export type BrokenWorkflowRemovalOutcome = 'removed' | 'remaining' | 'changed' | 'unsupported' | 'failed' | 'cancelled';

export interface BrokenWorkflowRemovalResult {
  outcome: BrokenWorkflowRemovalOutcome;
  latestFile?: WorkflowFile;
}

/** Keep the existing version floor. Only a removeBroken receipt confirms support. */
export function hostRemovesBrokenWorkflowFileSafely(version?: string): boolean {
  const trimmed = (version ?? '').trim();
  const match = /^v?(\d+)\.(\d+)\.(\d+)(?:-([0-9A-Za-z.-]+))?(?:\+[0-9A-Za-z.-]+)?$/i.exec(trimmed);
  if (match === null) return false;
  const major = Number(match[1]);
  const minor = Number(match[2]);
  const patch = Number(match[3]);
  if (major > 0) return true;
  if (minor > 2) return true;
  if (minor < 2 || patch < 18) return false;
  return match[4] === undefined || patch > 18;
}

export function hasBrokenWorkflowIdentity(file?: string, hash?: string): boolean {
  if (!file || file.endsWith('/') || file.endsWith('\\') || !hash || !/^[0-9a-f]{64}$/.test(hash)) return false;
  return file.startsWith('/') || file.startsWith('\\\\') || /^[A-Za-z]:[\\/]/.test(file);
}

export function brokenWorkflowFileGone(problems?: WorkflowProblem[]): boolean {
  return problems?.some((problem: WorkflowProblem): boolean => problem.hostMessage?.key === 'workflowFile.fileGone') === true;
}

export function brokenWorkflowOnComputerText(lang: string): string {
  return lang.toLowerCase().startsWith('zh')
    ? '请到那台电脑上清理这份工作流文件。'
    : 'Remove this workflow file on that computer.';
}

export function withWorkflowEnabled(file: WorkflowFile, enabled: boolean): WorkflowFile {
  return { ...file, entry: { ...file.entry, enabled } };
}

export function isBrokenWorkflowEntry(entry?: WorkflowEntry): boolean {
  return entry !== undefined && entry.workflow === undefined;
}

export function canRemoveBrokenWorkflowEntry(entry?: WorkflowEntry, hostVersion?: string): boolean {
  if (entry === undefined || !isBrokenWorkflowEntry(entry)) return false;
  if (!hostRemovesBrokenWorkflowFileSafely(hostVersion)) return false;
  if (!/^[a-z0-9][a-z0-9-]{0,63}$/.test(entry.id)) return false;
  if (!hasBrokenWorkflowIdentity(entry.file, entry.hash)) return false;
  if (entry.problems.length === 0) return false;
  if (brokenWorkflowFileGone(entry.problems)) return false;
  return entry.source !== 'official' &&
    entry.source !== 'unknown' &&
    entry.approval !== 'official' &&
    entry.approval !== 'unknown' &&
    entry.origin?.kind !== 'unknown';
}

export function brokenWorkflowChangedText(lang: string): string {
  return lang.toLowerCase().startsWith('zh')
    ? '这个流程文件已变化，请重新查看。'
    : 'This workflow file has changed. Check it again.';
}

export function brokenWorkflowRemoveConfirmText(lang: string): string {
  return lang.toLowerCase().startsWith('zh')
    ? '只移除这份损坏的工作流文件。'
    : 'Only this damaged workflow file will be removed.';
}

export function brokenWorkflowRemoveUnconfirmedText(lang: string): string {
  return lang.toLowerCase().startsWith('zh')
    ? '未能确认移除结果，请刷新流程库。'
    : 'Removal not confirmed. Refresh the workflow library.';
}

export function brokenWorkflowTargetFromRow(row?: UnreadableWorkflow): BrokenWorkflowTarget | undefined {
  if (!row?.removable || !row.id || !row.filePath || !row.hash || !row.fileProblems?.length ||
    !hasBrokenWorkflowIdentity(row.filePath, row.hash)) return undefined;
  return { hostId: row.hostId, id: row.id, filePath: row.filePath, hash: row.hash, problems: row.fileProblems };
}

export function brokenWorkflowTargetFromEntry(entry?: WorkflowEntry): BrokenWorkflowTarget | undefined {
  if (!entry?.file || !isBrokenWorkflowEntry(entry) || !entry.problems.length ||
    !hasBrokenWorkflowIdentity(entry.file, entry.hash)) return undefined;
  return { hostId: entry.hostId, id: entry.id, filePath: entry.file, hash: entry.hash, problems: entry.problems };
}

function sameHostMessageParam(a: HostMessageParam, b: HostMessageParam): boolean {
  if (typeof a === 'string' || typeof a === 'number') return a === b;
  if (typeof b === 'string' || typeof b === 'number') return false;
  return sameHostMessage(a, b);
}

function sameHostMessage(a?: HostMessage, b?: HostMessage): boolean {
  if (a === undefined && b === undefined) return true;
  if (a === undefined || b === undefined) return false;
  if (a.key !== b.key) return false;
  const keysA = Object.keys(a.params);
  const keysB = Object.keys(b.params);
  if (keysA.length !== keysB.length) return false;
  for (let i = 0; i < keysA.length; i++) {
    const key = keysA[i];
    if (!keysB.includes(key)) return false;
    if (!sameHostMessageParam(a.params[key], b.params[key])) return false;
  }
  return true;
}

function sameWorkflowProblems(a: WorkflowProblem[], b: WorkflowProblem[]): boolean {
  if (a.length !== b.length) return false;
  for (let i = 0; i < a.length; i++) {
    if (a[i].at !== b[i].at || a[i].message !== b[i].message || !sameHostMessage(a[i].hostMessage, b[i].hostMessage)) {
      return false;
    }
  }
  return true;
}

export function matchesBrokenWorkflowTarget(
  latest: WorkflowEntry | undefined,
  target: BrokenWorkflowTarget,
  hostVersion?: string,
): boolean {
  if (latest === undefined || latest.hostId !== target.hostId || latest.id !== target.id) return false;
  if (!canRemoveBrokenWorkflowEntry(latest, hostVersion)) return false;
  if (latest.file !== target.filePath || latest.hash !== target.hash) return false;
  return sameWorkflowProblems(latest.problems, target.problems);
}

export async function removeBrokenWorkflowFile(
  getClient: () => HostSessions,
  target: BrokenWorkflowTarget,
  current: () => boolean,
  hostVersion: () => string | undefined,
  refreshWorkflows: () => void,
): Promise<BrokenWorkflowRemovalResult> {
  if (!current()) return { outcome: 'cancelled' };
  let client: HostSessions;
  try {
    client = getClient();
  } catch {
    return { outcome: current() ? 'failed' : 'cancelled' };
  }

  const readRequest = client.wire.readWorkflow(target.id);
  const readTimer = setTimeout((): void => client.cancelRequest(readRequest.id, 'Request timed out'), 15000);
  let latestFile: WorkflowFile | undefined;
  try {
    const readReply = await client.call(readRequest, undefined, current);
    latestFile = readReply.workflowFile;
  } catch (error) {
    if (!current()) return { outcome: 'cancelled' };
    if (error instanceof HostCallError && error.code === 'not_found') {
      refreshWorkflows();
      return { outcome: 'changed' };
    }
    if (error instanceof HostCallError && (error.code === 'unknown_method' || error.code === 'method_not_found')) {
      return { outcome: 'unsupported' };
    }
    return { outcome: 'failed' };
  } finally {
    clearTimeout(readTimer);
  }

  if (!current()) return { outcome: 'cancelled' };
  if (latestFile === undefined) return { outcome: 'failed' };
  if (!matchesBrokenWorkflowTarget(latestFile.entry, target, hostVersion())) {
    refreshWorkflows();
    return { outcome: 'changed', latestFile };
  }

  const removeRequest = client.wire.removeBrokenWorkflow(target.id, target.filePath, target.hash);
  const removeTimer = setTimeout((): void => client.cancelRequest(removeRequest.id, 'Request timed out'), 15000);
  try {
    const reply = await client.call(removeRequest, undefined, current, 'noReplay');
    if (reply.workflowRemaining === undefined) return { outcome: 'failed' };
    refreshWorkflows();
    return { outcome: reply.workflowRemaining ? 'remaining' : 'removed' };
  } catch (error) {
    if (!current()) return { outcome: 'cancelled' };
    if (error instanceof HostCallError && (error.code === 'conflict' || error.code === 'not_found')) {
      refreshWorkflows();
      return { outcome: 'changed' };
    }
    if (error instanceof HostCallError && (error.code === 'unknown_method' || error.code === 'method_not_found')) {
      return { outcome: 'unsupported' };
    }
    return { outcome: 'failed' };
  } finally {
    clearTimeout(removeTimer);
  }
}


export interface WorkflowVersionCopy {
  compareNewVersion: string;
  approveNew: string;
  useNew: string;
  later: string;
  inUse: string;
  yours: string;
  newVersion: string;
  tabChanges: string;
  tabFullNew: string;
  unreadable: string;
  incomplete: string;
  promptChanged: string;
  replacesEdits: string;
  mayReplaceEdits: string;
  useNewNote: string;
  conflictNotice: string;
  whatChanged: string;
  newVersionSteps: string;
  fileChanges: string;
  noDiff: string;
  reviewGateRemoved: string;
  remoteHostChanged: string;
  noConfirmationSteps: string;
  youReviewTag: string;
  youStepTag: string;
  newToolsLabel: string;
  confirmationStepsLabel: string;
  pinsDroppedLabel: string;
  pinsKeptLabel: string;
  noStructuredChanges: string;
  workflowDetailsChanged: string;
  addedStepBadge: string;
  removedStepBadge: string;
  modifiedStepBadge: string;
}

const EN_VERSION_COPY: WorkflowVersionCopy = {
  compareNewVersion: 'Compare new version',
  approveNew: 'Approve new version',
  useNew: 'Use the new version',
  later: 'Later',
  inUse: 'In use',
  yours: 'Your version',
  newVersion: 'New version',
  tabChanges: 'Changes',
  tabFullNew: 'Full new file',
  unreadable: 'The new version can’t be read. Check for updates again to fetch it.',
  incomplete: 'This change includes details that can’t be fully shown on this phone. Review it on your computer.',
  promptChanged: 'Prompts changed',
  replacesEdits: 'You edited this workflow. Approving replaces your changes.',
  mayReplaceEdits: 'If you edited this workflow, approving replaces your changes.',
  useNewNote: 'A copy of yours is kept first, and you can undo.',
  conflictNotice: 'This workflow changed while you were reviewing it. Review the latest version before approving.',
  whatChanged: 'What changed',
  newVersionSteps: 'New version steps',
  fileChanges: 'File changes',
  noDiff: 'No textual differences between these versions.',
  reviewGateRemoved: 'A confirmation or review step was removed',
  remoteHostChanged: 'A step runs on a different computer',
  noConfirmationSteps: 'No steps wait for your confirmation',
  youReviewTag: 'Needs your confirmation',
  youStepTag: 'You do this step',
  newToolsLabel: 'New tools & MCP',
  confirmationStepsLabel: 'Steps needing your confirmation',
  pinsDroppedLabel: 'Step pins reset',
  pinsKeptLabel: 'Step pins kept',
  noStructuredChanges: 'Metadata or formatting changed',
  workflowDetailsChanged: 'Workflow details changed',
  addedStepBadge: 'Added',
  removedStepBadge: 'Removed',
  modifiedStepBadge: 'Changed',
};

const ZH_VERSION_COPY: WorkflowVersionCopy = {
  compareNewVersion: '对比新版本',
  approveNew: '批准新版本',
  useNew: '用上游的',
  later: '稍后',
  inUse: '在用的版本',
  yours: '你的版本',
  newVersion: '新版本',
  tabChanges: '变更对比',
  tabFullNew: '新版全文',
  unreadable: '新版本读不出来。再检查一次更新，重新下载它。',
  incomplete: '这项改动包含手机上显示不全的内容，请到电脑上查看。',
  promptChanged: '提示词改了',
  replacesEdits: '你改过这个工作流，批准会替换你的修改。',
  mayReplaceEdits: '如果你改过这个工作流，批准会替换你的修改。',
  useNewNote: '会先为你那一版留一份副本，可以撤销。',
  conflictNotice: '查看期间这个工作流已变化，请重新看过最新版本再批准。',
  whatChanged: '变了什么',
  newVersionSteps: '新版本步骤',
  fileChanges: '文件改动',
  noDiff: '两个版本之间没有文本差异。',
  reviewGateRemoved: '移除了确认或审核步骤',
  remoteHostChanged: '有步骤改在另一台电脑上运行',
  noConfirmationSteps: '没有步骤需要你确认',
  youReviewTag: '需要你确认',
  youStepTag: '由你处理',
  newToolsLabel: '新增工具与 MCP',
  confirmationStepsLabel: '需要你确认的步骤',
  pinsDroppedLabel: '会被重置的步骤指派',
  pinsKeptLabel: '保留的步骤指派',
  noStructuredChanges: '仅元信息或格式有变化',
  workflowDetailsChanged: '工作流信息有变化',
  addedStepBadge: '新增',
  removedStepBadge: '移除',
  modifiedStepBadge: '已修改',
};

export function workflowVersionCopy(lang: string): WorkflowVersionCopy {
  return lang.toLowerCase().startsWith('zh') ? ZH_VERSION_COPY : EN_VERSION_COPY;
}

export function workflowPendingBannerTitle(pending: PendingWorkflowVersion, lang: string): string {
  const zh = lang.toLowerCase().startsWith('zh');
  const kind = workflowPendingBannerKind(pending);
  if (kind === 'edited') {
    return zh
      ? '你改过这个工作流，上游也有新版本'
      : 'You edited this workflow, and its source has a new version';
  }
  if (kind === 'may_edited') {
    return zh
      ? '你可能改过这个工作流，上游也有新版本'
      : 'You may have edited this workflow, and its source has a new version';
  }
  if (kind === 'named') {
    const version = (pending.version ?? '').trim();
    return zh
      ? `${version} 等你批准`
      : `Version ${version} is waiting for your approval`;
  }
  return zh ? '新版本等你批准' : 'A new version is waiting for your approval';
}

export function workflowPendingBannerBody(
  entry: WorkflowEntry,
  pending: PendingWorkflowVersion,
  lang: string,
): string {
  const zh = lang.toLowerCase().startsWith('zh');
  if (pendingVersionChoosesVersion(pending)) {
    if (workflowAwaitsApproval(entry)) {
      return zh
        ? '你的文件没有动。对比之后，可以用上游的，也可以保留自己的；保留的话，还要你批准才能用来做需求。'
        : 'Your file was left as it is. Compare the two, then use the new version or keep yours, which still needs your approval before tasks can use it.';
    }
    return zh
      ? '你的文件没有动，需求照常用它。对比之后，可以用上游的，也可以保留自己的。'
      : 'Your file was left as it is, and tasks keep using it. Compare the two, then use the new version or keep yours.';
  }
  const currentVersion = (entry.origin?.version ?? '').trim();
  if (currentVersion.length > 0) {
    return zh
      ? `对比两张流程图，看过再批准。批准前，新需求照常用你批准过的 ${currentVersion}。`
      : `Compare the two flows before you approve. Until then, tasks keep using ${currentVersion}, the version you approved.`;
  }
  return zh
    ? '对比两张流程图，看过再批准。批准前，新需求照常用你批准过的那一版。'
    : 'Compare the two flows before you approve. Until then, tasks keep using the version you approved.';
}

export function workflowVersionInUseLabel(entry: WorkflowEntry, chooses: boolean, lang: string): string {
  const zh = lang.toLowerCase().startsWith('zh');
  if (chooses) return zh ? '你的版本' : 'Your version';
  const currentVersion = (entry.origin?.version ?? '').trim();
  if (currentVersion.length > 0) {
    return zh ? `在用 · ${currentVersion}` : `In use · ${currentVersion}`;
  }
  return zh ? '在用的版本' : 'In use';
}

export function workflowVersionNewLabel(pending: PendingWorkflowVersion, lang: string): string {
  const zh = lang.toLowerCase().startsWith('zh');
  const nextVersion = (pending.version ?? '').trim();
  if (nextVersion.length > 0) {
    return zh ? `新版本 · ${nextVersion}` : `New version · ${nextVersion}`;
  }
  return zh ? '新版本' : 'New version';
}

export function workflowVersionApprovedToast(name: string, lang: string): string {
  const shown = visibleInlineText(name);
  return lang.toLowerCase().startsWith('zh')
    ? `已批准「${shown}」的新版本`
    : `Approved the new version of ${shown}`;
}

export function workflowVersionEditNoteText(
  pending: PendingWorkflowRead,
  lang: string,
  supportsUndo: boolean = false,
): string {
  const copy = workflowVersionCopy(lang);
  const kind = workflowPendingEditNoteKind(pending, supportsUndo);
  if (kind === 'copy_kept_undoable') return copy.useNewNote;
  if (kind === 'replaces_edits') return copy.replacesEdits;
  if (kind === 'may_replace_edits') return copy.mayReplaceEdits;
  return '';
}

export function workflowVersionStepCountsText(diff: WorkflowVersionDiff, lang: string): string {
  const zh = lang.toLowerCase().startsWith('zh');
  const parts: string[] = [];
  if (diff.stepsAdded.length > 0) {
    parts.push(zh ? `新增 ${diff.stepsAdded.length} 步` : `+${diff.stepsAdded.length} added`);
  }
  if (diff.stepsRemoved.length > 0) {
    parts.push(zh ? `移除 ${diff.stepsRemoved.length} 步` : `-${diff.stepsRemoved.length} removed`);
  }
  if (diff.stepsModified.length > 0) {
    parts.push(zh ? `修改 ${diff.stepsModified.length} 步` : `${diff.stepsModified.length} modified`);
  }
  return parts.join(' · ');
}

function stepChangeLabel(change: WorkflowStepChangeKind, zh: boolean): string {
  if (change === 'prompt') return zh ? '提示词' : 'prompt';
  if (change === 'tools') return zh ? '工具' : 'tools';
  if (change === 'you_review') return zh ? '确认环节' : 'confirmation';
  if (change === 'by') return zh ? '执行者' : 'owner';
  if (change === 'host') return zh ? '运行电脑' : 'computer';
  if (change === 'outcomes') return zh ? '分支流向' : 'outcomes';
  if (change === 'permission') return zh ? '权限' : 'permissions';
  if (change === 'allowed_paths') return zh ? '允许路径' : 'allowed paths';
  if (change === 'role') return zh ? '角色' : 'role';
  if (change === 'project') return zh ? '项目' : 'project';
  if (change === 'hand_in') return zh ? '交付方式' : 'hand-in';
  if (change === 'interactive') return zh ? '交互方式' : 'interaction';
  if (change === 'mode') return zh ? '模式' : 'mode';
  if (change === 'output') return zh ? '输出' : 'output';
  if (change === 'review_of') return zh ? '审核对象' : 'review target';
  if (change === 'hint') return zh ? '说明' : 'hint';
  return zh ? '名称' : 'name';
}

export function workflowStepChangeSummary(mod: WorkflowModifiedStep, lang: string): string {
  const zh = lang.toLowerCase().startsWith('zh');
  const labels: string[] = [];
  for (let i = 0; i < mod.changes.length; i++) {
    const label = stepChangeLabel(mod.changes[i], zh);
    if (!labels.includes(label)) labels.push(label);
  }
  return labels.join(zh ? '、' : ', ');
}

export function workflowVersionAddedTools(diff: WorkflowVersionDiff, lang: string): string[] {
  const zh = lang.toLowerCase().startsWith('zh');
  const out: string[] = [];
  for (let i = 0; i < diff.toolsAddedMcp.length; i++) {
    const label = displayWorkflowServerName(diff.toolsAddedMcp[i], zh);
    if (!out.includes(label)) out.push(label);
  }
  for (let i = 0; i < diff.toolsAddedSkills.length; i++) {
    const label = displayWorkflowSkillName(diff.toolsAddedSkills[i]);
    if (!out.includes(label)) out.push(label);
  }
  return out;
}

export function workflowVersionStepRunsOnText(host: string, lang: string): string {
  const shown = visibleInlineText(host);
  return lang.toLowerCase().startsWith('zh') ? `运行在 ${shown}` : `Runs on ${shown}`;
}

export function workflowVersionStepReviewLines(
  workflow: WorkflowDefinition,
  step: WorkflowStep,
  lang: string,
): string {
  const lines: string[] = [];
  const promptPreview = visibleInlineText(workflowStepPromptPreview(step));
  if (promptPreview.length > 0) lines.push(promptPreview);
  const host = normalizedWorkflowStepHost(step.host);
  if (host !== undefined) lines.push(workflowVersionStepRunsOnText(host, lang));
  for (let i = 0; i < step.outcomes.length; i++) {
    const line = outcomeLine(workflow, step, step.outcomes[i], lang);
    if (line.length > 0) lines.push(line);
  }
  return lines.join('\n');
}


export function taskStepChangedText(language: string): string {
  return language.toLowerCase().startsWith('zh') ? '这一步已经变了' : 'This step has changed';
}

function taskStepNeedKey(need: TaskNeedSummary): string {
  return `${need.kind}/${need.stepId ?? ''}/${need.roundId ?? ''}`;
}

export function taskHasWaitingNeed(view: TaskViewSummary | undefined, need: TaskNeedSummary | undefined): boolean {
  if (view === undefined || need === undefined) return false;
  const key = taskStepNeedKey(need);
  return actionableTaskNeeds(view, true).some((item: TaskNeedSummary): boolean => taskStepNeedKey(item) === key);
}

function isUnlockRequiredError(error: Error): boolean {
  if (!(error instanceof HostRequestNotStarted)) return false;
  return error.message === yuyuSecurityText('en').unlockFirst ||
    error.message === yuyuSecurityText('zh-CN').unlockFirst;
}

export interface TaskStepMovedContext {
  error: Error;
  need: TaskNeedSummary | undefined;
  blockedByGuard: boolean;
  hostOnline: boolean;
  current: () => TaskViewSummary | undefined;
  reread: () => Promise<TaskViewSummary | undefined>;
}

/**
 * Whether a failed task dock action was rejected because its step has moved on, either caught
 * locally before sending or refused by the computer and confirmed by re-reading the task.
 */
export async function taskStepMoved(context: TaskStepMovedContext): Promise<boolean> {
  if (!context.hostOnline || isUnlockRequiredError(context.error)) return false;
  if (context.blockedByGuard) {
    return context.current() !== undefined;
  }
  if (context.need === undefined) return false;
  if (context.error instanceof HostRequestNotStarted) {
    const live = context.current();
    return live !== undefined && !taskHasWaitingNeed(live, context.need);
  }
  if (context.error instanceof HostCallError) {
    const now = await context.reread();
    if (now === undefined) return false;
    return !taskHasWaitingNeed(now, context.need);
  }
  return false;
}
