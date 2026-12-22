// Unified bottom thumb-zone RequestDock replacing ComposerBar while a request waits,
// with liquid-glass material, multi-request pager, countdown timers, Reply instead,
// PlanDock, PublishDock, ReportDock, and standard DockActions —
// ported from Kettu for iOS RequestDock.swift, RequestChoices.swift, McpDocks.swift, and SheetParts.swift.

import {
  applyExtensionChangeRpcOutcome,
  beginExtensionChangeAnswer,
  botGrantLevelsUpTo,
  botTargetAccessRequestedLevel,
  botWorkRequestTitle,
  canSubmitExtensionChangeAnswer,
  classifyExtensionChangeError,
  createExtensionChangeAnswerState,
  decisionEntryOf,
  describeFileAccessPath,
  extensionChangeAnswerStateFor,
  extractPlanSteps,
  inferFileAccessHomeDir,
  isDestructivePermission,
  isNewMarketListing,
  isNewMarketVersion,
  isValidPublisherHandle,
  KETTU_ALLOW_BOT_MCP_OPTION_ID,
  mcpChangeTurnsOn,
  parseMarkdown,
  permissionAllows,
  permissionRiskOf,
  permissionSubject,
  permissionTarget,
  planBuildOptions,
  planFeedbackOption,
  preferredPlanOptionId,
  projectMcpIsWhole,
  pruneExtensionChangeAnswerMap,
  withExtensionChangeAnswerState,
} from '@yuyu/kit';
import type {
  BotChangeEntry,
  BotGrantLevel,
  BotHostProjectMode,
  BotSshAccessDecision,
  BotTargetAccessDecision,
  ControlAskEntry,
  DecisionAnswerKind,
  DecisionEntry,
  DeviceAccessEntry,
  ExtensionChangeAnswerMap,
  ExtensionChangeAnswerState,
  ExtensionChangeDecision,
  ExtensionChangeEntry,
  FileAccessEntry,
  HostRequestEntry,
  MarketPublishEntry,
  MarketPublishVisibility,
  McpChangeEntry,
  MemoryWriteEntry,
  OpenRequest,
  PermissionOption,
  PermissionRequest,
  ProblemReportEntry,
  ProjectHooksEntry,
  ProjectMcpEntry,
  RoutineChangeDecision,
  RoutineChangeEntry,
  SettingsChangeEntry,
  SshAccessDecision,
  SshAccessEntry,
  SshExecDecision,
  SshExecEntry,
  SshLeaseDurationMinutes,
  SshRolloutDecision,
  SurfaceAccessEntry,
  SurfaceAccessUploadFile,
  WorkflowSuggestionItem,
} from '@yuyu/kit';
import { common } from '@kit.AbilityKit';
import type { AppStore } from '../state/AppStore';
import { openGuardedExternalLink } from '../state/ExternalLinkGuard';
import { HostCallError } from '../state/HostSessions';
import type { ThemePalette } from '../theme/Palette';
import { formatReportSubmitError } from '../yuyu/YuyuReportText';
import { yuyuUiCopy } from '../yuyu/YuyuUiCopy';
import type { AppLanguage } from '../theme/Strings';
import { botStrings } from '../theme/BotStrings';
import { botV2Strings, grantLevelTitle } from '../theme/BotV2Strings';
import { formatRequestBytes, requestStrings } from '../theme/RequestStrings';
import { routineChangeActionHeading } from '../theme/RoutineStrings';
import { sshExecHeading, sshSessionStrings } from '../theme/SshSessionStrings';
import { extensionChangeHeading } from '../yuyu/YuyuExtensionChangeText';
import { MONO_FONT_FAMILY, scaledFont } from '../theme/Typography';
import { AskedAccessRows, showsAskedAccess } from './AskedAccessRows';
import { DecisionDock, submitDecisionAnswer } from './DecisionCards';
import { DiffBlock } from './DiffBlock';
import { ExtensionChangeDock } from './ExtensionChangeCards';
import { YuyuIcon } from './YuyuIcon';
import { MarkdownText } from './MarkdownText';
import { McpChangeDock, ProjectSettingsDock } from './McpChangeCards';
import { RoutineChangeDock } from './RoutineChangeCards';
import { SshAccessDock, SshExecDock, SshRolloutDock } from './SshSessionCards';
import { showAppToast } from './ToastOverlay';
import { TurnDots } from './TurnDots';
import { permissionOptionLabel, planOptionLabel, RequestCountdown, RequestReasonBar } from './RequestCardParts';
import { PendingActionTracker } from '../yuyu/YuyuPendingActions';
import { pendingErrorMessage } from '../yuyu/YuyuPendingText';

interface DockActionSpec {
  id: string;
  label: string;
  icon: string;
  role: 'main' | 'decline' | 'more' | 'extra';
  dangerMain?: boolean;
  destructiveOutline?: boolean;
  tint?: string;
}

@Component
export struct RequestDock {
  @ObjectLink store: AppStore;
  @Prop sessionId: string = '';
  @Prop hostId: string = '';
  @Prop hostName: string = '';
  @Prop agentName: string = '';
  @Prop folder: string = '';
  @Prop @Watch('onRequestsChanged') requests: OpenRequest[] = [];
  @Prop online: boolean = true;
  @Prop palette: ThemePalette;
  @Prop lang: AppLanguage = 'en';
  @Prop textSizeIndex: number = 2;
  @Prop isDark: boolean = false;
  @State activeIndex: number = 0;
  // Dock-wide busy flag used solely by extension-approval submissions.
  @State busy: boolean = false;
  @State private pendingTick: number = 0;
  @State dockError: string = '';
  // PlanDock state
  @State planOptionId: string = '';
  @State planKeepMode: boolean = false;
  @State planFeedback: string = '';
  // PublishDock state
  @State pubVisibility: MarketPublishVisibility = 'public';
  @State pubHandle: string = '';
  @State pubNotes: string = '';
  // Bot target access downgrade level state
  @State botGrantLevel: BotGrantLevel = 'read';
  @State extAnswerStates: ExtensionChangeAnswerMap = {};
  private lastRequestId: string = '';
  private pendingActions: PendingActionTracker = new PendingActionTracker((): void => {
    this.pendingTick++;
  });
  @Prop hideReplyInstead: boolean = false;
  @Prop inSheet: boolean = false;
  onReplyInstead: () => void = () => {};
  onAnswered: () => void = () => {};
  onOpenDecisionCompare: (entry: DecisionEntry, selectedOptionId: string) => void = () => {};
  onOpenArtifactLink?: (rawUrl: string) => void;

  aboutToAppear(): void {
    this.syncActiveRequestState();
  }

  aboutToDisappear(): void {
    this.pendingActions.dispose();
  }

  private isReqBusy(reqId: string): boolean {
    const _t = this.pendingTick;
    void _t;
    return this.pendingActions.isGroupPending(`dock:${reqId}`);
  }

  private isActionSpinning(reqId: string, actionId: string): boolean {
    const _t = this.pendingTick;
    void _t;
    return this.pendingActions.isShowingSpinner(`dock:${reqId}:${actionId}`);
  }

  private spinningActionFor(reqId: string): string {
    const _t = this.pendingTick;
    void _t;
    const key = this.pendingActions.pendingKeyForGroup(`dock:${reqId}`);
    if (key.length === 0 || !this.pendingActions.isShowingSpinner(key)) return '';
    const prefix = `dock:${reqId}:`;
    return key.startsWith(prefix) ? key.substring(prefix.length) : '';
  }

  private async runTracked(reqId: string, actionId: string, fn: () => Promise<void>): Promise<void> {
    if (!this.online) return;
    this.dockError = '';
    await this.pendingActions.run(
      `dock:${reqId}:${actionId}`,
      fn,
      {
        groupKey: `dock:${reqId}`,
        onError: (err: Error, timedOut: boolean): void => {
          const msg = !timedOut && actionId.startsWith('report:')
            ? formatReportSubmitError(err, this.lang, yuyuUiCopy(this.lang).reportSendFailed)
            : pendingErrorMessage(err, timedOut, this.lang);
          this.dockError = msg;
          showAppToast(msg, '', undefined, 'alert-circle', 2.8);
        },
      },
    );
  }

  onRequestsChanged(): void {
    if (this.requests.length === 0) {
      this.activeIndex = 0;
      this.lastRequestId = '';
      this.extAnswerStates = {};
      return;
    }
    const liveIds = this.requests.map((r: OpenRequest): string => r.id);
    this.extAnswerStates = pruneExtensionChangeAnswerMap(this.extAnswerStates, liveIds);
    if (this.activeIndex >= this.requests.length) {
      this.activeIndex = this.requests.length - 1;
    }
    this.syncActiveRequestState();
  }

  private extAnswerStateFor(reqId: string): ExtensionChangeAnswerState {
    return extensionChangeAnswerStateFor(this.extAnswerStates, reqId);
  }

  private current(): OpenRequest | undefined {
    if (this.requests.length === 0) return undefined;
    const idx = Math.max(0, Math.min(this.activeIndex, this.requests.length - 1));
    return this.requests[idx];
  }

  private syncActiveRequestState(): void {
    const req = this.current();
    if (req === undefined || req.id === this.lastRequestId) return;
    this.lastRequestId = req.id;
    this.dockError = '';
    this.planKeepMode = false;
    this.planFeedback = '';
    if (req.kind === 'plan' && req.entry?.permission !== undefined) {
      this.planOptionId = preferredPlanOptionId(req.entry.permission.options);
    }
    if (req.kind === 'publish' && req.entry?.marketPublish !== undefined) {
      const pub = req.entry.marketPublish;
      this.pubVisibility = pub.visibility;
      this.pubHandle = pub.suggestedPublisher ?? '';
      this.pubNotes = pub.notes ?? '';
    }
    if (req.kind === 'bot_target_access' && req.entry?.botTargetAccess !== undefined) {
      this.botGrantLevel = botTargetAccessRequestedLevel(req.entry.botTargetAccess);
    }
  }

  private stepPage(delta: number): void {
    if (this.requests.length <= 1) return;
    const len = this.requests.length;
    this.activeIndex = (this.activeIndex + delta + len) % len;
    this.syncActiveRequestState();
  }

