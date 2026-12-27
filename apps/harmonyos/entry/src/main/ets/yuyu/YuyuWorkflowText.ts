import {
  isWorkflowBackArrow,
  visibleInlineText,
  workflowAwaitsApproval,
  workflowBackArrows,
  workflowOutcomeDisplayName,
  workflowStepDisplayName,
} from '../../../../../yuyu_kit/src/main/ets/index';
import type {
  WorkflowDefinition,
  WorkflowEntry,
  WorkflowOutcome,
  WorkflowStep,
} from '../../../../../yuyu_kit/src/main/ets/index';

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
