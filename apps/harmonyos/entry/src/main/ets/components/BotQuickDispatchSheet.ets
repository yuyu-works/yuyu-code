// Native quick-dispatch sheet for launching a scoped Bot work session on the Home Host
// or any authorized paired remote computer — 1:1 port of Kettu for iOS BotQuickDispatchSheet.swift.

import { LengthMetrics } from '@kit.ArkUI';
import {
  authorizedBotTargets,
  botPermissionCapInfo,
  botRequestSummary,
  botTargetId,
  compactBotPath,
  derivedBotTaskTitle,
  modelNameOnly,
  namedModelChoices,
  normalizeBotHostId,
  normalizeBotProjectPath,
  unassignedRemoteBotHosts,
  wordedText,
} from '@yuyu/kit';
import type {
  BotDispatchParams,
  BotHostAgent,
  BotHostProject,
  BotHostTarget,
  BotPermissionCapInfo,
  BotRequest,
  BotView,
  ModelWords,
  NamedModelChoice,
} from '@yuyu/kit';
import type { AppStore } from '../state/AppStore';
import { botPauseActionKey, formatBotActionFailure } from '../state/BotActionFeedback';
import { friendlyErrorWords } from '../state/ErrorWords';
import { showAppAlert } from '../state/AppAlert';
import type { LiveAgent } from '../state/LiveSessions';
import type { ThemePalette } from '../theme/Palette';
import type { AppLanguage } from '../theme/Strings';
import {
  botPermissionDetail,
  botPermissionTitle,
  botPlural,
  botStrings,
} from '../theme/BotStrings';
import { MONO_FONT_FAMILY, scaledFont } from '../theme/Typography';
import { botCreationRefused } from '../yuyu/YuyuBotRefusalText';
import { BotAvatarView } from './BotAvatarView';
import { BotMiniTag } from './BotBadges';
import { BotEditorSheet } from './BotEditorSheet';
import { BotProjectsSheet } from './BotProjectsSheet';
import { ModelMenuItem, ModelNameLine } from './ComposerParts';
import { YuyuButton } from './YuyuControls';
import { ChoiceMenu } from './ChoiceMenu';
import type { ChoiceMenuItem } from './ChoiceMenu';
import { YuyuIcon } from './YuyuIcon';
import { ToastOverlay } from './ToastOverlay';

interface DispatchAttempt {
  hostId: string;
  scope: string;
  targetName: string;
  params: BotDispatchParams;
  agentId: string;
  model?: string;
  startedAt: number;
  knownIds: Set<string>;
  matches: Map<string, BotRequest>;
  result: Promise<BotRequest>;
  previous?: DispatchAttempt;
}

interface QuickDispatchDraft {
  scope: string;
  selectedHostKey: string;
  selectedProjectPath: string;
  taskTitle: string;
  taskPrompt: string;
  customAgentId: string;
  customModel: string;
  useWorktree: boolean;
}

// Checking the work list can mean leaving this sheet. Keep the original call across a reopen.
const dispatches = new WeakMap<AppStore, Map<string, DispatchAttempt>>();
// Leaving through Access settings should not drop what was already typed.
const drafts = new WeakMap<AppStore, Map<string, QuickDispatchDraft>>();

@Component
export struct BotQuickDispatchSheet {
  @ObjectLink store: AppStore;
  @Prop hostId: string;
  @Prop bot: BotView;
  @Prop palette: ThemePalette;
  @Prop lang: AppLanguage = 'en';
  @Prop isDark: boolean = false;
  @State selectedHostKey: string = '__self__';
  @State selectedProjectPath: string = '';
  @State taskTitle: string = '';
  @State taskPrompt: string = '';
  @State customAgentId: string = '';
  @State customModel: string = '';
  @State useWorktree: boolean = false;
  @State refreshingTargets: boolean = false;
  @State projectsSheetOpen: boolean = false;
  @State editorSheetOpen: boolean = false;
  @State submitting: boolean = false;
  @State retrying: boolean = false;
  @State errorMessage: string = '';
  @State failedRequest: BotRequest | undefined = undefined;
  @State queuedOfflineRequest: BotRequest | undefined = undefined;
  @State reviewing: boolean = false;
  private closed: boolean = false;
  private attempt: DispatchAttempt | undefined = undefined;
  onClose: () => void = () => {};
  onDispatched: (request: BotRequest) => void = () => {};
  onManageAccess: (() => void) | undefined = undefined;

  aboutToAppear(): void {
    this.closed = false;
    const pending = this.attempts().get(this.dispatchKey());
    if (pending !== undefined && this.current(pending)) {
      this.draftsMap().delete(this.dispatchKey());
      const params = pending.params;
      this.selectedHostKey = params.targetHostId ?? '__self__';
      this.selectedProjectPath = params.projectPath;
      this.taskTitle = params.title;
      this.taskPrompt = params.prompt;
      this.customAgentId = params.agentId ?? '';
      this.customModel = params.model ?? '';
      this.useWorktree = params.worktree === true;
      void this.followDispatch(pending);
    } else {
      this.attempts().delete(this.dispatchKey());
      const saved = this.takeDraft();
      if (saved !== undefined) {
        this.selectedHostKey = saved.selectedHostKey;
        this.selectedProjectPath = saved.selectedProjectPath;
        this.taskTitle = saved.taskTitle;
        this.taskPrompt = saved.taskPrompt;
        this.customAgentId = saved.customAgentId;
        this.customModel = saved.customModel;
        this.useWorktree = saved.useWorktree;
        if (this.authorizedTargets().length > 0) this.syncDefaultSelection(true);
      } else {
        this.syncDefaultSelection(false);
      }
    }
    void this.loadInitialTargets();
  }

  aboutToDisappear(): void {
    this.closed = true;
  }

  private attempts(): Map<string, DispatchAttempt> {
    let attempts = dispatches.get(this.store);
    if (attempts === undefined) {
      attempts = new Map<string, DispatchAttempt>();
      dispatches.set(this.store, attempts);
    }
    return attempts;
  }

  private draftsMap(): Map<string, QuickDispatchDraft> {
    let map = drafts.get(this.store);
    if (map === undefined) {
      map = new Map<string, QuickDispatchDraft>();
      drafts.set(this.store, map);
    }
    return map;
  }

  private saveDraftForManageAccess(): void {
    this.draftsMap().set(this.dispatchKey(), {
      scope: this.store.overviewResolutionScope(this.hostId),
      selectedHostKey: this.selectedHostKey,
      selectedProjectPath: this.selectedProjectPath,
      taskTitle: this.taskTitle,
      taskPrompt: this.taskPrompt,
      customAgentId: this.customAgentId,
      customModel: this.customModel,
      useWorktree: this.useWorktree,
    });
  }

  private takeDraft(): QuickDispatchDraft | undefined {
    const key = this.dispatchKey();
    const map = this.draftsMap();
    const saved = map.get(key);
    if (saved === undefined) return undefined;
    map.delete(key);
    if (saved.scope !== this.store.overviewResolutionScope(this.hostId)) return undefined;
    return saved;
  }