  private iconFor(req: OpenRequest): string {
    switch (req.kind) {
      case 'permission': {
        const k = req.entry?.permission?.toolKind;
        if (k === 'execute') return 'terminal';
        if (k === 'edit' || k === 'move') return 'edit';
        if (k === 'delete') return 'trash';
        if (k === 'read') return 'file';
        if (k === 'fetch') return 'globe';
        return 'sparkles';
      }
      case 'plan': return 'plan';
      case 'mcp_ask': return 'mcp';
      case 'settings': return 'settings';
      case 'surface': {
        const se = req.entry?.surfaceAccess;
        if (se?.browserUpload !== undefined) return 'upload';
        return se?.surface === 'terminal' ? 'terminal' : 'browser';
      }
      case 'file_access': return 'shield';
      case 'device': return 'phone';
      case 'project_mcp': return req.entry?.projectMcp !== undefined && projectMcpIsWhole(req.entry.projectMcp) ? 'folder' : 'mcp';
      case 'extension_change': return 'marketplace';
      case 'mcp_change': return 'mcp';
      case 'bot_change': return 'bot';
      case 'bot_target_access': return 'folder';
      case 'bot_ssh_access': return 'terminal';
      case 'ssh_access': return 'server';
      case 'ssh_exec': return 'terminal';
      case 'ssh_rollout': return req.entry?.sshExec?.canaryResult?.status === 'ok' ? 'check-circle' : 'alert';
      case 'bot_channel_reply': return 'bot';
      case 'bot_work_request': return 'bot';
      case 'bot_delivery': return 'branch';
      case 'project_hooks': return 'terminal';
      case 'memory': return 'brain';
      case 'control': {
        const surf = req.entry?.controlAsk?.surface;
        if (surf === 'browser') return 'browser';
        if (surf === 'device') return 'phone';
        if (surf === 'terminal') return 'terminal';
        return 'laptop';
      }
      case 'host_request': {
        const sub = req.entry?.hostRequest?.subjectKind;
        if (sub === 'site') return 'globe';
        if (sub === 'app') return 'browser';
        return 'laptop';
      }
      case 'publish': return 'marketplace';
      case 'report': return 'bug';
      case 'suggestion': return 'flowchart';
      case 'routine_change': return req.entry?.routineChange?.action === 'delete' ? 'trash' : 'routines';
      case 'decision': return 'layers';
      default: return 'sparkles';
    }
  }

