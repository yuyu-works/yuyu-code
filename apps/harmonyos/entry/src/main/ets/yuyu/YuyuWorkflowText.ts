import {
  isWorkflowBackArrow,
  visibleInlineText,
  workflowAwaitsApproval,
  workflowBackArrows,
  workflowOutcomeDisplayName,
  workflowStepDisplayName,
} from '../../../../../yuyu_kit/src/main/ets/index';
import type {
  HostMessage,
  HostMessageParam,
  UnreadableWorkflow,
  WorkflowDefinition,
  WorkflowEntry,
  WorkflowFile,
  WorkflowOutcome,
  WorkflowProblem,
  WorkflowStep,
} from '../../../../../yuyu_kit/src/main/ets/index';
import type { AppStore } from '../state/AppStore';
import { HostCallError } from '../state/HostSessions';
import type { HostSessions } from '../state/HostSessions';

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
  fileName: string;
  filePath?: string;
  hash?: string;
  problems: WorkflowProblem[];
}

export type BrokenWorkflowRemovalOutcome = 'removed' | 'changed' | 'unsupported' | 'failed' | 'cancelled';

export interface BrokenWorkflowRemovalResult {
  outcome: BrokenWorkflowRemovalOutcome;
  latestFile?: WorkflowFile;
}

/** Computers below 0.2.18 delete every matching workflow file on workflows.remove. */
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

export function workflowFileBaseName(filePath?: string): string {
  const trimmed = (filePath ?? '').trim().replace(/[\\/]+$/, '');
  if (!trimmed) return '';
  const parts = trimmed.split(/[\\/]/);
  return parts[parts.length - 1] ?? '';
}

export function isBrokenWorkflowEntry(entry?: WorkflowEntry): boolean {
  return entry !== undefined && entry.workflow === undefined;
}

export function canRemoveBrokenWorkflowEntry(entry?: WorkflowEntry, hostVersion?: string): boolean {
  if (entry === undefined || !isBrokenWorkflowEntry(entry)) return false;
  if (!hostRemovesBrokenWorkflowFileSafely(hostVersion)) return false;
  if (!/^[a-z0-9][a-z0-9-]{0,63}$/.test(entry.id)) return false;
  if (workflowFileBaseName(entry.file).length === 0) return false;
  if (entry.problems.length === 0) return false;
  if (entry.problems.some((problem: WorkflowProblem): boolean => problem.hostMessage?.key === 'workflowFile.fileGone')) {
    return false;
  }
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

export function brokenWorkflowRemoveUnconfirmedText(lang: string): string {
  return lang.toLowerCase().startsWith('zh')
    ? '未能确认移除结果，请刷新流程库。'
    : 'Removal not confirmed. Refresh the workflow library.';
}

export function brokenWorkflowTargetFromRow(row?: UnreadableWorkflow): BrokenWorkflowTarget | undefined {
  if (row === undefined || !row.removable || !row.id || !row.name || !row.fileProblems || row.fileProblems.length === 0) {
    return undefined;
  }
  return {
    id: row.id,
    fileName: row.name,
    problems: row.fileProblems,
  };
}

export function brokenWorkflowTargetFromEntry(entry?: WorkflowEntry): BrokenWorkflowTarget | undefined {
  if (entry === undefined || !isBrokenWorkflowEntry(entry)) return undefined;
  const fileName = workflowFileBaseName(entry.file);
  if (!fileName || entry.problems.length === 0) return undefined;
  return {
    id: entry.id,
    fileName,
    filePath: entry.file,
    hash: entry.hash,
    problems: entry.problems,
  };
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
  if (latest === undefined || latest.id !== target.id) return false;
  if (!canRemoveBrokenWorkflowEntry(latest, hostVersion)) return false;
  if (workflowFileBaseName(latest.file) !== target.fileName) return false;
  if (target.filePath !== undefined && target.filePath.length > 0 && latest.file !== target.filePath) return false;
  if (target.hash !== undefined && latest.hash !== target.hash) return false;
  return sameWorkflowProblems(latest.problems, target.problems);
}

export async function removeBrokenWorkflowFile(
  store: AppStore,
  hostId: string,
  target: BrokenWorkflowTarget,
  current: () => boolean,
): Promise<BrokenWorkflowRemovalResult> {
  if (!current()) return { outcome: 'cancelled' };
  let client: HostSessions;
  try {
    client = store.requireHostClient(hostId);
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
      void store.refreshWorkflows(hostId);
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
  if (!matchesBrokenWorkflowTarget(latestFile.entry, target, store.hostById(hostId)?.version)) {
    void store.refreshWorkflows(hostId);
    return { outcome: 'changed', latestFile };
  }

  const removeRequest = client.wire.removeWorkflow(target.id);
  const removeTimer = setTimeout((): void => client.cancelRequest(removeRequest.id, 'Request timed out'), 15000);
  try {
    // workflowsChanged refreshes the library. Never erase a replacement with the same id locally.
    const reply = await client.call(removeRequest, undefined, current, 'noReplay');
    if (!reply.workflowsChanged) throw new Error('Unconfirmed removal');
    return { outcome: 'removed' };
  } catch (error) {
    if (!current()) return { outcome: 'cancelled' };
    if (error instanceof HostCallError && (error.code === 'unknown_method' || error.code === 'method_not_found')) {
      return { outcome: 'unsupported' };
    }
    return { outcome: 'failed' };
  } finally {
    clearTimeout(removeTimer);
  }
}
