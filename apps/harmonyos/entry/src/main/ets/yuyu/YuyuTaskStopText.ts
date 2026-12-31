// Human-readable copy for workflow steps that are blocked, stuck, or paused at a workflow limit.

import type {
  BlockedPoolIssue,
  BlockedReason,
  StuckReason,
  TaskNeedPause,
} from '../../../../../yuyu_kit/src/main/ets/index';
import { usageLimitsResetTime } from '../state/UsageLimitsFormat';

function resolveAgent(id: string | undefined, agentName?: (id: string) => string): string {
  const raw = id ?? '';
  if (raw.length === 0) return '';
  if (agentName === undefined) return raw;
  const shown = agentName(raw);
  return shown.length > 0 ? shown : raw;
}

function poolIssueWhy(why: string, zh: boolean): string {
  switch (why) {
    case 'disabled': return zh ? '智能体已停用' : 'agent disabled';
    case 'removed': return zh ? '智能体已移除' : 'agent removed';
    case 'harness': return zh ? '不支持步骤执行' : 'cannot run steps';
    case 'not_allowed': return zh ? '未开启 Auto' : 'Auto off';
    case 'model': return zh ? '模型不可用' : 'model unavailable';
    case 'tools': return zh ? '缺少所需工具' : 'missing required tools';
    case 'limit': return zh ? '已达套餐限额' : 'plan limit reached';
    default: return why;
  }
}

function formatPoolIssue(issue: BlockedPoolIssue, zh: boolean, agentName?: (id: string) => string): string {
  const agent = resolveAgent(issue.agentId, agentName);
  const why = poolIssueWhy(issue.why, zh);
  return zh ? `${agent} · ${issue.model}（${why}）` : `${agent} · ${issue.model} (${why})`;
}

