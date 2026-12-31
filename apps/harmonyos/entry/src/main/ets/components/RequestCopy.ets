// Localized 1-line summaries and icons for pending OpenRequests and NeedItems,
// used by RequestBar, RequestSheet, and waiting project rows.

import {
  botWorkRequestTitle,
  actionableTaskNeeds,
  decisionEntryOf,
  describeFileAccessPath,
  displayYuyuServerName,
  extractPermissionCommand,
  extractPlanSteps,
  extractPlanTitle,
  extractQuestionPrompt,
  folderTrustTitleText,
  handoffTitleText,
  inferFileAccessHomeDir,
  isDestructivePermission,
  mcpChangeTurnsOn,
  permissionHeadline,
  visibleInlineText,
  permissionTitle,
  projectMcpIsWhole,
} from '@yuyu/kit';
import type { OpenRequest, TaskViewSummary, WorkflowSuggestionItem } from '@yuyu/kit';
import type { NeedItem, PendingSessionAskState } from '../state/RequestStore';
import type { AppLanguage } from '../theme/Strings';
import { botStrings } from '../theme/BotStrings';
import { formatCount } from '../state/CountWords';
import { homeNewSessionStrings } from '../theme/HomeNewSessionStrings';
import { sessionStrings } from '../theme/SessionStrings';
import { projectStrings } from '../theme/ProjectStrings';
import { requestStrings } from '../theme/RequestStrings';
import { yuyuUiCopy } from '../yuyu/YuyuUiCopy';
import { routineChangeActionHeading, routineCopy } from '../theme/RoutineStrings';
import { sshAccessSubtitle, sshExecHeading, sshSessionStrings } from '../theme/SshSessionStrings';
import { extensionChangeHeadline, extensionChangeInboxKindLabel } from '../yuyu/YuyuExtensionChangeText';
import { botRemovalTitle } from '../yuyu/YuyuBotRemovalText';
import { botAsksText } from '../yuyu/YuyuPersonalAgentText';

export function sessionReasonText(reason: string, lang: AppLanguage): string {
  switch (reason) {
    case 'awaiting_permission': return sessionStrings(lang).remoteStatusNeedsApproval;
    case 'awaiting_question': return sessionStrings(lang).ask;
    case 'plan_approval': return requestStrings(lang).planReady;
    case 'auth_required': return homeNewSessionStrings(lang).signInNeeded;
    default: return projectStrings(lang).needsYouTitle;
  }
}