  private openManageAccess(fallback: 'projects' | 'editor'): void {
    if (this.liveBot().grants !== undefined && this.onManageAccess !== undefined) {
      if (this.attempt === undefined) this.saveDraftForManageAccess();
      this.closed = true;
      this.onManageAccess();
      return;
    }
    if (fallback === 'editor') this.editorSheetOpen = true;
    else this.projectsSheetOpen = true;
  }

  private dispatchKey(): string {
    return JSON.stringify([this.hostId, this.bot.id]);
  }

  private current(attempt: DispatchAttempt): boolean {
    return !this.closed && this.attempts().get(this.dispatchKey()) === attempt &&
      attempt.scope === this.store.overviewResolutionScope(this.hostId);
  }

  private async loadInitialTargets(): Promise<void> {
    if (!this.store.isHostConnected(this.hostId)) return;
    this.refreshingTargets = true;
    await this.store.refreshBotTargets(this.hostId);
    this.refreshingTargets = false;
    this.syncDefaultSelection(true);
  }

  private liveBot(): BotView {
    return this.store.botById(this.hostId, this.bot.id) ?? this.bot;
  }

  private homeHostName(): string {
    return this.store.hostById(this.hostId)?.name ?? this.hostId;
  }

  private capInfo(): BotPermissionCapInfo {
    return botPermissionCapInfo(this.liveBot());
  }

  private allTargets(): BotHostTarget[] {
    const h = this.store.hostById(this.hostId);
    return h !== undefined ? this.store.discoveredTargetsForHost(h) : [];
  }

  private authorizedTargets(): BotHostTarget[] {
    return authorizedBotTargets(this.liveBot(), this.allTargets(), this.hostId);
  }

  private unassignedRemotes(): BotHostTarget[] {
    return unassignedRemoteBotHosts(this.liveBot(), this.allTargets(), this.hostId);
  }

  private authorizedRemotes(): BotHostTarget[] {
    return this.authorizedTargets().filter((t: BotHostTarget): boolean => !t.isSelf);
  }

  private selectedHost(): BotHostTarget | undefined {
    const list = this.authorizedTargets();
    return list.find((t: BotHostTarget): boolean => botTargetId(t) === this.selectedHostKey) ?? list[0];
  }

  private availableProjects(): BotHostProject[] {
    return this.selectedHost()?.projects ?? [];
  }

  private selectedProject(): BotHostProject | undefined {
    const list = this.availableProjects();
    return list.find((p: BotHostProject): boolean => p.path === this.selectedProjectPath) ?? list[0];
  }

  private hasAnyAuthorizedProject(): boolean {
    return this.authorizedTargets().some((t: BotHostTarget): boolean => t.projects.length > 0);
  }

  private targetIsOffline(): boolean {
    const sh = this.selectedHost();
    return sh !== undefined && !sh.isSelf && !sh.online;
  }

  private effectiveTitle(): string {
    return derivedBotTaskTitle(this.taskTitle, this.taskPrompt);
  }

  private canSubmit(): boolean {
    return !this.closed && !this.reviewing && this.attempt === undefined &&
      this.queuedOfflineRequest === undefined &&
      this.store.isHostConnected(this.hostId) &&
      this.store.botById(this.hostId, this.bot.id) !== undefined &&
      this.capInfo().canDispatch &&
      this.selectedHost() !== undefined &&
      this.selectedProject() !== undefined &&
      this.taskPrompt.trim().length > 0 &&
      this.effectiveTitle().length > 0 &&
      !this.submitting &&
      !this.retrying;
  }

  private targetAgents(): BotHostAgent[] {
    const sh = this.selectedHost();
    if (sh === undefined) return [];
    if (sh.agents.length > 0) {
      const ready = sh.agents.filter((a: BotHostAgent): boolean => a.ready);
      return ready.length > 0 ? ready : sh.agents;
    }
    const lookupHostId = sh.isSelf ? this.hostId : (sh.hostId ?? this.hostId);
    const list: LiveAgent[] = this.store.hostAgentsByHost[lookupHostId] ?? [];
    return list.map((a: LiveAgent): BotHostAgent => ({ id: a.id, name: a.name, ready: true, mcp: true }));
  }

  private resolvedModelHostId(): string {
    const sh = this.selectedHost();
    if (sh === undefined || sh.isSelf) return this.hostId;
    return sh.hostId ?? this.hostId;
  }

  private modelChoices(agentId: string): NamedModelChoice[] {
    const hostId = this.resolvedModelHostId();
    const choices = this.store.selectableModelChoices(
      hostId, agentId, agentId === this.customAgentId ? this.customModel : undefined,
    );
    return namedModelChoices(choices, this.store.agentAccount(hostId, agentId));
  }

  private selectionWords(): ModelWords {
    const bot = this.liveBot();
    if (this.customAgentId.length === 0) {
      return bot.model !== undefined && bot.model.length > 0
        ? this.store.modelWordsFor(this.hostId, bot.agentId, bot.model)
        : modelNameOnly(this.store.agentNameForHost(this.hostId, bot.agentId));
    }
    if (this.customModel.length > 0) {
      return this.store.modelWordsFor(this.resolvedModelHostId(), this.customAgentId, this.customModel);
    }
    return modelNameOnly(this.pickedAgentName());
  }

  private pickedAgentName(): string {
    return this.targetAgents().find((agent: BotHostAgent): boolean => agent.id === this.customAgentId)?.name ??
      this.store.agentNameForHost(this.resolvedModelHostId(), this.customAgentId);
  }

  private syncDefaultSelection(preserveCurrent: boolean): void {
    if (this.attempt !== undefined) return;
    const auth = this.authorizedTargets();
    if (auth.length === 0) {
      this.selectedHostKey = '__self__';
      this.selectedProjectPath = '';
      return;
    }
    if (preserveCurrent) {
      const current = auth.find((t: BotHostTarget): boolean => botTargetId(t) === this.selectedHostKey);
      if (current !== undefined) {
        if (!current.projects.some((p: BotHostProject): boolean => p.path === this.selectedProjectPath)) {
          this.selectedProjectPath = current.projects[0]?.path ?? '';
        }
        return;
      }
    }
    const lb = this.liveBot();
    if (lb.targets.length > 0) {
      const firstRef = lb.targets[0];
      const refHostKey = normalizeBotHostId(firstRef.hostId, this.hostId) ?? '__self__';
      const matchedHost = auth.find((t: BotHostTarget): boolean => botTargetId(t) === refHostKey);
      if (matchedHost !== undefined) {
        const normRef = normalizeBotProjectPath(firstRef.projectPath, matchedHost.platform);
        const matchedProj = matchedHost.projects.find((p: BotHostProject): boolean =>
          normalizeBotProjectPath(p.path, matchedHost.platform) === normRef);
        if (matchedProj !== undefined) {
          this.selectedHostKey = botTargetId(matchedHost);
          this.selectedProjectPath = matchedProj.path;
          return;
        }
      }
    }
    const firstWithProjects = auth.find((t: BotHostTarget): boolean => t.projects.length > 0) ?? auth[0];
    this.selectedHostKey = botTargetId(firstWithProjects);
    this.selectedProjectPath = firstWithProjects.projects[0]?.path ?? '';
  }