export function taskBlockedReasonText(
  reason: BlockedReason,
  lang: string,
  agentName?: (id: string) => string,
  byAgent: boolean = false,
  now: number = Date.now(),
): string {
  const zh = lang === 'zh-CN';
  const unknown = zh ? '它还不能开始。' : "It can't start yet.";
  if (reason.kind === 'limit') {
    const agent = resolveAgent(reason.agentId, agentName);
    if (reason.resetsAt !== undefined && Number.isFinite(reason.resetsAt) && reason.resetsAt > now) {
      const time = usageLimitsResetTime(reason.resetsAt, now, lang);
      if (byAgent) {
        return zh
          ? `${agent} 的套餐限额用完了。到 ${time} 自动开始，除非你固定别的智能体。`
          : `${agent} has reached its plan limit. The step starts at ${time} unless you pin someone else.`;
      }
      return zh
        ? `${agent} 的套餐限额用完了。这一步会在 ${time} 开始。`
        : `${agent} has reached its plan limit. The step starts at ${time}.`;
    }
    return zh ? `${agent} 的套餐限额用完了。` : `${agent} has reached its plan limit.`;
  }
  if (reason.kind === 'unusable') {
    const agent = resolveAgent(reason.agentId, agentName);
    switch (reason.why) {
      case 'disabled': return zh ? `${agent} 已关闭。` : `${agent} is turned off.`;
      case 'removed': return zh ? `${agent} 已被移除。` : `${agent} was removed.`;
      case 'harness': return zh ? `${agent} 不能执行工作流步骤。` : `${agent} can't run workflow steps.`;
      case 'model': return zh ? `${agent} 不再列出固定时选的模型。` : `${agent} no longer lists the model it was pinned with.`;
      case 'effort': return zh ? `${agent} 不再提供固定时选的推理强度。` : `${agent} no longer offers the effort it was pinned with.`;
      case 'no_kettu':
        return zh
          ? `${agent} 没有鱼鱼 Code 的工具，步骤要用它上报。`
          : `${agent} doesn't have Yuyu Code's tools, which a step reports with.`;
      default: return zh ? `${agent} 还没准备好。` : `${agent} isn't ready yet.`;
    }
  }
  if (reason.kind === 'tools') {
    const missing = reason.missing ?? [];
    if (missing.length === 0) return unknown;
    const tools = missing.join(', ');
    return zh
      ? `它要用 ${tools}，这台电脑上没装或已关掉。在市场里装好后重试。`
      : `It needs ${tools}, which this computer doesn't have installed and on. Add it in the Marketplace, then retry.`;
  }
  if (reason.kind === 'no_agent') {
    return zh
      ? '没有允许 Auto 选的智能体。去这台电脑的智能体设置里打开一个，或者选一个。'
      : "No agent is allowed for Auto. Turn one on in the computer's Agents settings, or choose one.";
  }
  if (reason.kind === 'no_picker') {
    return zh
      ? '没有步骤交棒给它，需要你选一个智能体。'
      : 'No step handed off to it, so it needs someone chosen.';
  }
  if (reason.kind === 'picking') {
    return zh ? '它在等前一步选人。' : 'It waits for the step before it to pick who does it.';
  }
  if (reason.kind === 'host_offline') {
    if (!reason.host) return unknown;
    return zh
      ? `主机“${reason.host}”当前离线，重新连上后自动开始。`
      : `Host “${reason.host}” is offline. The step starts once it reconnects.`;
  }
  if (reason.kind === 'host_unknown') {
    if (!reason.host) return unknown;
    return zh
      ? `主机“${reason.host}”未与这台电脑配对，请先配对或固定到其他主机。`
      : `Host “${reason.host}” isn't paired with this computer. Pair it or pin another host.`;
  }
  if (reason.kind === 'project_unknown') {
    if (!reason.host || !reason.project) return unknown;
    return zh
      ? `主机“${reason.host}”上未找到项目“${reason.project}”。请核对步骤的远端项目配置，或在该主机上添加该项目后重试。`
      : `Project “${reason.project}” wasn't found on host “${reason.host}”. Check the step's remote project setting or add it on that host, then retry.`;
  }
  if (reason.kind === 'pool_unavailable') {
    if (reason.empty === true) {
      return zh
        ? '本次任务的 Auto 候选池为空。请至少添加一个智能体 + 模型组合，或解除本次任务的候选池限制后继续。'
        : "This task's Auto candidate pool is empty. Add at least one Agent + Model or clear the pool restriction to continue.";
    }
    const issues = reason.issues ?? [];
    if (issues.length === 0) return unknown;
    const summary = issues
      .slice(0, 3)
      .map((issue: BlockedPoolIssue): string => formatPoolIssue(issue, zh, agentName))
      .join('; ');
    return zh
      ? `本次任务的 Auto 候选池中当前没有可用组合：${summary}。`
      : `No candidate in this task's Auto pool is currently usable: ${summary}.`;
  }
  if (reason.kind === 'pool_conflict') {
    const agent = resolveAgent(reason.agentId, agentName);
    const model = reason.model !== undefined && reason.model.length > 0
      ? reason.model
      : (zh ? '默认模型' : 'default model');
    if (reason.conflict === 'pin') {
      return zh
        ? `该步骤固定了 ${agent}（${model}），但不在本次任务锁定的 Auto 候选池中。请调整候选池、改选池内模型或切回 Auto。`
        : `This step is pinned to ${agent} (${model}), which is outside this task's locked Auto candidate pool. Adjust the pool, pin an in-pool model, or switch this step back to Auto.`;
    }
    if (reason.conflict === 'review') {
      return zh
        ? `该审查步骤不能复用被审步骤使用的 ${agent}（${model}），且本次任务的 Auto 候选池中没有其他可用组合。`
        : `This review step cannot reuse ${agent} (${model}) from the reviewed step, and no other usable candidate exists in this task's Auto candidate pool.`;
    }
    return unknown;
  }
  return unknown;
}