/** Concise one-line headline describing an OpenRequest (for RequestBar & project waiting rows). */
export function openRequestHeadline(
  req: OpenRequest,
  folder: string,
  hostName: string,
  lang: AppLanguage,
): string {
  const s = requestStrings(lang);
  const bs = botStrings(lang);
  switch (req.kind) {
    case 'permission': {
      const perm = req.entry?.permission;
      if (perm === undefined) return '';
      return permissionHeadline(perm, folder, lang === 'zh-CN');
    }
    case 'plan': {
      const md = req.entry?.permission?.plan?.markdown ?? '';
      const steps = extractPlanSteps(md).length;
      return steps > 0 ? `${s.planReady} · ${s.planSteps.replace('{n}', String(steps))}` : s.planReady;
    }
    case 'questions': {
      const q = req.entry?.question;
      const firstQ = q !== undefined
        ? (q.prompts !== undefined && q.prompts.length > 0 ? q.prompts[0].prompt : q.prompt)
        : '';
      return firstQ.length > 0 ? firstQ : (lang === 'zh-CN' ? '有个问题需要你回答' : 'Has a question for you');
    }
    case 'mcp_ask': {
      const perm = req.entry?.permission;
      const rawServer = perm?.elicitation?.server ?? perm?.askedElicitation?.server;
      const srv = rawServer !== undefined
        ? displayYuyuServerName(rawServer, lang === 'zh-CN')
        : (perm !== undefined ? permissionTitle(perm, lang) : 'MCP');
      return s.asksForInput.replace('{server}', srv);
    }
    case 'settings': {
      const e = req.entry?.settingsChange;
      return s.settingsChangeTitle.replace('{n}', String(e?.items.length ?? 0)).replace('{host}', hostName);
    }
    case 'surface': {
      const e = req.entry?.surfaceAccess;
      if (e === undefined) return '';
      if (e.browserUpload !== undefined) {
        const match = e.browserUpload.url.match(/^[a-zA-Z][a-zA-Z0-9+.-]*:\/\/([^/?#]+)/);
        const host = match !== null ? match[1] : (e.browserUpload.url || e.targetName);
        return formatCount(e.browserUpload.files.length, s.browserUploadTitleOne, s.browserUploadTitle)
          .replace('{host}', host);
      }
      if (e.browserTarget === true) {
        return s.browserTargetTitle.replace('{name}', e.targetName);
      }
      if (e.surface === 'terminal' && e.rename !== undefined && e.rename.length > 0) {
        return s.surfaceRenameTitle.replace('{old}', e.targetName).replace('{name}', e.rename);
      }
      return (e.surface === 'terminal' ? s.useTerminalTitle : s.useTabTitle).replace('{name}', e.targetName);
    }
    case 'file_access': {
      const e = req.entry?.fileAccess;
      if (e === undefined) return s.fileAccessToolTitle;
      const homeDir: string = inferFileAccessHomeDir(e.paths);
      const first: string = e.paths.length > 0
        ? describeFileAccessPath(e.paths[0], homeDir, e.hasDirectory).name
        : s.fileAccessDoneFileFallback;
      if (e.paths.length > 1) {
        return `${s.fileAccessToolTitle} · ${s.fileAccessFallbackMore
          .replace('{file}', first)
          .replace('{count}', String(e.paths.length - 1))}`;
      }
      return `${s.fileAccessToolTitle} · ${first}`;
    }
    case 'device': {
      const e = req.entry?.deviceAccess;
      return lang === 'zh-CN' ? `使用 ${e?.deviceName ?? ''}` : `Use ${e?.deviceName ?? ''}`;
    }
    case 'project_mcp': {
      const e = req.entry?.projectMcp;
      if (e === undefined) return '';
      if (e.folderTrust === true) return folderTrustTitleText('', lang);
      return projectMcpIsWhole(e) ? s.projectSettingsTitle : s.projectMcpTitle.replace('{n}', String(e.servers.length));
    }
    case 'extension_change': {
      const e = req.entry?.extensionChange;
      return e !== undefined ? extensionChangeHeadline(e, lang) : '';
    }
    case 'mcp_change': {
      const e = req.entry?.mcpChange;
      if (e === undefined) return '';
      if (e.action === 'add' && e.server !== undefined) {
        return s.mcpAddTitle.replace('{name}', visibleInlineText(e.server.title)).replace('{host}', hostName);
      }
      const what = e.items.length === 1 ? visibleInlineText(e.items[0].title) : String(e.items.length);
      return (mcpChangeTurnsOn(e) ? s.mcpSwitchOnTitle : s.mcpSwitchOffTitle).replace('{what}', what);
    }
    case 'bot_change': {
      const e = req.entry?.botChange;
      if (e === undefined) return '';
      const verb = e.action === 'create' ? bs.createBotCard
        : (e.action === 'update' ? bs.updateBotCard : (e.action === 'delete' ? bs.deleteBotCard : bs.updateBotRoleCard));
      return `${verb} · ${visibleInlineText(e.bot.name)}`;
    }
    case 'bot_target_access': {
      const e = req.entry?.botTargetAccess;
      if (e === undefined) return '';
      if (e.unregisterProjectOnly === true) return botRemovalTitle(lang);
      if (e.handoff !== undefined) return handoffTitleText(e.handoff, lang);
      const botName = visibleInlineText(e.botName);
      const target = visibleInlineText(e.requestedProjectName ?? e.hostName);
      return lang === 'zh-CN' ? `放行 ${botName} 访问 ${target}` : `Allow ${botName} access to ${target}`;
    }
    case 'bot_ssh_access': {
      const e = req.entry?.botSshAccess;
      if (e === undefined) return '';
      const botName = visibleInlineText(e.botName);
      const alias = visibleInlineText(e.alias);
      return lang === 'zh-CN' ? `放行 ${botName} 连接 ${alias}` : `Allow ${botName} SSH to ${alias}`;
    }
    case 'ssh_access': {
      const e = req.entry?.sshAccess;
      if (e === undefined) return '';
      const ss = sshSessionStrings(lang);
      const sub = sshAccessSubtitle(e.targets.length, hostName, lang);
      return `${ss.accessCardLabel} · ${sub}`;
    }
    case 'ssh_exec': {
      const e = req.entry?.sshExec;
      if (e === undefined) return '';
      return sshExecHeading(e.targets.length, lang);
    }
    case 'ssh_rollout': {
      const e = req.entry?.sshExec;
      if (e === undefined) return '';
      const ss = sshSessionStrings(lang);
      const alias = e.canaryResult?.alias || e.canaryTargetAlias || (e.targets[0]?.alias ?? '');
      const passed = e.canaryResult?.status === 'ok';
      return (passed ? ss.canaryPassedTitle : ss.canaryFailedTitle).replace('{alias}', (): string => visibleInlineText(alias));
    }
    case 'bot_channel_reply': {
      const e = req.entry?.botChannelReply;
      if (e === undefined) return '';
      const dest = e.chatTitle ?? e.channelTitle;
      return lang === 'zh-CN' ? `审核发往 ${dest} 的回复` : `Review reply to ${dest}`;
    }
    case 'bot_work_request': {
      const e = req.entry?.botWorkRequest;
      if (e === undefined) return '';
      const asked = req.asks !== undefined ? openRequestHeadline(req.asks, folder, hostName, lang) : '';
      return botAsksText(e.askedBy, asked.length > 0 ? asked : botWorkRequestTitle(e, lang), lang);
    }
    case 'bot_delivery': {
      const e = req.entry?.botDelivery;
      if (e === undefined) return '';
      return e.title.length > 0 ? e.title : (lang === 'zh-CN' ? '代码改动待交付' : 'Changes ready to deliver');
    }
    case 'project_hooks': {
      const e = req.entry?.projectHooks;
      return s.projectHooksTitle.replace('{n}', String(e?.hooks.length ?? 0));
    }
    case 'memory': {
      const e = req.entry?.memoryWrite;
      if (e === undefined) return '';
      const title = e.draft?.title || e.title;
      if (e.action === 'update') return s.memoryUpdateTitle.replace('{title}', title);
      if (e.action === 'forget') return s.memoryForgetTitle.replace('{title}', title);
      return s.memoryRememberTitle.replace('{title}', title);
    }
    case 'control': {
      const e = req.entry?.controlAsk;
      if (e === undefined) return '';
      const base = e.step === 'sign_in' ? s.controlSignIn
        : (e.step === 'code' ? s.controlCode : (e.step === 'check' ? s.controlCheck : s.controlOther));
      return e.target !== undefined && e.target.length > 0 ? `${base} · ${e.target}` : base;
    }
    case 'host_request': {
      const e = req.entry?.hostRequest;
      if (e === undefined) return '';
      if (e.subjectKind === 'site') return s.openSiteTitle.replace('{origin}', e.origin ?? '');
      if (e.subjectKind === 'app') return s.useAppTitle.replace('{app}', e.appName ?? '').replace('{host}', hostName);
      return s.computerSetupTitle.replace('{host}', hostName);
    }
    case 'publish': {
      const e = req.entry?.marketPublish;
      if (e === undefined) return '';
      if (e.action === 'unlist') return s.unlistTitle.replace('{name}', visibleInlineText(e.item.name));
      if (e.action === 'delete') return s.publishDeleteTitle.replace('{name}', visibleInlineText(e.item.name));
      return s.publishNewTitle.replace('{name}', visibleInlineText(e.item.name));
    }
    case 'report': {
      const e = req.entry?.problemReport;
      return s.reportTitle.replace('{title}', e?.title ?? '');
    }
    case 'suggestion': {
      const card: WorkflowSuggestionItem | undefined = req.suggestion;
      return card?.title ?? card?.workflowName ?? (lang === 'zh-CN' ? '工作流建议' : 'Workflow suggestion');
    }
    case 'genui': {
      const title = req.entry?.genUi?.title ?? '';
      return title.length > 0 ? title : yuyuUiCopy(lang).genUiFallbackTitle;
    }
    case 'decision': {
      const d = decisionEntryOf(req.entry);
      return d !== undefined && d.title.length > 0 ? d.title : s.kindDecision;
    }
    case 'routine_change': {
      const e = req.entry?.routineChange;
      if (e === undefined) return '';
      const verb = routineChangeActionHeading(e.action, lang);
      return e.routine.name.length > 0 ? `${verb} · ${visibleInlineText(e.routine.name)}` : verb;
    }
    default: return '';
  }
}

/** One-line summary shown in RequestBar or a waiting session row. */
export function needItemSummary(
  item: NeedItem,
  askState: PendingSessionAskState | undefined,
  taskView: TaskViewSummary | undefined,
  lang: AppLanguage,
): string {
  const ps = projectStrings(lang);
  if (item.kind === 'task' && item.task !== undefined) {
    const actionable = taskView !== undefined ? actionableTaskNeeds(taskView) : [];
    const primaryNeed = actionable.length > 0 ? actionable[0] : undefined;
    if (primaryNeed?.kind === 'review') {
      return lang === 'zh-CN' ? '等待审查通过' : 'Ready for your review';
    }
    if (primaryNeed?.kind === 'person' || primaryNeed?.kind === 'asking') {
      return lang === 'zh-CN' ? '需要你的输入' : 'Needs your input';
    }
    if (primaryNeed?.kind === 'circuit_breaker') {
      return lang === 'zh-CN' ? '已达工作流上限，等你决定' : "Paused at the workflow's limit";
    }
    if (primaryNeed?.kind === 'stuck' || primaryNeed?.kind === 'blocked' || item.task.error) {
      return lang === 'zh-CN' ? '任务卡住，需要处理' : 'Task stuck — needs attention';
    }
    if (primaryNeed?.kind === 'end_merge') {
      return lang === 'zh-CN' ? '分支合并冲突待解决' : 'Merge conflict to resolve';
    }
    if (item.task.needsYou) {
      return lang === 'zh-CN' ? '等待审查或继续' : 'Waiting for review';
    }
    return ps.waitingForYou;
  }
  if (item.request !== undefined) {
    const direct = openRequestHeadline(item.request, item.folder, item.hostName, lang);
    if (direct.length > 0) return direct;
  }
  if (item.kind === 'routine_run') {
    if (askState !== undefined && askState.requests.length > 0) {
      const first = openRequestHeadline(askState.requests[0], item.folder, item.hostName, lang);
      if (first.length > 0) return first;
    }
    return routineCopy(lang).needWaitingSubtitle;
  }
  if (askState !== undefined && askState.requests.length > 0) {
    const first = openRequestHeadline(askState.requests[0], item.folder, item.hostName, lang);
    if (first.length > 0) return first;
  }
  if (!item.hostOnline) {
    return ps.requestOfflineHost.replace('{host}', item.hostName);
  }
  if (askState !== undefined && askState.loading) {
    return ps.readingRequest;
  }
  if (item.session?.needsYouReason === 'plan_approval') {
    return requestStrings(lang).planReady;
  }
  if (item.session?.needsYouReason === 'awaiting_question') {
    return lang === 'zh-CN' ? '有个问题需要你回答' : 'Has a question for you';
  }
  return ps.waitingForYou;
}

export interface InboxRequestRowTitle {
  text: string;
  mono: boolean;
}

export interface InboxRequestKindInfo {
  label: string;
  destructive: boolean;
}

/** Primary one-line title for an Overview Inbox waiting-request row. */
export function inboxRequestRowTitle(
  item: NeedItem,
  askState: PendingSessionAskState | undefined,
  taskView: TaskViewSummary | undefined,
  lang: AppLanguage,
): InboxRequestRowTitle {
  // Another Bot's request is told with its name, any other by what it asks alone.
  const named = item.request?.entry?.botWorkRequest?.askedBy !== undefined;
  const req = named ? item.request : item.request?.asks ?? item.request;
  if (req !== undefined) {
    if (req.kind === 'permission' && req.entry?.permission !== undefined) {
      const cmd = extractPermissionCommand(req.entry.permission, lang === 'zh-CN');
      if (cmd.length > 0) {
        return { text: cmd, mono: true };
      }
    }
    if (req.kind === 'questions') {
      const prompt = extractQuestionPrompt(req.entry);
      if (prompt.length > 0) {
        return { text: prompt, mono: false };
      }
    }
    if (req.kind === 'plan' && req.entry?.permission !== undefined) {
      const planTitle = extractPlanTitle(req.entry.permission.plan?.markdown, permissionTitle(req.entry.permission, lang));
      if (planTitle.length > 0) {
        return { text: planTitle, mono: false };
      }
    }
    const headline = openRequestHeadline(req, item.folder, item.hostName, lang);
    if (headline.length > 0) {
      return { text: headline, mono: false };
    }
  }
  return { text: needItemSummary(item, askState, taskView, lang), mono: false };
}

/** Localized kind label for an Overview Inbox waiting-request row's second line. */
export function inboxRequestKindInfo(item: NeedItem, lang: AppLanguage): InboxRequestKindInfo {
  const s = requestStrings(lang);
  if (item.kind === 'task') {
    return { label: s.kindWorkflow, destructive: false };
  }
  const req = item.request;
  if (req === undefined) {
    if (item.session?.needsYouReason === 'plan_approval') {
      return { label: s.kindPlan, destructive: false };
    }
    if (item.session?.needsYouReason === 'awaiting_question') {
      return { label: s.kindQuestion, destructive: false };
    }
    return { label: s.kindRequest, destructive: false };
  }
  switch (req.kind) {
    case 'permission': {
      const perm = req.entry?.permission;
      const destructive = perm !== undefined && isDestructivePermission(perm);
      return {
        label: destructive ? `${s.kindPermission} · ${s.destructive}` : s.kindPermission,
        destructive,
      };
    }
    case 'questions':
      return { label: s.kindQuestion, destructive: false };
    case 'plan':
      return { label: s.kindPlan, destructive: false };
    case 'mcp_ask':
    case 'project_mcp':
    case 'mcp_change':
      return { label: s.kindMcp, destructive: false };
    case 'device':
      return { label: s.kindDevice, destructive: false };
    case 'surface':
      return { label: s.kindSurface, destructive: false };
    case 'settings':
      return { label: s.kindSettings, destructive: false };
    case 'memory':
      return { label: s.kindMemory, destructive: false };
    case 'control':
      return { label: s.kindControl, destructive: false };
    case 'ssh_access':
    case 'ssh_exec':
    case 'ssh_rollout':
      return { label: s.kindSsh, destructive: false };
    case 'bot_change':
    case 'bot_target_access':
    case 'bot_ssh_access':
    case 'bot_channel_reply':
    case 'bot_work_request':
    case 'bot_delivery':
      return { label: s.kindBot, destructive: false };
    case 'routine_change':
      return { label: s.kindRoutine, destructive: false };
    case 'extension_change':
      return { label: extensionChangeInboxKindLabel(lang), destructive: false };
    case 'publish':
      return { label: s.kindPublish, destructive: false };
    case 'report':
      return { label: s.kindReport, destructive: false };
    case 'suggestion':
      return { label: s.kindWorkflow, destructive: false };
    case 'decision':
      return { label: s.kindDecision, destructive: false };
    case 'file_access':
      return { label: s.kindFileAccess, destructive: false };
    default:
      return { label: s.kindRequest, destructive: false };
  }
}