  private selectHost(target: BotHostTarget): void {
    if (this.attempt !== undefined) return;
    this.selectedHostKey = botTargetId(target);
    if (!target.projects.some((p: BotHostProject): boolean => p.path === this.selectedProjectPath)) {
      this.selectedProjectPath = target.projects[0]?.path ?? '';
    }
    this.customAgentId = '';
    this.customModel = '';
    this.errorMessage = '';
    this.failedRequest = undefined;
  }

  private computerChipSubtitle(target: BotHostTarget): string {
    const s = botStrings(this.lang);
    if (!target.online) return s.offline;
    if (target.load !== undefined && target.load.workingSessions > 0) {
      return `${target.load.workingSessions} ${s.working}`;
    }
    return botPlural(target.projects.length, 'project', 'projects', this.lang, '个项目');
  }

  private ceilingColor(): string {
    const lvl = this.capInfo().level;
    if (lvl === 'read') return this.palette.info;
    if (lvl === 'edit') return this.palette.primaryInk;
    return this.palette.warning;
  }

  private ceilingBg(): string {
    const lvl = this.capInfo().level;
    if (lvl === 'read') return this.palette.infoTint;
    if (lvl === 'edit') return this.palette.primaryBg;
    return this.palette.warningTint;
  }

  private handleDispatchResult(request: BotRequest): void {
    if (request.status === 'waiting_host') {
      this.failedRequest = undefined;
      this.errorMessage = '';
      this.queuedOfflineRequest = request;
    } else if (request.status === 'failed') {
      this.queuedOfflineRequest = undefined;
      this.failedRequest = request;
      const reason = wordedText(request.errorMessage, request.error ?? '', this.lang).trim();
      this.errorMessage = reason.length > 0
        ? friendlyErrorWords(reason, this.lang, botStrings(this.lang).dispatchFailedFallback)
        : botStrings(this.lang).dispatchFailedFallback;
    } else {
      this.closed = true;
      this.onDispatched(request);
      this.onClose();
    }
  }

  private async submit(): Promise<void> {
    if (!this.canSubmit()) return;
    const pending = this.attempts().get(this.dispatchKey());
    if (pending !== undefined) {
      if (this.current(pending)) await this.followDispatch(pending);
      return;
    }
    const sh = this.selectedHost();
    const sp = this.selectedProject();
    if (sh === undefined || sp === undefined) return;
    const title = this.effectiveTitle();
    const prompt = this.taskPrompt.trim();
    if (title.length === 0 || prompt.length === 0) return;

    const params: BotDispatchParams = {
      botId: this.liveBot().id,
      targetHostId: sh.isSelf ? null : sh.hostId,
      projectPath: sp.path,
      title,
      prompt,
      agentId: this.customAgentId.length > 0 ? this.customAgentId : undefined,
      hasModel: this.customAgentId.length > 0,
      model: this.customAgentId.length > 0 ? (this.customModel.length > 0 ? this.customModel : null) : undefined,
      worktree: this.useWorktree,
    };

    await this.dispatch(params, sh.name);
  }

  private async dispatch(params: BotDispatchParams, targetName: string): Promise<void> {
    this.draftsMap().delete(this.dispatchKey());
    const bot = this.liveBot();
    const attempt: DispatchAttempt = {
      hostId: this.hostId,
      scope: this.store.overviewResolutionScope(this.hostId),
      targetName,
      params,
      agentId: params.agentId ?? bot.agentId,
      model: params.hasModel ? params.model ?? undefined : bot.model,
      startedAt: this.store.hostClockNow(this.hostId),
      knownIds: new Set(this.store.requestsForBot(this.hostId, params.botId).map((r: BotRequest): string => r.id)),
      matches: new Map<string, BotRequest>(),
      previous: this.attempt,
      result: this.store.dispatchBot(this.hostId, params),
    };
    this.attempts().set(this.dispatchKey(), attempt);
    await this.followDispatch(attempt);
  }

  private async followDispatch(attempt: DispatchAttempt): Promise<void> {
    this.attempt = attempt;
    this.submitting = true;
    this.reviewing = false;
    this.errorMessage = '';
    this.failedRequest = undefined;
    this.queuedOfflineRequest = undefined;
    let request: BotRequest | undefined = undefined;
    let refusal: Error | undefined = undefined;
    try {
      request = await attempt.result;
    } catch (error) {
      if (botCreationRefused(error as Error)) refusal = error as Error;
    } finally {
      this.submitting = false;
    }
    if (!this.current(attempt)) return;
    if (refusal !== undefined) {
      if (attempt.previous === undefined) {
        this.clearAttempt();
        this.errorMessage = formatBotActionFailure('', refusal, this.lang);
        return;
      }
      // Only the resend was refused. A late receipt still belongs to the original search window.
      this.attempt = attempt.previous;
      this.attempts().set(this.dispatchKey(), attempt.previous);
    } else if (request !== undefined && (request.id?.trim().length ?? 0) > 0) {
      this.clearAttempt();
      this.handleDispatchResult(request);
      return;
    }
    attempt.previous = undefined;
    this.reviewing = true;
    await this.checkDispatch();
  }

  private clearAttempt(): void {
    this.attempts().delete(this.dispatchKey());
    this.attempt = undefined;
    this.reviewing = false;
  }

  private collectMatches(attempt: DispatchAttempt): void {
    const p = attempt.params;
    // bots.dispatch has no client ID. A list refresh can replace pushed rows or clip their prompts.
    for (const r of this.store.requestsForBot(attempt.hostId, p.botId)) {
      if (attempt.matches.size > 1) return;
      if (r.id.trim().length > 0 && !attempt.knownIds.has(r.id) && r.createdAt >= attempt.startedAt &&
        r.source.kind === 'main' && !r.source.sessionId && !r.parentRequestId &&
        normalizeBotHostId(r.targetHostId, attempt.hostId) === p.targetHostId &&
        r.projectPath === p.projectPath && r.title === p.title && r.prompt === p.prompt &&
        r.agentId === attempt.agentId && r.model === attempt.model) {
        const previous = attempt.matches.get(r.id);
        if (!previous || previous.updatedAt <= r.updatedAt) attempt.matches.set(r.id, r);
      }
    }
  }

  private canResend(attempt: DispatchAttempt): boolean {
    const bot = this.store.botById(attempt.hostId, attempt.params.botId);
    const p = attempt.params;
    return this.current(attempt) && bot !== undefined && this.store.isHostConnected(attempt.hostId) &&
      this.capInfo().canDispatch && (p.agentId !== undefined ||
        (bot.agentId === attempt.agentId && bot.model === attempt.model)) &&
      this.authorizedTargets().some((host: BotHostTarget): boolean =>
        (host.isSelf ? null : host.hostId) === p.targetHostId &&
        host.projects.some((project: BotHostProject): boolean => project.path === p.projectPath));
  }

  private async checkDispatch(resend: boolean = false): Promise<void> {
    const attempt = this.attempt;
    if (!attempt || !this.current(attempt) || !this.reviewing || this.retrying) return;
    this.retrying = true;
    this.collectMatches(attempt);
    let allowed: (() => boolean) | undefined = undefined;
    try {
      if (resend) allowed = this.store.botWriteGuard(attempt.hostId);
      if (this.store.isHostConnected(attempt.hostId)) await this.store.refreshBots(attempt.hostId);
    } catch {
      // A pushed request may still be available after a failed refresh.
    } finally {
      this.retrying = false;
    }
    if (!this.current(attempt)) return;
    this.collectMatches(attempt);
    if (attempt.matches.size === 1) {
      this.clearAttempt();
      this.handleDispatchResult(Array.from(attempt.matches.values())[0]);
    } else if (allowed?.() && this.canResend(attempt)) {
      await this.dispatch(attempt.params, attempt.targetName);
    }
  }

