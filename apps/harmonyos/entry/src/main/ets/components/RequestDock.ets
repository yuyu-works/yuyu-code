// Unified bottom thumb-zone RequestDock replacing ComposerBar while a request waits,
// with liquid-glass material, multi-request pager, countdown timers, Reply instead,
// PlanDock, PublishDock, ReportDock, and standard DockActions —
// ported from Kettu for iOS RequestDock.swift, RequestChoices.swift, McpDocks.swift, and SheetParts.swift.

import { returnCopy } from '../yuyu/YuyuWorkflowReturnText';
import {
  analyzeBotChange,
  approvalCardCopy,
  applyExtensionChangeRpcOutcome,
  beginExtensionChangeAnswer,
  BOT_TOOLS_FOLD_LIMIT,
  botToolKindLabel,
  folderTrustTitleText,
  formatEffortChoiceLabel,
  formatModelChoiceLabel,
  handoffTargetDisplay,
  handoffTitleText,
  ASKED_ACCESS_FOLD_LIMIT,
  askedAccess,
  BROWSER_UPLOAD_PREVIEW_LIMIT,
  AnswerPause,
  askedRequestOf,
  boxAllowStep,
  foldedAllowStep,
  listHasHidden,
  MCP_CHANGE_DOCK_LIMIT,
  permissionDiffHasHidden,
  permissionDiffs,
  botChangeGrantLineKey,
  botGrantDisplayLabel,
  botGrantLevelsUpTo,
  botProjectGrantPreview,
  botTargetAccessRequestedLevel,
  minBotGrantLevel,
  visibleInlineText,
  visibleText,
  botWorkEditMissing,
  botWorkSessionEditContentMissing,
  botWorkRequestTitle,
  canSubmitExtensionChangeAnswer,
  classifyExtensionChangeError,
  createExtensionChangeAnswerState,
  decisionEntryOf,
  displayYuyuServerName,
  dockAllowStep,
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
  pagerIndex,
  parseMarkdown,
  permissionAllows,
  entryCommandText,
  permissionFitsLine,
  permissionOpenKey,
  permissionRiskOf,
  onTargetSightChange,
  previewText,
  targetInSight,
  targetSightKey,
  textAllowStep,
  textShownWhole,
  permissionHeadline,
  permissionTitle,
  planBuildOptions,
  planFeedbackOption,
  preferredPlanOptionId,
  projectMcpIsWhole,
  pruneExtensionChangeAnswerMap,
  withExtensionChangeAnswerState,
  replyStandsBelow,
  AnswerNotShown,
  requestAnswerId,
  SecondTap,
} from '@yuyu/kit';
import type {
  AllowStep,
  AnswerCheck,
  BotChangeDiffRow,
  BotChangeEntry,
  BotChangeGrantLine,
  BotChangeSummary,
  BotChangeToolLine,
  BotGrant,
  BotGrantLevel,
  BotHostProjectMode,
  BotLimits,
  BotSshAccessDecision,
  BotSshGrantLevel,
  BotTargetAccessDecision,
  ControlAskEntry,
  DecisionAnswerKind,
  DecisionEntry,
  DockEntry,
  DeviceAccessEntry,
  DiffFile,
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
  SettingsChangeItem,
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
import type { RequestPlanEdit } from '../state/RequestStore';
import { HostCallError, ownAnswers } from '../state/HostSessions';
import { resolveProtectedPalette } from '../theme/Palette';
import type { AnswerOutcome, AppStore } from '../state/AppStore';
import type { BotActionError } from '../state/BotActionFeedback';
import {
  evaluateAnswerOutcome,
  formatRequestAnswerError,
  isNotFoundAnswerError,
} from '../state/RequestAnswerFeedback';
import { HOST_FOREGROUND_KEY, KEYBOARD_UP_KEY } from '../entryability/EntryAbility';
import type { ThemePalette } from '../theme/Palette';
import { formatReportSubmitError } from '../yuyu/YuyuReportText';
import { formatFileCount, yuyuUiCopy } from '../yuyu/YuyuUiCopy';
import { formatCount } from '../state/CountWords';
import { stringsFor } from '../theme/Strings';
import type { AppLanguage } from '../theme/Strings';
import { botStrings } from '../theme/BotStrings';
import { botV2Strings, grantLevelTitle, sshLevelTitle } from '../theme/BotV2Strings';
import { botGrantTone, botSshTone } from '../yuyu/YuyuBotStatus';
import { formatRequestBytes, requestStrings } from '../theme/RequestStrings';
import { sessionStrings } from '../theme/SessionStrings';
import { routineChangeActionHeading } from '../theme/RoutineStrings';
import { sshExecHeading, sshSessionStrings } from '../theme/SshSessionStrings';
import { extensionChangeHeading } from '../yuyu/YuyuExtensionChangeText';
import { botAsksText } from '../yuyu/YuyuPersonalAgentText';
import { MONO_FONT_FAMILY, scaledFont } from '../theme/Typography';
import { AskedAccessRows, showsAskedAccess } from './AskedAccessRows';
import { ANSWER_WAIT_OPACITY, showSwitchedTitle } from './AnswerSwitch';
import { backSteps } from '../state/BackSteps';
import { HostMarkdownText } from './ArtifactLinkHosts';
import { DecisionCompareSheet, DecisionDock, submitDecisionAnswer } from './DecisionCards';
import { DiffBlock } from './DiffBlock';
import { ExtensionChangeDock } from './ExtensionChangeCards';
import { BotGrantLevelPicker } from './BotGrantLevelPicker';
import { botRemovalDetails, botRemovalTitle } from '../yuyu/YuyuBotRemovalText';
import { YuyuIcon } from './YuyuIcon';
import { ExpandableCode, PermissionTargetBox } from './PermissionTargetBox';
import { MarkdownText } from './MarkdownText';
import { McpChangeDock, ProjectSettingsDock } from './McpChangeCards';
import { RoutineChangeDock } from './RoutineChangeCards';
import { SshAccessDock, SshExecDock, SshRolloutDock } from './SshSessionCards';
import { showAppToast } from './ToastOverlay';
import { TurnDots } from './TurnDots';
import {
  permissionOptionLabel,
  planOptionLabel,
  ReadOnlyStepScope,
  RequestCountdown,
} from './RequestCardParts';
import { PendingActionTracker } from '../yuyu/YuyuPendingActions';

interface DockActionSpec {
  id: string;
  label: string;
  icon: string;
  role: 'main' | 'decline' | 'more' | 'extra';
  dangerMain?: boolean;
  destructiveOutline?: boolean;
  tint?: string;
}

/** The action that opens a request to be read whole, never sent to the computer. */
const OPEN_TARGET: string = '__open_target__';

interface DockComparison {
  sessionId: string;
  hostId: string;
  entry: DecisionEntry;
  optionId: string;
  check: AnswerCheck;
  onAnswered: () => void;
}

@Component
export struct RequestDock {
  @ObjectLink store: AppStore;
  @Prop @Watch('onRequestsChanged') sessionId: string = '';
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

  private approvalPalette(): ThemePalette {
    return resolveProtectedPalette(this.isDark);
  }
  @State activeIndex: number = 0;
  private pageChoice: number = 0;
  // Dock-wide busy flag used solely by extension-approval submissions.
  @State busy: boolean = false;
  @State private pendingTick: number = 0;
  @State dockError: string = '';
  // PlanDock state
  @State planOptionId: string = '';
  @State planKeepMode: boolean = false;
  @State planFeedback: string = '';
  /** What was opened to be read whole: a permission request, or the commands of another one. */
  @State openedKey: string = '';
  @State accessOpenedKey: string = '';
  @State diffOpenedKey: string = '';
  @State uploadFilesExpandedKey: string = '';
  // PublishDock state
  @State pubVisibility: MarketPublishVisibility = 'public';
  @State pubHandle: string = '';
  @State pubNotes: string = '';
  // Bot target & SSH access downgrade level state
  @State botGrantLevel: BotGrantLevel = 'read';
  @State botSshGrantLevel: BotSshGrantLevel = 'read';
  @State extAnswerStates: ExtensionChangeAnswerMap = {};
  /** The request shown took the place of one handled elsewhere a moment ago; see `AnswerPause`. */
  @State answersWait: boolean = false;
  @State titleOpacity: number = 1;
  @StorageProp(KEYBOARD_UP_KEY) @Watch('onKeyboardChanged') keyboardUp: boolean = false;
  @StorageProp(HOST_FOREGROUND_KEY) @Watch('onForegroundChanged') hostForeground: boolean = true;
  /** How these requests came to stand here; read once, when the dock comes up. */
  arrival: DockEntry = 'asked';
  private lastRequestId: string = '';
  linkVisible: () => boolean = (): boolean => false;
  private pendingActions: PendingActionTracker = new PendingActionTracker((): void => {
    this.pendingTick++;
  });
  @State private sightTick: number = 0;
  @State private tapCooldownTick: number = 0;
  private cooldownTimer: number = -1;
  private unsubSight: (() => void) | null = null;
  private closed: boolean = false;
  private lastSessionId: string = '';
  private pause: AnswerPause = new AnswerPause(ownAnswers, (waits: boolean): void => {
    this.answersWait = waits;
    const req = this.current();
    if (waits && !this.pause.isOpening && !this.pause.isRevealing && req !== undefined) {
      showSwitchedTitle(this.getUIContext(), this.headlineFor(req), this.store.reduceMotion,
        (opacity: number): void => { this.titleOpacity = opacity; });
    }
  });
  private secondTap: SecondTap = new SecondTap();
  @Prop hideReplyInstead: boolean = false;
  @Prop inSheet: boolean = false;
  @Prop isBotWork: boolean = false;
  @Prop inBotWorkSession: boolean = false;
  /** When true, omits the outer card chrome so RequestDock sits cleanly inside a parent card. */
  @Prop flat: boolean = false;
  onReplyInstead: () => void = () => {};
  /** Shows a request where it can be answered: its card in the thread, or its session from a panel. */
  onOpenRequest: (entryId: string) => void = () => {};
  /** Asked right before an answer is sent; throws to stop it. */
  check: AnswerCheck | undefined = undefined;
  pendingRead?: () => Promise<boolean> | undefined;
  onAnswered: () => void = () => {};
  onOpenDecisionCompare?: (entry: DecisionEntry, selectedOptionId: string) => void;
  @State private comparison: DockComparison | undefined = undefined;
  onOpenArtifactLink?: (rawUrl: string) => void;
  planEdit?: RequestPlanEdit;

  aboutToAppear(): void {
    this.closed = false;
    this.lastSessionId = this.sessionId;
    this.syncActiveRequestState(this.inSheet && !this.flat);
    this.unsubSight = onTargetSightChange((): void => {
      this.sightTick++;
    });
    this.pause.setActive(this.hostForeground);
    if (!this.inSheet || this.flat) {
      this.pause.comeUp(this.arrival, this.keyboardUp);
      this.pauseIfMoved();
    }
  }

  aboutToDisappear(): void {
    this.clearCooldownTimer();
    this.closed = true;
    this.pause.dispose();
    this.pendingActions.dispose();
    if (this.unsubSight !== null) {
      this.unsubSight();
      this.unsubSight = null;
    }
  }

  private clearCooldownTimer(): void {
    if (this.cooldownTimer !== -1) {
      clearTimeout(this.cooldownTimer);
      this.cooldownTimer = -1;
    }
  }

  private scheduleCooldownRefresh(id: string): void {
    this.clearCooldownTimer();
    const left = this.secondTap.remainingMs(id, Date.now());
    if (left > 0) {
      this.cooldownTimer = setTimeout((): void => {
        this.cooldownTimer = -1;
        this.tapCooldownTick++;
      }, left + 16);
    }
  }

  private armCooldown(id: string): void {
    this.secondTap.appear(id, Date.now());
    this.scheduleCooldownRefresh(id);
    this.tapCooldownTick++;
  }

  private isDockCooling(req: OpenRequest): boolean {
    const _tick = this.tapCooldownTick;
    void _tick;
    return this.secondTap.isCooling(requestAnswerId(req), Date.now());
  }

  private isAllowActionCooling(req: OpenRequest, actionId: string): boolean {
    if (actionId === OPEN_TARGET || this.isRefusal(req, actionId)) return false;
    return this.isDockCooling(req);
  }

  private pendingGroup(reqId: string): string {
    return JSON.stringify([this.hostId, this.sessionId, reqId, requestAnswerId(this.current())]);
  }

  private isReqBusy(reqId: string): boolean {
    const _t = this.pendingTick;
    void _t;
    return this.pendingActions.isGroupPending(this.pendingGroup(reqId));
  }

  private isActionSpinning(reqId: string, actionId: string): boolean {
    const _t = this.pendingTick;
    void _t;
    return this.pendingActions.isShowingSpinner(`${this.pendingGroup(reqId)}:${actionId}`);
  }

  private spinningActionFor(reqId: string): string {
    const _t = this.pendingTick;
    void _t;
    const key = this.pendingActions.pendingKeyForGroup(this.pendingGroup(reqId));
    if (key.length === 0 || !this.pendingActions.isShowingSpinner(key)) return '';
    const prefix = `${this.pendingGroup(reqId)}:`;
    return key.startsWith(prefix) ? key.substring(prefix.length) : '';
  }

  private shownKey(): string {
    return JSON.stringify([this.hostId, this.sessionId, requestAnswerId(this.current())]);
  }

  private permissionCheck(): AnswerCheck {
    const key = this.shownKey();
    const check = this.check;
    const permission = JSON.stringify(this.current()?.entry?.permission);
    return (sentTo: string): void => {
      if (this.closed || key !== this.shownKey() || this.answersWait || !this.hostForeground || !this.online ||
        JSON.stringify(this.current()?.entry?.permission) !== permission) {
        throw new AnswerNotShown('');
      }
      if (check !== undefined) check(sentTo);
    };
  }

  private async runTracked(reqId: string, actionId: string,
    send: () => Promise<AnswerOutcome | undefined>): Promise<void> {
    if (this.closed || !this.online || this.answersWait || !this.hostForeground || this.current()?.id !== reqId) return;
    const key = this.shownKey();
    const shown = this.current();
    const permission = shown?.kind === 'mcp_ask' ? shown.entry?.permission : undefined;
    const option = permission?.options.find(o => o.optionId === actionId);
    const url = option && permissionAllows(option.kind) ? permission?.elicitation?.url : undefined;
    this.dockError = '';
    let outcome: AnswerOutcome | undefined = undefined;
    const result = await this.pendingActions.run(
      `${this.pendingGroup(reqId)}:${actionId}`,
      async (): Promise<void> => {
        const reading = this.pendingRead?.();
        if (reading && (!await reading || key !== this.shownKey())) return;
        outcome = await send();
      },
      { groupKey: this.pendingGroup(reqId), timeoutMs: url ? 15000 : undefined },
    );
    // A late answer must never dismiss another request or overwrite its draft.
    if (this.closed || key !== this.shownKey()) return;
    if (result.status === 'completed') {
      if (outcome === undefined || !this.acceptAnswerOutcome(outcome)) return;
    } else {
      const err = result.error;
      if (err === undefined || err instanceof AnswerNotShown) return;
      if (actionId === 'report:send' && result.status !== 'timeout') {
        this.dockError = formatReportSubmitError(err, this.lang, yuyuUiCopy(this.lang).reportSendFailed);
      } else if (this.handleAnswerThrown(err)) {
        this.onAnswered();
        return;
      }
      showAppToast(this.dockError, '', undefined, 'alert-circle', 2.8);
      return;
    }
    if (actionId === 'plan:feedback') {
      this.planKeepMode = false;
      this.planFeedback = '';
    }
    this.onAnswered();
  }

  onKeyboardChanged(): void {
    if (!this.keyboardUp) this.pause.keyboardGone();
  }

  onForegroundChanged(): void {
    this.pause.setActive(this.hostForeground);
  }

  private waitsAfterOwnAnswer(req: OpenRequest): boolean {
    return req.kind === 'decision' || req.kind === 'bot_work_request' || req.kind === 'bot_delivery' ||
      req.kind === 'bot_change' || req.kind === 'bot_target_access' || req.kind === 'bot_ssh_access' ||
      req.kind === 'bot_channel_reply';
  }

  private pauseIfMoved(): void {
    if (this.inSheet && !this.flat) return;
    const req = this.current();
    this.pause.show(req === undefined ? undefined : askedRequestOf(this.sessionId, req, this.waitsAfterOwnAnswer(req)));
  }

  onRequestsChanged(): void {
    if (this.comparison !== undefined &&
      JSON.stringify(this.currentDecisionEntry()) !== JSON.stringify(this.comparison.entry)) {
      this.comparison = undefined;
    }
    if (this.requests.length === 0) {
      this.activeIndex = 0;
      this.lastRequestId = '';
      this.extAnswerStates = {};
      this.pauseIfMoved();
      return;
    }
    const liveIds = this.requests.map((r: OpenRequest): string => r.id);
    this.extAnswerStates = pruneExtensionChangeAnswerMap(this.extAnswerStates, liveIds);
    if (this.sessionId !== this.lastSessionId) {
      this.activeIndex = 0;
      this.lastRequestId = '';
      this.extAnswerStates = {};
      this.lastSessionId = this.sessionId;
      if (!this.inSheet || this.flat) this.pause.leave();
    }
    this.activeIndex = pagerIndex(
      this.requests.map((r: OpenRequest): string => requestAnswerId(r)), this.lastRequestId, this.activeIndex);
    this.syncActiveRequestState();
    this.pauseIfMoved();
  }

  private extAnswerStateFor(reqId: string): ExtensionChangeAnswerState {
    return extensionChangeAnswerStateFor(this.extAnswerStates, reqId);
  }

  private current(): OpenRequest | undefined {
    if (this.requests.length === 0) return undefined;
    const idx = Math.max(0, Math.min(this.activeIndex, this.requests.length - 1));
    return this.requests[idx];
  }

  private syncActiveRequestState(chosen: boolean = false): void {
    const req = this.current();
    const answerId = requestAnswerId(req);
    if (req === undefined || answerId === this.lastRequestId) return;
    this.lastRequestId = answerId;
    if (chosen) {
      this.secondTap.choose(answerId);
      this.clearCooldownTimer();
    } else {
      this.secondTap.appear(answerId, Date.now());
      this.scheduleCooldownRefresh(answerId);
      this.tapCooldownTick++;
    }
    this.dockError = '';
    this.planKeepMode = false;
    this.openedKey = '';
    this.accessOpenedKey = '';
    this.diffOpenedKey = '';
    this.uploadFilesExpandedKey = '';
    this.planFeedback = '';
    if (req.kind === 'plan' && req.entry?.permission !== undefined) {
      const draft = this.planEdit?.draft;
      this.planOptionId = draft?.optionId || preferredPlanOptionId(req.entry.permission.options);
      this.planFeedback = draft?.feedback ?? '';
      this.planKeepMode = draft?.keepMode ?? false;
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
    if (req.kind === 'bot_ssh_access' && req.entry?.botSshAccess !== undefined) {
      this.botSshGrantLevel = req.entry.botSshAccess.level;
    }
  }

  private sheetSubjectText(req: OpenRequest): string {
    if (!this.inSheet) return '';
    if (req.kind === 'surface' && req.entry?.surfaceAccess !== undefined) {
      if (req.entry.surfaceAccess.browserUpload !== undefined) {
        return req.entry.surfaceAccess.browserUpload.url;
      }
      return this.headlineFor(req);
    }
    if (req.kind === 'device' && req.entry?.deviceAccess !== undefined) {
      return this.headlineFor(req);
    }
    if (req.kind === 'host_request' && req.entry?.hostRequest !== undefined) {
      return this.headlineFor(req);
    }
    if (req.kind === 'control' && req.entry?.controlAsk !== undefined) {
      const head = this.headlineFor(req);
      const reason = req.entry.controlAsk.reason;
      return reason.length > 0 ? `${head}\n${reason}` : head;
    }
    return '';
  }

  private targetKey(): string {
    const req = this.current();
    if (req === undefined) return '';
    const perm = req.kind === 'permission' ? req.entry?.permission : undefined;
    const answerId = requestAnswerId(req);
    if (perm !== undefined) return `${answerId}\n${permissionOpenKey(perm)}`;
    if (req.kind === 'bot_target_access' && req.entry?.botTargetAccess?.handoff !== undefined) {
      return `${answerId}\n${req.entry.botTargetAccess.handoff.text}`;
    }
    if (req.kind === 'bot_change' && req.entry?.botChange !== undefined) {
      const bc = req.entry.botChange;
      return `${answerId}\n${bc.bot.roleMarkdown ?? ''}\n${bc.before?.roleMarkdown ?? ''}\n${bc.bot.ownTools?.length ?? 0}`;
    }
    if (req.kind === 'memory' && req.entry?.memoryWrite?.draft !== undefined) {
      return `${answerId}\n${req.entry.memoryWrite.draft.body}`;
    }
    const body = entryCommandText(req.entry) || this.sheetSubjectText(req);
    return `${answerId}\n${body}`;
  }

  private targetOpen(): boolean {
    return this.openedKey.length > 0 && this.openedKey === this.targetKey();
  }

  private setTargetOpen(open: boolean): void {
    const wasOpen = this.targetOpen();
    this.openedKey = open ? this.targetKey() : '';
    if (open && !wasOpen) {
      this.pause.reveal();
      const cur = this.current();
      if (cur !== undefined) this.armCooldown(requestAnswerId(cur));
    }
  }

  private hasSheetBody(req: OpenRequest): boolean {
    switch (req.kind) {
      case 'permission':
      case 'plan':
      case 'publish':
      case 'report':
      case 'extension_change':
      case 'routine_change':
      case 'ssh_access':
      case 'ssh_exec':
      case 'ssh_rollout':
      case 'decision':
      case 'file_access':
      case 'project_hooks':
      case 'mcp_change':
      case 'project_mcp':
        return true;
      case 'bot_target_access':
        return req.entry?.botTargetAccess !== undefined;
      case 'bot_ssh_access':
        return req.entry?.botSshAccess !== undefined;
      case 'settings':
        return (req.entry?.settingsChange?.items.length ?? 0) > 0;
      case 'bot_change':
        return (req.entry?.botChange?.bot.name.length ?? 0) > 0;
      case 'memory': {
        const m = req.entry?.memoryWrite;
        if (m === undefined) return false;
        if (m.action === 'forget') return true;
        return m.draft !== undefined && (m.draft.description.length > 0 || m.draft.body.length > 0);
      }
      case 'surface': {
        const se = req.entry?.surfaceAccess;
        if (se === undefined) return false;
        return se.browserUpload !== undefined ? se.browserUpload.files.length > 0 : se.targetName.length > 0;
      }
      case 'device':
        return (req.entry?.deviceAccess?.deviceName.length ?? 0) > 0;
      case 'host_request': {
        const he = req.entry?.hostRequest;
        if (he === undefined) return false;
        if (he.subjectKind === 'site') return (he.origin?.length ?? 0) > 0;
        if (he.subjectKind === 'app') return (he.appName?.length ?? 0) > 0;
        return false;
      }
      case 'control': {
        const ce = req.entry?.controlAsk;
        return ce !== undefined && ((ce.target?.length ?? 0) > 0 || ce.reason.length > 0);
      }
      case 'mcp_ask':
        return (req.entry?.permission?.elicitation?.url?.length ?? 0) > 0;
      case 'suggestion':
        return req.suggestion !== undefined &&
          ((req.suggestion.title?.length ?? 0) > 0 || (req.suggestion.workflowName?.length ?? 0) > 0);
      default:
        return false;
    }
  }

  private accessOpen(perm: PermissionRequest): boolean {
    return this.accessOpenedKey === permissionOpenKey(perm);
  }

  private setAccessOpen(perm: PermissionRequest, open: boolean): void {
    this.accessOpenedKey = open ? permissionOpenKey(perm) : '';
  }

  private diffOpen(perm: PermissionRequest): boolean {
    return this.diffOpenedKey === permissionOpenKey(perm);
  }

  private setDiffOpen(perm: PermissionRequest, open: boolean): void {
    this.diffOpenedKey = open ? permissionOpenKey(perm) : '';
  }

  private uploadFilesExpanded(req: OpenRequest): boolean {
    return this.uploadFilesExpandedKey === req.id;
  }

  private expandRequest(req: OpenRequest): void {
    this.setTargetOpen(true);
    if (req.kind === 'permission' && req.entry?.permission !== undefined) {
      const perm = req.entry.permission;
      this.setAccessOpen(perm, true);
      this.setDiffOpen(perm, true);
    }
    if (req.kind === 'surface' && req.entry?.surfaceAccess?.browserUpload !== undefined) {
      this.uploadFilesExpandedKey = req.id;
    }
    this.secondTap.appear(requestAnswerId(req), Date.now());
    this.scheduleCooldownRefresh(requestAnswerId(req));
    this.tapCooldownTick++;
  }

  /** What an answer that allows does now. A panel has no card beside it that could be in sight. */
  private allowStep(req: OpenRequest): AllowStep {
    const _sight = this.sightTick;
    void _sight;
    if (this.inSheet && !this.hasSheetBody(req)) return 'elsewhere';
    const perm = req.kind === 'permission' ? req.entry?.permission : undefined;
    const open = this.targetOpen();
    const inSight = !this.inSheet && targetInSight(targetSightKey(req.entry));
    if (perm === undefined) {
      if (req.kind === 'bot_change' && req.entry?.botChange !== undefined &&
        this.botChangeSummaryFor(req.entry.botChange).unlistedDiff) {
        return 'never';
      }
      if (req.kind === 'bot_target_access' && (req.entry?.botTargetAccess?.unregisterProjectOnly === true ||
        req.entry?.botTargetAccess?.unknownLevel === true)) {
        return 'never';
      }
      if (req.kind === 'bot_ssh_access' && req.entry?.botSshAccess?.unknownLevel === true) {
        return 'never';
      }
      if (!this.inSheet && !inSight && (
        req.kind === 'settings' ||
        req.kind === 'bot_change' ||
        req.kind === 'memory' ||
        req.kind === 'mcp_ask'
      )) {
        return 'elsewhere';
      }
      let step = textAllowStep(entryCommandText(req.entry), open, inSight);
      if (req.kind === 'surface' && req.entry?.surfaceAccess?.browserUpload !== undefined) {
        step = foldedAllowStep(step, listHasHidden(
          req.entry.surfaceAccess.browserUpload.files.length,
          BROWSER_UPLOAD_PREVIEW_LIMIT,
          this.uploadFilesExpanded(req),
        ));
      }
      if (req.kind === 'mcp_change' && req.entry?.mcpChange !== undefined) {
        step = foldedAllowStep(step, listHasHidden(
          req.entry.mcpChange.items.length,
          MCP_CHANGE_DOCK_LIMIT,
          open,
        ));
      }
      if (req.kind === 'bot_target_access' && req.entry?.botTargetAccess?.handoff !== undefined) {
        step = foldedAllowStep(step, !textShownWhole(req.entry.botTargetAccess.handoff.text, open));
      }
      if (this.inSheet && req.kind === 'memory' && (req.entry?.memoryWrite?.draft?.body?.length ?? 0) > 0) {
        step = foldedAllowStep(step, !textShownWhole(req.entry!.memoryWrite!.draft!.body, open));
      }
      if (req.kind === 'bot_change' && req.entry?.botChange !== undefined) {
        const sum = this.botChangeSummaryFor(req.entry.botChange);
        if (sum.unlistedDiff) return 'never';
        const hiddenTools = listHasHidden(sum.toolLines.length, BOT_TOOLS_FOLD_LIMIT, open);
        const hiddenRole = sum.roleChanged && (
          (sum.roleBefore.length > 0 && !textShownWhole(sum.roleBefore, open)) ||
          (sum.roleAfter.length > 0 && !textShownWhole(sum.roleAfter, open))
        );
        step = foldedAllowStep(step, hiddenTools || hiddenRole);
      }
      const sheetSubject = this.sheetSubjectText(req);
      if (sheetSubject.length > 0) {
        step = foldedAllowStep(step, !textShownWhole(sheetSubject, open));
      }
      return step;
    }
    if (botWorkEditMissing(req, this.isBotWork)) return 'elsewhere';
    const base = this.inSheet
      ? boxAllowStep(perm, open, false, this.folder)
      : dockAllowStep(perm, 'line', open, inSight, this.folder);
    const hiddenAccess = listHasHidden(askedAccess(perm, this.lang).length, ASKED_ACCESS_FOLD_LIMIT, this.accessOpen(perm));
    const hiddenDiff = permissionDiffHasHidden(perm, this.diffOpen(perm)) ||
      (!this.inSheet && !inSight && !open && permissionDiffs(perm).length > 0);
    return foldedAllowStep(base, hiddenAccess || hiddenDiff);
  }

  private isRefusal(req: OpenRequest, actionId: string): boolean {
    if (req.kind === 'permission' || req.kind === 'mcp_ask') {
      const opt = req.entry?.permission?.options.find((o: PermissionOption): boolean => o.optionId === actionId);
      return opt !== undefined && !permissionAllows(opt.kind);
    }
    return actionId === 'skip' || actionId === 'skipped' || actionId === 'decline' ||
      actionId === 'deny' || actionId === 'keep' || actionId === 'not_save';
  }

  /**
   * The actions of a request. Whenever content is folded or clipped, allow buttons give way to
   * expanding the full content first; refusal actions stay available.
   */
  private standardActions(req: OpenRequest): DockActionSpec[] {
    const actions = this.allActions(req);
    const step = this.allowStep(req);
    if (step === 'now') return actions;
    const left = actions.filter((a: DockActionSpec): boolean => this.isRefusal(req, a.id));
    const s = requestStrings(this.lang);
    if (step === 'elsewhere') {
      left.unshift({ id: OPEN_TARGET, label: s.open, icon: 'eye', role: 'main' });
    } else if (step === 'open') {
      left.unshift({ id: OPEN_TARGET, label: s.targetOpen, icon: 'eye', role: 'main' });
    }
    return left;
  }

  private stepPage(delta: number): void {
    // While requests come up by themselves, a tap on the arrows was meant for the message too.
    if (this.requests.length <= 1 || this.pause.comesUp) return;
    // An automatic advance can already have removed the link whose receipt is pending.
    this.pageChoice++;
    const permission = this.current()?.entry?.permission;
    if (permission?.elicitation?.url) this.store.cancelLinkOpening(this.sessionId, permission.requestId);
    const len = this.requests.length;
    this.activeIndex = (this.activeIndex + delta + len) % len;
    this.syncActiveRequestState();
    this.secondTap.choose(this.lastRequestId);
    this.clearCooldownTimer();
    this.pause.choose();
    this.pauseIfMoved();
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
      case 'project_mcp': return req.entry?.projectMcp !== undefined && (req.entry.projectMcp.folderTrust === true || projectMcpIsWhole(req.entry.projectMcp)) ? 'folder' : 'mcp';
      case 'extension_change': return 'marketplace';
      case 'mcp_change': return 'mcp';
      case 'bot_change': return 'bot';
      case 'bot_target_access':
        if (req.entry?.botTargetAccess?.unregisterProjectOnly === true) return 'trash';
        return req.entry?.botTargetAccess?.handoff !== undefined ? 'bot' : (req.entry?.botTargetAccess?.requestedProjectPath === undefined ? 'computer' : 'folder');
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
        return permissionHeadline(perm, this.folder, this.lang === 'zh-CN');
      }
      case 'plan': {
        const md = req.entry?.permission?.plan?.markdown ?? '';
        const steps = extractPlanSteps(md).length;
        return steps > 0 ? `${s.planReady} · ${s.planSteps.replace('{n}', String(steps))}` : s.planReady;
      }
      case 'mcp_ask': {
        const perm = req.entry?.permission;
        const rawServer = perm?.elicitation?.server ?? perm?.askedElicitation?.server;
        const srv = rawServer !== undefined
          ? displayYuyuServerName(rawServer, this.lang === 'zh-CN')
          : (perm !== undefined ? permissionTitle(perm, this.lang) : 'MCP');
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
        if (e.folderTrust === true) return folderTrustTitleText(this.agentName, this.lang);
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
          return s.mcpAddTitle.replace('{name}', visibleInlineText(e.server.title)).replace('{host}', this.hostName);
        }
        const what = e.items.length === 1 ? visibleInlineText(e.items[0].title) : String(e.items.length);
        return (mcpChangeTurnsOn(e) ? s.mcpSwitchOnTitle : s.mcpSwitchOffTitle).replace('{what}', what);
      }
      case 'bot_change': {
        const e: BotChangeEntry | undefined = req.entry?.botChange;
        if (e === undefined) return '';
        const verb = e.action === 'create' ? bs.createBotCard
          : (e.action === 'update' ? bs.updateBotCard : (e.action === 'delete' ? bs.deleteBotCard : bs.updateBotRoleCard));
        return `${verb} · ${visibleInlineText(e.bot.name)}`;
      }
      case 'bot_target_access': {
        const e = req.entry?.botTargetAccess;
        if (e === undefined) return '';
        if (e.unregisterProjectOnly === true) return botRemovalTitle(this.lang);
        if (e.handoff !== undefined) return handoffTitleText(e.handoff, this.lang);
        const botName = visibleInlineText(e.botName);
        const target = e.requestedProjectPath === undefined
          ? `${visibleInlineText(e.hostName)} (${botV2Strings(this.lang).wholeComputer})`
          : visibleInlineText(e.requestedProjectName ?? e.requestedProjectPath);
        if (e.registerProjectOnly === true) {
          return botV2Strings(this.lang).wantsRegisterProject
            .replace('{bot}', (): string => botName)
            .replace('{target}', (): string => target);
        }
        return this.lang === 'zh-CN' ? `放行 ${botName} 访问 ${target}` : `Allow ${botName} access to ${target}`;
      }
      case 'bot_ssh_access': {
        const e = req.entry?.botSshAccess;
        if (e === undefined) return '';
        const botName = visibleInlineText(e.botName);
        const alias = visibleInlineText(e.alias);
        return this.lang === 'zh-CN' ? `放行 ${botName} 连接 ${alias}` : `Allow ${botName} SSH to ${alias}`;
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
        return (passed ? ss.canaryPassedTitle : ss.canaryFailedTitle).replace('{alias}', (): string => visibleInlineText(alias));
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
        return e.askedBy === undefined ? botWorkRequestTitle(e, this.lang) : botAsksText(e.askedBy, '', this.lang);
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
        if (e.action === 'unlist') return s.unlistTitle.replace('{name}', visibleInlineText(e.item.name));
        if (e.action === 'delete') return s.publishDeleteTitle.replace('{name}', visibleInlineText(e.item.name));
        return s.publishNewTitle.replace('{name}', visibleInlineText(e.item.name));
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
        return e.routine.name.length > 0 ? `${verb} · ${visibleInlineText(e.routine.name)}` : verb;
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

  private allActions(req: OpenRequest): DockActionSpec[] {
    const s = requestStrings(this.lang);
    const bs = botStrings(this.lang);
    const bv2 = botV2Strings(this.lang);
    const main = (id: string, label: string, dangerMain: boolean = false): DockActionSpec =>
      ({ id, label, icon: 'check', role: 'main', dangerMain });
    const decline = (id: string, label: string): DockActionSpec =>
      ({ id, label, icon: 'close', role: 'decline', tint: this.approvalPalette().dangerStrong });
    const more = (id: string, label: string): DockActionSpec =>
      ({ id, label, icon: 'check-double', role: 'more', tint: this.approvalPalette().ok });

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
          const label = denyOpt.kind === 'reject_always' ? s.alwaysDeny : permissionOptionLabel(denyOpt, this.lang);
          out.push(decline(denyOpt.optionId, label));
        }
        if (alwaysOpt !== undefined && onceOpt !== undefined && !shown.has(alwaysOpt.optionId)) {
          shown.add(alwaysOpt.optionId);
          out.push({
            id: alwaysOpt.optionId,
            label: permissionOptionLabel(alwaysOpt, this.lang),
            icon: alwaysOpt.optionId === KETTU_ALLOW_BOT_MCP_OPTION_ID ? 'bot' : 'check-double',
            role: 'more',
            tint: alwaysOpt.optionId === KETTU_ALLOW_BOT_MCP_OPTION_ID ? this.approvalPalette().control : this.approvalPalette().ok,
          });
        }
        if (botMcpOpt !== undefined && !shown.has(botMcpOpt.optionId)) {
          shown.add(botMcpOpt.optionId);
          out.push({
            id: botMcpOpt.optionId,
            label: permissionOptionLabel(botMcpOpt, this.lang),
            icon: 'bot',
            role: 'extra',
            tint: this.approvalPalette().control,
          });
        }
        for (let i = 0; i < opts.length; i++) {
          if (!shown.has(opts[i].optionId)) {
            out.push({
              id: opts[i].optionId,
              label: permissionOptionLabel(opts[i], this.lang),
              icon: opts[i].optionId === KETTU_ALLOW_BOT_MCP_OPTION_ID
                ? 'bot'
                : (permissionAllows(opts[i].kind) ? 'check' : (opts[i].kind === 'reject_always' ? 'minus-circle' : 'close')),
              role: 'extra',
              tint: opts[i].optionId === KETTU_ALLOW_BOT_MCP_OPTION_ID ? this.approvalPalette().control : this.approvalPalette().ink3,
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
        return [{ id: 'decline', label: s.notNow, icon: 'close', role: 'decline', tint: this.approvalPalette().ink3 }];
      }
      case 'device': return [main('session', s.allowForSession), decline('deny', s.dontAllow), more('always', s.alwaysAllow)];
      case 'project_mcp': {
        if (req.entry?.projectMcp?.folderTrust === true) {
          const cc = approvalCardCopy(this.lang);
          return [main('use', cc.folderTrustAction), decline('skip', cc.folderTrustSkip)];
        }
        return [main('use', s.useAction), decline('skip', s.dontUseAction), more('all', s.useAllAction)];
      }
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
        if (e?.unregisterProjectOnly === true) return [decline('decline', s.deny)];
        if (e?.handoff !== undefined) {
          return [main('allow_once', s.allowOnce), decline('decline', s.deny)];
        }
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
            tint: this.approvalPalette().control,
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
        { id: 'skipped', label: s.skip, icon: 'skip', role: 'decline', tint: this.approvalPalette().ink3 },
      ];
      case 'host_request': {
        const sub = req.entry?.hostRequest?.subjectKind;
        if (sub === 'computer_setup') {
          return [{ id: 'decline', label: s.notNow, icon: 'close', role: 'decline', tint: this.approvalPalette().ink3 }];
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

  /** Every answer below is sent in the same step as this check. */
  private confirmShown(req: OpenRequest, allow: boolean = true): void {
    if (this.closed || this.answersWait || !this.hostForeground || requestAnswerId(req) !== requestAnswerId(this.current()) ||
      JSON.stringify(req.entry?.permission) !== JSON.stringify(this.current()?.entry?.permission)) {
      throw new AnswerNotShown('');
    }
    if (this.check !== undefined) this.check(req.id);
    if (allow && this.secondTap.drops(requestAnswerId(req), Date.now())) throw new AnswerNotShown('');
  }

  /** Accepts an answer only when the computer took it or it was already answered elsewhere. */
  private acceptAnswerOutcome(outcome: AnswerOutcome): boolean {
    const decision = evaluateAnswerOutcome(outcome, this.lang);
    if (decision.leaveRequest) return true;
    this.store.clearActionIssue(this.sessionId);
    this.dockError = decision.message;
    return false;
  }

  /** Handles a thrown answer error, returning true only when the request was already gone. */
  private handleAnswerThrown(err: Object | null | undefined): boolean {
    if (err instanceof AnswerNotShown) return false;
    if (isNotFoundAnswerError(err)) {
      this.store.showToast(this.store.requestsGoneText());
      return true;
    }
    this.store.clearActionIssue(this.sessionId);
    this.dockError = formatRequestAnswerError(err as BotActionError, this.lang);
    return false;
  }

  private dockActionKey(): string {
    return this.shownKey() + (this.current()?.kind === 'bot_target_access' ? this.botGrantLevel : '');
  }

  private dockAction(actionId: string): () => void {
    const key = this.dockActionKey();
    const preview = botProjectGrantPreview(this.current()?.entry?.botTargetAccess, this.botGrantLevel, this.lang);
    const shown = preview?.higher === true &&
      actionId === (preview.register ? 'allow_permanent_register' : 'allow_permanent');
    return (): void => {
      if (key === this.dockActionKey()) void this.runAction(this.current()!, actionId, shown);
    };
  }

  private async runAction(req: OpenRequest, actionId: string, outcomeShown: boolean = false): Promise<void> {
    const reviewedLevel = this.botGrantLevel;
    if (this.answersWait) return;
    if (actionId === OPEN_TARGET || (!this.isRefusal(req, actionId) && this.allowStep(req) !== 'now')) {
      const step = this.allowStep(req);
      if (step === 'elsewhere') this.onOpenRequest(req.entry?.id ?? req.id);
      else if (step === 'open') this.expandRequest(req);
      return;
    }
    if (!this.online) return;
    await this.runTracked(req.id, actionId, async (): Promise<AnswerOutcome | undefined> => {
      this.confirmShown(req, !this.isRefusal(req, actionId));
      let outcome: AnswerOutcome | undefined = undefined;
      switch (req.kind) {
        case 'permission': {
          const perm = req.entry?.permission;
          if (perm !== undefined) {
            outcome = await this.store.resolvePermission(this.sessionId, perm.requestId, actionId, undefined, this.permissionCheck());
          }
          break;
        }
        case 'mcp_ask': {
          const perm = req.entry?.permission;
          if (perm !== undefined) {
            const opt = perm.options.find((o: PermissionOption): boolean => o.optionId === actionId);
            const url = opt !== undefined && permissionAllows(opt.kind) ? perm.elicitation?.url : undefined;
            const page = this.pageChoice;
            const visible = this.linkVisible;
            outcome = url
              ? await this.store.resolveLink(this.sessionId, perm.requestId, actionId, url, this.permissionCheck(), {
                context: this.getUIContext().getHostContext() as common.UIAbilityContext,
                visible: (): boolean => this.pageChoice === page && visible(),
              })
              : await this.store.resolvePermission(this.sessionId, perm.requestId, actionId, undefined, this.permissionCheck());
          }
          break;
        }
        case 'settings':
          outcome = await this.store.answerSettingsChange(this.sessionId, req.entryId, actionId === 'change' ? 'change' : 'keep', this.check);
          break;
        case 'surface':
          outcome = await this.store.answerSurfaceAccess(this.sessionId, req.entryId, actionId === 'allow' ? 'allow' : 'deny', this.check);
          break;
        case 'file_access':
          outcome = await this.store.declineFileAccess(this.sessionId, req.entryId);
          break;
        case 'device':
          outcome = await this.store.answerDeviceAccess(
            this.sessionId, req.entryId, actionId === 'always' ? 'always' : (actionId === 'deny' ? 'deny' : 'session'), this.check);
          break;
        case 'project_mcp': {
          const choice = actionId === 'all' ? 'all' : (actionId === 'skip' ? 'skip' : 'use');
          outcome = await this.store.answerProjectMcp(
            this.sessionId, req.entryId, choice, choice !== 'skip' ? ['folderTrust'] : undefined);
          break;
        }
        case 'mcp_change':
          outcome = await this.store.answerMcpChange(this.sessionId, req.entryId, actionId === 'confirm' ? 'confirm' : 'decline');
          break;
        case 'bot_change': {
          const decision = actionId === 'confirm' ? 'confirm' : 'decline';
          await this.store.answerBotChange(
            this.sessionId,
            req.entryId,
            decision,
            req.entry?.botChange?.bot.keepSessions,
            undefined,
            decision === 'confirm' ? ['tools'] : undefined,
            this.check,
          );
          outcome = {};
          break;
        }
        case 'bot_target_access': {
          if (reviewedLevel !== this.botGrantLevel) return undefined;
          const e = req.entry?.botTargetAccess;
          const handoff = e?.handoff !== undefined;
          const registerProject = !handoff && actionId === 'allow_permanent_register' ? true : undefined;
          const decision: BotTargetAccessDecision =
            (!handoff && (actionId === 'allow_permanent' || actionId === 'allow_permanent_register'))
              ? 'allow_permanent'
              : (actionId === 'allow_once' ? 'allow_once' : 'decline');
          const paths: string[] | undefined = decision === 'decline'
            ? undefined
            : (handoff ? [] : (e?.requestedProjectPath !== undefined ? [e.requestedProjectPath] : undefined));
          const projectMode: BotHostProjectMode | undefined = decision === 'decline'
            ? undefined
            : (handoff || paths === undefined ? 'all_projects' : 'selected_projects');
          await this.store.answerBotTargetAccess(
            this.sessionId,
            req.entryId,
            decision,
            projectMode,
            paths,
            decision === 'decline' || handoff || e === undefined
              ? undefined
              : minBotGrantLevel(this.botGrantLevel, botTargetAccessRequestedLevel(e)),
            registerProject,
            decision === 'decline' ? undefined : (outcomeShown ? ['handoff', 'grantOutcome'] : ['handoff']),
            this.check, e?.grantRevision,
          );
          outcome = {};
          break;
        }
        case 'bot_ssh_access': {
          const e = req.entry?.botSshAccess;
          const decision: BotSshAccessDecision = actionId === 'allow_permanent' ? 'allow_permanent'
            : (actionId === 'allow_once' ? 'allow_once' : 'decline');
          const level: BotSshGrantLevel | undefined = decision === 'decline' || e === undefined
            ? undefined
            : (e.level === 'read' ? 'read' : this.botSshGrantLevel);
          await this.store.answerBotSshAccess(this.sessionId, req.entryId, decision, level);
          outcome = {};
          break;
        }
        case 'project_hooks':
          outcome = await this.store.answerProjectHooks(
            this.sessionId, req.entryId, actionId === 'all' ? 'all' : (actionId === 'skip' ? 'skip' : 'use'));
          break;
        case 'memory':
          outcome = await this.store.answerMemory(this.sessionId, req.entryId, actionId === 'remember');
          break;
        case 'control':
          outcome = await this.store.answerControlAsk(this.sessionId, req.entryId, actionId === 'done' ? 'done' : 'skipped');
          break;
        case 'host_request': {
          const sub = req.entry?.hostRequest?.subjectKind;
          if (sub === 'site') {
            outcome = await this.store.answerBrowserOrigin(
              this.sessionId, req.entryId, actionId === 'project' ? 'project' : (actionId === 'deny' ? 'deny' : 'session'));
          } else if (sub === 'app') {
            outcome = await this.store.answerComputerApp(
              this.sessionId, req.entryId, actionId === 'always' ? 'always' : (actionId === 'deny' ? 'deny' : 'session'));
          } else {
            outcome = await this.store.declineComputerSetup(this.sessionId, req.entryId);
          }
          break;
        }
        case 'suggestion':
          if (req.suggestion !== undefined) {
            outcome = await this.store.answerWorkflowSuggestion(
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
          outcome = {};
          break;
        default: break;
      }
      return outcome;
    });
  }

  private savePlanEdit(): void {
    this.planEdit?.save(this.planOptionId, this.planFeedback, this.planKeepMode);
  }

  private planCardInSight(req: OpenRequest): boolean {
    const _sight = this.sightTick;
    void _sight;
    return this.inSheet || targetInSight(targetSightKey(req.entry));
  }

  private async submitPlanBuild(req: OpenRequest): Promise<void> {
    const perm = req.entry?.permission;
    if (!this.online || perm === undefined) return;
    if (!this.planCardInSight(req)) {
      this.onOpenRequest(req.entry?.id ?? req.id);
      return;
    }
    const optionId = this.planOptionId.length > 0 ? this.planOptionId : preferredPlanOptionId(perm.options);
    if (optionId.length === 0) return;
    await this.runTracked(req.id, 'plan:build', async (): Promise<AnswerOutcome | undefined> => {
      this.confirmShown(req);
      return this.store.resolvePermission(this.sessionId, perm.requestId, optionId, undefined, this.permissionCheck());
    });
  }

  private async submitPlanFeedback(req: OpenRequest): Promise<void> {
    const perm = req.entry?.permission;
    const fb = perm !== undefined ? planFeedbackOption(perm.options) : undefined;
    const trimmed = this.planFeedback.trim();
    if (!this.online || perm === undefined || fb === undefined || trimmed.length === 0) return;
    await this.runTracked(req.id, 'plan:feedback', async (): Promise<AnswerOutcome | undefined> => {
      this.confirmShown(req, false);
      return this.store.resolvePermission(this.sessionId, perm.requestId, fb.optionId, trimmed, this.permissionCheck());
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
    await this.runTracked(req.id, `publish:${decision}`, async (): Promise<AnswerOutcome | undefined> => {
      this.confirmShown(req, decision !== 'later');
      const vis = isNewMarketListing(pub) ? this.pubVisibility : undefined;
      const notes = isNewMarketVersion(pub) ? this.pubNotes : undefined;
      const handle = needsHandle ? this.pubHandle.trim().replace(/^@/, '') : undefined;
      await this.store.answerPublish(this.sessionId, pub.id, decision, vis, notes, handle);
      return {};
    });
  }

  private async submitReport(req: OpenRequest, send: boolean): Promise<void> {
    const rep = req.entry?.problemReport;
    if (!this.online || rep === undefined) return;
    await this.runTracked(req.id, send ? 'report:send' : 'report:skip', async (): Promise<AnswerOutcome | undefined> => {
      this.confirmShown(req, send);
      if (send) {
        await this.store.submitProblemReport(this.sessionId, rep.id, rep.details || rep.title, rep.error);
        return {};
      }
      return this.store.answerReportOutcome(this.sessionId, rep.id, { kind: 'skipped' });
    });
  }

  private async submitExtensionChange(req: OpenRequest, decision: ExtensionChangeDecision): Promise<void> {
    const entry = req.entry?.extensionChange;
    const reqId = req.id;
    const sessionId = this.sessionId;
    const key = this.shownKey();
    const curState = this.extAnswerStateFor(reqId);
    if (!this.online || this.busy || entry === undefined) return;
    if (!canSubmitExtensionChangeAnswer(entry, curState)) return;
    try {
      this.confirmShown(req, decision !== 'decline');
    } catch (err) {
      if (err instanceof AnswerNotShown) return;
      throw err as Error;
    }
    this.busy = true;
    this.dockError = '';
    this.extAnswerStates = withExtensionChangeAnswerState(
      this.extAnswerStates,
      reqId,
      beginExtensionChangeAnswer(entry, curState, decision),
    );
    try {
      const outcome = await this.store.answerExtensionChange(this.sessionId, req.entryId, decision, decision === 'confirm' ? ['allowedTools'] : undefined);
      if (this.sessionId === sessionId && this.requests.some((r: OpenRequest): boolean => r.id === reqId)) {
        const latest = this.extAnswerStateFor(reqId);
        this.extAnswerStates = withExtensionChangeAnswerState(
          this.extAnswerStates,
          reqId,
          applyExtensionChangeRpcOutcome(latest, outcome),
        );
      }
      if (!this.closed && this.shownKey() === key && (outcome.kind === 'ok' || outcome.kind === 'already_answered')) {
        this.onAnswered();
      }
    } catch (err) {
      const hostErr = err instanceof HostCallError ? err : undefined;
      const msg = err instanceof Error ? err.message : '';
      if (this.sessionId === sessionId && this.requests.some((r: OpenRequest): boolean => r.id === reqId)) {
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
    await this.runTracked(req.id, `ssh_access:${decision}`, async (): Promise<AnswerOutcome | undefined> => {
      this.confirmShown(req, decision !== 'deny');
      await this.store.answerSshAccess(this.sessionId, req.entryId, decision, durationMinutes);
      return {};
    });
  }

  private async submitSshExec(
    req: OpenRequest,
    decision: SshExecDecision,
    canary?: boolean,
    canaryAlias?: string,
  ): Promise<void> {
    if (!this.online) return;
    await this.runTracked(req.id, `ssh_exec:${decision}`, async (): Promise<AnswerOutcome | undefined> => {
      this.confirmShown(req, decision !== 'deny');
      await this.store.answerSshExec(this.sessionId, req.entryId, decision, canary, canaryAlias);
      return {};
    });
  }

  private async submitSshRollout(req: OpenRequest, decision: SshRolloutDecision): Promise<void> {
    if (!this.online) return;
    await this.runTracked(req.id, `ssh_rollout:${decision}`, async (): Promise<AnswerOutcome | undefined> => {
      this.confirmShown(req, decision !== 'stop');
      await this.store.answerSshRollout(this.sessionId, req.entryId, decision);
      return {};
    });
  }

  private async submitDecision(
    req: OpenRequest,
    kind: DecisionAnswerKind,
    optionId?: string,
    note?: string,
  ): Promise<void> {
    if (!this.online) return;
    await this.runTracked(req.id, `decision:${kind}`, async (): Promise<AnswerOutcome | undefined> => {
      this.confirmShown(req, kind !== 'none');
      await submitDecisionAnswer(this.store, this.hostId, this.sessionId, req.entryId, kind, optionId, note);
      return {};
    });
  }

  private currentDecisionEntry(): DecisionEntry | undefined {
    const req = this.current();
    if (req === undefined || req.kind !== 'decision' || req.entry === undefined) return undefined;
    return decisionEntryOf(req.entry);
  }

  /** Embedded docks can have no enclosing request sheet to present the comparison. */
  private openComparison(entry: DecisionEntry, optionId: string): void {
    if (this.onOpenDecisionCompare !== undefined) {
      this.onOpenDecisionCompare(entry, optionId);
      return;
    }
    const hostId = this.hostId;
    const sessionId = this.sessionId;
    const shown = JSON.stringify(entry);
    if (JSON.stringify(this.currentDecisionEntry()) !== shown) return;
    const check = this.check;
    const answered = this.onAnswered;
    this.comparison = {
      hostId, sessionId, entry, optionId,
      check: (id: string): void => {
        if (this.comparison === undefined || !this.online || this.hostId !== hostId || this.sessionId !== sessionId ||
          id !== entry.id || JSON.stringify(this.currentDecisionEntry()) !== shown) {
          throw new AnswerNotShown('');
        }
        if (check !== undefined) check(id);
      },
      onAnswered: (): void => {
        this.comparison = undefined;
        answered();
      },
    };
  }

  @Builder
  private CompareSheet() {
    if (this.comparison !== undefined) {
      DecisionCompareSheet({
        store: this.store,
        hostId: this.comparison.hostId,
        fullSessionId: this.comparison.sessionId,
        entry: this.comparison.entry,
        initialOptionId: this.comparison.optionId,
        online: this.online,
        palette: this.approvalPalette(),
        lang: this.lang,
        textSizeIndex: this.textSizeIndex,
        isDark: this.isDark,
        check: this.comparison.check,
        onDismiss: (): void => { this.comparison = undefined; },
        onAnswered: this.comparison.onAnswered,
      });
    }
  }

  private botTargetGrantLevels(): BotGrantLevel[] {
    const e = this.current()?.entry?.botTargetAccess;
    if (e === undefined) return [];
    return botGrantLevelsUpTo(botTargetAccessRequestedLevel(e));
  }

  private botTargetScopeLabel(): string {
    const e = this.current()?.entry?.botTargetAccess;
    if (e === undefined) return '';
    const bv2 = botV2Strings(this.lang);
    if (e.requestedFolder === true) return bv2.folder;
    if (e.requestedProjectPath === undefined) return bv2.wholeComputer;
    return bv2.project;
  }

  private botChangeGrantSummary(g: BotGrant): string {
    return botGrantDisplayLabel(g, this.store, this.hostId, this.lang, botV2Strings(this.lang).wholeComputer);
  }

  private botChangeSummaryFor(entry: BotChangeEntry): BotChangeSummary {
    const opts = this.store.agentOptionsByHost !== undefined ? (this.store.agentOptionsByHost[this.hostId] ?? []) : [];
    const provs = this.store.hostProvidersByHost !== undefined ? (this.store.hostProvidersByHost[this.hostId] ?? []) : [];
    return analyzeBotChange(
      entry,
      this.lang,
      (id: string): string => this.store.agentNameForHost(this.hostId, id),
      (g: BotGrant): string => this.botChangeGrantSummary(g),
      (agentId: string, model: string | undefined): string | null =>
        formatModelChoiceLabel(agentId, model, opts, provs),
      (agentId: string, model: string | undefined, effort: string | undefined): string | null =>
        formatEffortChoiceLabel(agentId, model, effort, opts, provs),
    );
  }

  private botChangeLimitsSummary(limits: BotLimits): string {
    const zh = this.lang === 'zh-CN';
    const parts: string[] = [];
    if (limits.maxConcurrent !== null) parts.push(zh ? `同时 ${limits.maxConcurrent}` : `${limits.maxConcurrent} at once`);
    if (limits.maxDaily !== null) parts.push(zh ? `每天 ${limits.maxDaily}` : `${limits.maxDaily} a day`);
    if (limits.timeLimitMinutes !== null) parts.push(zh ? `时长 ${limits.timeLimitMinutes} 分钟` : `${limits.timeLimitMinutes} min each`);
    if (limits.maxUnattendedRounds !== null) parts.push(zh ? `无人值守 ${limits.maxUnattendedRounds} 轮` : `${limits.maxUnattendedRounds} unattended rounds`);
    return parts.length > 0 ? parts.join(' · ') : botStrings(this.lang).unlimited;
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

  private showsPermissionLine(): boolean {
    const req = this.current();
    return !this.inSheet && req !== undefined && req.kind === 'permission' && req.entry?.permission !== undefined;
  }

  /** A permission request short enough to stand whole in the line above the buttons, which then wraps. */
  private lineFits(): boolean {
    const perm = this.current()?.entry?.permission;
    return this.showsPermissionLine() && perm !== undefined && permissionFitsLine(perm, this.folder);
  }

  private replyBelow(): boolean {
    return replyStandsBelow(this.requests.length, (this.current()?.expiresAt ?? 0) > 0, this.lineFits(), this.textSizeIndex);
  }

  private mainAction(req: OpenRequest): DockActionSpec | undefined {
    return this.standardActions(req).find((a: DockActionSpec): boolean => a.role === 'main');
  }

  private diffTotals(perm: PermissionRequest): [number, number] {
    const list = permissionDiffs(perm);
    let added = 0;
    let removed = 0;
    for (let i = 0; i < list.length; i++) {
      added += list[i].added;
      removed += list[i].removed;
    }
    return [added, removed];
  }

  @Builder
  private PermissionDiffPreview() {
    Column({ space: 6 }) {
      Row({ space: 6 }) {
        if (permissionDiffs(this.current()!.entry!.permission!).length > 1) {
          Text(formatFileCount(permissionDiffs(this.current()!.entry!.permission!).length, this.lang))
            .fontSize(scaledFont(12, this.textSizeIndex))
            .fontWeight(FontWeight.Medium)
            .fontColor(this.approvalPalette().ink2);
        }
        Text(`+${this.diffTotals(this.current()!.entry!.permission!)[0]}`)
          .fontSize(scaledFont(12, this.textSizeIndex))
          .fontColor(this.approvalPalette().added);
        Text(`-${this.diffTotals(this.current()!.entry!.permission!)[1]}`)
          .fontSize(scaledFont(12, this.textSizeIndex))
          .fontColor(this.approvalPalette().removed);
      }
      .width('100%');

      if (permissionDiffHasHidden(this.current()!.entry!.permission!, this.diffOpen(this.current()!.entry!.permission!))) {
        Scroll() {
          DiffBlock({
            diff: permissionDiffs(this.current()!.entry!.permission!)[0],
            palette: this.approvalPalette(),
            textSizeIndex: this.textSizeIndex,
            language: this.lang,
          });
        }
        .width('100%')
        .constraintSize({ maxHeight: 150 })
        .align(Alignment.Top)
        .scrollBar(BarState.On);

        Text(requestStrings(this.lang).showFullDiff)
          .fontSize(scaledFont(13, this.textSizeIndex))
          .fontWeight(FontWeight.Medium)
          .fontColor(this.approvalPalette().control)
          .padding({ top: 2, bottom: 2 })
          .onClick((): void => { this.setDiffOpen(this.current()!.entry!.permission!, true); });
      } else {
        Scroll() {
          Column({ space: 8 }) {
            ForEach(permissionDiffs(this.current()!.entry!.permission!), (diff: DiffFile, idx: number) => {
              DiffBlock({ diff, palette: this.approvalPalette(), textSizeIndex: this.textSizeIndex, language: this.lang });
            }, (diff: DiffFile, idx: number): string => `dock-diff-${diff.path}:${idx}`);
          }
          .width('100%');
        }
        .width('100%')
        .constraintSize({ maxHeight: 320 })
        .align(Alignment.Top)
        .scrollBar(BarState.On);
      }
    }
    .width('100%')
    .alignItems(HorizontalAlign.Start);
  }

  @Builder
  private SheetPermissionPreview() {
    // Read here and not handed over: a builder keeps the values it was first called with.
    Column({ space: 8 }) {
      PermissionTargetBox({
        request: this.current()!.entry!.permission!,
        folder: this.folder,
        open: this.targetOpen(),
        palette: this.approvalPalette(),
        lang: this.lang,
        textSizeIndex: this.textSizeIndex,
        onOpenChange: (open: boolean): void => this.setTargetOpen(open),
      });
      if (permissionDiffs(this.current()!.entry!.permission!).length > 0) {
        this.PermissionDiffPreview();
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
        YuyuIcon({ icon: this.iconFor(this.current()!), iconSize: 16, tint: this.approvalPalette().ink });
        Text(visibleText(this.headlineFor(this.current()!)))
          .fontSize(scaledFont(14, this.textSizeIndex))
          .fontWeight(FontWeight.Medium)
          .fontColor(this.approvalPalette().ink)
          .maxLines(this.inSheet ? 20 : (this.lineFits() ? 20 : 1))
          .wordBreak(this.inSheet ? WordBreak.BREAK_ALL : WordBreak.NORMAL)
          .textOverflow({ overflow: TextOverflow.Ellipsis })
          .layoutWeight(1)
          .opacity(this.titleOpacity)
          .onClick((): void => { if (this.showsPermissionLine()) this.setTargetOpen(!this.targetOpen()); });

        if (this.showsPermissionLine()) {
          Stack({ alignContent: Alignment.Center }) {
            YuyuIcon({ icon: this.targetOpen() ? 'chevron-down' : 'chevron-up', iconSize: 13, tint: this.approvalPalette().ink2 })
              .accessibilityLevel('no-hide-descendants');
          }
          .width(48)
          .height(48)
          .accessibilityGroup(true)
          .accessibilityRole(AccessibilityRoleType.BUTTON)
          .accessibilityText(this.targetOpen() ? stringsFor(this.lang).taskCollapse : stringsFor(this.lang).taskExpand)
          .onClick((): void => { this.setTargetOpen(!this.targetOpen()); });
        }

        if (this.permissionRiskTag(this.current()!).length > 0) {
          Text(this.permissionRiskTag(this.current()!))
            .fontSize(scaledFont(11.5, this.textSizeIndex))
            .fontWeight(FontWeight.Medium)
            .fontColor(this.approvalPalette().dangerStrong)
            .padding({ left: 7, right: 7, top: 2, bottom: 2 })
            .backgroundColor(this.approvalPalette().dangerTint)
            .borderRadius(999);
        }

        if (this.requests.length > 1) {
          Row({ space: 0 }) {
            Stack({ alignContent: Alignment.Center }) {
              Stack({ alignContent: Alignment.Center }) {
                YuyuIcon({ icon: 'chevron-left', iconSize: 13, tint: this.approvalPalette().ink2 })
                  .accessibilityLevel('no-hide-descendants');
              }
              .width(28)
              .height(28)
              .borderRadius(14)
              .backgroundColor(this.approvalPalette().subtle);
            }
            .width(48)
            .height(48)
            .accessibilityGroup(true)
            .accessibilityRole(AccessibilityRoleType.BUTTON)
            .accessibilityText(yuyuUiCopy(this.lang).previousItem)
            .onClick((): void => this.stepPage(-1));

            Text(requestStrings(this.lang).requestOf
              .replace('{index}', String(Math.min(this.activeIndex + 1, this.requests.length)))
              .replace('{total}', String(this.requests.length)))
              .fontSize(scaledFont(12, this.textSizeIndex))
              .fontColor(this.approvalPalette().ink2);

            Stack({ alignContent: Alignment.Center }) {
              Stack({ alignContent: Alignment.Center }) {
                YuyuIcon({ icon: 'chevron-right', iconSize: 13, tint: this.approvalPalette().ink2 })
                  .accessibilityLevel('no-hide-descendants');
              }
              .width(28)
              .height(28)
              .borderRadius(14)
              .backgroundColor(this.approvalPalette().subtle);
            }
            .width(48)
            .height(48)
            .accessibilityGroup(true)
            .accessibilityRole(AccessibilityRoleType.BUTTON)
            .accessibilityText(requestStrings(this.lang).next)
            .onClick((): void => this.stepPage(1));
          }
          .alignItems(VerticalAlign.Center);
        } else if ((this.current()!.expiresAt ?? 0) > 0) {
          RequestCountdown({
            expiresAt: this.current()!.expiresAt ?? 0,
            clockOffset: this.store.onPhoneClock(this.hostId, 0),
            closes: this.current()!.closesOnExpire,
            palette: this.approvalPalette(),
            lang: this.lang,
            textSizeIndex: this.textSizeIndex,
          });
        } else if (!this.hideReplyInstead && !this.replyBelow()) {
          Row({ space: 4 }) {
            YuyuIcon({ icon: 'keyboard', iconSize: 14, tint: this.approvalPalette().ink2 });
            Text(requestStrings(this.lang).replyInstead)
              .fontSize(scaledFont(12.5, this.textSizeIndex))
              .fontColor(this.approvalPalette().ink2);
          }
          .padding({ left: 8, right: 8, top: 5, bottom: 5 })
          .borderRadius(999)
          .backgroundColor(this.approvalPalette().subtle)
          .onClick((): void => this.onReplyInstead());
        }
      }
      .width('100%')
      .alignItems(VerticalAlign.Center);

      if (botWorkSessionEditContentMissing(this.current(), this.inBotWorkSession)) {
        Text(approvalCardCopy(this.lang).workEditContentMissingInSession)
          .fontSize(scaledFont(12.5, this.textSizeIndex))
          .fontColor(this.approvalPalette().ink2)
          .width('100%');
      }

      if (this.showsPermissionLine() && this.targetOpen()) {
        Scroll() {
          Column({ space: 8 }) {
            PermissionTargetBox({
              request: this.current()!.entry!.permission!,
              folder: this.folder,
              open: true,
              onOpenChange: (open: boolean): void => this.setTargetOpen(open),
              palette: this.approvalPalette(),
              lang: this.lang,
              textSizeIndex: this.textSizeIndex,
            });
            if (permissionDiffs(this.current()!.entry!.permission!).length > 0) {
              this.PermissionDiffPreview();
            }
          }
          .width('100%');
        }
        .width('100%')
        .constraintSize({ maxHeight: 240 })
        .align(Alignment.Top)
        .scrollBar(BarState.Auto);
      }

      if (this.inSheet && this.current()!.kind === 'permission' && this.current()!.entry?.permission !== undefined) {
        this.SheetPermissionPreview();
      }

      if (this.current()!.kind === 'permission' && this.current()!.entry?.permission !== undefined &&
        showsAskedAccess(this.current()!.entry!.permission!, this.lang)) {
        // However long the list is, the answers stay below it at the thumb.
        Scroll() {
          AskedAccessRows({
            permission: this.current()!.entry!.permission!,
            palette: this.approvalPalette(),
            lang: this.lang,
            textSizeIndex: this.textSizeIndex,
            expanded: this.accessOpen(this.current()!.entry!.permission!),
            onExpandedChange: (open: boolean): void => {
              this.setAccessOpen(this.current()!.entry!.permission!, open);
            },
          });
        }
        .width('100%')
        .constraintSize({ maxHeight: 260 })
        .scrollBar(BarState.On);
      }

      if (this.inSheet && this.current()!.kind === 'plan' &&
        (this.current()!.entry?.permission?.plan?.markdown?.length ?? 0) > 0) {
        Scroll() {
          if (this.onOpenArtifactLink !== undefined) {
            MarkdownText({
              blocks: parseMarkdown(this.current()!.entry!.permission!.plan!.markdown),
              palette: this.approvalPalette(),
              language: this.lang,
              textSizeIndex: this.textSizeIndex,
              onOpenArtifactLink: this.onOpenArtifactLink,
            });
          } else {
            HostMarkdownText({
              store: this.store,
              hostId: this.hostId,
              blocks: parseMarkdown(this.current()!.entry!.permission!.plan!.markdown),
              palette: this.approvalPalette(),
              language: this.lang,
              isDark: this.isDark,
              textSizeIndex: this.textSizeIndex,
            });
          }
        }
        .width('100%')
        .constraintSize({ maxHeight: 160 })
        .scrollBar(BarState.Off)
        .padding({ left: 10, right: 10, top: 8, bottom: 8 })
        .backgroundColor(this.approvalPalette().planPaper)
        .borderRadius(11)
        .border({ width: 0.5, color: this.approvalPalette().lineSubtle });
      }

        if (this.current()!.kind === 'memory' && this.current()!.entry?.memoryWrite?.layer === 'global') {
          Row({ space: 5 }) {
            YuyuIcon({ icon: 'globe', iconSize: 12, tint: this.approvalPalette().ink2 });
            Text(botV2Strings(this.lang).globalMemoryAlwaysAsks)
              .fontSize(scaledFont(11.5, this.textSizeIndex))
              .fontWeight(FontWeight.Medium)
              .fontColor(this.approvalPalette().ink2);
          }
          .padding({ left: 8, right: 8, top: 3, bottom: 3 })
          .backgroundColor(this.approvalPalette().subtle)
          .borderRadius(999)
          .alignSelf(ItemAlign.Start);
        }

        if (this.dockError.length > 0) {
          Text(this.dockError)
            .fontSize(scaledFont(12.5, this.textSizeIndex))
            .fontColor(this.approvalPalette().danger)
            .width('100%');
        }

        // Built anew for each request, so a finger already down on the last one's button answers nothing.
        ForEach([this.shownKey()], (_id: string) => {
          this.DockAnswers();
        }, (id: string): string => id);

        // Secondary Reply instead pill when pager or countdown took the top-right slot
        if (!this.hideReplyInstead && this.replyBelow()) {
          Row({ space: 5 }) {
            YuyuIcon({ icon: 'keyboard', iconSize: 13, tint: this.approvalPalette().ink3 });
            Text(requestStrings(this.lang).replyInstead)
              .fontSize(scaledFont(12, this.textSizeIndex))
              .fontColor(this.approvalPalette().ink3);
          }
          .padding({ top: 2, bottom: 2 })
          .onClick((): void => this.onReplyInstead());
        }
      }
      .width('100%')
      .alignItems(HorizontalAlign.Center);
  }

  /** Everything that answers the request shown. */
  @Builder
  private DockAnswers() {
      Column({ space: 10 }) {
        // Body & Actions by kind
        if (this.current()!.kind === 'plan' && this.current()!.entry?.permission !== undefined) {
          if (this.planKeepMode) {
            TextArea({
              text: this.planFeedback,
              placeholder: requestStrings(this.lang).keepPlanningPlaceholder,
            })
              .fontSize(scaledFont(13.5, this.textSizeIndex))
              .fontColor(this.approvalPalette().ink)
              .placeholderColor(this.approvalPalette().faint)
              .backgroundColor(this.approvalPalette().card)
              .borderRadius(11)
              .border({ width: 0.5, color: this.approvalPalette().line })
              .constraintSize({ minHeight: 48, maxHeight: 110 })
              .onChange((val: string): void => {
                this.planFeedback = val;
                this.savePlanEdit();
              });

            Row({ space: 8 }) {
              Button(requestStrings(this.lang).cancel)
                .layoutWeight(1)
                .height(40)
                .fontSize(scaledFont(13.5, this.textSizeIndex))
                .fontColor(this.approvalPalette().ink2)
                .backgroundColor(this.approvalPalette().card)
                .border({ width: 0.5, color: this.approvalPalette().line })
                .borderRadius(12)
                .enabled(!this.isReqBusy(this.current()!.id))
                .onClick((): void => {
                  this.planKeepMode = false;
                  this.savePlanEdit();
                });

              Button({ type: ButtonType.Normal }) {
                Row({ space: 6 }) {
                  if (this.isActionSpinning(this.current()!.id, 'plan:feedback')) {
                    TurnDots({
                      phase: 'chase',
                      color: this.approvalPalette().primaryInk,
                      dotGridSize: 13,
                      reduceMotion: this.store.reduceMotion,
                    });
                  }
                  Text(requestStrings(this.lang).sendFeedback)
                    .fontSize(scaledFont(13.5, this.textSizeIndex))
                    .fontWeight(FontWeight.Medium)
                    .fontColor(this.approvalPalette().primaryInk);
                }
              }
                .layoutWeight(2)
                .height(40)
                .backgroundColor(this.approvalPalette().primaryBg)
                .borderRadius(12)
                .enabled(this.online && !this.isReqBusy(this.current()!.id) && this.planFeedback.trim().length > 0)
                .onClick((): void => { void this.submitPlanFeedback(this.current()!); });
            }
            .width('100%');
          } else {
            if (this.planCardInSight(this.current()!)) {
              if (planBuildOptions(this.current()!.entry!.permission!.options).length > 1) {
                Flex({ wrap: FlexWrap.Wrap }) {
                  ForEach(planBuildOptions(this.current()!.entry!.permission!.options), (opt: PermissionOption) => {
                    Text(planOptionLabel(opt, this.lang))
                      .fontSize(scaledFont(12.5, this.textSizeIndex))
                      .fontWeight(this.planOptionId === opt.optionId ? FontWeight.Medium : FontWeight.Normal)
                      .fontColor(this.planOptionId === opt.optionId ? this.approvalPalette().control : this.approvalPalette().ink2)
                      .padding({ left: 10, right: 10, top: 6, bottom: 6 })
                      .margin({ right: 6, bottom: 6 })
                      .backgroundColor(this.planOptionId === opt.optionId ? this.approvalPalette().controlTint : this.approvalPalette().card)
                      .border({
                        width: 0.75,
                        color: this.planOptionId === opt.optionId ? this.approvalPalette().control : this.approvalPalette().line,
                      })
                      .borderRadius(10)
                      .onClick((): void => {
                        this.planOptionId = opt.optionId;
                        this.savePlanEdit();
                      });
                  }, (opt: PermissionOption): string => `${opt.optionId}-${opt.label}`);
                }
                .width('100%');
              }

              Button({ type: ButtonType.Normal }) {
                Row({ space: 6 }) {
                  if (this.isActionSpinning(this.current()!.id, 'plan:build')) {
                    TurnDots({
                      phase: 'chase',
                      color: this.approvalPalette().primaryInk,
                      dotGridSize: 14,
                      reduceMotion: this.store.reduceMotion,
                    });
                  }
                  Text(requestStrings(this.lang).startBuilding)
                    .fontSize(scaledFont(14.5, this.textSizeIndex))
                    .fontWeight(FontWeight.Medium)
                    .fontColor(this.approvalPalette().primaryInk);
                }
              }
                .width('100%')
                .height(44)
                .backgroundColor(this.approvalPalette().primaryBg)
                .borderRadius(13)
                .opacity(this.isDockCooling(this.current()!) ? 0.45 : 1)
                .enabled(this.online && !this.isReqBusy(this.current()!.id) && !this.isDockCooling(this.current()!))
                .onClick((): void => { void this.submitPlanBuild(this.current()!); });
            } else {
              Button({ type: ButtonType.Normal }) {
                Row({ space: 6 }) {
                  YuyuIcon({ icon: 'eye', iconSize: 16, tint: this.approvalPalette().primaryInk });
                  Text(requestStrings(this.lang).open)
                    .fontSize(scaledFont(14.5, this.textSizeIndex))
                    .fontWeight(FontWeight.Medium)
                    .fontColor(this.approvalPalette().primaryInk);
                }
              }
                .width('100%')
                .height(44)
                .backgroundColor(this.approvalPalette().primaryBg)
                .borderRadius(13)
                .enabled(!this.isReqBusy(this.current()!.id))
                .onClick((): void => { this.onOpenRequest(this.current()!.entry?.id ?? this.current()!.id); });
            }

            if (planFeedbackOption(this.current()!.entry!.permission!.options) !== undefined) {
              Button(requestStrings(this.lang).keepPlanning)
                .width('100%')
                .height(38)
                .fontSize(scaledFont(13.5, this.textSizeIndex))
                .fontColor(this.approvalPalette().ink)
                .backgroundColor(this.approvalPalette().card)
                .border({ width: 0.5, color: this.approvalPalette().line })
                .borderRadius(12)
                .enabled(this.online && !this.isReqBusy(this.current()!.id))
                .onClick((): void => {
                  this.planKeepMode = true;
                  this.savePlanEdit();
                });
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
                    .fontColor(this.pubVisibility === vis ? this.approvalPalette().ink : this.approvalPalette().ink3)
                    .padding({ top: 5, bottom: 5 })
                    .backgroundColor(this.pubVisibility === vis ? this.approvalPalette().card : Color.Transparent)
                    .borderRadius(8)
                    .onClick((): void => { this.pubVisibility = vis; });
                }, (vis: MarketPublishVisibility): string => vis);
              }
              .width('100%')
              .padding(3)
              .backgroundColor(this.approvalPalette().subtle)
              .borderRadius(10);
            }

            if (this.current()!.entry!.marketPublish!.action === 'publish' &&
              (this.current()!.entry!.marketPublish!.suggestedPublisher?.length ?? 0) > 0) {
              Row({ space: 4 }) {
                Text('@')
                  .fontSize(scaledFont(13.5, this.textSizeIndex))
                  .fontColor(this.approvalPalette().ink3);
                TextInput({ text: this.pubHandle, placeholder: 'handle' })
                  .placeholderColor(this.approvalPalette().faint)
                  .fontSize(scaledFont(13.5, this.textSizeIndex))
                  .fontColor(this.approvalPalette().ink)
                  .backgroundColor(Color.Transparent)
                  .layoutWeight(1)
                  .onChange((v: string): void => {
                    this.pubHandle = v;
                    this.dockError = '';
                  });
              }
              .width('100%')
              .padding({ left: 10, right: 10, top: 2, bottom: 2 })
              .backgroundColor(this.approvalPalette().card)
              .border({ width: 0.5, color: this.approvalPalette().line })
              .borderRadius(10);
            }

            if (isNewMarketVersion(this.current()!.entry!.marketPublish!)) {
              TextInput({
                text: this.pubNotes,
                placeholder: requestStrings(this.lang).releaseNotesPlaceholder,
              })
                .placeholderColor(this.approvalPalette().faint)
                .fontSize(scaledFont(13, this.textSizeIndex))
                .fontColor(this.approvalPalette().ink)
                .backgroundColor(this.approvalPalette().card)
                .border({ width: 0.5, color: this.approvalPalette().line })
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
                      ? this.approvalPalette().dangerStrong : this.approvalPalette().primaryInk,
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
                    ? this.approvalPalette().dangerStrong : this.approvalPalette().primaryInk);
              }
            }
              .width('100%')
              .height(44)
              .backgroundColor(this.current()!.entry!.marketPublish!.action === 'unlist' ||
                this.current()!.entry!.marketPublish!.action === 'delete'
                ? this.approvalPalette().dangerTint : this.approvalPalette().primaryBg)
              .borderRadius(13)
              .opacity(this.isDockCooling(this.current()!) ? 0.45 : 1)
              .enabled(this.online && !this.isReqBusy(this.current()!.id) && !this.isDockCooling(this.current()!))
              .onClick((): void => { void this.submitPublish(this.current()!, 'confirm'); });

            Button({ type: ButtonType.Normal }) {
              Row({ space: 6 }) {
                if (this.isActionSpinning(this.current()!.id, 'publish:later')) {
                  TurnDots({
                    phase: 'chase',
                    color: this.approvalPalette().ink2,
                    dotGridSize: 13,
                    reduceMotion: this.store.reduceMotion,
                  });
                }
                Text(requestStrings(this.lang).notNow)
                  .fontSize(scaledFont(13.5, this.textSizeIndex))
                  .fontColor(this.approvalPalette().ink2);
              }
            }
              .width('100%')
              .height(38)
              .backgroundColor(this.approvalPalette().card)
              .border({ width: 0.5, color: this.approvalPalette().line })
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
                    color: this.approvalPalette().primaryInk,
                    dotGridSize: 14,
                    reduceMotion: this.store.reduceMotion,
                  });
                }
                Text(this.isActionSpinning(this.current()!.id, 'report:send')
                  ? requestStrings(this.lang).sendingReport
                  : requestStrings(this.lang).sendToKettu)
                  .fontSize(scaledFont(14.5, this.textSizeIndex))
                  .fontWeight(FontWeight.Medium)
                  .fontColor(this.approvalPalette().primaryInk);
              }
            }
              .width('100%')
              .height(44)
              .backgroundColor(this.approvalPalette().primaryBg)
              .borderRadius(13)
              .opacity(this.isDockCooling(this.current()!) ? 0.45 : 1)
              .enabled(this.online && !this.isReqBusy(this.current()!.id) && !this.isDockCooling(this.current()!))
              .onClick((): void => { void this.submitReport(this.current()!, true); });

            Button({ type: ButtonType.Normal }) {
              Row({ space: 6 }) {
                if (this.isActionSpinning(this.current()!.id, 'report:skip')) {
                  TurnDots({
                    phase: 'chase',
                    color: this.approvalPalette().danger,
                    dotGridSize: 13,
                    reduceMotion: this.store.reduceMotion,
                  });
                }
                Text(requestStrings(this.lang).dontSend)
                  .fontSize(scaledFont(13.5, this.textSizeIndex))
                  .fontColor(this.approvalPalette().danger);
              }
            }
              .width('100%')
              .height(38)
              .backgroundColor(this.approvalPalette().card)
              .border({ width: 0.5, color: this.approvalPalette().line })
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
            palette: this.approvalPalette(),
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
            palette: this.approvalPalette(),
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
            palette: this.approvalPalette(),
            lang: this.lang,
            textSizeIndex: this.textSizeIndex,
            onSubmit: (decision: SshAccessDecision, durationMinutes?: SshLeaseDurationMinutes): void => {
              void this.submitSshAccess(this.current()!, decision, durationMinutes);
            },
                      isDark: this.isDark,
          });
        } else if (this.current()!.kind === 'ssh_exec' && this.current()!.entry?.sshExec !== undefined) {
          SshExecDock({
            entry: this.current()!.entry!.sshExec!,
            inSheet: this.inSheet,
            online: this.online,
            busy: this.isReqBusy(this.current()!.id),
            palette: this.approvalPalette(),
            lang: this.lang,
            textSizeIndex: this.textSizeIndex,
            onReveal: (): void => this.pause.reveal(),
            onSubmit: (decision: SshExecDecision, canary?: boolean, canaryAlias?: string): void => {
              void this.submitSshExec(this.current()!, decision, canary, canaryAlias);
            },
                      isDark: this.isDark,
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
            palette: this.approvalPalette(),
            lang: this.lang,
            textSizeIndex: this.textSizeIndex,
            onOpenCompare: (decEntry: DecisionEntry, selectedOptionId: string): void => {
              this.openComparison(decEntry, selectedOptionId);
            },
            onSubmitDecision: (kind: DecisionAnswerKind, optionId?: string, note?: string): void => {
              void this.submitDecision(this.current()!, kind, optionId, note);
            },
          })
          .bindContentCover(this.comparison !== undefined, this.CompareSheet, {
            onWillAppear: (): void => backSteps.notifyCover(),
            onDisappear: (): void => { this.comparison = undefined; },
          });
        } else if (this.current()!.kind === 'ssh_rollout' && this.current()!.entry?.sshExec !== undefined) {
          SshRolloutDock({
            entry: this.current()!.entry!.sshExec!,
            inSheet: this.inSheet,
            online: this.online,
            busy: this.isReqBusy(this.current()!.id),
            palette: this.approvalPalette(),
            lang: this.lang,
            textSizeIndex: this.textSizeIndex,
            onReveal: (): void => this.pause.reveal(),
            onSubmit: (decision: SshRolloutDecision): void => {
              void this.submitSshRollout(this.current()!, decision);
            },
                      isDark: this.isDark,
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
                      tint: this.approvalPalette().ink3,
                    });
                    Text(describeFileAccessPath(
                      p,
                      inferFileAccessHomeDir(this.current()!.entry!.fileAccess!.paths),
                      this.current()!.entry!.fileAccess!.hasDirectory,
                    ).name)
                      .fontSize(scaledFont(12.5, this.textSizeIndex))
                      .fontFamily(MONO_FONT_FAMILY)
                      .fontColor(this.approvalPalette().ink)
                      .maxLines(1)
                      .textOverflow({ overflow: TextOverflow.Ellipsis })
                      .layoutWeight(1);
                  }
                  .width('100%')
                  .alignItems(VerticalAlign.Center);
                }, (p: string, idx: number): string => `fa-dock-${idx}-${p}`);
              }
              Row({ space: 6 }) {
                YuyuIcon({ icon: 'computer', iconSize: 13, tint: this.approvalPalette().ink2 });
                Text(requestStrings(this.lang).fileAccessAway
                  .replace('{host}', this.hostName.length > 0 ? this.hostName : requestStrings(this.lang).fileAccessThisMac))
                  .fontSize(scaledFont(12.5, this.textSizeIndex))
                  .fontWeight(FontWeight.Medium)
                  .fontColor(this.approvalPalette().ink2)
                  .layoutWeight(1);
              }
              .width('100%')
              .padding({ left: 9, right: 9, top: 7, bottom: 7 })
              .borderRadius(10)
              .backgroundColor(this.approvalPalette().subtle)
              .alignItems(VerticalAlign.Center);
            }
            .width('100%')
            .alignItems(HorizontalAlign.Start);
          } else if (this.current()!.kind === 'surface' &&
            this.current()!.entry?.surfaceAccess?.browserUpload !== undefined &&
            this.current()!.entry!.surfaceAccess!.browserUpload!.files.length > 0) {
            Column({ space: 5 }) {
              Text(formatFileCount(this.current()!.entry!.surfaceAccess!.browserUpload!.files.length, this.lang))
                .fontSize(scaledFont(11.5, this.textSizeIndex))
                .fontWeight(FontWeight.Medium)
                .fontColor(this.approvalPalette().ink2)
                .alignSelf(ItemAlign.Start);
              Scroll() {
                Column({ space: 4 }) {
                  ForEach(this.current()!.entry!.surfaceAccess!.browserUpload!.files.slice(0, this.uploadFilesExpanded(this.current()!) ? this.current()!.entry!.surfaceAccess!.browserUpload!.files.length : BROWSER_UPLOAD_PREVIEW_LIMIT),
                    (f: SurfaceAccessUploadFile, idx: number) => {
                      Row({ space: 6 }) {
                        YuyuIcon({ icon: 'file', iconSize: 13, tint: this.approvalPalette().ink3 });
                        Text(visibleText(f.name))
                          .fontSize(scaledFont(12.5, this.textSizeIndex))
                          .fontFamily(MONO_FONT_FAMILY)
                          .fontColor(this.approvalPalette().ink)
                          .wordBreak(WordBreak.BREAK_ALL)
                          .layoutWeight(1);
                        if (f.size !== undefined && f.size >= 0) {
                          Text(formatRequestBytes(f.size))
                            .fontSize(scaledFont(11.5, this.textSizeIndex))
                            .fontColor(this.approvalPalette().ink3);
                        }
                      }
                      .width('100%')
                      .alignItems(VerticalAlign.Top);
                    }, (f: SurfaceAccessUploadFile, idx: number): string => `bu-dock-${idx}-${f.name}-${f.size ?? ''}`);
                }
                .width('100%');
              }
              .width('100%')
              .constraintSize({ maxHeight: 200 })
              .scrollBar(BarState.Auto);

              if (this.current()!.entry!.surfaceAccess!.browserUpload!.files.length > BROWSER_UPLOAD_PREVIEW_LIMIT) {
                Text(this.uploadFilesExpanded(this.current()!)
                  ? sessionStrings(this.lang).showLess
                  : yuyuUiCopy(this.lang).showAllCount.replace(
                    '{n}', String(this.current()!.entry!.surfaceAccess!.browserUpload!.files.length)))
                  .fontSize(scaledFont(12, this.textSizeIndex))
                  .fontWeight(FontWeight.Medium)
                  .fontColor(this.approvalPalette().control)
                  .padding({ top: 2, bottom: 2 })
                  .alignSelf(ItemAlign.Start)
                  .onClick((): void => {
                    this.uploadFilesExpandedKey = this.uploadFilesExpanded(this.current()!) ? '' : this.current()!.id;
                  });
              }
            }
            .width('100%')
            .padding(8)
            .borderRadius(10)
            .backgroundColor(this.approvalPalette().subtle);
          } else if (this.current()!.kind === 'project_hooks' && this.current()!.entry?.projectHooks !== undefined) {
            Scroll() {
              ExpandableCode({
                content: entryCommandText(this.current()!.entry),
                open: this.targetOpen(),
                palette: this.approvalPalette(),
                lang: this.lang,
                textSizeIndex: this.textSizeIndex,
                onOpenChange: (open: boolean): void => this.setTargetOpen(open),
              });
            }
            .width('100%')
            .constraintSize({ maxHeight: 200 })
            .align(Alignment.Top)
            .scrollBar(BarState.Auto)
            .padding(10)
            .backgroundColor(this.approvalPalette().codeBlock)
            .borderRadius(11);
          } else if (this.current()!.kind === 'mcp_change' && this.current()!.entry?.mcpChange !== undefined) {
            McpChangeDock({
              entry: this.current()!.entry!.mcpChange!,
              open: this.targetOpen(),
              onOpenChange: (open: boolean): void => this.setTargetOpen(open),
              palette: this.approvalPalette(),
              lang: this.lang,
              textSizeIndex: this.textSizeIndex,
            });
          } else if (this.current()!.kind === 'project_mcp' && this.current()!.entry?.projectMcp !== undefined) {
            ProjectSettingsDock({
              entry: this.current()!.entry!.projectMcp!,
              agentName: this.agentName,
              open: this.targetOpen(),
              onOpenChange: (open: boolean): void => this.setTargetOpen(open),
              palette: this.approvalPalette(),
              lang: this.lang,
              textSizeIndex: this.textSizeIndex,
            });
          } else if (this.current()!.kind === 'bot_target_access' && this.current()!.entry?.botTargetAccess !== undefined) {
            if (this.current()!.entry!.botTargetAccess!.unregisterProjectOnly === true) {
              Scroll() {
                Text(botRemovalDetails(this.current()!.entry!.botTargetAccess!, this.lang))
                  .fontSize(scaledFont(12.5, this.textSizeIndex))
                  .fontColor(this.approvalPalette().ink2)
                  .wordBreak(WordBreak.BREAK_ALL)
                  .width('100%');
              }
              .width('100%')
              .constraintSize({ maxHeight: 260 })
              .scrollBar(BarState.Auto);
            } else if (this.current()!.entry!.botTargetAccess!.handoff !== undefined) {
              Column({ space: 6 }) {
                Text(`${visibleText(this.current()!.entry!.botTargetAccess!.botName)} → ${visibleText(handoffTargetDisplay(this.current()!.entry!.botTargetAccess!.handoff!))}`)
                  .fontSize(scaledFont(12, this.textSizeIndex))
                  .fontColor(this.approvalPalette().ink3)
                  .width('100%');
                Scroll() {
                  ExpandableCode({
                    content: this.current()!.entry!.botTargetAccess!.handoff!.text,
                    open: this.targetOpen(),
                    palette: this.approvalPalette(),
                    lang: this.lang,
                    textSizeIndex: this.textSizeIndex,
                    onOpenChange: (open: boolean): void => this.setTargetOpen(open),
                  });
                }
                .width('100%')
                .constraintSize({ maxHeight: 200 })
                .align(Alignment.Top)
                .scrollBar(BarState.On);
              }
              .width('100%')
              .alignItems(HorizontalAlign.Start)
              .padding(10)
              .borderRadius(11)
              .backgroundColor(this.approvalPalette().codeBlock);
            } else {
              Column({ space: 6 }) {
                Column({ space: 4 }) {
                  Row({ space: 6 }) {
                    Text(`${visibleInlineText(this.current()!.entry!.botTargetAccess!.hostName)} · ${this.botTargetScopeLabel()}`)
                      .fontSize(scaledFont(12.5, this.textSizeIndex))
                      .fontWeight(FontWeight.Medium)
                      .fontColor(this.current()!.entry!.botTargetAccess!.requestedProjectPath === undefined
                        ? this.approvalPalette().warning : this.approvalPalette().ink)
                      .layoutWeight(1);
                    Text(grantLevelTitle(this.botGrantLevel, this.lang))
                      .fontSize(scaledFont(11.5, this.textSizeIndex))
                      .fontWeight(FontWeight.Medium)
                      .fontColor(this.approvalPalette().ink)
                      .padding({ left: 7, right: 7, top: 2, bottom: 2 })
                      .borderRadius(999)
                      .backgroundColor(this.approvalPalette().card);
                  }
                  .width('100%')
                  .alignItems(VerticalAlign.Center);

                  if (this.current()!.entry!.botTargetAccess!.requestedProjectPath !== undefined &&
                    this.current()!.entry!.botTargetAccess!.requestedProjectPath!.length > 0) {
                    Text(visibleInlineText(this.current()!.entry!.botTargetAccess!.requestedProjectPath!))
                      .fontSize(scaledFont(12, this.textSizeIndex))
                      .fontFamily(MONO_FONT_FAMILY)
                      .fontColor(this.approvalPalette().ink2)
                      .wordBreak(WordBreak.BREAK_ALL)
                      .width('100%');
                  }

                  if (this.current()!.entry!.botTargetAccess!.reason.length > 0) {
                    Text(visibleText(this.current()!.entry!.botTargetAccess!.reason))
                      .fontSize(scaledFont(12.5, this.textSizeIndex))
                      .fontColor(this.approvalPalette().ink2)
                      .width('100%');
                  }
                  if (this.current()!.entry!.botTargetAccess!.unknownLevel === true) {
                    Text(approvalCardCopy(this.lang).botChangeUnlistedWarning)
                      .fontSize(scaledFont(12, this.textSizeIndex))
                      .fontWeight(FontWeight.Medium)
                      .fontColor(this.approvalPalette().dangerStrong)
                      .width('100%');
                  }
                }
                .width('100%')
                .alignItems(HorizontalAlign.Start)
                .padding(10)
                .borderRadius(11)
                .backgroundColor(this.approvalPalette().subtle);

                if (botProjectGrantPreview(this.current()!.entry!.botTargetAccess, this.botGrantLevel, this.lang) !== undefined) {
                  Text(botProjectGrantPreview(this.current()!.entry!.botTargetAccess, this.botGrantLevel, this.lang)!.text)
                    .fontSize(scaledFont(12.5, this.textSizeIndex))
                    .fontColor(botProjectGrantPreview(this.current()!.entry!.botTargetAccess, this.botGrantLevel, this.lang)!.level === 'full'
                      ? this.approvalPalette().dangerStrong : this.approvalPalette().ink)
                    .width('100%');
                }
                if (this.botTargetGrantLevels().length > 1) {
                  Text(requestStrings(this.lang).botGrantLevelLabel)
                    .fontSize(scaledFont(11.5, this.textSizeIndex))
                    .fontColor(this.approvalPalette().ink3)
                    .alignSelf(ItemAlign.Start);
                  BotGrantLevelPicker({
                    levels: this.botTargetGrantLevels(),
                    selected: this.botGrantLevel,
                    palette: this.approvalPalette(),
                    lang: this.lang,
                    textSizeIndex: this.textSizeIndex,
                    tray: true,
                    radius: 8,
                    gap: 4,
                    baseFontSize: 12,
                    vPadding: 5,
                    hPadding: 4,
                    useFullTitle: true,
                    onSelect: (lvl: BotGrantLevel): void => { this.botGrantLevel = lvl; },
                  });
                }
              }
              .width('100%');
            }
          } else if (this.current()!.kind === 'bot_ssh_access' && this.current()!.entry?.botSshAccess !== undefined) {
            Column({ space: 6 }) {
              Column({ space: 4 }) {
                Row({ space: 6 }) {
                  Text(visibleInlineText(this.current()!.entry!.botSshAccess!.alias || this.current()!.entry!.botSshAccess!.endpoint))
                    .fontSize(scaledFont(13, this.textSizeIndex))
                    .fontWeight(FontWeight.Medium)
                    .fontColor(this.approvalPalette().ink)
                    .layoutWeight(1);
                  if (this.current()!.entry!.botSshAccess!.production) {
                    Text(botV2Strings(this.lang).productionBadge)
                      .fontSize(scaledFont(10.5, this.textSizeIndex))
                      .fontWeight(FontWeight.Bold)
                      .fontColor(this.approvalPalette().danger)
                      .padding({ left: 6, right: 6, top: 2, bottom: 2 })
                      .borderRadius(999)
                      .backgroundColor(this.approvalPalette().dangerTint);
                  }
                  Text(sshLevelTitle(this.botSshGrantLevel, this.lang))
                    .fontSize(scaledFont(11.5, this.textSizeIndex))
                    .fontWeight(FontWeight.Medium)
                    .fontColor(this.botSshGrantLevel === 'exec'
                      ? this.approvalPalette().warning : this.approvalPalette().ink)
                    .padding({ left: 7, right: 7, top: 2, bottom: 2 })
                    .borderRadius(999)
                    .backgroundColor(this.botSshGrantLevel === 'exec'
                      ? this.approvalPalette().warningTint : this.approvalPalette().card);
                }
                .width('100%')
                .alignItems(VerticalAlign.Center);

                if (this.current()!.entry!.botSshAccess!.endpoint.length > 0) {
                  Text(visibleInlineText(this.current()!.entry!.botSshAccess!.endpoint))
                    .fontSize(scaledFont(12, this.textSizeIndex))
                    .fontFamily(MONO_FONT_FAMILY)
                    .fontColor(this.approvalPalette().ink2)
                    .wordBreak(WordBreak.BREAK_ALL)
                    .width('100%');
                }

                if (this.current()!.entry!.botSshAccess!.reason.length > 0) {
                  Text(visibleText(this.current()!.entry!.botSshAccess!.reason))
                    .fontSize(scaledFont(12.5, this.textSizeIndex))
                    .fontColor(this.approvalPalette().ink2)
                    .width('100%');
                }
                if (this.current()!.entry!.botSshAccess!.unknownLevel === true) {
                  Text(approvalCardCopy(this.lang).botChangeUnlistedWarning)
                    .fontSize(scaledFont(12, this.textSizeIndex))
                    .fontWeight(FontWeight.Medium)
                    .fontColor(this.approvalPalette().dangerStrong)
                    .width('100%');
                }
              }
              .width('100%')
              .alignItems(HorizontalAlign.Start)
              .padding(10)
              .borderRadius(11)
              .backgroundColor(this.approvalPalette().subtle);

              if (this.current()!.entry!.botSshAccess!.level === 'exec' &&
                this.current()!.entry!.botSshAccess!.current === 'none') {
                Row({ space: 4 }) {
                  Text(sshLevelTitle('read', this.lang))
                    .layoutWeight(1)
                    .textAlign(TextAlign.Center)
                    .fontSize(scaledFont(12, this.textSizeIndex))
                    .fontWeight(this.botSshGrantLevel === 'read' ? FontWeight.Medium : FontWeight.Normal)
                    .fontColor(this.botSshGrantLevel === 'read' ? this.approvalPalette().ink : this.approvalPalette().ink3)
                    .padding({ top: 5, bottom: 5 })
                    .borderRadius(8)
                    .backgroundColor(this.botSshGrantLevel === 'read' ? this.approvalPalette().card : Color.Transparent)
                    .onClick((): void => { this.botSshGrantLevel = 'read'; });
                  Text(sshLevelTitle('exec', this.lang))
                    .layoutWeight(1)
                    .textAlign(TextAlign.Center)
                    .fontSize(scaledFont(12, this.textSizeIndex))
                    .fontWeight(this.botSshGrantLevel === 'exec' ? FontWeight.Medium : FontWeight.Normal)
                    .fontColor(this.botSshGrantLevel === 'exec' ? this.approvalPalette().ink : this.approvalPalette().ink3)
                    .padding({ top: 5, bottom: 5 })
                    .borderRadius(8)
                    .backgroundColor(this.botSshGrantLevel === 'exec' ? this.approvalPalette().card : Color.Transparent)
                    .onClick((): void => { this.botSshGrantLevel = 'exec'; });
                }
                .width('100%')
                .padding(3)
                .borderRadius(10)
                .backgroundColor(this.approvalPalette().subtle);
              }
            }
            .width('100%');
          } else if (this.inSheet && this.current()!.kind === 'settings' &&
            this.current()!.entry?.settingsChange !== undefined &&
            this.current()!.entry!.settingsChange!.items.length > 0) {
            Scroll() {
              Column({ space: 8 }) {
                ForEach(this.current()!.entry!.settingsChange!.items, (it: SettingsChangeItem, idx: number) => {
                  Column({ space: 3 }) {
                    Text(visibleText(it.place.length > 0 ? `${it.place} › ${it.name}` : it.name))
                      .fontSize(scaledFont(12.5, this.textSizeIndex))
                      .fontWeight(FontWeight.Medium)
                      .fontColor(this.approvalPalette().ink)
                      .width('100%');
                    Row({ space: 6 }) {
                      Text(visibleText(it.from.text))
                        .fontSize(scaledFont(12, this.textSizeIndex))
                        .fontColor(this.approvalPalette().ink3)
                        .decoration({ type: TextDecorationType.LineThrough })
                        .wordBreak(WordBreak.BREAK_ALL)
                        .constraintSize({ maxWidth: '42%' });
                      Text('→')
                        .fontSize(scaledFont(12, this.textSizeIndex))
                        .fontColor(this.approvalPalette().ink3);
                      Text(visibleText(it.to.text))
                        .fontSize(scaledFont(12, this.textSizeIndex))
                        .fontWeight(FontWeight.Medium)
                        .fontColor(this.approvalPalette().ink)
                        .wordBreak(WordBreak.BREAK_ALL)
                        .layoutWeight(1);
                    }
                    .width('100%')
                    .alignItems(VerticalAlign.Top);
                    if (it.warning !== undefined && it.warning.length > 0) {
                      Row({ space: 6 }) {
                        YuyuIcon({ icon: 'alert', iconSize: 13, tint: this.approvalPalette().warning });
                        Text(visibleText(it.warning))
                          .fontSize(scaledFont(12, this.textSizeIndex))
                          .fontColor(this.approvalPalette().warning)
                          .layoutWeight(1);
                      }
                      .width('100%')
                      .padding({ left: 8, right: 8, top: 6, bottom: 6 })
                      .backgroundColor(this.approvalPalette().warningTint)
                      .borderRadius(8);
                    }
                  }
                  .width('100%')
                  .alignItems(HorizontalAlign.Start);
                }, (it: SettingsChangeItem, idx: number): string => `dock-sc-${it.id}-${idx}`);
              }
              .width('100%');
            }
            .width('100%')
            .constraintSize({ maxHeight: 220 })
            .scrollBar(BarState.Auto)
            .padding(10)
            .borderRadius(11)
            .backgroundColor(this.approvalPalette().subtle);
          } else if (this.current()!.kind === 'bot_change' &&
            this.current()!.entry?.botChange !== undefined) {
            Scroll() {
              Column({ space: 6 }) {
                if ((this.current()!.entry!.botChange!.proposer?.botName?.length ?? 0) > 0) {
                  Text(botV2Strings(this.lang).proposedBy.replace(
                    '{name}', visibleText(this.current()!.entry!.botChange!.proposer?.botName ?? '')))
                    .fontSize(scaledFont(12, this.textSizeIndex))
                    .fontWeight(FontWeight.Medium)
                    .fontColor(this.approvalPalette().ink2)
                    .width('100%');
                }
                ForEach(this.botChangeSummaryFor(this.current()!.entry!.botChange!).rows, (row: BotChangeDiffRow) => {
                  Column({ space: 2 }) {
                    Text(row.label)
                      .fontSize(scaledFont(11.5, this.textSizeIndex))
                      .fontColor(this.approvalPalette().ink3)
                      .width('100%');
                    if (row.before.length > 0) {
                      Text(`${approvalCardCopy(this.lang).botChangeBefore}: ${visibleText(row.before)}`)
                        .fontSize(scaledFont(12, this.textSizeIndex))
                        .fontColor(this.approvalPalette().ink3)
                        .width('100%');
                      Text(`${approvalCardCopy(this.lang).botChangeNow}: ${visibleText(row.after)}`)
                        .fontSize(scaledFont(12.5, this.textSizeIndex))
                        .fontWeight(FontWeight.Medium)
                        .fontColor(this.approvalPalette().ink)
                        .width('100%');
                    } else {
                      Text(visibleText(row.after))
                        .fontSize(scaledFont(12.5, this.textSizeIndex))
                        .fontColor(this.approvalPalette().ink)
                        .width('100%');
                    }
                  }
                  .width('100%')
                  .alignItems(HorizontalAlign.Start);
                }, (row: BotChangeDiffRow): string => `dock-bcr-${row.key}-${row.before}-${row.after}`);
                if (this.botChangeSummaryFor(this.current()!.entry!.botChange!).grantLines.length > 0) {
                  Column({ space: 4 }) {
                    Text(botV2Strings(this.lang).resources)
                      .fontSize(scaledFont(12, this.textSizeIndex))
                      .fontColor(this.approvalPalette().ink3);
                    ForEach(this.botChangeSummaryFor(this.current()!.entry!.botChange!).grantLines, (gl: BotChangeGrantLine) => {
                      Row({ space: 6 }) {
                        Text(visibleInlineText((gl.kind === 'added' ? '+ ' : (gl.kind === 'removed' ? '- ' : '')) + gl.label))
                          .fontSize(scaledFont(12, this.textSizeIndex))
                          .fontFamily(MONO_FONT_FAMILY)
                          .fontColor(gl.kind === 'removed' ? this.approvalPalette().dangerStrong : this.approvalPalette().ink)
                          .wordBreak(WordBreak.BREAK_ALL)
                          .layoutWeight(1);
                        if (gl.grantIndex >= 0 && this.current()!.entry!.botChange!.proposer?.widerGrantIndices?.includes(gl.grantIndex) === true) {
                          Text(botV2Strings(this.lang).widerThanProposer)
                            .fontSize(scaledFont(10.5, this.textSizeIndex))
                            .fontWeight(FontWeight.Medium)
                            .fontColor(this.approvalPalette().warning)
                            .padding({ left: 6, right: 6, top: 2, bottom: 2 })
                            .borderRadius(999)
                            .backgroundColor(this.approvalPalette().warningTint);
                        }
                        Text(gl.kind === 'changed'
                          ? `${gl.beforeLevel} → ${gl.afterLevel}`
                          : (gl.grant.kind === 'mcp_tool'
                            ? botV2Strings(this.lang).alwaysAllowedBadge
                            : (gl.grant.kind === 'ssh' ? sshLevelTitle(gl.grant.level, this.lang) : grantLevelTitle(gl.grant.level, this.lang))))
                          .fontSize(scaledFont(10.5, this.textSizeIndex))
                          .fontWeight(FontWeight.Medium)
                          .fontColor(gl.grant.kind === 'mcp_tool'
                            ? this.approvalPalette().ink2
                            : (gl.grant.kind === 'ssh'
                              ? botSshTone(gl.grant.level, this.approvalPalette()).ink
                              : botGrantTone(gl.grant.level, this.approvalPalette()).ink))
                          .padding({ left: 6, right: 6, top: 2, bottom: 2 })
                          .borderRadius(999)
                          .backgroundColor(gl.grant.kind === 'mcp_tool'
                            ? this.approvalPalette().subtle
                            : (gl.grant.kind === 'ssh'
                              ? botSshTone(gl.grant.level, this.approvalPalette()).tint
                              : botGrantTone(gl.grant.level, this.approvalPalette()).tint));
                      }
                      .width('100%')
                      .alignItems(VerticalAlign.Top);
                    }, (gl: BotChangeGrantLine): string => botChangeGrantLineKey(gl, this.lang, 'dock-'));
                  }
                  .width('100%')
                  .alignItems(HorizontalAlign.Start);
                }
                if (this.botChangeSummaryFor(this.current()!.entry!.botChange!).toolLines.length > 0) {
                  Column({ space: 4 }) {
                    Text(approvalCardCopy(this.lang).botChangeToolsLabel)
                      .fontSize(scaledFont(12, this.textSizeIndex))
                      .fontColor(this.approvalPalette().ink3);
                    ForEach(
                      this.botChangeSummaryFor(this.current()!.entry!.botChange!).toolLines.slice(
                        0,
                        this.targetOpen() ? this.botChangeSummaryFor(this.current()!.entry!.botChange!).toolLines.length : BOT_TOOLS_FOLD_LIMIT,
                      ),
                      (tl: BotChangeToolLine) => {
                        Column({ space: 1 }) {
                          Text(`${tl.kind === 'added' ? '+ ' : (tl.kind === 'removed' ? '- ' : '')}${botToolKindLabel(tl.toolKind, this.lang)} · ${visibleText(tl.title)}`)
                            .fontSize(scaledFont(12, this.textSizeIndex))
                            .fontColor(tl.kind === 'removed' ? this.approvalPalette().dangerStrong : this.approvalPalette().ink)
                            .width('100%');
                          if (tl.note.length > 0) {
                            Text(tl.note)
                              .fontSize(scaledFont(11.5, this.textSizeIndex))
                              .fontColor(this.approvalPalette().dangerStrong)
                              .width('100%');
                          }
                        }
                        .width('100%')
                        .alignItems(HorizontalAlign.Start);
                      },
                      (tl: BotChangeToolLine): string => `dock-${tl.key}`,
                    );
                    if (this.botChangeSummaryFor(this.current()!.entry!.botChange!).toolLines.length > BOT_TOOLS_FOLD_LIMIT) {
                      Text(this.targetOpen() ? requestStrings(this.lang).hideDetails : requestStrings(this.lang).targetOpen)
                        .fontSize(scaledFont(12, this.textSizeIndex))
                        .fontWeight(FontWeight.Medium)
                        .fontColor(this.approvalPalette().control)
                        .padding({ top: 2, bottom: 2 })
                        .onClick((): void => { this.setTargetOpen(!this.targetOpen()); });
                    }
                  }
                  .width('100%')
                  .alignItems(HorizontalAlign.Start);
                }
                if (this.botChangeSummaryFor(this.current()!.entry!.botChange!).roleChanged) {
                  Column({ space: 4 }) {
                    if (this.botChangeSummaryFor(this.current()!.entry!.botChange!).roleBefore.length > 0) {
                      Text(`${approvalCardCopy(this.lang).botChangeRoleLabel} (${approvalCardCopy(this.lang).botChangeBefore})`)
                        .fontSize(scaledFont(12, this.textSizeIndex))
                        .fontColor(this.approvalPalette().ink3);
                      ExpandableCode({
                        content: this.botChangeSummaryFor(this.current()!.entry!.botChange!).roleBefore,
                        open: this.targetOpen(),
                        palette: this.approvalPalette(),
                        lang: this.lang,
                        textSizeIndex: this.textSizeIndex,
                        onOpenChange: (open: boolean): void => this.setTargetOpen(open),
                      });
                    }
                    Text(this.current()!.entry!.botChange!.before !== undefined
                      ? `${approvalCardCopy(this.lang).botChangeRoleLabel} (${approvalCardCopy(this.lang).botChangeNow})`
                      : approvalCardCopy(this.lang).botChangeRoleLabel)
                      .fontSize(scaledFont(12, this.textSizeIndex))
                      .fontColor(this.approvalPalette().ink3);
                    if (this.botChangeSummaryFor(this.current()!.entry!.botChange!).roleAfter.length > 0) {
                      ExpandableCode({
                        content: this.botChangeSummaryFor(this.current()!.entry!.botChange!).roleAfter,
                        open: this.targetOpen(),
                        palette: this.approvalPalette(),
                        lang: this.lang,
                        textSizeIndex: this.textSizeIndex,
                        onOpenChange: (open: boolean): void => this.setTargetOpen(open),
                      });
                    } else {
                      Text(approvalCardCopy(this.lang).botChangeNone)
                        .fontSize(scaledFont(12, this.textSizeIndex))
                        .fontColor(this.approvalPalette().ink3)
                        .width('100%');
                    }
                  }
                  .width('100%')
                  .alignItems(HorizontalAlign.Start);
                }
                if (this.botChangeSummaryFor(this.current()!.entry!.botChange!).unlistedDiff) {
                  Text(approvalCardCopy(this.lang).botChangeUnlistedWarning)
                    .fontSize(scaledFont(12, this.textSizeIndex))
                    .fontWeight(FontWeight.Medium)
                    .fontColor(this.approvalPalette().dangerStrong)
                    .width('100%');
                }
                if (this.current()!.entry!.botChange!.action === 'delete' &&
                  (this.current()!.entry!.botChange!.sessions ?? 0) > 0) {
                  Row({ space: 8 }) {
                    Text(botStrings(this.lang).sessionsLabel)
                      .fontSize(scaledFont(12, this.textSizeIndex))
                      .fontColor(this.approvalPalette().ink3)
                      .width(64);
                    Text((this.current()!.entry!.botChange!.bot.keepSessions !== false
                      ? yuyuUiCopy(this.lang).keepsHistoricalSessions
                      : yuyuUiCopy(this.lang).deletesHistoricalSessions)
                      .replace('{n}', String(this.current()!.entry!.botChange!.sessions ?? 0)))
                      .fontSize(scaledFont(12.5, this.textSizeIndex))
                      .fontWeight(FontWeight.Medium)
                      .fontColor(this.current()!.entry!.botChange!.bot.keepSessions === false
                        ? this.approvalPalette().danger : this.approvalPalette().ink2)
                      .layoutWeight(1);
                  }
                  .width('100%');
                }
              }
              .width('100%')
              .alignItems(HorizontalAlign.Start);
            }
            .width('100%')
            .constraintSize({ maxHeight: 220 })
            .scrollBar(BarState.Auto)
            .padding(10)
            .borderRadius(11)
            .backgroundColor(this.approvalPalette().subtle);
          } else if (this.inSheet && this.current()!.kind === 'memory' &&
            this.current()!.entry?.memoryWrite !== undefined) {
            Column({ space: 6 }) {
              if (this.current()!.entry!.memoryWrite!.layer === 'bot') {
                Text(botV2Strings(this.lang).botMemoryProposedNote)
                  .fontSize(scaledFont(12, this.textSizeIndex))
                  .fontColor(this.approvalPalette().ink3)
                  .width('100%');
              }
              if (this.current()!.entry!.memoryWrite!.draft !== undefined &&
                (this.current()!.entry!.memoryWrite!.draft!.description.length > 0 ||
                  this.current()!.entry!.memoryWrite!.draft!.body.length > 0)) {
                Scroll() {
                  Column({ space: 5 }) {
                    if (this.current()!.entry!.memoryWrite!.draft!.description.length > 0) {
                      Text(visibleText(this.current()!.entry!.memoryWrite!.draft!.description))
                        .fontSize(scaledFont(12.5, this.textSizeIndex))
                        .fontWeight(FontWeight.Medium)
                        .fontColor(this.approvalPalette().ink)
                        .width('100%');
                    }
                    if (this.current()!.entry!.memoryWrite!.draft!.body.length > 0) {
                      ExpandableCode({
                        content: this.current()!.entry!.memoryWrite!.draft!.body,
                        open: this.targetOpen(),
                        palette: this.approvalPalette(),
                        lang: this.lang,
                        textSizeIndex: this.textSizeIndex,
                        onOpenChange: (open: boolean): void => this.setTargetOpen(open),
                      });
                    }
                  }
                  .width('100%')
                  .alignItems(HorizontalAlign.Start);
                }
                .width('100%')
                .constraintSize({ maxHeight: 200 })
                .scrollBar(BarState.Auto)
                .padding(10)
                .borderRadius(11)
                .backgroundColor(this.approvalPalette().subtle);
              }
            }
            .width('100%');
          } else if (this.inSheet && this.current()!.kind === 'mcp_ask' &&
            this.current()!.entry?.permission?.elicitation !== undefined) {
            Column({ space: 4 }) {
              if (this.current()!.entry!.permission!.elicitation!.message.length > 0) {
                Text(visibleText(this.current()!.entry!.permission!.elicitation!.message))
                  .fontSize(scaledFont(12.5, this.textSizeIndex))
                  .fontColor(this.approvalPalette().ink2)
                  .width('100%');
              }
              if ((this.current()!.entry!.permission!.elicitation!.url?.length ?? 0) > 0) {
                Text(visibleText(this.current()!.entry!.permission!.elicitation!.url!))
                  .fontSize(scaledFont(12, this.textSizeIndex))
                  .fontFamily(MONO_FONT_FAMILY)
                  .fontColor(this.approvalPalette().control)
                  .wordBreak(WordBreak.BREAK_ALL)
                  .width('100%');
              }
            }
            .width('100%')
            .padding(10)
            .borderRadius(11)
            .backgroundColor(this.approvalPalette().subtle);
          } else if (this.inSheet && this.sheetSubjectText(this.current()!).length > 0 &&
            (previewText(this.sheetSubjectText(this.current()!)).cut ||
              (this.current()!.kind === 'control' && (this.current()!.entry?.controlAsk?.reason.length ?? 0) > 0))) {
            Scroll() {
              ExpandableCode({
                content: this.sheetSubjectText(this.current()!),
                open: this.targetOpen(),
                palette: this.approvalPalette(),
                lang: this.lang,
                textSizeIndex: this.textSizeIndex,
                onOpenChange: (open: boolean): void => {
                  this.setTargetOpen(open);
                  if (open) this.armCooldown(requestAnswerId(this.current()));
                },
              });
            }
            .width('100%')
            .constraintSize({ maxHeight: 200 })
            .align(Alignment.Top)
            .scrollBar(BarState.Auto)
            .padding(10)
            .backgroundColor(this.approvalPalette().codeBlock)
            .borderRadius(11);
          }

          if (this.current()!.kind === 'suggestion' && this.current()!.suggestion?.purpose === 'start') {
            Text(returnCopy(this.lang).beside)
              .fontSize(scaledFont(13, this.textSizeIndex))
              .lineHeight(scaledFont(18, this.textSizeIndex))
              .fontColor(this.approvalPalette().ink2)
              .width('100%');
          }
          // Standard DockActions (primary bar + secondary row + extra options)
          if (this.current()!.kind === 'suggestion' && this.current()!.suggestion?.answer.kind === 'starting') {
            Row({ space: 8 }) {
              TurnDots({ phase: 'chase', color: this.approvalPalette().ink3, dotGridSize: 16 });
              Text(requestStrings(this.lang).workflowStarting)
                .fontSize(scaledFont(13.5, this.textSizeIndex))
                .fontColor(this.approvalPalette().ink2);
            }
            .width('100%')
            .justifyContent(FlexAlign.Center)
            .padding({ top: 6, bottom: 6 });
          } else {
            Column({ space: 7 }) {
              if (this.current()!.kind === 'permission' && this.allowStep(this.current()!) === 'now' &&
                this.current()!.entry?.permission !== undefined && !isDestructivePermission(this.current()!.entry!.permission!)) {
                ReadOnlyStepScope({
                  options: this.current()!.entry!.permission!.options, lang: this.lang,
                  palette: this.approvalPalette(), textSizeIndex: this.textSizeIndex,
                });
              }
              if (this.mainAction(this.current()!) !== undefined) {
                if (this.mainAction(this.current()!)!.destructiveOutline === true) {
                  Button() {
                    Row({ space: 6 }) {
                      if (this.isActionSpinning(this.current()!.id, this.mainAction(this.current()!)!.id)) {
                        TurnDots({
                          phase: 'chase',
                          color: this.approvalPalette().danger,
                          dotGridSize: 14,
                          reduceMotion: this.store.reduceMotion,
                        });
                      } else {
                        YuyuIcon({
                          icon: this.mainAction(this.current()!)!.icon,
                          iconSize: 16,
                          tint: this.approvalPalette().danger,
                        });
                      }
                      Text(this.mainAction(this.current()!)!.label)
                        .fontSize(scaledFont(14.5, this.textSizeIndex))
                        .fontWeight(FontWeight.Medium)
                        .fontColor(this.approvalPalette().danger)
                        .maxLines(1);
                    }
                  }
                  .width('100%')
                  .height(44)
                  .backgroundColor(this.approvalPalette().card)
                  .border({ width: 0.5, color: this.approvalPalette().line })
                  .stateStyles({
                    normal: {
                      .backgroundColor(this.approvalPalette().card)
                    },
                    pressed: {
                      .backgroundColor(this.approvalPalette().dangerTint)
                    },
                  })
                  .borderRadius(13)
                  .opacity(this.isAllowActionCooling(this.current()!, this.mainAction(this.current()!)!.id) ? 0.45 : 1)
                  .enabled(this.online && !this.isReqBusy(this.current()!.id) && !this.isAllowActionCooling(this.current()!, this.mainAction(this.current()!)!.id))
                  .onClick(this.dockAction(this.mainAction(this.current()!)!.id));
                } else {
                  Button() {
                    Row({ space: 6 }) {
                      if (this.isActionSpinning(this.current()!.id, this.mainAction(this.current()!)!.id)) {
                        TurnDots({
                          phase: 'chase',
                          color: this.mainAction(this.current()!)!.dangerMain === true
                            ? this.approvalPalette().dangerStrong : this.approvalPalette().primaryInk,
                          dotGridSize: 14,
                          reduceMotion: this.store.reduceMotion,
                        });
                      } else {
                        YuyuIcon({
                          icon: this.mainAction(this.current()!)!.icon,
                          iconSize: 16,
                          tint: this.mainAction(this.current()!)!.dangerMain === true
                            ? this.approvalPalette().dangerStrong : this.approvalPalette().primaryInk,
                        });
                      }
                      Text(this.mainAction(this.current()!)!.label)
                        .fontSize(scaledFont(14.5, this.textSizeIndex))
                        .fontWeight(FontWeight.Medium)
                        .fontColor(this.mainAction(this.current()!)!.dangerMain === true
                          ? this.approvalPalette().dangerStrong : this.approvalPalette().primaryInk)
                        .maxLines(1);
                    }
                  }
                  .width('100%')
                  .height(44)
                  .backgroundColor(this.mainAction(this.current()!)!.dangerMain === true
                    ? this.approvalPalette().dangerTint : this.approvalPalette().primaryBg)
                  .borderRadius(13)
                  .opacity(this.isAllowActionCooling(this.current()!, this.mainAction(this.current()!)!.id) ? 0.45 : 1)
                  .enabled(this.online && !this.isReqBusy(this.current()!.id) && !this.isAllowActionCooling(this.current()!, this.mainAction(this.current()!)!.id))
                  .onClick(this.dockAction(this.mainAction(this.current()!)!.id));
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
                            color: act.tint ?? this.approvalPalette().ink2,
                            dotGridSize: 13,
                            reduceMotion: this.store.reduceMotion,
                          });
                        } else {
                          YuyuIcon({ icon: act.icon, iconSize: 15, tint: act.tint ?? this.approvalPalette().ink2 });
                        }
                        Text(act.label)
                          .fontSize(scaledFont(13.5, this.textSizeIndex))
                          .fontWeight(FontWeight.Medium)
                          .fontColor(this.approvalPalette().ink)
                          .maxLines(1)
                          .textOverflow({ overflow: TextOverflow.Ellipsis });
                      }
                    }
                    .layoutWeight(1)
                    .height(38)
                    .backgroundColor(this.approvalPalette().card)
                    .border({ width: 0.5, color: this.approvalPalette().line })
                    .borderRadius(12)
                    .opacity(this.isAllowActionCooling(this.current()!, act.id) ? 0.45 : 1)
                    .enabled(this.online && !this.isReqBusy(this.current()!.id) && !this.isAllowActionCooling(this.current()!, act.id))
                    .onClick(this.dockAction(act.id));
                  }, (act: DockActionSpec): string => `${this.dockActionKey()}-${act.id}-${act.label}`);
                }
                .width('100%');
              }

              ForEach(this.extraActions(this.current()!), (act: DockActionSpec) => {
                Button() {
                  Row({ space: 6 }) {
                    if (this.isActionSpinning(this.current()!.id, act.id)) {
                      TurnDots({
                        phase: 'chase',
                        color: act.tint ?? this.approvalPalette().ink2,
                        dotGridSize: 13,
                        reduceMotion: this.store.reduceMotion,
                      });
                    } else if (act.icon.length > 0) {
                      YuyuIcon({
                        icon: act.icon,
                        iconSize: 14,
                        tint: act.tint ?? this.approvalPalette().ink2,
                      });
                    }
                    Text(act.label)
                      .fontSize(scaledFont(13, this.textSizeIndex))
                      .fontWeight(act.id === KETTU_ALLOW_BOT_MCP_OPTION_ID || act.id === 'allow_permanent_register'
                        ? FontWeight.Medium : FontWeight.Normal)
                      .fontColor(act.id === KETTU_ALLOW_BOT_MCP_OPTION_ID || act.id === 'allow_permanent_register'
                        ? this.approvalPalette().control : this.approvalPalette().ink)
                      .maxLines(1)
                      .textOverflow({ overflow: TextOverflow.Ellipsis });
                  }
                }
                .width('100%')
                .height(36)
                .backgroundColor(act.id === KETTU_ALLOW_BOT_MCP_OPTION_ID || act.id === 'allow_permanent_register'
                  ? this.approvalPalette().controlTint : this.approvalPalette().card)
                .border({
                  width: 0.5,
                  color: act.id === KETTU_ALLOW_BOT_MCP_OPTION_ID || act.id === 'allow_permanent_register'
                    ? this.approvalPalette().control : this.approvalPalette().line,
                })
                .borderRadius(11)
                .opacity(this.isAllowActionCooling(this.current()!, act.id) ? 0.45 : 1)
                .enabled(this.online && !this.isReqBusy(this.current()!.id) && !this.isAllowActionCooling(this.current()!, act.id))
                .onClick(this.dockAction(act.id));
              }, (act: DockActionSpec): string => `${this.dockActionKey()}-ex-${act.id}-${act.label}`);
            }
            .width('100%');
          }
        }
      }
      .width('100%')
      .enabled(!this.answersWait)
      .opacity(this.answersWait ? ANSWER_WAIT_OPACITY : 1)
      .onAreaChange((): void => this.pause.buttonsMoved());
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
      if (this.flat) {
        Column() {
          this.DockBody();
        }
        .width('100%');
      } else if (this.inSheet) {
        Column() {
          this.DockBody();
        }
        .width('100%')
        .padding({ left: 13, right: 13, top: 12, bottom: 12 })
        .borderRadius(18)
        .backgroundColor(this.approvalPalette().card)
        .border({
          width: 0.5,
          color: this.approvalPalette().line,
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
          inactiveColor: this.approvalPalette().tray,
        })
        .border({
          width: this.current()!.calm ? 0.5 : 1,
          color: this.current()!.calm ? this.approvalPalette().line : this.approvalPalette().attRing,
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