  private headlineFor(req: OpenRequest): string {
    const s = requestStrings(this.lang);
    const bs = botStrings(this.lang);
    switch (req.kind) {
      case 'permission': {
        const perm: PermissionRequest | undefined = req.entry?.permission;
        if (perm === undefined) return '';
        const subj = permissionSubject(perm, this.folder, this.lang);
        // A title the computer wrote says it all, so no verb goes before it.
        if (perm.titleMessage !== undefined && permissionTarget(perm, this.folder) === undefined) return subj;
        if (perm.toolKind === 'execute') return this.lang === 'zh-CN' ? `运行 ${subj}` : `Run ${subj}`;
        if (perm.toolKind === 'edit') return this.lang === 'zh-CN' ? `编辑 ${subj}` : `Edit ${subj}`;
        if (perm.toolKind === 'delete') return this.lang === 'zh-CN' ? `删除 ${subj}` : `Delete ${subj}`;
        if (perm.toolKind === 'move') return this.lang === 'zh-CN' ? `移动 ${subj}` : `Move ${subj}`;
        if (perm.toolKind === 'read') return this.lang === 'zh-CN' ? `读取 ${subj}` : `Read ${subj}`;
        if (perm.toolKind === 'fetch') return this.lang === 'zh-CN' ? `访问 ${subj}` : `Fetch ${subj}`;
        return subj;
      }
      case 'plan': {
        const md = req.entry?.permission?.plan?.markdown ?? '';
        const steps = extractPlanSteps(md).length;
        return steps > 0 ? `${s.planReady} · ${s.planSteps.replace('{n}', String(steps))}` : s.planReady;
      }
      case 'mcp_ask': {
        const srv = req.entry?.permission?.elicitation?.server ?? req.entry?.permission?.title ?? 'MCP';
        return s.asksForInput.replace('{server}', srv);
      }
      case 'settings': {
        const e: SettingsChangeEntry | undefined = req.entry?.settingsChange;
        return s.settingsChangeTitle.replace('{n}', String(e?.items.length ?? 0)).replace('{host}', this.hostName);
      }
      case 'surface': {
        const e: SurfaceAccessEntry | undefined = req.entry?.surfaceAccess;
        if (e === undefined) return '';
        if (e.browserUpload !== undefined) {
          const m = e.browserUpload.url.match(/^[a-zA-Z][a-zA-Z0-9+.-]*:\/\/([^/?#]+)/);
          const host = m !== null ? m[1] : (e.browserUpload.url || e.targetName);
          return s.browserUploadTitle.replace('{count}', String(e.browserUpload.files.length)).replace('{host}', host);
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
        const e: FileAccessEntry | undefined = req.entry?.fileAccess;
        if (e === undefined) return s.fileAccessToolTitle;
        const agent = this.agentName.length > 0 ? this.agentName : 'Agent';
        if (e.access === 'write') {
          if (e.hasDirectory === true) return s.fileAccessTitleEditFolder.replace('{agent}', agent);
          if (e.paths.length > 1) {
            return s.fileAccessTitleEditFiles.replace('{agent}', agent).replace('{count}', String(e.paths.length));
          }
          return s.fileAccessTitleEditFile.replace('{agent}', agent);
        }
        if (e.hasDirectory === true) return s.fileAccessTitleReadFolder.replace('{agent}', agent);
        if (e.paths.length > 1) {
          return s.fileAccessTitleReadFiles.replace('{agent}', agent).replace('{count}', String(e.paths.length));
        }
        return s.fileAccessTitleReadFile.replace('{agent}', agent);
      }
      case 'device': {
        const e: DeviceAccessEntry | undefined = req.entry?.deviceAccess;
        return this.lang === 'zh-CN' ? `使用 ${e?.deviceName ?? ''}` : `Use ${e?.deviceName ?? ''}`;
      }
      case 'project_mcp': {
        const e: ProjectMcpEntry | undefined = req.entry?.projectMcp;
        if (e === undefined) return '';
        return projectMcpIsWhole(e) ? s.projectSettingsTitle : s.projectMcpTitle.replace('{n}', String(e.servers.length));
      }
      case 'extension_change': {
        const e: ExtensionChangeEntry | undefined = req.entry?.extensionChange;
        return e !== undefined ? extensionChangeHeading(e, this.lang) : '';
      }
      case 'mcp_change': {
        const e: McpChangeEntry | undefined = req.entry?.mcpChange;
        if (e === undefined) return '';
        if (e.action === 'add' && e.server !== undefined) {
          return s.mcpAddTitle.replace('{name}', e.server.title).replace('{host}', this.hostName);
        }
        const what = e.items.length === 1 ? e.items[0].title : String(e.items.length);
        return (mcpChangeTurnsOn(e) ? s.mcpSwitchOnTitle : s.mcpSwitchOffTitle).replace('{what}', what);
      }
      case 'bot_change': {
        const e: BotChangeEntry | undefined = req.entry?.botChange;
        if (e === undefined) return '';
        const verb = e.action === 'create' ? bs.createBotCard
          : (e.action === 'update' ? bs.updateBotCard : (e.action === 'delete' ? bs.deleteBotCard : bs.updateBotRoleCard));
        return `${verb} · ${e.bot.name}`;
      }
      case 'bot_target_access': {
        const e = req.entry?.botTargetAccess;
        if (e === undefined) return '';
        const target = e.requestedProjectName ?? e.hostName;
        if (e.registerProjectOnly === true) {
          return botV2Strings(this.lang).wantsRegisterProject
            .replace('{bot}', e.botName)
            .replace('{target}', target);
        }
        return this.lang === 'zh-CN' ? `放行 ${e.botName} 访问 ${target}` : `Allow ${e.botName} access to ${target}`;
      }
      case 'bot_ssh_access': {
        const e = req.entry?.botSshAccess;
        if (e === undefined) return '';
        return this.lang === 'zh-CN' ? `放行 ${e.botName} 连接 ${e.alias}` : `Allow ${e.botName} SSH to ${e.alias}`;
      }
      case 'ssh_access': {
        const e: SshAccessEntry | undefined = req.entry?.sshAccess;
        if (e === undefined) return '';
        const ss = sshSessionStrings(this.lang);
        const agent = this.agentName.length > 0 ? this.agentName : 'Agent';
        return ss.accessTitle.replace('{agent}', agent);
      }
      case 'ssh_exec': {
        const e: SshExecEntry | undefined = req.entry?.sshExec;
        if (e === undefined) return '';
        return sshExecHeading(e.targets.length, this.lang);
      }
      case 'ssh_rollout': {
        const e: SshExecEntry | undefined = req.entry?.sshExec;
        if (e === undefined) return '';
        const ss = sshSessionStrings(this.lang);
        const alias = e.canaryResult?.alias || e.canaryTargetAlias || (e.targets[0]?.alias ?? '');
        const passed = e.canaryResult?.status === 'ok';
        return (passed ? ss.canaryPassedTitle : ss.canaryFailedTitle).replace('{alias}', alias);
      }
      case 'bot_channel_reply': {
        const e = req.entry?.botChannelReply;
        if (e === undefined) return '';
        const dest = e.chatTitle ?? e.channelTitle;
        return this.lang === 'zh-CN' ? `审核发往 ${dest} 的回复` : `Review reply to ${dest}`;
      }
      case 'bot_work_request': {
        const e = req.entry?.botWorkRequest;
        if (e === undefined) return '';
        return botWorkRequestTitle(e, this.lang);
      }
      case 'bot_delivery': {
        const e = req.entry?.botDelivery;
        if (e === undefined) return '';
        return e.title.length > 0 ? e.title : (this.lang === 'zh-CN' ? '代码改动待交付' : 'Changes ready to deliver');
      }
      case 'project_hooks': {
        const e: ProjectHooksEntry | undefined = req.entry?.projectHooks;
        return s.projectHooksTitle.replace('{n}', String(e?.hooks.length ?? 0));
      }
      case 'memory': {
        const e: MemoryWriteEntry | undefined = req.entry?.memoryWrite;
        if (e === undefined) return '';
        const title = e.draft?.title || e.title;
        if (e.action === 'update') return s.memoryUpdateTitle.replace('{title}', title);
        if (e.action === 'forget') return s.memoryForgetTitle.replace('{title}', title);
        return s.memoryRememberTitle.replace('{title}', title);
      }
      case 'control': {
        const e: ControlAskEntry | undefined = req.entry?.controlAsk;
        if (e === undefined) return '';
        const base = e.step === 'sign_in' ? s.controlSignIn
          : (e.step === 'code' ? s.controlCode : (e.step === 'check' ? s.controlCheck : s.controlOther));
        return e.target !== undefined && e.target.length > 0 ? `${base} · ${e.target}` : base;
      }
      case 'host_request': {
        const e: HostRequestEntry | undefined = req.entry?.hostRequest;
        if (e === undefined) return '';
        if (e.subjectKind === 'site') return s.openSiteTitle.replace('{origin}', e.origin ?? '');
        if (e.subjectKind === 'app') return s.useAppTitle.replace('{app}', e.appName ?? '').replace('{host}', this.hostName);
        return s.computerSetupTitle.replace('{host}', this.hostName);
      }
      case 'publish': {
        const e: MarketPublishEntry | undefined = req.entry?.marketPublish;
        if (e === undefined) return '';
        if (e.action === 'unlist') return s.unlistTitle.replace('{name}', e.item.name);
        if (e.action === 'delete') return s.publishDeleteTitle.replace('{name}', e.item.name);
        return s.publishNewTitle.replace('{name}', e.item.name);
      }
      case 'report': {
        const e: ProblemReportEntry | undefined = req.entry?.problemReport;
        return s.reportTitle.replace('{title}', e?.title ?? '');
      }
      case 'suggestion': {
        const card: WorkflowSuggestionItem | undefined = req.suggestion;
        return card?.title ?? card?.workflowName ?? '';
      }
      case 'routine_change': {
        const e: RoutineChangeEntry | undefined = req.entry?.routineChange;
        if (e === undefined) return '';
        const verb = routineChangeActionHeading(e.action, this.lang);
        return e.routine.name.length > 0 ? `${verb} · ${e.routine.name}` : verb;
      }
      case 'decision': {
        const dec = req.entry !== undefined ? decisionEntryOf(req.entry) : undefined;
        return dec !== undefined && dec.title.length > 0
          ? dec.title
          : (this.lang === 'zh-CN' ? '请你决定' : 'Choose an option');
      }
      default: return '';
    }
  }

  private standardActions(req: OpenRequest): DockActionSpec[] {
    const s = requestStrings(this.lang);
    const bs = botStrings(this.lang);
    const bv2 = botV2Strings(this.lang);
    const main = (id: string, label: string, dangerMain: boolean = false): DockActionSpec =>
      ({ id, label, icon: 'check', role: 'main', dangerMain });
    const decline = (id: string, label: string): DockActionSpec =>
      ({ id, label, icon: 'close', role: 'decline', tint: this.palette.dangerStrong });
    const more = (id: string, label: string): DockActionSpec =>
      ({ id, label, icon: 'check-double', role: 'more', tint: this.palette.ok });

    switch (req.kind) {
      case 'permission': {
        const perm = req.entry?.permission;
        const destructive = perm !== undefined && isDestructivePermission(perm);
        const rawOpts = perm?.options ?? [];
        const opts = destructive
          ? rawOpts.filter((o: PermissionOption): boolean => o.kind !== 'allow_always')
          : rawOpts;
        const denyOpt = opts.find((o: PermissionOption): boolean => o.kind === 'reject_once') ??
          opts.find((o: PermissionOption): boolean => !permissionAllows(o.kind));
        const onceOpt = opts.find((o: PermissionOption): boolean => o.kind === 'allow_once');
        const botMcpOpt = destructive
          ? undefined
          : opts.find((o: PermissionOption): boolean => o.optionId === KETTU_ALLOW_BOT_MCP_OPTION_ID);
        const alwaysOpt = destructive
          ? undefined
          : opts.find((o: PermissionOption): boolean =>
              o.kind === 'allow_always' && o.optionId !== KETTU_ALLOW_BOT_MCP_OPTION_ID) ?? botMcpOpt;
        const shown = new Set<string>();
        const out: DockActionSpec[] = [];
        const first = onceOpt ?? alwaysOpt;
        if (first !== undefined) {
          shown.add(first.optionId);
          out.push({
            id: first.optionId,
            label: permissionOptionLabel(first, this.lang),
            icon: first.optionId === KETTU_ALLOW_BOT_MCP_OPTION_ID ? 'bot' : 'check',
            role: 'main',
            destructiveOutline: destructive && first === onceOpt,
          });
        }
        if (denyOpt !== undefined) {
          shown.add(denyOpt.optionId);
          const label = denyOpt.kind === 'reject_once' ? permissionOptionLabel(denyOpt, this.lang) : s.deny;
          out.push(decline(denyOpt.optionId, label));
        }
        if (alwaysOpt !== undefined && onceOpt !== undefined && !shown.has(alwaysOpt.optionId)) {
          shown.add(alwaysOpt.optionId);
          out.push({
            id: alwaysOpt.optionId,
            label: permissionOptionLabel(alwaysOpt, this.lang),
            icon: alwaysOpt.optionId === KETTU_ALLOW_BOT_MCP_OPTION_ID ? 'bot' : 'check-double',
            role: 'more',
            tint: alwaysOpt.optionId === KETTU_ALLOW_BOT_MCP_OPTION_ID ? this.palette.control : this.palette.ok,
          });
        }
        if (botMcpOpt !== undefined && !shown.has(botMcpOpt.optionId)) {
          shown.add(botMcpOpt.optionId);
          out.push({
            id: botMcpOpt.optionId,
            label: permissionOptionLabel(botMcpOpt, this.lang),
            icon: 'bot',
            role: 'extra',
            tint: this.palette.control,
          });
        }
        for (let i = 0; i < opts.length; i++) {
          if (!shown.has(opts[i].optionId)) {
            out.push({
              id: opts[i].optionId,
              label: permissionOptionLabel(opts[i], this.lang),
              icon: opts[i].optionId === KETTU_ALLOW_BOT_MCP_OPTION_ID
                ? 'bot'
                : (permissionAllows(opts[i].kind) ? 'check' : 'close'),
              role: 'extra',
              tint: opts[i].optionId === KETTU_ALLOW_BOT_MCP_OPTION_ID ? this.palette.control : this.palette.ink3,
            });
          }
        }
        return out;
      }
      case 'mcp_ask': {
        const opts = req.entry?.permission?.options ?? [];
        const allowOpt = opts.find((o: PermissionOption): boolean => permissionAllows(o.kind));
        const denyOpt = opts.find((o: PermissionOption): boolean => !permissionAllows(o.kind));
        const out: DockActionSpec[] = [];
        if (allowOpt !== undefined) out.push({ id: allowOpt.optionId, label: s.openPage, icon: 'external', role: 'main' });
        if (denyOpt !== undefined) out.push(decline(denyOpt.optionId, s.decline));
        return out;
      }
      case 'settings': return [main('change', s.settingsChangeAction), decline('keep', s.settingsKeepAction)];
      case 'surface': {
        const se = req.entry?.surfaceAccess;
        if (se?.browserUpload !== undefined) {
          return [main('allow', s.browserUploadAllow), decline('deny', s.dontAllow)];
        }
        if (se !== undefined && se.surface === 'terminal' && se.rename !== undefined && se.rename.length > 0) {
          return [main('allow', s.surfaceRenameAction), decline('deny', s.surfaceKeepNameAction)];
        }
        return [main('allow', s.allowForSession), decline('deny', s.dontAllow)];
      }
      case 'file_access': {
        return [{ id: 'decline', label: s.notNow, icon: 'close', role: 'decline', tint: this.palette.ink3 }];
      }
      case 'device': return [main('session', s.allowForSession), decline('deny', s.dontAllow), more('always', s.alwaysAllow)];
      case 'project_mcp': return [main('use', s.useAction), decline('skip', s.dontUseAction), more('all', s.useAllAction)];
      case 'mcp_change': {
        const e = req.entry?.mcpChange;
        const act = e?.action === 'add' ? s.mcpAddAction
          : (e !== undefined && mcpChangeTurnsOn(e) ? s.mcpTurnOnAction : s.mcpTurnOffAction);
        return [main('confirm', act), decline('decline', s.dontAction)];
      }
      case 'bot_change': {
        const e = req.entry?.botChange;
        const act = e?.action === 'create' ? bs.createAction
          : (e?.action === 'update' ? bs.updateAction : (e?.action === 'delete' ? bs.deleteAction : bs.saveRoleAction));
        return [main('confirm', act, e?.action === 'delete'), decline('decline', bs.dontAction)];
      }
      case 'bot_target_access': {
        const e = req.entry?.botTargetAccess;
        if (e?.registerProjectOnly === true) {
          return [
            { id: 'allow_permanent_register', label: bv2.addAsProjectAndAllow, icon: 'folder', role: 'main' },
            decline('decline', s.deny),
          ];
        }
        const canPromoteProject = e !== undefined &&
          e.requestedFolder === true &&
          e.hostId === null &&
          e.requestedProjectPath !== undefined &&
          e.requestedProjectPath.length > 0;
        const actions: DockActionSpec[] = [
          main('allow_once', s.allowOnce),
          decline('decline', s.deny),
          more('allow_permanent', canPromoteProject ? bv2.allowFolderPermanent : s.alwaysAllow),
        ];
        if (canPromoteProject) {
          actions.push({
            id: 'allow_permanent_register',
            label: bv2.addAsProjectAndAllow,
            icon: 'folder',
            role: 'extra',
            tint: this.palette.control,
          });
        }
        return actions;
      }
      case 'bot_ssh_access':
        return [
          main('allow_once', s.allowOnce),
          decline('decline', s.deny),
          more('allow_permanent', s.alwaysAllow),
        ];
      case 'project_hooks': return [main('use', s.runHooks), decline('skip', s.dontRunHooks), more('all', s.alwaysRunHooks)];
      case 'memory': {
        const e = req.entry?.memoryWrite;
        const allowLabel = e?.action === 'update' ? s.updateAction : (e?.action === 'forget' ? s.forgetAction : s.rememberAction);
        const denyLabel = e?.action === 'forget' ? s.keepAction : s.dontAction;
        return [main('remember', allowLabel), decline('skip', denyLabel)];
      }
      case 'control': return [
        main('done', s.done),
        { id: 'skipped', label: s.skip, icon: 'skip', role: 'decline', tint: this.palette.ink3 },
      ];
      case 'host_request': {
        const sub = req.entry?.hostRequest?.subjectKind;
        if (sub === 'computer_setup') {
          return [{ id: 'decline', label: s.notNow, icon: 'close', role: 'decline', tint: this.palette.ink3 }];
        }
        return [
          main('session', s.allowForSession),
          decline('deny', s.dontAllow),
          more(sub === 'site' ? 'project' : 'always', s.alwaysAllow),
        ];
      }
      case 'suggestion': {
        const card = req.suggestion;
        if (card === undefined || card.answer.kind === 'starting') return [];
        if (card.purpose === 'save') {
          return [main('save', s.workflowSaveAction), decline('not_save', s.workflowDontSaveAction)];
        }
        return [
          main('start', card.answer.kind === 'failed' ? s.workflowRetryAction : s.workflowStartAction),
          decline('decline', s.workflowDoHereAction),
        ];
      }
      default: return [];
    }
  }

  private async runAction(req: OpenRequest, actionId: string): Promise<void> {
    if (!this.online) return;
    await this.runTracked(req.id, actionId, async (): Promise<void> => {
      switch (req.kind) {
        case 'permission': {
          const perm = req.entry?.permission;
          if (perm !== undefined) await this.store.resolvePermission(this.sessionId, perm.requestId, actionId);
          break;
        }
        case 'mcp_ask': {
          const perm = req.entry?.permission;
          if (perm !== undefined) {
            const opt = perm.options.find((o: PermissionOption): boolean => o.optionId === actionId);
            if (opt !== undefined && permissionAllows(opt.kind) && (perm.elicitation?.url?.length ?? 0) > 0) {
              try {
                const ctx = this.getUIContext().getHostContext() as common.UIAbilityContext;
                openGuardedExternalLink(ctx, perm.elicitation!.url!, this.lang, { appLinkingOnly: false });
              } catch { /* ignore */ }
            }
            await this.store.resolvePermission(this.sessionId, perm.requestId, actionId);
          }
          break;
        }
        case 'settings':
          await this.store.answerSettingsChange(this.sessionId, req.entryId, actionId === 'change' ? 'change' : 'keep');
          break;
        case 'surface':
          await this.store.answerSurfaceAccess(this.sessionId, req.entryId, actionId === 'allow' ? 'allow' : 'deny');
          break;
        case 'file_access':
          await this.store.declineFileAccess(this.sessionId, req.entryId);
          break;
        case 'device':
          await this.store.answerDeviceAccess(
            this.sessionId, req.entryId, actionId === 'always' ? 'always' : (actionId === 'deny' ? 'deny' : 'session'));
          break;
        case 'project_mcp':
          await this.store.answerProjectMcp(
            this.sessionId, req.entryId, actionId === 'all' ? 'all' : (actionId === 'skip' ? 'skip' : 'use'));
          break;
        case 'mcp_change':
          await this.store.answerMcpChange(this.sessionId, req.entryId, actionId === 'confirm' ? 'confirm' : 'decline');
          break;
        case 'bot_change':
          await this.store.answerBotChange(
            this.sessionId, req.entryId, actionId === 'confirm' ? 'confirm' : 'decline', req.entry?.botChange?.bot.keepSessions);
          break;
        case 'bot_target_access': {
          const e = req.entry?.botTargetAccess;
          const registerProject = actionId === 'allow_permanent_register' ? true : undefined;
          const decision: BotTargetAccessDecision =
            (actionId === 'allow_permanent' || actionId === 'allow_permanent_register')
              ? 'allow_permanent'
              : (actionId === 'allow_once' ? 'allow_once' : 'decline');
          const paths: string[] | undefined = decision === 'decline'
            ? undefined
            : (e?.requestedProjectPath !== undefined ? [e.requestedProjectPath] : undefined);
          const projectMode: BotHostProjectMode | undefined = decision === 'decline'
            ? undefined
            : (paths !== undefined ? 'selected_projects' : 'all_projects');
          await this.store.answerBotTargetAccess(
            this.sessionId,
            req.entryId,
            decision,
            projectMode,
            paths,
            decision === 'decline' ? undefined : this.botGrantLevel,
            registerProject,
          );
          break;
        }
        case 'bot_ssh_access': {
          const e = req.entry?.botSshAccess;
          const decision: BotSshAccessDecision = actionId === 'allow_permanent' ? 'allow_permanent'
            : (actionId === 'allow_once' ? 'allow_once' : 'decline');
          await this.store.answerBotSshAccess(this.sessionId, req.entryId, decision, e?.level);
          break;
        }
        case 'project_hooks':
          await this.store.answerProjectHooks(
            this.sessionId, req.entryId, actionId === 'all' ? 'all' : (actionId === 'skip' ? 'skip' : 'use'));
          break;
        case 'memory':
          await this.store.answerMemory(this.sessionId, req.entryId, actionId === 'remember');
          break;
        case 'control':
          await this.store.answerControlAsk(this.sessionId, req.entryId, actionId === 'done' ? 'done' : 'skipped');
          break;
        case 'host_request': {
          const sub = req.entry?.hostRequest?.subjectKind;
          if (sub === 'site') {
            await this.store.answerBrowserOrigin(
              this.sessionId, req.entryId, actionId === 'project' ? 'project' : (actionId === 'deny' ? 'deny' : 'session'));
          } else if (sub === 'app') {
            await this.store.answerComputerApp(
              this.sessionId, req.entryId, actionId === 'always' ? 'always' : (actionId === 'deny' ? 'deny' : 'session'));
          } else {
            await this.store.declineComputerSetup(this.sessionId, req.entryId);
          }
          break;
        }
        case 'suggestion':
          if (req.suggestion !== undefined) {
            await this.store.answerWorkflowSuggestion(
              this.sessionId,
              req.suggestion.id,
              actionId === 'start' ? 'start'
                : (actionId === 'save' ? 'save' : (actionId === 'not_save' ? 'not_save' : 'decline')),
            );
          }
          break;
        case 'routine_change':
          await this.store.answerRoutineChange(
            this.sessionId,
            req.entryId,
            actionId === 'confirm' ? 'confirm' : 'decline',
          );
          break;
        default: break;
      }
      this.onAnswered();
    });
  }

  private async submitPlanBuild(req: OpenRequest): Promise<void> {
    const perm = req.entry?.permission;
    if (!this.online || perm === undefined) return;
    const optionId = this.planOptionId.length > 0 ? this.planOptionId : preferredPlanOptionId(perm.options);
    if (optionId.length === 0) return;
    await this.runTracked(req.id, 'plan:build', async (): Promise<void> => {
      await this.store.resolvePermission(this.sessionId, perm.requestId, optionId);
      this.onAnswered();
    });
  }

  private async submitPlanFeedback(req: OpenRequest): Promise<void> {
    const perm = req.entry?.permission;
    const fb = perm !== undefined ? planFeedbackOption(perm.options) : undefined;
    const trimmed = this.planFeedback.trim();
    if (!this.online || perm === undefined || fb === undefined || trimmed.length === 0) return;
    await this.runTracked(req.id, 'plan:feedback', async (): Promise<void> => {
      await this.store.resolvePermission(this.sessionId, perm.requestId, fb.optionId, trimmed);
      this.planKeepMode = false;
      this.planFeedback = '';
      this.onAnswered();
    });
  }

  private async submitPublish(req: OpenRequest, decision: 'confirm' | 'later'): Promise<void> {
    const pub = req.entry?.marketPublish;
    if (!this.online || pub === undefined) return;
    const needsHandle = pub.action === 'publish' && (pub.suggestedPublisher?.length ?? 0) > 0;
    if (decision === 'confirm' && needsHandle && !isValidPublisherHandle(this.pubHandle)) {
      this.dockError = requestStrings(this.lang).publisherHandleInvalid;
      return;
    }
    await this.runTracked(req.id, `publish:${decision}`, async (): Promise<void> => {
      const vis = isNewMarketListing(pub) ? this.pubVisibility : undefined;
      const notes = isNewMarketVersion(pub) ? this.pubNotes : undefined;
      const handle = needsHandle ? this.pubHandle.trim().replace(/^@/, '') : undefined;
      await this.store.answerPublish(this.sessionId, pub.id, decision, vis, notes, handle);
      this.onAnswered();
    });
  }

  private async submitReport(req: OpenRequest, send: boolean): Promise<void> {
    const rep = req.entry?.problemReport;
    if (!this.online || rep === undefined) return;
    await this.runTracked(req.id, send ? 'report:send' : 'report:skip', async (): Promise<void> => {
      if (send) {
        await this.store.submitProblemReport(this.sessionId, rep.id, rep.details || rep.title, rep.error);
      } else {
        await this.store.answerReportOutcome(this.sessionId, rep.id, { kind: 'skipped' });
      }
      this.onAnswered();
    });
  }

  private async submitExtensionChange(req: OpenRequest, decision: ExtensionChangeDecision): Promise<void> {
    const entry = req.entry?.extensionChange;
    const reqId = req.id;
    const curState = this.extAnswerStateFor(reqId);
    if (!this.online || this.busy || entry === undefined) return;
    if (!canSubmitExtensionChangeAnswer(entry, curState)) return;
    this.busy = true;
    this.dockError = '';
    this.extAnswerStates = withExtensionChangeAnswerState(
      this.extAnswerStates,
      reqId,
      beginExtensionChangeAnswer(entry, curState, decision),
    );
    try {
      const outcome = await this.store.answerExtensionChange(this.sessionId, req.entryId, decision);
      if (this.requests.some((r: OpenRequest): boolean => r.id === reqId)) {
        const latest = this.extAnswerStateFor(reqId);
        this.extAnswerStates = withExtensionChangeAnswerState(
          this.extAnswerStates,
          reqId,
          applyExtensionChangeRpcOutcome(latest, outcome),
        );
      }
      if (outcome.kind === 'ok' || outcome.kind === 'already_answered') {
        this.onAnswered();
      }
    } catch (err) {
      const hostErr = err instanceof HostCallError ? err : undefined;
      const msg = err instanceof Error ? err.message : '';
      if (this.requests.some((r: OpenRequest): boolean => r.id === reqId)) {
        const failed = classifyExtensionChangeError(hostErr?.code, hostErr?.reason, msg);
        const latest = this.extAnswerStateFor(reqId);
        this.extAnswerStates = withExtensionChangeAnswerState(
          this.extAnswerStates,
          reqId,
          applyExtensionChangeRpcOutcome(latest, failed),
        );
      }
    } finally {
      this.busy = false;
    }
  }

  private async submitSshAccess(
    req: OpenRequest,
    decision: SshAccessDecision,
    durationMinutes?: SshLeaseDurationMinutes,
  ): Promise<void> {
    if (!this.online) return;
    await this.runTracked(req.id, `ssh_access:${decision}`, async (): Promise<void> => {
      await this.store.answerSshAccess(this.sessionId, req.entryId, decision, durationMinutes);
      this.onAnswered();
    });
  }

  private async submitSshExec(
    req: OpenRequest,
    decision: SshExecDecision,
    canary?: boolean,
    canaryAlias?: string,
  ): Promise<void> {
    if (!this.online) return;
    await this.runTracked(req.id, `ssh_exec:${decision}`, async (): Promise<void> => {
      await this.store.answerSshExec(this.sessionId, req.entryId, decision, canary, canaryAlias);
      this.onAnswered();
    });
  }

  private async submitSshRollout(req: OpenRequest, decision: SshRolloutDecision): Promise<void> {
    if (!this.online) return;
    await this.runTracked(req.id, `ssh_rollout:${decision}`, async (): Promise<void> => {
      await this.store.answerSshRollout(this.sessionId, req.entryId, decision);
      this.onAnswered();
    });
  }

  private async submitDecision(
    req: OpenRequest,
    kind: DecisionAnswerKind,
    optionId?: string,
    note?: string,
  ): Promise<void> {
    if (!this.online) return;
    await this.runTracked(req.id, `decision:${kind}`, async (): Promise<void> => {
      await submitDecisionAnswer(this.store, this.hostId, this.sessionId, req.entryId, kind, optionId, note);
      this.onAnswered();
    });
  }

  private currentDecisionEntry(): DecisionEntry | undefined {
    const req = this.current();
    if (req === undefined || req.kind !== 'decision' || req.entry === undefined) return undefined;
    return decisionEntryOf(req.entry);
  }

  private botTargetGrantLevels(): BotGrantLevel[] {
    const e = this.current()?.entry?.botTargetAccess;
    if (e === undefined) return [];
    return botGrantLevelsUpTo(botTargetAccessRequestedLevel(e));
  }

  private secondaryActions(req: OpenRequest): DockActionSpec[] {
    return this.standardActions(req).filter((a: DockActionSpec): boolean => a.role === 'decline' || a.role === 'more');
  }

  private extraActions(req: OpenRequest): DockActionSpec[] {
    return this.standardActions(req).filter((a: DockActionSpec): boolean => a.role === 'extra');
  }

  private permissionRiskTag(req: OpenRequest): string {
    if (req.kind !== 'permission') return '';
    const perm = req.entry?.permission;
    if (perm === undefined) return '';
    const risk = permissionRiskOf(perm);
    if (risk === 'destructive') return requestStrings(this.lang).destructive;
    if (risk === 'risky') return requestStrings(this.lang).risky;
    return '';
  }

  private permissionDetailReason(perm: PermissionRequest): string {
    const subj = permissionTarget(perm, this.folder) ?? perm.title;
    if (perm.reason !== undefined && perm.reason.length > 0 && perm.reason !== subj) return perm.reason;
    if (perm.description !== undefined && perm.description.length > 0 && perm.description !== subj) return perm.description;
    if (perm.summary.length > 0 && perm.summary !== subj) return perm.summary;
    return '';
  }

  private mainAction(req: OpenRequest): DockActionSpec | undefined {
    return this.standardActions(req).find((a: DockActionSpec): boolean => a.role === 'main');
  }

  @Builder
  private SheetPermissionPreview(perm: PermissionRequest) {
    Column({ space: 8 }) {
      if (perm.diff !== undefined) {
        Row({ space: 6 }) {
          Text(permissionSubject(perm, this.folder, this.lang))
            .fontSize(scaledFont(12.5, this.textSizeIndex))
            .fontFamily(MONO_FONT_FAMILY)
            .fontColor(this.palette.ink)
            .maxLines(1)
            .textOverflow({ overflow: TextOverflow.Ellipsis })
            .layoutWeight(1);
          Text(`+${perm.diff.added}`)
            .fontSize(scaledFont(12, this.textSizeIndex))
            .fontColor(this.palette.added);
          Text(`-${perm.diff.removed}`)
            .fontSize(scaledFont(12, this.textSizeIndex))
            .fontColor(this.palette.removed);
        }
        .width('100%')
        .alignItems(VerticalAlign.Center);

        Column() {
          DiffBlock({ diff: perm.diff, palette: this.palette, textSizeIndex: this.textSizeIndex });
        }
        .width('100%')
        .constraintSize({ maxHeight: 150 })
        .clip(true);
      } else if (permissionSubject(perm, this.folder, this.lang).length > 0) {
        Text(permissionSubject(perm, this.folder, this.lang))
          .fontSize(scaledFont(12.5, this.textSizeIndex))
          .fontFamily(MONO_FONT_FAMILY)
          .fontColor(this.palette.ink)
          .maxLines(5)
          .textOverflow({ overflow: TextOverflow.Ellipsis })
          .width('100%')
          .padding({ left: 10, right: 10, top: 8, bottom: 8 })
          .backgroundColor(this.palette.codeBlock)
          .borderRadius(10)
          .border({ width: 0.5, color: this.palette.lineSubtle });
      }

      if (this.permissionDetailReason(perm).length > 0) {
        RequestReasonBar({
          reason: this.permissionDetailReason(perm),
          palette: this.palette,
          textSizeIndex: this.textSizeIndex,
        });
      }
    }
    .width('100%')
    .alignItems(HorizontalAlign.Start);
  }

  @Builder
  private DockBody() {
    Column({ space: 10 }) {
      // DockHead: icon + 1-line headline + risk tag + pager/countdown/reply-instead
      Row({ space: 8 }) {
        YuyuIcon({ icon: this.iconFor(this.current()!), iconSize: 16, tint: this.palette.ink });
        Text(this.headlineFor(this.current()!))
          .fontSize(scaledFont(14, this.textSizeIndex))
          .fontWeight(FontWeight.Medium)
          .fontColor(this.palette.ink)
          .maxLines(1)
          .textOverflow({ overflow: TextOverflow.Ellipsis })
          .layoutWeight(1);

        if (this.permissionRiskTag(this.current()!).length > 0) {
          Text(this.permissionRiskTag(this.current()!))
            .fontSize(scaledFont(11.5, this.textSizeIndex))
            .fontWeight(FontWeight.Medium)
            .fontColor(this.palette.dangerStrong)
            .padding({ left: 7, right: 7, top: 2, bottom: 2 })
            .backgroundColor(this.palette.dangerTint)
            .borderRadius(999);
        }

        if (this.requests.length > 1) {
          Row({ space: 4 }) {
            Stack({ alignContent: Alignment.Center }) {
              YuyuIcon({ icon: 'chevron-left', iconSize: 13, tint: this.palette.ink2 });
            }
            .width(26)
            .height(26)
            .borderRadius(13)
            .backgroundColor(this.palette.subtle)
            .onClick((): void => this.stepPage(-1));

            Text(requestStrings(this.lang).requestOf
              .replace('{index}', String(Math.min(this.activeIndex + 1, this.requests.length)))
              .replace('{total}', String(this.requests.length)))
              .fontSize(scaledFont(12, this.textSizeIndex))
              .fontColor(this.palette.ink2);

            Stack({ alignContent: Alignment.Center }) {
              YuyuIcon({ icon: 'chevron-right', iconSize: 13, tint: this.palette.ink2 });
            }
            .width(26)
            .height(26)
            .borderRadius(13)
            .backgroundColor(this.palette.subtle)
            .onClick((): void => this.stepPage(1));
          }
          .alignItems(VerticalAlign.Center);
        } else if ((this.current()!.expiresAt ?? 0) > 0) {
          RequestCountdown({
            expiresAt: this.current()!.expiresAt ?? 0,
            closes: this.current()!.closesOnExpire,
            palette: this.palette,
            lang: this.lang,
            textSizeIndex: this.textSizeIndex,
          });
        } else if (!this.hideReplyInstead) {
          Row({ space: 4 }) {
            YuyuIcon({ icon: 'keyboard', iconSize: 14, tint: this.palette.ink2 });
            Text(requestStrings(this.lang).replyInstead)
              .fontSize(scaledFont(12.5, this.textSizeIndex))
              .fontColor(this.palette.ink2);
          }
          .padding({ left: 8, right: 8, top: 5, bottom: 5 })
          .borderRadius(999)
          .backgroundColor(this.palette.subtle)
          .onClick((): void => this.onReplyInstead());
        }
      }
      .width('100%')
      .alignItems(VerticalAlign.Center);

      if (this.inSheet && this.current()!.kind === 'permission' && this.current()!.entry?.permission !== undefined) {
        this.SheetPermissionPreview(this.current()!.entry!.permission!);
      }

      if (this.current()!.kind === 'permission' && this.current()!.entry?.permission !== undefined &&
        showsAskedAccess(this.current()!.entry!.permission!, this.lang)) {
        // However long the list is, the answers stay below it at the thumb.
        Scroll() {
          AskedAccessRows({
            permission: this.current()!.entry!.permission!,
            palette: this.palette,
            lang: this.lang,
            textSizeIndex: this.textSizeIndex,
          });
        }
        .width('100%')
        .constraintSize({ maxHeight: 260 })
        .scrollBar(BarState.On);
      }

      if (this.inSheet && this.current()!.kind === 'plan' &&
        (this.current()!.entry?.permission?.plan?.markdown?.length ?? 0) > 0) {
        Scroll() {
          MarkdownText({
            blocks: parseMarkdown(this.current()!.entry!.permission!.plan!.markdown),
            palette: this.palette,
            language: this.lang,
            textSizeIndex: this.textSizeIndex,
            onOpenArtifactLink: this.onOpenArtifactLink,
          });
        }
        .width('100%')
        .constraintSize({ maxHeight: 160 })
        .scrollBar(BarState.Off)
        .padding({ left: 10, right: 10, top: 8, bottom: 8 })
        .backgroundColor(this.palette.planPaper)
        .borderRadius(11)
        .border({ width: 0.5, color: this.palette.lineSubtle });
      }

        if (this.current()!.kind === 'memory' && this.current()!.entry?.memoryWrite?.layer === 'global') {
          Row({ space: 5 }) {
            YuyuIcon({ icon: 'globe', iconSize: 12, tint: this.palette.ink2 });
            Text(botV2Strings(this.lang).globalMemoryAlwaysAsks)
              .fontSize(scaledFont(11.5, this.textSizeIndex))
              .fontWeight(FontWeight.Medium)
              .fontColor(this.palette.ink2);
          }
          .padding({ left: 8, right: 8, top: 3, bottom: 3 })
          .backgroundColor(this.palette.subtle)
          .borderRadius(999)
          .alignSelf(ItemAlign.Start);
        }

        if (this.dockError.length > 0) {
          Text(this.dockError)
            .fontSize(scaledFont(12.5, this.textSizeIndex))
            .fontColor(this.palette.danger)
            .width('100%');
        }

        // Body & Actions by kind
        if (this.current()!.kind === 'plan' && this.current()!.entry?.permission !== undefined) {
          if (this.planKeepMode) {
            TextArea({
              text: this.planFeedback,
              placeholder: requestStrings(this.lang).keepPlanningPlaceholder,
            })
              .fontSize(scaledFont(13.5, this.textSizeIndex))
              .fontColor(this.palette.ink)
              .placeholderColor(this.palette.faint)
              .backgroundColor(this.palette.card)
              .borderRadius(11)
              .border({ width: 0.5, color: this.palette.line })
              .constraintSize({ minHeight: 48, maxHeight: 110 })
              .onChange((val: string): void => { this.planFeedback = val; });

            Row({ space: 8 }) {
              Button(requestStrings(this.lang).cancel)
                .layoutWeight(1)
                .height(40)
                .fontSize(scaledFont(13.5, this.textSizeIndex))
                .fontColor(this.palette.ink2)
                .backgroundColor(this.palette.card)
                .border({ width: 0.5, color: this.palette.line })
                .borderRadius(12)
                .enabled(!this.isReqBusy(this.current()!.id))
                .onClick((): void => { this.planKeepMode = false; });

              Button({ type: ButtonType.Normal }) {
                Row({ space: 6 }) {
                  if (this.isActionSpinning(this.current()!.id, 'plan:feedback')) {
                    TurnDots({
                      phase: 'chase',
                      color: this.palette.primaryInk,
                      dotGridSize: 13,
                      reduceMotion: this.store.reduceMotion,
                    });
                  }
                  Text(requestStrings(this.lang).sendFeedback)
                    .fontSize(scaledFont(13.5, this.textSizeIndex))
                    .fontWeight(FontWeight.Medium)
                    .fontColor(this.palette.primaryInk);
                }
              }
                .layoutWeight(2)
                .height(40)
                .backgroundColor(this.palette.primaryBg)
                .borderRadius(12)
                .enabled(this.online && !this.isReqBusy(this.current()!.id) && this.planFeedback.trim().length > 0)
                .onClick((): void => { void this.submitPlanFeedback(this.current()!); });
            }
            .width('100%');
          } else {
            if (planBuildOptions(this.current()!.entry!.permission!.options).length > 1) {
              Flex({ wrap: FlexWrap.Wrap }) {
                ForEach(planBuildOptions(this.current()!.entry!.permission!.options), (opt: PermissionOption) => {
                  Text(planOptionLabel(opt, this.lang))
                    .fontSize(scaledFont(12.5, this.textSizeIndex))
                    .fontWeight(this.planOptionId === opt.optionId ? FontWeight.Medium : FontWeight.Normal)
                    .fontColor(this.planOptionId === opt.optionId ? this.palette.control : this.palette.ink2)
                    .padding({ left: 10, right: 10, top: 6, bottom: 6 })
                    .margin({ right: 6, bottom: 6 })
                    .backgroundColor(this.planOptionId === opt.optionId ? this.palette.controlTint : this.palette.card)
                    .border({
                      width: 0.75,
                      color: this.planOptionId === opt.optionId ? this.palette.control : this.palette.line,
                    })
                    .borderRadius(10)
                    .onClick((): void => { this.planOptionId = opt.optionId; });
                }, (opt: PermissionOption): string => opt.optionId);
              }
              .width('100%');
            }

            Button({ type: ButtonType.Normal }) {
              Row({ space: 6 }) {
                if (this.isActionSpinning(this.current()!.id, 'plan:build')) {
                  TurnDots({
                    phase: 'chase',
                    color: this.palette.primaryInk,
                    dotGridSize: 14,
                    reduceMotion: this.store.reduceMotion,
                  });
                }
                Text(requestStrings(this.lang).startBuilding)
                  .fontSize(scaledFont(14.5, this.textSizeIndex))
                  .fontWeight(FontWeight.Medium)
                  .fontColor(this.palette.primaryInk);
              }
            }
              .width('100%')
              .height(44)
              .backgroundColor(this.palette.primaryBg)
              .borderRadius(13)
              .enabled(this.online && !this.isReqBusy(this.current()!.id))
              .onClick((): void => { void this.submitPlanBuild(this.current()!); });

            if (planFeedbackOption(this.current()!.entry!.permission!.options) !== undefined) {
              Button(requestStrings(this.lang).keepPlanning)
                .width('100%')
                .height(38)
                .fontSize(scaledFont(13.5, this.textSizeIndex))
                .fontColor(this.palette.ink)
                .backgroundColor(this.palette.card)
                .border({ width: 0.5, color: this.palette.line })
                .borderRadius(12)
                .enabled(this.online && !this.isReqBusy(this.current()!.id))
                .onClick((): void => { this.planKeepMode = true; });
            }
          }
        } else if (this.current()!.kind === 'publish' && this.current()!.entry?.marketPublish !== undefined) {
          Column({ space: 8 }) {
            if (isNewMarketListing(this.current()!.entry!.marketPublish!)) {
              Row({ space: 4 }) {
                ForEach(['public', 'unlisted', 'private'] as MarketPublishVisibility[], (vis: MarketPublishVisibility) => {
                  Text(vis === 'public'
                    ? requestStrings(this.lang).visPublic
                    : (vis === 'unlisted' ? requestStrings(this.lang).visUnlisted : requestStrings(this.lang).visPrivate))
                    .layoutWeight(1)
                    .textAlign(TextAlign.Center)
                    .fontSize(scaledFont(12, this.textSizeIndex))
                    .fontWeight(this.pubVisibility === vis ? FontWeight.Medium : FontWeight.Normal)
                    .fontColor(this.pubVisibility === vis ? this.palette.ink : this.palette.ink3)
                    .padding({ top: 5, bottom: 5 })
                    .backgroundColor(this.pubVisibility === vis ? this.palette.card : Color.Transparent)
                    .borderRadius(8)
                    .onClick((): void => { this.pubVisibility = vis; });
                }, (vis: MarketPublishVisibility): string => vis);
              }
              .width('100%')
              .padding(3)
              .backgroundColor(this.palette.subtle)
              .borderRadius(10);
            }

            if (this.current()!.entry!.marketPublish!.action === 'publish' &&
              (this.current()!.entry!.marketPublish!.suggestedPublisher?.length ?? 0) > 0) {
              Row({ space: 4 }) {
                Text('@')
                  .fontSize(scaledFont(13.5, this.textSizeIndex))
                  .fontColor(this.palette.ink3);
                TextInput({ text: this.pubHandle, placeholder: 'handle' })
                  .fontSize(scaledFont(13.5, this.textSizeIndex))
                  .fontColor(this.palette.ink)
                  .backgroundColor(Color.Transparent)
                  .layoutWeight(1)
                  .onChange((v: string): void => {
                    this.pubHandle = v;
                    this.dockError = '';
                  });
              }
              .width('100%')
              .padding({ left: 10, right: 10, top: 2, bottom: 2 })
              .backgroundColor(this.palette.card)
              .border({ width: 0.5, color: this.palette.line })
              .borderRadius(10);
            }

            if (isNewMarketVersion(this.current()!.entry!.marketPublish!)) {
              TextInput({
                text: this.pubNotes,
                placeholder: requestStrings(this.lang).releaseNotesPlaceholder,
              })
                .fontSize(scaledFont(13, this.textSizeIndex))
                .fontColor(this.palette.ink)
                .backgroundColor(this.palette.card)
                .border({ width: 0.5, color: this.palette.line })
                .borderRadius(10)
                .onChange((v: string): void => { this.pubNotes = v; });
            }

            Button({ type: ButtonType.Normal }) {
              Row({ space: 6 }) {
                if (this.isActionSpinning(this.current()!.id, 'publish:confirm')) {
                  TurnDots({
                    phase: 'chase',
                    color: this.current()!.entry!.marketPublish!.action === 'unlist' ||
                      this.current()!.entry!.marketPublish!.action === 'delete'
                      ? this.palette.dangerStrong : this.palette.primaryInk,
                    dotGridSize: 14,
                    reduceMotion: this.store.reduceMotion,
                  });
                }
                Text(this.current()!.entry!.marketPublish!.action === 'unlist'
                  ? requestStrings(this.lang).unlistAction
                  : (this.current()!.entry!.marketPublish!.action === 'delete'
                    ? requestStrings(this.lang).publishDeleteAction
                    : requestStrings(this.lang).publishAction))
                  .fontSize(scaledFont(14.5, this.textSizeIndex))
                  .fontWeight(FontWeight.Medium)
                  .fontColor(this.current()!.entry!.marketPublish!.action === 'unlist' ||
                    this.current()!.entry!.marketPublish!.action === 'delete'
                    ? this.palette.dangerStrong : this.palette.primaryInk);
              }
            }
              .width('100%')
              .height(44)
              .backgroundColor(this.current()!.entry!.marketPublish!.action === 'unlist' ||
                this.current()!.entry!.marketPublish!.action === 'delete'
                ? this.palette.dangerTint : this.palette.primaryBg)
              .borderRadius(13)
              .enabled(this.online && !this.isReqBusy(this.current()!.id))
              .onClick((): void => { void this.submitPublish(this.current()!, 'confirm'); });

            Button({ type: ButtonType.Normal }) {
              Row({ space: 6 }) {
                if (this.isActionSpinning(this.current()!.id, 'publish:later')) {
                  TurnDots({
                    phase: 'chase',
                    color: this.palette.ink2,
                    dotGridSize: 13,
                    reduceMotion: this.store.reduceMotion,
                  });
                }
                Text(requestStrings(this.lang).notNow)
                  .fontSize(scaledFont(13.5, this.textSizeIndex))
                  .fontColor(this.palette.ink2);
              }
            }
              .width('100%')
              .height(38)
              .backgroundColor(this.palette.card)
              .border({ width: 0.5, color: this.palette.line })
              .borderRadius(12)
              .enabled(this.online && !this.isReqBusy(this.current()!.id))
              .onClick((): void => { void this.submitPublish(this.current()!, 'later'); });
          }
          .width('100%');
        } else if (this.current()!.kind === 'report') {
          Column({ space: 7 }) {
            Button({ type: ButtonType.Normal }) {
              Row({ space: 6 }) {
                if (this.isActionSpinning(this.current()!.id, 'report:send')) {
                  TurnDots({
                    phase: 'chase',
                    color: this.palette.primaryInk,
                    dotGridSize: 14,
                    reduceMotion: this.store.reduceMotion,
                  });
                }
                Text(this.isActionSpinning(this.current()!.id, 'report:send')
                  ? requestStrings(this.lang).sendingReport
                  : requestStrings(this.lang).sendToKettu)
                  .fontSize(scaledFont(14.5, this.textSizeIndex))
                  .fontWeight(FontWeight.Medium)
                  .fontColor(this.palette.primaryInk);
              }
            }
              .width('100%')
              .height(44)
              .backgroundColor(this.palette.primaryBg)
              .borderRadius(13)
              .enabled(this.online && !this.isReqBusy(this.current()!.id))
              .onClick((): void => { void this.submitReport(this.current()!, true); });

            Button({ type: ButtonType.Normal }) {
              Row({ space: 6 }) {
                if (this.isActionSpinning(this.current()!.id, 'report:skip')) {
                  TurnDots({
                    phase: 'chase',
                    color: this.palette.danger,
                    dotGridSize: 13,
                    reduceMotion: this.store.reduceMotion,
                  });
                }
                Text(requestStrings(this.lang).dontSend)
                  .fontSize(scaledFont(13.5, this.textSizeIndex))
                  .fontColor(this.palette.danger);
              }
            }
              .width('100%')
              .height(38)
              .backgroundColor(this.palette.card)
              .border({ width: 0.5, color: this.palette.line })
              .borderRadius(12)
              .enabled(this.online && !this.isReqBusy(this.current()!.id))
              .onClick((): void => { void this.submitReport(this.current()!, false); });
          }
          .width('100%');
        } else if (this.activeExtensionChangeEntry() !== undefined) {
          ExtensionChangeDock({
            entry: this.activeExtensionChangeEntry() as ExtensionChangeEntry,
            answerState: this.activeExtensionChangeAnswerState(),
            online: this.online,
            dockBusy: this.busy,
            palette: this.palette,
            lang: this.lang,
            textSizeIndex: this.textSizeIndex,
            onSubmit: (decision: ExtensionChangeDecision): void => {
              const cur = this.current();
              if (cur !== undefined) {
                void this.submitExtensionChange(cur, decision);
              }
            },
          });
        } else if (this.current()!.kind === 'routine_change' && this.current()!.entry?.routineChange !== undefined) {
          RoutineChangeDock({
            store: this.store,
            sessionId: this.sessionId,
            hostId: this.hostId,
            entry: this.current()!.entry!.routineChange!,
            palette: this.palette,
            lang: this.lang,
            busy: this.isReqBusy(this.current()!.id),
            onDecision: (decision: RoutineChangeDecision): void => {
              void this.runAction(this.current()!, decision);
            },
          });
        } else if (this.current()!.kind === 'ssh_access' && this.current()!.entry?.sshAccess !== undefined) {
          SshAccessDock({
            entry: this.current()!.entry!.sshAccess!,
            online: this.online,
            busy: this.isReqBusy(this.current()!.id),
            palette: this.palette,
            lang: this.lang,
            textSizeIndex: this.textSizeIndex,
            onSubmit: (decision: SshAccessDecision, durationMinutes?: SshLeaseDurationMinutes): void => {
              void this.submitSshAccess(this.current()!, decision, durationMinutes);
            },
          });
        } else if (this.current()!.kind === 'ssh_exec' && this.current()!.entry?.sshExec !== undefined) {
          SshExecDock({
            entry: this.current()!.entry!.sshExec!,
            online: this.online,
            busy: this.isReqBusy(this.current()!.id),
            palette: this.palette,
            lang: this.lang,
            textSizeIndex: this.textSizeIndex,
            onSubmit: (decision: SshExecDecision, canary?: boolean, canaryAlias?: string): void => {
              void this.submitSshExec(this.current()!, decision, canary, canaryAlias);
            },
          });
        } else if (this.current()!.kind === 'decision' && this.currentDecisionEntry() !== undefined) {
          DecisionDock({
            store: this.store,
            hostId: this.hostId,
            fullSessionId: this.sessionId,
            entry: this.currentDecisionEntry()!,
            online: this.online,
            busy: this.isReqBusy(this.current()!.id),
            spinnerAction: this.spinningActionFor(this.current()!.id),
            palette: this.palette,
            lang: this.lang,
            textSizeIndex: this.textSizeIndex,
            onOpenCompare: (decEntry: DecisionEntry, selectedOptionId: string): void => {
              this.onOpenDecisionCompare(decEntry, selectedOptionId);
            },
            onSubmitDecision: (kind: DecisionAnswerKind, optionId?: string, note?: string): void => {
              void this.submitDecision(this.current()!, kind, optionId, note);
            },
          });
        } else if (this.current()!.kind === 'ssh_rollout' && this.current()!.entry?.sshExec !== undefined) {
          SshRolloutDock({
            entry: this.current()!.entry!.sshExec!,
            online: this.online,
            busy: this.isReqBusy(this.current()!.id),
            palette: this.palette,
            lang: this.lang,
            textSizeIndex: this.textSizeIndex,
            onSubmit: (decision: SshRolloutDecision): void => {
              void this.submitSshRollout(this.current()!, decision);
            },
          });
        } else {
          if (this.current()!.kind === 'file_access' && this.current()!.entry?.fileAccess !== undefined) {
            Column({ space: 6 }) {
              if (this.current()!.entry!.fileAccess!.paths.length > 0) {
                ForEach(this.current()!.entry!.fileAccess!.paths.slice(0, 3), (p: string, idx: number) => {
                  Row({ space: 6 }) {
                    YuyuIcon({
                      icon: this.current()!.entry!.fileAccess!.hasDirectory === true ? 'folder' : 'file',
                      iconSize: 13,
                      tint: this.palette.ink3,
                    });
                    Text(describeFileAccessPath(
                      p,
                      inferFileAccessHomeDir(this.current()!.entry!.fileAccess!.paths),
                      this.current()!.entry!.fileAccess!.hasDirectory,
                    ).name)
                      .fontSize(scaledFont(12.5, this.textSizeIndex))
                      .fontFamily(MONO_FONT_FAMILY)
                      .fontColor(this.palette.ink)
                      .maxLines(1)
                      .textOverflow({ overflow: TextOverflow.Ellipsis })
                      .layoutWeight(1);
                  }
                  .width('100%')
                  .alignItems(VerticalAlign.Center);
                }, (_p: string, idx: number): string => `fa-dock-${idx}`);
              }
              Row({ space: 6 }) {
                YuyuIcon({ icon: 'computer', iconSize: 13, tint: this.palette.control });
                Text(requestStrings(this.lang).fileAccessAway
                  .replace('{host}', this.hostName.length > 0 ? this.hostName : requestStrings(this.lang).fileAccessThisMac))
                  .fontSize(scaledFont(12.5, this.textSizeIndex))
                  .fontWeight(FontWeight.Medium)
                  .fontColor(this.palette.control)
                  .layoutWeight(1);
              }
              .width('100%')
              .padding({ left: 9, right: 9, top: 7, bottom: 7 })
              .borderRadius(10)
              .backgroundColor(this.palette.controlTint)
              .alignItems(VerticalAlign.Center);
            }
            .width('100%')
            .alignItems(HorizontalAlign.Start);
          } else if (this.current()!.kind === 'surface' &&
            this.current()!.entry?.surfaceAccess?.browserUpload !== undefined &&
            this.current()!.entry!.surfaceAccess!.browserUpload!.files.length > 0) {
            Column({ space: 4 }) {
              ForEach(this.current()!.entry!.surfaceAccess!.browserUpload!.files.slice(0, 3), (f: SurfaceAccessUploadFile, idx: number) => {
                Row({ space: 6 }) {
                  YuyuIcon({ icon: 'file', iconSize: 13, tint: this.palette.ink3 });
                  Text(f.name)
                    .fontSize(scaledFont(12.5, this.textSizeIndex))
                    .fontFamily(MONO_FONT_FAMILY)
                    .fontColor(this.palette.ink)
                    .maxLines(1)
                    .textOverflow({ overflow: TextOverflow.Ellipsis })
                    .layoutWeight(1);
                  if (f.size !== undefined && f.size >= 0) {
                    Text(formatRequestBytes(f.size))
                      .fontSize(scaledFont(11.5, this.textSizeIndex))
                      .fontColor(this.palette.ink3);
                  }
                }
                .width('100%')
                .alignItems(VerticalAlign.Center);
              }, (_f: SurfaceAccessUploadFile, idx: number): string => `bu-dock-${idx}`);
            }
            .width('100%')
            .padding(8)
            .borderRadius(10)
            .backgroundColor(this.palette.subtle);
          } else if (this.current()!.kind === 'mcp_change' && this.current()!.entry?.mcpChange !== undefined) {
            McpChangeDock({
              entry: this.current()!.entry!.mcpChange!,
              palette: this.palette,
              lang: this.lang,
              textSizeIndex: this.textSizeIndex,
            });
          } else if (this.current()!.kind === 'project_mcp' && this.current()!.entry?.projectMcp !== undefined) {
            ProjectSettingsDock({
              entry: this.current()!.entry!.projectMcp!,
              palette: this.palette,
              lang: this.lang,
              textSizeIndex: this.textSizeIndex,
            });
          } else if (this.current()!.kind === 'bot_target_access' && this.botTargetGrantLevels().length > 1) {
            Column({ space: 5 }) {
              Text(requestStrings(this.lang).botGrantLevelLabel)
                .fontSize(scaledFont(11.5, this.textSizeIndex))
                .fontColor(this.palette.ink3)
                .alignSelf(ItemAlign.Start);
              Row({ space: 4 }) {
                ForEach(this.botTargetGrantLevels(), (lvl: BotGrantLevel) => {
                  Text(grantLevelTitle(lvl, this.lang))
                    .layoutWeight(1)
                    .textAlign(TextAlign.Center)
                    .fontSize(scaledFont(12, this.textSizeIndex))
                    .fontWeight(this.botGrantLevel === lvl ? FontWeight.Medium : FontWeight.Normal)
                    .fontColor(this.botGrantLevel === lvl ? this.palette.ink : this.palette.ink3)
                    .padding({ top: 5, bottom: 5, left: 4, right: 4 })
                    .maxLines(1)
                    .textOverflow({ overflow: TextOverflow.Ellipsis })
                    .borderRadius(8)
                    .backgroundColor(this.botGrantLevel === lvl ? this.palette.card : Color.Transparent)
                    .onClick((): void => { this.botGrantLevel = lvl; });
                }, (lvl: BotGrantLevel): string => lvl);
              }
              .width('100%')
              .padding(3)
              .borderRadius(10)
              .backgroundColor(this.palette.subtle);
            }
            .width('100%');
          }

          // Standard DockActions (primary bar + secondary row + extra options)
          if (this.current()!.kind === 'suggestion' && this.current()!.suggestion?.answer.kind === 'starting') {
            Row({ space: 8 }) {
              TurnDots({ phase: 'chase', color: this.palette.control, dotGridSize: 16 });
              Text(requestStrings(this.lang).workflowStarting)
                .fontSize(scaledFont(13.5, this.textSizeIndex))
                .fontColor(this.palette.ink2);
            }
            .width('100%')
            .justifyContent(FlexAlign.Center)
            .padding({ top: 6, bottom: 6 });
          } else {
            Column({ space: 7 }) {
              if (this.mainAction(this.current()!) !== undefined) {
                if (this.mainAction(this.current()!)!.destructiveOutline === true) {
                  Button() {
                    Row({ space: 6 }) {
                      if (this.isActionSpinning(this.current()!.id, this.mainAction(this.current()!)!.id)) {
                        TurnDots({
                          phase: 'chase',
                          color: this.palette.danger,
                          dotGridSize: 14,
                          reduceMotion: this.store.reduceMotion,
                        });
                      } else {
                        YuyuIcon({
                          icon: this.mainAction(this.current()!)!.icon,
                          iconSize: 16,
                          tint: this.palette.danger,
                        });
                      }
                      Text(this.mainAction(this.current()!)!.label)
                        .fontSize(scaledFont(14.5, this.textSizeIndex))
                        .fontWeight(FontWeight.Medium)
                        .fontColor(this.palette.danger)
                        .maxLines(1);
                    }
                  }
                  .width('100%')
                  .height(44)
                  .backgroundColor(this.palette.card)
                  .border({ width: 0.5, color: this.palette.line })
                  .stateStyles({
                    normal: {
                      .backgroundColor(this.palette.card)
                    },
                    pressed: {
                      .backgroundColor(this.palette.dangerTint)
                    },
                  })
                  .borderRadius(13)
                  .enabled(this.online && !this.isReqBusy(this.current()!.id))
                  .onClick((): void => { void this.runAction(this.current()!, this.mainAction(this.current()!)!.id); });
                } else {
                  Button() {
                    Row({ space: 6 }) {
                      if (this.isActionSpinning(this.current()!.id, this.mainAction(this.current()!)!.id)) {
                        TurnDots({
                          phase: 'chase',
                          color: this.mainAction(this.current()!)!.dangerMain === true
                            ? this.palette.dangerStrong : this.palette.primaryInk,
                          dotGridSize: 14,
                          reduceMotion: this.store.reduceMotion,
                        });
                      } else {
                        YuyuIcon({
                          icon: this.mainAction(this.current()!)!.icon,
                          iconSize: 16,
                          tint: this.mainAction(this.current()!)!.dangerMain === true
                            ? this.palette.dangerStrong : this.palette.primaryInk,
                        });
                      }
                      Text(this.mainAction(this.current()!)!.label)
                        .fontSize(scaledFont(14.5, this.textSizeIndex))
                        .fontWeight(FontWeight.Medium)
                        .fontColor(this.mainAction(this.current()!)!.dangerMain === true
                          ? this.palette.dangerStrong : this.palette.primaryInk)
                        .maxLines(1);
                    }
                  }
                  .width('100%')
                  .height(44)
                  .backgroundColor(this.mainAction(this.current()!)!.dangerMain === true
                    ? this.palette.dangerTint : this.palette.primaryBg)
                  .borderRadius(13)
                  .enabled(this.online && !this.isReqBusy(this.current()!.id))
                  .onClick((): void => { void this.runAction(this.current()!, this.mainAction(this.current()!)!.id); });
                }
              }

              if (this.secondaryActions(this.current()!).length > 0) {
                Row({ space: 7 }) {
                  ForEach(this.secondaryActions(this.current()!), (act: DockActionSpec) => {
                    Button() {
                      Row({ space: 5 }) {
                        if (this.isActionSpinning(this.current()!.id, act.id)) {
                          TurnDots({
                            phase: 'chase',
                            color: act.tint ?? this.palette.ink2,
                            dotGridSize: 13,
                            reduceMotion: this.store.reduceMotion,
                          });
                        } else {
                          YuyuIcon({ icon: act.icon, iconSize: 15, tint: act.tint ?? this.palette.ink2 });
                        }
                        Text(act.label)
                          .fontSize(scaledFont(13.5, this.textSizeIndex))
                          .fontWeight(FontWeight.Medium)
                          .fontColor(this.palette.ink)
                          .maxLines(1)
                          .textOverflow({ overflow: TextOverflow.Ellipsis });
                      }
                    }
                    .layoutWeight(1)
                    .height(38)
                    .backgroundColor(this.palette.card)
                    .border({ width: 0.5, color: this.palette.line })
                    .borderRadius(12)
                    .enabled(this.online && !this.isReqBusy(this.current()!.id))
                    .onClick((): void => { void this.runAction(this.current()!, act.id); });
                  }, (act: DockActionSpec): string => `${this.current()!.id}-${act.id}`);
                }
                .width('100%');
              }

              ForEach(this.extraActions(this.current()!), (act: DockActionSpec) => {
                Button() {
                  Row({ space: 6 }) {
                    if (this.isActionSpinning(this.current()!.id, act.id)) {
                      TurnDots({
                        phase: 'chase',
                        color: act.tint ?? this.palette.ink2,
                        dotGridSize: 13,
                        reduceMotion: this.store.reduceMotion,
                      });
                    } else if (act.icon.length > 0) {
                      YuyuIcon({
                        icon: act.icon,
                        iconSize: 14,
                        tint: act.tint ?? this.palette.ink2,
                      });
                    }
                    Text(act.label)
                      .fontSize(scaledFont(13, this.textSizeIndex))
                      .fontWeight(act.id === KETTU_ALLOW_BOT_MCP_OPTION_ID || act.id === 'allow_permanent_register'
                        ? FontWeight.Medium : FontWeight.Normal)
                      .fontColor(act.id === KETTU_ALLOW_BOT_MCP_OPTION_ID || act.id === 'allow_permanent_register'
                        ? this.palette.control : this.palette.ink)
                      .maxLines(1)
                      .textOverflow({ overflow: TextOverflow.Ellipsis });
                  }
                }
                .width('100%')
                .height(36)
                .backgroundColor(act.id === KETTU_ALLOW_BOT_MCP_OPTION_ID || act.id === 'allow_permanent_register'
                  ? this.palette.controlTint : this.palette.card)
                .border({
                  width: 0.5,
                  color: act.id === KETTU_ALLOW_BOT_MCP_OPTION_ID || act.id === 'allow_permanent_register'
                    ? this.palette.control : this.palette.line,
                })
                .borderRadius(11)
                .enabled(this.online && !this.isReqBusy(this.current()!.id))
                .onClick((): void => { void this.runAction(this.current()!, act.id); });
              }, (act: DockActionSpec): string => `${this.current()!.id}-ex-${act.id}`);
            }
            .width('100%');
          }
        }

        // Secondary Reply instead pill when pager or countdown took the top-right slot
        if (!this.hideReplyInstead && (this.requests.length > 1 || (this.current()!.expiresAt ?? 0) > 0)) {
          Row({ space: 5 }) {
            YuyuIcon({ icon: 'keyboard', iconSize: 13, tint: this.palette.ink3 });
            Text(requestStrings(this.lang).replyInstead)
              .fontSize(scaledFont(12, this.textSizeIndex))
              .fontColor(this.palette.ink3);
          }
          .padding({ top: 2, bottom: 2 })
          .onClick((): void => this.onReplyInstead());
        }
      }
      .width('100%')
      .alignItems(HorizontalAlign.Center);
  }

  private activeExtensionChangeEntry(): ExtensionChangeEntry | undefined {
    const cur = this.current();
    return cur !== undefined && cur.kind === 'extension_change' ? cur.entry?.extensionChange : undefined;
  }

  private activeExtensionChangeAnswerState(): ExtensionChangeAnswerState {
    const cur = this.current();
    return cur !== undefined ? this.extAnswerStateFor(cur.id) : createExtensionChangeAnswerState();
  }

  build() {
    if (this.current() !== undefined) {
      if (this.inSheet) {
        Column() {
          this.DockBody();
        }
        .width('100%')
        .padding({ left: 13, right: 13, top: 12, bottom: 12 })
        .borderRadius(18)
        .backgroundColor(this.palette.card)
        .border({
          width: 0.5,
          color: this.palette.line,
        });
      } else {
        Column() {
          this.DockBody();
        }
        .width('100%')
        .padding({ left: 13, right: 13, top: 12, bottom: 12 })
        .borderRadius(22)
        .backgroundBlurStyle(BlurStyle.COMPONENT_ULTRA_THICK, {
          policy: BlurStyleActivePolicy.ALWAYS_ACTIVE,
          colorMode: this.isDark ? ThemeColorMode.DARK : ThemeColorMode.LIGHT,
          inactiveColor: this.palette.tray,
        })
        .border({
          width: this.current()!.calm ? 0.5 : 1,
          color: this.current()!.calm ? this.palette.line : this.palette.attRing,
        })
        .shadow({ radius: 14, color: this.isDark ? '#44000000' : '#1A000000', offsetY: 4 })
        .gesture(
          PanGesture({ direction: PanDirection.Horizontal, distance: 24 })
            .onActionEnd((event: GestureEvent): void => {
              if (this.requests.length <= 1) return;
              if (event.offsetX < -24) this.stepPage(1);
              else if (event.offsetX > 24) this.stepPage(-1);
            }),
        );
      }
    }
  }
}