  private confirmResend(): void {
    const attempt = this.attempt;
    if (!attempt || this.retrying || !this.reviewing || !this.canResend(attempt)) return;
    showAppAlert(this.getUIContext(), {
      title: this.lang === 'zh-CN' ? '重新派工？' : 'Send this work again?',
      message: this.lang === 'zh-CN'
        ? '如果电脑已收到上次派工，重发会创建两份工作。'
        : 'If the computer received the first dispatch, sending again will create a duplicate job.',
      primaryButton: { value: botStrings(this.lang).cancel, action: () => {} },
      secondaryButton: {
        value: this.lang === 'zh-CN' ? '确认重发' : 'Send again',
        action: () => { void this.checkDispatch(true); },
      },
    }, (): boolean => this.canResend(attempt), (): void => this.confirmResend());
  }

  private async retryRequest(request: BotRequest): Promise<void> {
    if (this.submitting || !this.store.isHostConnected(this.hostId) || this.closed || this.attempt !== undefined || this.retrying) return;
    this.retrying = true;
    this.errorMessage = '';
    try {
      const updated = await this.store.retryBotRequest(this.hostId, request.id);
      this.handleDispatchResult(updated);
    } catch (error) {
      this.errorMessage = formatBotActionFailure('', error, this.lang);
    } finally {
      this.retrying = false;
    }
  }

  private projectPickerMenuItems(): ChoiceMenuItem[] {
    const activePath = this.selectedProject()?.path;
    return this.availableProjects().map((p: BotHostProject): ChoiceMenuItem => ({
      key: `proj-${p.path}`,
      label: p.name,
      selected: p.path === activePath,
      action: (): void => { this.selectedProjectPath = p.path; },
    }));
  }

  @Builder
  private ProjectPickerMenu() {
    ChoiceMenu({ items: this.projectPickerMenuItems(), lang: this.lang });
  }

  @Builder
  private AgentPickerMenu() {
    Menu() {
      MenuItem(ModelMenuItem('', modelNameOnly(botStrings(this.lang).useBotDefault),
        this.customAgentId.length === 0, this.palette))
        .onClick((): void => {
          this.customAgentId = '';
          this.customModel = '';
        });
      ForEach(this.targetAgents(), (agent: BotHostAgent) => {
        MenuItem(ModelMenuItem('', modelNameOnly(`${agent.name} (${botStrings(this.lang).agentDefault})`),
          this.customAgentId === agent.id && this.customModel.length === 0, this.palette))
          .onClick((): void => {
            this.customAgentId = agent.id;
            this.customModel = '';
          });
        ForEach(this.modelChoices(agent.id), (c: NamedModelChoice) => {
          MenuItem(ModelMenuItem(agent.name, c.words, this.customAgentId === agent.id && this.customModel === c.value, this.palette))
            .onClick((): void => {
              this.customAgentId = agent.id;
              this.customModel = c.value;
            });
        }, (c: NamedModelChoice): string => `${agent.id}::${c.value}`);
      }, (a: BotHostAgent): string => a.id);
    }
  }

  @Builder
  private ProjectsSheetBuilder() {
    BotProjectsSheet({
      store: this.store,
      hostId: this.hostId,
      bot: this.liveBot(),
      allowMention: false,
      palette: this.palette,
      lang: this.lang,
      isDark: this.isDark,
      onClose: (): void => {
        this.projectsSheetOpen = false;
        void this.loadInitialTargets();
      },
    });
  }

  @Builder
  private EditorSheetBuilder() {
    BotEditorSheet({
      store: this.store,
      initialHostId: this.hostId,
      editingBot: this.liveBot(),
      palette: this.palette,
      lang: this.lang,
      isDark: this.isDark,
      onClose: (): void => { this.editorSheetOpen = false; },
    });
  }