export function taskBlockedElsewhereText(reason: BlockedReason, lang: string): string | undefined {
  const zh = lang === 'zh-CN';
  if (reason.kind === 'limit') {
    return zh ? '要忽略限额继续，请到电脑上处理。' : 'To ignore the limit and continue, use your computer.';
  }
  if (reason.kind === 'host_offline' || reason.kind === 'host_unknown') {
    if (!reason.host) return undefined;
    return zh ? '要转到本机续跑，请到电脑上处理。' : 'To run it locally instead, use your computer.';
  }
  if (reason.kind === 'pool_unavailable') {
    const issues = reason.issues ?? [];
    if (reason.empty !== true && issues.length === 0) return undefined;
    if (issues.some((issue: BlockedPoolIssue): boolean => issue.why === 'limit')) {
      return zh
        ? '要调整候选池或忽略限额，请到电脑上处理。'
        : 'To change the Auto pool or ignore the limit, use your computer.';
    }
    return zh ? '要调整候选池，请到电脑上处理。' : 'To change the Auto pool, use your computer.';
  }
  if (reason.kind === 'pool_conflict') {
    if (reason.conflict === 'pin') {
      return zh ? '要调整候选池，请到电脑上处理。' : 'To change the Auto pool, use your computer.';
    }
    if (reason.conflict === 'review') {
      return zh
        ? '要允许同模型审查或调整候选池，请到电脑上处理。'
        : 'To allow the same model or change the Auto pool, use your computer.';
    }
  }
  return undefined;
}

export function taskPausedText(pause: TaskNeedPause | undefined, lang: string): string {
  const zh = lang === 'zh-CN';
  if (pause === undefined) {
    return zh ? '请在电脑上继续。' : 'Continue it on your computer.';
  }
  if (pause.kind === 'max_rounds') {
    return zh
      ? `已完成 ${pause.rounds}/${pause.limit} 轮步骤。任务已安全暂停，等你决定是否继续。`
      : `Completed ${pause.rounds} of ${pause.limit} total rounds. Execution is paused safely so you can decide whether to continue.`;
  }
  const minutes = Math.max(0, Math.floor(pause.elapsedMs / 60000));
  return zh
    ? `持续运行已达 ${minutes} 分钟（上限 ${pause.limit} 分钟）。任务已安全暂停，等你决定是否继续。`
    : `Active runtime reached ${minutes} min (limit ${pause.limit} min). Execution is paused safely so you can decide whether to continue.`;
}

export function taskPauseNotePlaceholder(lang: string): string {
  return lang === 'zh-CN' ? '给续跑步骤的补充说明（可选）' : 'Optional note for resumed steps';
}

export function taskPauseExtendLabel(pause: TaskNeedPause, lang: string): string {
  const zh = lang === 'zh-CN';
  if (pause.kind === 'max_duration') {
    return zh ? '加时 30 分钟并继续' : 'Add 30 minutes and continue';
  }
  return zh ? '加 5 轮并继续' : 'Add 5 rounds and continue';
}

export function taskStuckReasonText(
  reason: StuckReason | undefined,
  stepName: string,
  lang: string,
  fallback: string,
): string {
  const zh = lang === 'zh-CN';
  switch (reason) {
    case 'send_back_limit':
      return zh
        ? `${stepName} 已经退回了工作流允许的次数。`
        : `${stepName} was sent back as often as the workflow allows.`;
    case 'no_report':
      return zh ? '它的会话没上报就停了。' : 'Its session stopped without reporting.';
    case 'no_pick':
      return zh ? '它的会话没给下一步选人就停了。' : 'Its session stopped without picking who does the next step.';
    case 'picks_refused':
      return zh ? '连续三次选人都不成立。' : 'Three picks in a row didn’t hold.';
    case 'session_gone':
      return zh ? '它的会话被删除了。' : 'Its session was deleted.';
    case 'start_failed':
      return zh ? '它的会话启动失败。' : 'Its session couldn’t start.';
    case 'merge_failed':
      return zh ? '汇合时合并分支失败。' : 'Merging the branches at the join failed.';
    case 'paths_outside':
      return zh ? '它改动了允许路径之外的文件：' : 'It changed files outside the paths it may change:';
    default:
      return fallback;
  }
}

export function taskUnknownNeedText(lang: string): string {
  return lang === 'zh-CN' ? '请到电脑上处理这一步。' : 'Handle this step on your computer.';
}

export function taskPausedLibraryLine(step: string, lang: string): string {
  return lang === 'zh-CN'
    ? `${step} 已达工作流上限，暂停中`
    : `${step} is paused at the workflow's limit`;
}