  @Builder
  private DispatchContent() {
    if (this.attempt !== undefined && !this.current(this.attempt)) {
      Text(this.lang === 'zh-CN' ? '派工目标已变更，请关闭后重新打开。' : 'The dispatch target changed. Close and reopen this sheet.')
        .fontSize(scaledFont(14, this.store.textSizeIndex))
        .fontColor(this.palette.ink2)
        .padding(16)
        .layoutWeight(1);
    } else if (this.reviewing && this.attempt !== undefined) {
      Scroll() {
        Column({ space: 12 }) {
          Text(this.lang === 'zh-CN'
            ? '没收到工作编号，请先核对 Bot 的工作列表。重发可能会创建两份工作。'
            : 'No work ID was received. Check the Bot’s work list first. Sending again could create a duplicate job.')
            .fontSize(scaledFont(14, this.store.textSizeIndex))
            .fontColor(this.palette.warning);
          Text(this.attempt!.targetName + ' · ' + this.attempt!.params.projectPath)
            .fontSize(scaledFont(13, this.store.textSizeIndex))
            .fontColor(this.palette.ink2);
          Text(this.attempt!.params.title)
            .fontSize(scaledFont(15, this.store.textSizeIndex))
            .fontWeight(FontWeight.Medium)
            .fontColor(this.palette.ink);
          Text(this.attempt!.params.prompt)
            .fontSize(scaledFont(14, this.store.textSizeIndex))
            .fontColor(this.palette.ink);
          YuyuButton({
            text: this.lang === 'zh-CN' ? '重新派工' : 'Send again',
            buttonStyle: 'subtle',
            palette: this.palette,
            textSizeIndex: this.store.textSizeIndex,
            enabledState: !this.retrying && this.canResend(this.attempt!),
            onTap: (): void => this.confirmResend(),
          });
          YuyuButton({
            text: this.lang === 'zh-CN' ? '已核对，不重发' : 'Finish without resending',
            buttonStyle: 'ghost',
            palette: this.palette,
            textSizeIndex: this.store.textSizeIndex,
            enabledState: !this.retrying,
            onTap: (): void => {
              if (this.reviewing && !this.retrying && this.attempt && this.current(this.attempt)) {
                this.clearAttempt();
                this.closed = true;
                this.onClose();
              }
            },
          });
        }
        .width('100%')
        .alignItems(HorizontalAlign.Start)
        .padding(16);
      }
      .layoutWeight(1)
      .align(Alignment.Top);
    } else {
      Scroll() {
        Column({ space: 0 }) {
          // Blocker banner (paused or daily limit)
          if (this.capInfo().dispatchBlocker !== null) {
            Row({ space: 10 }) {
              YuyuIcon({
                icon: this.capInfo().dispatchBlocker!.kind === 'paused' ? 'pause' : 'alert',
                iconSize: 15,
                tint: this.palette.warning,
              });
              Column({ space: 2 }) {
                Text(this.capInfo().dispatchBlocker!.kind === 'paused'
                  ? botStrings(this.lang).botIsPaused : botStrings(this.lang).dailyLimitReached)
                  .fontSize(scaledFont(13.5, this.store.textSizeIndex))
                  .fontWeight(FontWeight.Medium)
                  .fontColor(this.palette.ink);
                Text(this.capInfo().dispatchBlocker!.kind === 'paused'
                  ? botStrings(this.lang).botIsPausedBody
                  : botStrings(this.lang).dailyLimitReachedBody
                    .replace('{used}', `${this.capInfo().todayCount}`)
                    .replace('{limit}', `${this.capInfo().dispatchBlocker!.limit ?? this.capInfo().maxDaily ?? 0}`))
                  .fontSize(scaledFont(12, this.store.textSizeIndex))
                  .fontColor(this.palette.ink2);
              }
              .layoutWeight(1)
              .alignItems(HorizontalAlign.Start);

              if (this.capInfo().dispatchBlocker!.kind === 'paused') {
                Text(botStrings(this.lang).resume)
                  .fontSize(scaledFont(12.5, this.store.textSizeIndex))
                  .fontWeight(FontWeight.Medium)
                  .fontColor(this.palette.primaryInk)
                  .padding({ left: 10, right: 10, top: 6, bottom: 6 })
                  .backgroundColor(this.palette.primaryBg)
                  .borderRadius(9)
                  .enabled(this.store.isHostConnected(this.hostId) &&
                    !this.store.isBotActionBusy(botPauseActionKey(this.hostId, this.liveBot().id)))
                  .opacity(this.store.isHostConnected(this.hostId) &&
                    !this.store.isBotActionBusy(botPauseActionKey(this.hostId, this.liveBot().id)) ? 1 : 0.45)
                  .onClick((): void => {
                    if (this.store.isHostConnected(this.hostId)) {
                      void this.store.toggleBotPausedAction(this.hostId, this.liveBot().id, false, this.lang);
                    }
                  });
              }
            }
            .width('calc(100% - 32vp)')
            .padding({ left: 13, right: 13, top: 11, bottom: 11 })
            .backgroundColor(this.palette.warningTint)
            .borderRadius(15)
            .margin({ left: 16, right: 16, top: 4 });
          }

          // Queued offline result card
          if (this.queuedOfflineRequest !== undefined) {
            Column({ space: 8 }) {
              Row({ space: 7 }) {
                YuyuIcon({ icon: 'wifi-off', iconSize: 14, tint: this.palette.warning });
                Text(botStrings(this.lang).queuedUntilOnline.replace('{host}',
                  this.queuedOfflineRequest.targetHostName.length > 0
                    ? this.queuedOfflineRequest.targetHostName : this.homeHostName()))
                  .fontSize(scaledFont(13.5, this.store.textSizeIndex))
                  .fontWeight(FontWeight.Medium)
                  .fontColor(this.palette.warning);
              }
              Text(botRequestSummary(this.queuedOfflineRequest, this.lang) ?? (this.lang === 'zh-CN'
                ? `已保存在 ${this.homeHostName()}，目标电脑上线后即可派发。`
                : `Saved locally on ${this.homeHostName()}. Dispatch once the computer is back online.`))
                .fontSize(scaledFont(12.5, this.store.textSizeIndex))
                .fontColor(this.palette.ink2);
              Row({ space: 8 }) {
                Text(this.retrying ? '...' : botStrings(this.lang).retryNow)
                  .fontSize(scaledFont(12.5, this.store.textSizeIndex))
                  .fontWeight(FontWeight.Medium)
                  .fontColor(this.palette.ink)
                  .padding({ left: 10, right: 10, top: 6, bottom: 6 })
                  .backgroundColor(this.palette.card)
                  .borderRadius(9)
                  .onClick((): void => {
                    if (!this.retrying && this.queuedOfflineRequest !== undefined) {
                      void this.retryRequest(this.queuedOfflineRequest);
                    }
                  });
                Text(botStrings(this.lang).done)
                  .fontSize(scaledFont(12.5, this.store.textSizeIndex))
                  .fontColor(this.palette.ink2)
                  .padding({ left: 10, right: 10, top: 6, bottom: 6 })
                  .onClick((): void => this.onClose());
              }
            }
            .width('calc(100% - 32vp)')
            .alignItems(HorizontalAlign.Start)
            .padding({ left: 13, right: 13, top: 11, bottom: 11 })
            .backgroundColor(this.palette.warningTint)
            .borderRadius(15)
            .margin({ left: 16, right: 16, top: 10 });
          }

          // Section 1: Target computer & project
          Row() {
            Text(botStrings(this.lang).targetComputerAndProject)
              .fontSize(scaledFont(12.5, this.store.textSizeIndex))
              .fontWeight(FontWeight.Medium)
              .fontColor(this.palette.ink3);
            Blank();
            Text(botStrings(this.lang).manage)
              .fontSize(scaledFont(12.5, this.store.textSizeIndex))
              .fontWeight(FontWeight.Medium)
              .fontColor(this.palette.primaryInk)
              .onClick((): void => { this.openManageAccess('projects'); });
          }
          .width('100%')
          .padding({ left: 20, right: 20, top: 14, bottom: 6 });

          if (!this.hasAnyAuthorizedProject()) {
            Column({ space: 10 }) {
              Row({ space: 8 }) {
                YuyuIcon({ icon: 'folder', iconSize: 16, tint: this.palette.ink3 });
                Text(this.refreshingTargets
                  ? botStrings(this.lang).loadingAuthorizedProjects
                  : botStrings(this.lang).noAuthorizedProjects)
                  .fontSize(scaledFont(14.5, this.store.textSizeIndex))
                  .fontWeight(FontWeight.Medium)
                  .fontColor(this.palette.ink);
              }
              Text(botStrings(this.lang).noAuthorizedProjectsBody)
                .fontSize(scaledFont(12.5, this.store.textSizeIndex))
                .fontColor(this.palette.ink3);
              Text(botStrings(this.lang).manageAuthorizedProjects)
                .fontSize(scaledFont(13, this.store.textSizeIndex))
                .fontWeight(FontWeight.Medium)
                .fontColor(this.palette.primaryInk)
                .padding({ left: 12, right: 12, top: 7, bottom: 7 })
                .backgroundColor(this.palette.primaryBg)
                .borderRadius(9)
                .onClick((): void => { this.openManageAccess('projects'); });
            }
            .width('calc(100% - 32vp)')
            .alignItems(HorizontalAlign.Start)
            .padding(14)
            .backgroundColor(this.palette.card)
            .borderRadius(18)
            .border({ width: 0.5, color: this.palette.line })
            .margin({ left: 16, right: 16 });
          } else {
            Column({ space: 0 }) {
              // Computer chips (Flex wrap so taps always work reliably)
              Column({ space: 8 }) {
                Row() {
                  Text(botStrings(this.lang).computer)
                    .fontSize(scaledFont(12, this.store.textSizeIndex))
                    .fontWeight(FontWeight.Medium)
                    .fontColor(this.palette.ink3);
                  Blank();
                  if (this.selectedHost() !== undefined) {
                    Text(this.selectedHost()!.online
                      ? botStrings(this.lang).online : botStrings(this.lang).offlineQueuesLocally)
                      .fontSize(scaledFont(11.5, this.store.textSizeIndex))
                      .fontWeight(FontWeight.Medium)
                      .fontColor(this.selectedHost()!.online ? this.palette.success : this.palette.warning);
                  }
                }
                .width('100%');

                Flex({ wrap: FlexWrap.Wrap }) {
                  ForEach(this.authorizedTargets(), (target: BotHostTarget) => {
                    Row({ space: 7 }) {
                      YuyuIcon({
                        icon: target.platform.toLowerCase().includes('linux') ? 'server' : 'computer',
                        iconSize: 13.5,
                        tint: botTargetId(target) === botTargetId(this.selectedHost()!) ? this.palette.primaryInk : this.palette.ink2,
                      });
                      Column({ space: 1 }) {
                        Row({ space: 4 }) {
                          Text(target.name)
                            .fontSize(scaledFont(13, this.store.textSizeIndex))
                            .fontWeight(FontWeight.Medium)
                            .fontColor(botTargetId(target) === botTargetId(this.selectedHost()!) ? this.palette.primaryInk : this.palette.ink)
                            .maxLines(1);
                          if (target.isSelf) {
                            BotMiniTag({
                              text: botStrings(this.lang).homeBadge,
                              palette: this.palette,
                              textSizeIndex: this.store.textSizeIndex,
                            });
                          }
                        }
                        Text(this.computerChipSubtitle(target))
                          .fontSize(scaledFont(11, this.store.textSizeIndex))
                          .fontColor(target.online ? this.palette.ink3 : this.palette.warning)
                          .maxLines(1);
                      }
                      .alignItems(HorizontalAlign.Start);
                    }
                    .padding({ left: 11, right: 11, top: 8, bottom: 8 })
                    .backgroundColor(botTargetId(target) === botTargetId(this.selectedHost()!)
                      ? this.palette.controlTint : this.palette.subtle)
                    .borderRadius(12)
                    .border({
                      width: botTargetId(target) === botTargetId(this.selectedHost()!) ? 1.5 : 0.5,
                      color: botTargetId(target) === botTargetId(this.selectedHost()!) ? this.palette.control : this.palette.line,
                    })
                    .margin({ right: 8, bottom: 8 })
                    .onClick((): void => this.selectHost(target));
                  }, (t: BotHostTarget): string => botTargetId(t));
                }
                .width('100%');
              }
              .width('100%')
              .padding({ left: 14, right: 14, top: 12, bottom: 6 });

              Divider().color(this.palette.lineSubtle).strokeWidth(0.5).margin({ left: 14 });

              // Project row
              Row({ space: 12 }) {
                Column({ space: 2 }) {
                  Text(botStrings(this.lang).project)
                    .fontSize(scaledFont(12, this.store.textSizeIndex))
                    .fontWeight(FontWeight.Medium)
                    .fontColor(this.palette.ink3);
                  if (this.selectedProject() !== undefined) {
                    Text(this.selectedProject()!.name)
                      .fontSize(scaledFont(14.5, this.store.textSizeIndex))
                      .fontWeight(FontWeight.Medium)
                      .fontColor(this.palette.ink)
                      .maxLines(1)
                      .textOverflow({ overflow: TextOverflow.Ellipsis });
                    Text(compactBotPath(this.selectedProject()!.path))
                      .fontFamily(MONO_FONT_FAMILY)
                      .fontSize(scaledFont(11.5, this.store.textSizeIndex))
                      .fontColor(this.palette.ink3)
                      .maxLines(1)
                      .textOverflow({ overflow: TextOverflow.Ellipsis });
                  } else {
                    Text(botStrings(this.lang).noProjectsAuthorized)
                      .fontSize(scaledFont(13.5, this.store.textSizeIndex))
                      .fontColor(this.palette.ink3);
                  }
                }
                .layoutWeight(1)
                .alignItems(HorizontalAlign.Start);

                if (this.availableProjects().length > 1) {
                  Row({ space: 4 }) {
                    Text(botStrings(this.lang).change)
                      .fontSize(scaledFont(13, this.store.textSizeIndex))
                      .fontWeight(FontWeight.Medium)
                      .fontColor(this.palette.primaryInk);
                    YuyuIcon({ icon: 'up-down', iconSize: 11, tint: this.palette.primaryInk });
                  }
                  .padding({ left: 10, right: 10, top: 6, bottom: 6 })
                  .backgroundColor(this.palette.primaryBg)
                  .borderRadius(9)
                  .bindMenu(this.ProjectPickerMenu);
                }
              }
              .width('100%')
              .padding({ left: 14, right: 14, top: 11, bottom: 11 });
            }
            .backgroundColor(this.palette.card)
            .borderRadius(18)
            .border({ width: 0.5, color: this.palette.line })
            .margin({ left: 16, right: 16 });

            if (this.targetIsOffline() && this.selectedHost() !== undefined) {
              Row({ space: 8 }) {
                YuyuIcon({ icon: 'wifi-off', iconSize: 13.5, tint: this.palette.warning });
                Text(this.lang === 'zh-CN'
                  ? `${this.selectedHost()!.name} 当前离线。任务将暂存在 ${this.homeHostName()}，上线后自动或手动派发。`
                  : `${this.selectedHost()!.name} is offline. This dispatch will queue locally on ${this.homeHostName()} until it comes back online.`)
                  .fontSize(scaledFont(12, this.store.textSizeIndex))
                  .fontColor(this.palette.warning)
                  .layoutWeight(1);
              }
              .width('calc(100% - 32vp)')
              .padding({ left: 12, right: 12, top: 9, bottom: 9 })
              .backgroundColor(this.palette.warningTint)
              .borderRadius(13)
              .margin({ left: 16, right: 16, top: 8 });
            }

            if (this.authorizedRemotes().length === 0) {
              Row({ space: 8 }) {
                Text(this.unassignedRemotes().length > 0
                  ? botStrings(this.lang).pairedRemoteNotAuthorized.replace('{names}',
                    this.unassignedRemotes().slice(0, 2).map((h: BotHostTarget): string => h.name).join(', '))
                  : botStrings(this.lang).noRemoteAuthorized)
                  .fontSize(scaledFont(12, this.store.textSizeIndex))
                  .fontColor(this.palette.ink3)
                  .layoutWeight(1);
                Text(botStrings(this.lang).authorize)
                  .fontSize(scaledFont(12, this.store.textSizeIndex))
                  .fontWeight(FontWeight.Medium)
                  .fontColor(this.palette.primaryInk)
                  .onClick((): void => { this.openManageAccess('projects'); });
              }
              .width('100%')
              .padding({ left: 20, right: 20, top: 8 });
            }
          }

          // Section 2: Permission ceiling
          Row() {
            Text(botStrings(this.lang).permissionCeiling)
              .fontSize(scaledFont(12.5, this.store.textSizeIndex))
              .fontWeight(FontWeight.Medium)
              .fontColor(this.palette.ink3);
            Blank();
            Text(botStrings(this.lang).editBot)
              .fontSize(scaledFont(12.5, this.store.textSizeIndex))
              .fontWeight(FontWeight.Medium)
              .fontColor(this.palette.primaryInk)
              .opacity(this.store.isHostConnected(this.hostId) ? 1 : 0.45)
              .onClick((): void => {
                if (this.store.isHostConnected(this.hostId)) this.openManageAccess('editor');
              });
          }
          .width('100%')
          .padding({ left: 20, right: 20, top: 14, bottom: 6 });

          Column({ space: 8 }) {
            Row({ space: 8 }) {
              Stack({ alignContent: Alignment.Center }) {
                YuyuIcon({ icon: 'shield-check', iconSize: 15, tint: this.ceilingColor() });
              }
              .width(28)
              .height(28)
              .borderRadius(8)
              .backgroundColor(this.ceilingBg());

              Column({ space: 1.5 }) {
                Text(botPermissionTitle(this.capInfo().level, this.lang))
                  .fontSize(scaledFont(14, this.store.textSizeIndex))
                  .fontWeight(FontWeight.Medium)
                  .fontColor(this.palette.ink);
                Text(botPermissionDetail(this.capInfo().level, this.lang))
                  .fontSize(scaledFont(12, this.store.textSizeIndex))
                  .fontColor(this.palette.ink3);
              }
              .layoutWeight(1)
              .alignItems(HorizontalAlign.Start);
            }
            .width('100%');

            Flex({ wrap: FlexWrap.Wrap }) {
              Row() {
                BotMiniTag({
                  text: this.capInfo().webAllowed ? botStrings(this.lang).webAccessOn : botStrings(this.lang).webAccessOff,
                  palette: this.palette,
                  textSizeIndex: this.store.textSizeIndex,
                });
              }.margin({ right: 6, bottom: 6 });
              if (this.capInfo().maxConcurrent !== null) {
                Row() {
                  BotMiniTag({
                    text: this.lang === 'zh-CN'
                      ? `最多 ${this.capInfo().maxConcurrent} 并发`
                      : `Max ${this.capInfo().maxConcurrent} concurrent`,
                    palette: this.palette,
                    textSizeIndex: this.store.textSizeIndex,
                  });
                }.margin({ right: 6, bottom: 6 });
              }
              if (this.capInfo().maxDaily !== null) {
                Row() {
                  BotMiniTag({
                    text: this.lang === 'zh-CN'
                      ? `今日 ${this.capInfo().todayCount}/${this.capInfo().maxDaily}`
                      : `${this.capInfo().todayCount}/${this.capInfo().maxDaily} today`,
                    palette: this.palette,
                    textSizeIndex: this.store.textSizeIndex,
                  });
                }.margin({ right: 6, bottom: 6 });
              }
              if (this.capInfo().timeLimitMinutes !== null) {
                Row() {
                  BotMiniTag({
                    text: this.lang === 'zh-CN'
                      ? `限时 ${this.capInfo().timeLimitMinutes} 分钟`
                      : `${this.capInfo().timeLimitMinutes}m limit`,
                    palette: this.palette,
                    textSizeIndex: this.store.textSizeIndex,
                  });
                }.margin({ bottom: 6 });
              }
            }
            .width('100%');

            Text(botStrings(this.lang).approvalsStayInKettu)
              .fontSize(scaledFont(11.5, this.store.textSizeIndex))
              .fontColor(this.palette.faint);
          }
          .width('calc(100% - 32vp)')
          .alignItems(HorizontalAlign.Start)
          .padding(14)
          .backgroundColor(this.palette.card)
          .borderRadius(18)
          .border({ width: 0.5, color: this.palette.line })
          .margin({ left: 16, right: 16 });

          // Section 3: Task & instructions
          Text(botStrings(this.lang).task)
            .fontSize(scaledFont(12.5, this.store.textSizeIndex))
            .fontWeight(FontWeight.Medium)
            .fontColor(this.palette.ink3)
            .padding({ left: 20, right: 20, top: 14, bottom: 6 })
            .width('100%');

          Column({ space: 0 }) {
            Column({ space: 4 }) {
              Text(botStrings(this.lang).taskTitleOptional)
                .fontSize(scaledFont(11.5, this.store.textSizeIndex))
                .fontWeight(FontWeight.Medium)
                .fontColor(this.palette.ink3);
              TextInput({ placeholder: botStrings(this.lang).taskTitlePlaceholder, text: this.taskTitle })
                .fontSize(scaledFont(14.5, this.store.textSizeIndex))
                .fontColor(this.palette.ink)
                .placeholderColor(this.palette.faint)
                .backgroundColor(Color.Transparent)
                .padding({ left: 2, right: 2, top: 2, bottom: 2 })
                .onChange((v: string): void => { this.taskTitle = v; });
            }
            .width('100%')
            .alignItems(HorizontalAlign.Start)
            .padding({ left: 14, right: 14, top: 10, bottom: 10 });

            Divider().color(this.palette.lineSubtle).strokeWidth(0.5).margin({ left: 14 });

            Column({ space: 4 }) {
              Text(botStrings(this.lang).instructions)
                .fontSize(scaledFont(11.5, this.store.textSizeIndex))
                .fontWeight(FontWeight.Medium)
                .fontColor(this.palette.ink3);
              TextArea({ placeholder: botStrings(this.lang).instructionsPlaceholder, text: this.taskPrompt })
                .fontSize(scaledFont(14.5, this.store.textSizeIndex))
                .fontColor(this.palette.ink)
                .placeholderColor(this.palette.faint)
                .backgroundColor(Color.Transparent)
                .padding({ left: 2, right: 2, top: 4, bottom: 4 })
                .constraintSize({ minHeight: 72, maxHeight: 160 })
                .onChange((v: string): void => { this.taskPrompt = v; });
            }
            .width('100%')
            .alignItems(HorizontalAlign.Start)
            .padding({ left: 14, right: 14, top: 10, bottom: 10 });
          }
          .width('calc(100% - 32vp)')
          .backgroundColor(this.palette.card)
          .borderRadius(18)
          .border({ width: 0.5, color: this.palette.line })
          .margin({ left: 16, right: 16 });

          // Section 4: Options
          Text(botStrings(this.lang).options)
            .fontSize(scaledFont(12.5, this.store.textSizeIndex))
            .fontWeight(FontWeight.Medium)
            .fontColor(this.palette.ink3)
            .padding({ left: 20, right: 20, top: 14, bottom: 6 })
            .width('100%');

          Column({ space: 0 }) {
            Flex({ alignItems: ItemAlign.Center, space: { main: LengthMetrics.vp(8) } }) {
              Text(botStrings(this.lang).agentAndModel)
                .fontSize(scaledFont(14.5, this.store.textSizeIndex))
                .fontColor(this.palette.ink)
                .flexGrow(1)
                .flexShrink(0);
              ModelNameLine({
                agentName: this.customModel.length > 0 ? this.pickedAgentName() : '',
                words: this.selectionWords(),
                note: this.customAgentId.length > 0 ? '' : (this.lang === 'zh-CN' ? 'Bot 默认' : 'Bot default'),
                textSize: scaledFont(13.5, this.store.textSizeIndex),
                nameColor: this.palette.ink2,
                originColor: this.palette.ink3,
              }).flexShrink(1);
              YuyuIcon({ icon: 'chevron-right', iconSize: 12, tint: this.palette.faint }).flexShrink(0);
            }
            .width('100%')
            .constraintSize({ minHeight: 48 })
            .padding({ left: 14, right: 14, top: 11, bottom: 11 })
            .bindMenu(this.AgentPickerMenu);

            Divider().color(this.palette.lineSubtle).strokeWidth(0.5).margin({ left: 14 });

            Row({ space: 12 }) {
              Column({ space: 2 }) {
                Text(botStrings(this.lang).isolateWorktree)
                  .fontSize(scaledFont(14.5, this.store.textSizeIndex))
                  .fontColor(this.palette.ink);
                Text(botStrings(this.lang).isolateWorktreeBody)
                  .fontSize(scaledFont(11.5, this.store.textSizeIndex))
                  .fontColor(this.palette.ink3);
              }
              .layoutWeight(1)
              .alignItems(HorizontalAlign.Start);

              Toggle({ type: ToggleType.Switch, isOn: this.useWorktree })
                .selectedColor(this.palette.switchOn)
                .onChange((isOn: boolean): void => { this.useWorktree = isOn; });
            }
            .width('100%')
            .padding({ left: 14, right: 14, top: 11, bottom: 11 });
          }
          .width('calc(100% - 32vp)')
          .backgroundColor(this.palette.card)
          .borderRadius(18)
          .border({ width: 0.5, color: this.palette.line })
          .margin({ left: 16, right: 16 });

          if (this.errorMessage.length > 0) {
            Column({ space: 8 }) {
              Row({ space: 7 }) {
                YuyuIcon({ icon: 'alert', iconSize: 14, tint: this.palette.dangerStrong });
                Text(this.errorMessage)
                  .fontSize(scaledFont(12.5, this.store.textSizeIndex))
                  .fontColor(this.palette.danger)
                  .layoutWeight(1);
              }
              Text(this.retrying || this.submitting ? '...' : botStrings(this.lang).retry)
                .fontSize(scaledFont(12.5, this.store.textSizeIndex))
                .fontWeight(FontWeight.Medium)
                .fontColor(this.palette.ink)
                .padding({ left: 10, right: 10, top: 6, bottom: 6 })
                .backgroundColor(this.palette.card)
                .borderRadius(9)
                .onClick((): void => {
                  if (this.failedRequest !== undefined) void this.retryRequest(this.failedRequest);
                  else if (this.queuedOfflineRequest !== undefined) void this.retryRequest(this.queuedOfflineRequest);
                  else if (this.canSubmit()) void this.submit();
                });
            }
            .width('calc(100% - 32vp)')
            .alignItems(HorizontalAlign.Start)
            .padding({ left: 13, right: 13, top: 11, bottom: 11 })
            .backgroundColor(this.palette.dangerTint)
            .borderRadius(15)
            .border({ width: 0.75, color: this.palette.dangerBorder })
            .margin({ left: 16, right: 16, top: 14 });
          }
        }
        .padding({ bottom: 24 });
      }
      .layoutWeight(1)
      .align(Alignment.Top)
      .scrollBar(BarState.Off)
      .enabled(!this.submitting);
    }
  }

  build() {
    Stack({ alignContent: Alignment.Bottom }) {
      Column({ space: 0 }) {
        // Header
        Row({ space: 11 }) {
          BotAvatarView({
            avatar: this.liveBot().avatar,
            avatarSize: 38,
            status: this.liveBot().needsYouCount > 0 ? 'needs_you' : this.liveBot().status,
            fallbackName: this.liveBot().name,
            ground: this.palette.desk,
            botHostId: this.hostId,
            botId: this.liveBot().id,
            botUpdatedAt: this.liveBot().updatedAt,
            customImageUrl: this.store.botAvatarUrl(this.hostId, this.liveBot().id),
            palette: this.palette,
            isDark: this.isDark,
            interactive: true,
            reduceMotion: this.store.reduceMotion,
          });

          Column({ space: 1.5 }) {
            Text(botStrings(this.lang).quickDispatch)
              .fontSize(scaledFont(17, this.store.textSizeIndex))
              .fontWeight(FontWeight.Medium)
              .fontColor(this.palette.ink);
            Text(`${this.liveBot().name}${this.liveBot().handle.length > 0 ? ` · @${this.liveBot().handle}` : ''} · ${this.homeHostName()}`)
              .fontSize(scaledFont(12.5, this.store.textSizeIndex))
              .fontColor(this.palette.ink3)
              .maxLines(1)
              .textOverflow({ overflow: TextOverflow.Ellipsis });
          }
          .layoutWeight(1)
          .alignItems(HorizontalAlign.Start);

          Stack({ alignContent: Alignment.Center }) {
            YuyuIcon({ icon: 'close', iconSize: 16, tint: this.palette.ink2 });
          }
          .width(32)
          .height(32)
          .borderRadius(16)
          .backgroundColor(this.palette.subtle)
          .responseRegion({ x: -8, y: -8, width: 48, height: 48 })
          .accessibilityRole(AccessibilityRoleType.BUTTON)
          .accessibilityText(this.lang === 'zh-CN' ? '关闭' : 'Close')
          .onClick((): void => {
            this.closed = true;
            this.onClose();
          });
        }
        .width('100%')
        .padding({ left: 20, right: 16, top: 16, bottom: 12 });

        this.DispatchContent();
        Divider().color(this.palette.line).strokeWidth(0.5);
        Column() {
          if (this.reviewing) {
            YuyuButton({
              text: this.retrying ? '...' : (this.lang === 'zh-CN' ? '再次核对' : 'Check again'),
              palette: this.palette,
              textSizeIndex: this.store.textSizeIndex,
              enabledState: !this.retrying && this.attempt !== undefined && this.current(this.attempt!),
              onTap: (): void => { void this.checkDispatch(); },
            });
          } else if (this.queuedOfflineRequest !== undefined) {
            YuyuButton({
              text: botStrings(this.lang).done,
              palette: this.palette,
              textSizeIndex: this.store.textSizeIndex,
              onTap: (): void => this.onClose(),
            });
          } else {
            YuyuButton({
              text: this.submitting ? '...' : (this.targetIsOffline()
                ? botStrings(this.lang).queueOffline
                : botStrings(this.lang).dispatchWorkSession),
              icon: this.targetIsOffline() ? 'clock' : 'bolt',
              palette: this.palette,
              textSizeIndex: this.store.textSizeIndex,
              enabledState: this.canSubmit(),
              onTap: (): void => { void this.submit(); },
            });
          }
        }
        .width('100%')
        .padding({ left: 16, right: 16, top: 12, bottom: 18 });

        // Separate zero-size sheet anchors: ArkUI overwrites earlier .bindSheet() calls on the same node.
        Column().width(0).height(0).hitTestBehavior(HitTestMode.None)
          .bindSheet($$this.projectsSheetOpen, this.ProjectsSheetBuilder, {
            height: SheetSize.LARGE, dragBar: true, showClose: false, backgroundColor: this.palette.desk,
          });
        Column().width(0).height(0).hitTestBehavior(HitTestMode.None)
          .bindSheet($$this.editorSheetOpen, this.EditorSheetBuilder, {
            height: SheetSize.LARGE, dragBar: true, showClose: false, backgroundColor: this.palette.desk,
          });
      }
      .width('100%')
      .height('100%')
      .backgroundColor(this.palette.desk);

      ToastOverlay({
        palette: this.palette,
        textSizeIndex: this.store.textSizeIndex,
        bottomOffset: 84,
        language: this.lang,
      });
    }
    .width('100%')
    .height('100%');
  }
}
