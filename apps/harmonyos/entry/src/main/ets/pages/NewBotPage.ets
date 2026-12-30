// Push-style NewBotPage creation wizard — 1:1 port of Kettu for iOS NewBotPage.swift (PRs #130, #142):
// - Top bar: Back button, "New Bot" title, trailing "Examples" menu (3 BOT_EXAMPLE_SPECS templates).
// - Identity card: Tappable BotAvatarView (BotAvatarPickerSheet), Name + auto-derived @handle + summary.
// - Home computer + Agent / Model / Effort (respecting noLevels) + Default chat level.
// - Initial Resources (BotAddResourceSheet) + ROLE.md instructions.
// - Supports NewBotPrefill (from bot_change "Edit first"): after creating, confirms the pending
//   bot_change entry via answerBotChange(..., 'confirm', undefined, created.id) and navigates to BotPage.

import { showAppAlert } from '../state/AppAlert';
import { LengthMetrics } from '@kit.ArkUI';
import {
  BOT_DEFAULT_CHAT_LEVEL,
  BOT_EXAMPLE_SPECS,
  BOT_GRANT_LEVELS,
  botGrantDisplayLabel,
  botGrantId,
  botGrantIsFullAccess,
  defaultBotAvatar,
  isDefaultChoice,
  isPairedBotHomeHost,
  mergeBotGrants,
  partitionGrantsForHomeSwitch,
  reconcileNewBotAgent,
  reconcileNewBotHome,
  resolveBotChangeOriginAnswer,
  isValidBotHandle,
  modelNameOnly,
  sanitizeBotHandleInput,
  shouldSetCreatedBotAsPersonal,
  slugifyBotHandle,
  standardBotLimits,
  uniqueBotHandle,
  visibleInlineText,
} from '@yuyu/kit';
import type {
  BotAvatar,
  BotDraft,
  BotExampleSpec,
  BotGrant,
  BotGrantLevel,
  BotLimits,
  BotView,
  ConfigChoice,
  HostSummary,
  NewBotHostChoice,
  ModelWords,
  NamedModelChoice,
} from '@yuyu/kit';
import type { AppStore } from '../state/AppStore';
import { friendlyErrorWords } from '../state/ErrorWords';
import type { AgentStartOptions, LiveAgent } from '../state/LiveSessions';
import type { ThemePalette } from '../theme/Palette';
import { withAlpha } from '../theme/PullColors';
import type { AppLanguage, YuyuStrings } from '../theme/Strings';
import { botStrings } from '../theme/BotStrings';
import {
  botExampleTitle,
  botV2Strings,
  grantLevelShort,
} from '../theme/BotV2Strings';
import { checkBotProjects, NewBotProposal } from '../yuyu/YuyuNewBotProposal';
import type { ProposalPrefill } from '../yuyu/YuyuNewBotProposal';
import { MONO_FONT_FAMILY, scaledFont } from '../theme/Typography';
import { yuyuBotExampleDescription, yuyuBotExampleRoleMarkdown } from '../yuyu/YuyuBotExamples';
import { botActionErrorWords, botCreationRefused } from '../yuyu/YuyuBotRefusalText';
import { personalAgentCopy } from '../yuyu/YuyuPersonalAgentText';
import {
  botCreationUnknown,
  fullAccessVerifyPrompt,
  proposalErrorText,
  proposalNotMarkedText,
  homeComputerSwitchedText,
  reconfirmFullAccessGrantMessage,
  reconfirmFullChatLevelMessage,
  sshExecutionAction,
  sshExecutionMessage,
  sshExecutionTarget,
  sshServerChangedText,
} from '../yuyu/YuyuNewBotText';
import { securityLock } from '../state/SecurityLockStore';
import { finishInBackground } from '../state/BackgroundWork';
import { BotAddResourceSheet } from '../components/BotAddResourceSheet';
import { BotAvatarPickerSheet } from '../components/BotAvatarPickerSheet';
import { BotAvatarView } from '../components/BotAvatarView';
import { BotMiniTag } from '../components/BotBadges';
import { BotGrantLevelPill, BotSshLevelPill } from '../components/BotV2Parts';
import { ChoiceMenu } from '../components/ChoiceMenu';
import type { ChoiceMenuItem } from '../components/ChoiceMenu';
import { YuyuIcon } from '../components/YuyuIcon';
import { TurnDots } from '../components/TurnDots';
import { BOTTOM_INSET_KEY } from '../entryability/EntryAbility';
import { BackArrow } from '../components/BackStep';
import { ModelMenuItem, ModelNameLine } from '../components/ComposerParts';

@Component
export struct NewBotPage {
  @ObjectLink @Watch('onStoreChanged') store: AppStore;
  @Prop initialHostId: string = '';
  @Prop prefill: ProposalPrefill | null = null;
  @Prop setAsPersonal: boolean = false;
  @Prop palette: ThemePalette;
  @Prop strings: YuyuStrings;
  @Prop isDark: boolean = false;
  @Prop topInset: number = 0;
  @StorageProp(BOTTOM_INSET_KEY) bottomInset: number = 0;

  onBack: () => void = () => {};
  onCreated: (hostId: string, botId: string) => void = () => {};

  @State step: 'pick' | 'form' = 'pick';
  @State hostId: string = '';
  @State name: string = '';
  @State handle: string = '';
  @State handleEditedManually: boolean = false;
  @State description: string = '';
  @State avatar: BotAvatar = defaultBotAvatar();
  @State agentId: string = '';
  @State model: string = '';
  @State effort: string = '';
  @State chatLevel: BotGrantLevel = BOT_DEFAULT_CHAT_LEVEL;
  @State grants: BotGrant[] = [];
  @State roleMarkdown: string = '';
  @State limits: BotLimits = standardBotLimits();

  @State avatarPickerOpen: boolean = false;
  @State addResourceOpen: boolean = false;
  @State creating: boolean = false;
  @State createError: string = '';
  @State creationUncertain: boolean = false;
  @State homeSwitchedNotice: string = '';
  private created: boolean = false;
  private autoDerivedHandle: string = '';
  private lastKnownHostName: string = '';
  private originHostId: string = '';
  private draftVersion: number = 0;
  private confirmedFor: string = '';
  private verifiedFullGrantIds: Set<string> = new Set<string>();
  private verifiedFullChatLevel: boolean = false;
  private verifiedSsh: Map<string, string> = new Map<string, string>();
  private pendingFullGrants: BotGrant[] = [];
  private pendingFullChatLevel: boolean = false;
  private closed: boolean = false;
  @State fullConfirmDialogOpen: boolean = false;

  aboutToAppear(): void {
    this.originHostId = this.initialHostId;
    if (this.prefill !== null) {
      this.step = 'form';
      this.name = this.prefill.name;
      this.handle = this.prefill.handle;
      this.handleEditedManually = this.prefill.handle.length > 0;
      this.description = this.prefill.description;
      this.avatar = this.prefill.avatar;
      this.agentId = this.prefill.agentId;
      this.model = this.prefill.model ?? '';
      this.effort = this.prefill.effort ?? '';
      this.grants = this.prefill.grants.slice();
      this.roleMarkdown = this.prefill.roleMarkdown;
      this.limits = {
        maxConcurrent: this.prefill.limits.maxConcurrent,
        maxDaily: this.prefill.limits.maxDaily,
        timeLimitMinutes: this.prefill.limits.timeLimitMinutes,
        maxUnattendedRounds: this.prefill.limits.maxUnattendedRounds,
      };
      this.chatLevel = this.prefill.chatLevel ?? BOT_DEFAULT_CHAT_LEVEL;
    }

    this.reconcileSelection(true);
    if (this.hostId.length > 0) {
      void this.store.refreshAgentOptions(this.hostId);
      void this.store.refreshBotTargets(this.hostId);
    }
  }

  aboutToDisappear(): void {
    this.closed = true;
    this.fullConfirmDialogOpen = false;
  }

  private onStoreChanged(): void {
    this.reconcileSelection(false);
    this.syncAutoHandle();
  }

  private hostChoices(): NewBotHostChoice[] {
    return this.store.hosts.filter(isPairedBotHomeHost).map((h: HostSummary): NewBotHostChoice => ({
      id: h.id,
      name: h.name,
      online: this.store.isHostConnected(h.id),
    }));
  }

  private reconcileSelection(initial: boolean): void {
    const prevHostId = this.hostId;
    const res = reconcileNewBotHome(
      this.hostId,
      this.lastKnownHostName,
      initial ? this.initialHostId : '',
      this.hostChoices(),
    );
    this.hostId = res.hostId;
    this.lastKnownHostName = res.hostName;
    if (res.switched) {
      if (res.notice !== null) {
        this.homeSwitchedNotice = homeComputerSwitchedText(this.lang(), res.notice.fromName, res.notice.toName);
      }
      this.model = '';
      this.effort = '';
      this.handleHomeComputerSwitched();
      if (res.hostId.length > 0 && res.hostId !== prevHostId) {
        void this.store.refreshAgentOptions(res.hostId);
        void this.store.refreshBotTargets(res.hostId);
      }
    }
    this.reconcileAgent();
    this.syncAutoHandle();
  }

  private reconcileAgent(): void {
    if (this.hostId.length === 0) return;
    const available = this.hostAgents().map((a: LiveAgent): string => a.id);
    const preferred = this.store.defaultStartAgentForHost(this.hostId)?.id ?? '';
    const next = reconcileNewBotAgent(this.agentId, preferred, available);
    this.agentId = next.agentId;
    if (next.changed) {
      this.model = '';
      this.effort = '';
    }
  }

  private selectHomeHost(h: HostSummary): void {
    if (this.creating || !isPairedBotHomeHost(this.store.hostById(h.id)) || !this.store.isHostConnected(h.id)) return;
    const previous = this.hostId;
    this.homeSwitchedNotice = '';
    this.hostId = h.id;
    this.lastKnownHostName = h.name;
    if (previous !== h.id) {
      this.model = '';
      this.effort = '';
      this.handleHomeComputerSwitched();
      this.reconcileAgent();
      this.syncAutoHandle();
      void this.store.refreshAgentOptions(h.id);
      void this.store.refreshBotTargets(h.id);
    }
  }

  private takenHandlesOnHost(): string[] {
    const list = this.store.bots ?? [];
    const handles: string[] = [];
    for (let i = 0; i < list.length; i++) {
      const bot = list[i];
      if (bot.hostId === this.hostId && bot.handle !== undefined && bot.handle.length > 0) {
        handles.push(bot.handle);
      }
    }
    return handles;
  }

  private autoHandleFor(name: string): string {
    if (name.trim().length === 0) return '';
    return uniqueBotHandle(slugifyBotHandle(name), this.takenHandlesOnHost());
  }

  private syncAutoHandle(): void {
    if (this.handleEditedManually) return;
    if (this.handle.length > 0 && this.handle !== this.autoDerivedHandle) return;
    const next = this.autoHandleFor(this.name);
    this.autoDerivedHandle = next;
    if (next !== this.handle) {
      this.handle = next;
    }
  }

  private draftHandle(): string {
    if (this.handle.length > 0 && (this.handleEditedManually || this.handle !== this.autoDerivedHandle)) {
      return sanitizeBotHandleInput(this.handle);
    }
    return this.autoHandleFor(this.name);
  }

  private approvalIdentity(): string {
    return JSON.stringify([String(this.draftVersion), this.name.trim(), this.draftHandle(), this.agentId,
      this.roleMarkdown, this.hostId, this.homeHostDisplayName(this.hostId), this.store.hostPairingKey(this.hostId),
      String(this.store.hostConnectionGeneration(this.hostId)), String(securityLock.lockCount)]);
  }

  private resetApprovals(): void {
    this.confirmedFor = '';
    this.verifiedFullGrantIds.clear();
    this.verifiedSsh.clear();
    this.verifiedFullChatLevel = false;
  }

  private syncApprovals(): string {
    const identity = this.approvalIdentity();
    if (identity !== this.confirmedFor) {
      this.resetApprovals();
      this.confirmedFor = identity;
    }
    return identity;
  }

  private startDraft(): void {
    this.draftVersion++;
    this.resetApprovals();
    this.pendingFullChatLevel = false;
    this.pendingFullGrants = [];
  }

  private handleHomeComputerSwitched(): void {
    this.addResourceOpen = false;
    this.resetApprovals();
    const split = partitionGrantsForHomeSwitch(this.grants, this.pendingFullGrants);
    this.grants = split.keptGrants;
    this.pendingFullGrants = split.reconfirmLocalFullGrants;
    if (this.chatLevel === 'full') {
      this.chatLevel = BOT_DEFAULT_CHAT_LEVEL;
      this.pendingFullChatLevel = true;
    }
    this.presentNextFullAccessConfirm();
  }

  private chooseChatLevel(level: BotGrantLevel): void {
    if (this.closed || this.creating || this.fullConfirmDialogOpen || level === this.chatLevel) return;
    this.verifiedFullChatLevel = false;
    if (level !== 'full') {
      this.chatLevel = level;
      return;
    }
    this.pendingFullChatLevel = true;
    this.presentNextFullAccessConfirm();
  }

  private dismissPendingFullChatLevel(): void {
    this.pendingFullChatLevel = false;
    this.finishFullAccessConfirm();
  }

  private fromProposal(): boolean {
    return this.prefill !== null && (this.prefill.sourceSessionId !== undefined || this.prefill.sourceEntryId !== undefined);
  }

  private async confirmPendingFullChatLevel(expectedHostId: string): Promise<void> {
    const identity = this.syncApprovals();
    const before = this.chatLevel;
    this.pendingFullChatLevel = false;
    try {
      // An edited proposal verifies Allow and Full access together just before creation.
      const ok = this.fromProposal() || await securityLock.confirmRoutineFullAccess(fullAccessVerifyPrompt(this.lang()));
      if (ok && !this.closed && this.hostId === expectedHostId && this.chatLevel === before &&
        this.store.isHostConnected(expectedHostId) && !securityLock.isLocked && identity === this.approvalIdentity()) {
        this.chatLevel = 'full';
        this.verifiedFullChatLevel = true;
      }
    } finally {
      this.finishFullAccessConfirm();
    }
  }

  private dismissPendingFullGrant(): void {
    this.pendingFullGrants = this.pendingFullGrants.slice(1);
    this.finishFullAccessConfirm();
  }

  private async confirmPendingFullGrant(target: BotGrant, expectedHostId: string): Promise<void> {
    const identity = this.syncApprovals();
    const key = this.sshKey(target);
    this.pendingFullGrants = this.pendingFullGrants.slice(1);
    try {
      const ok = this.fromProposal() || await securityLock.confirmRoutineFullAccess(fullAccessVerifyPrompt(this.lang()));
      if (ok && !this.closed && this.hostId === expectedHostId && this.store.isHostConnected(expectedHostId) &&
        !securityLock.isLocked && identity === this.approvalIdentity() && key === this.sshKey(target)) {
        this.grants = mergeBotGrants(this.grants, [target]);
        this.verifiedFullGrantIds.add(botGrantId(target));
        if (key !== undefined) this.verifiedSsh.set(botGrantId(target), key);
      }
    } finally {
      this.finishFullAccessConfirm();
    }
  }

  private sshKey(grant: BotGrant): string | undefined {
    if (grant.kind !== 'ssh') return undefined;
    return sshExecutionTarget(grant, this.store.sshServersForHost(this.hostId))?.key;
  }

  private finishFullAccessConfirm(): void {
    this.fullConfirmDialogOpen = false;
    this.presentNextFullAccessConfirm();
  }

  private presentNextFullAccessConfirm(): void {
    if (this.closed || this.fullConfirmDialogOpen) return;
    const s = botV2Strings(this.lang());
    const expectedHostId = this.hostId;
    const bot = this.name;
    const home = this.homeHostDisplayName(expectedHostId);
    const identity = this.approvalIdentity();
    const current = (): boolean => !this.closed && !securityLock.isLocked &&
      this.store.isHostConnected(expectedHostId) && identity === this.approvalIdentity();
    if (this.pendingFullChatLevel) {
      this.fullConfirmDialogOpen = true;
      showAppAlert(this.getUIContext(), {
        title: s.fullAccessConfirmTitle,
        message: reconfirmFullChatLevelMessage(this.lang(), bot, home),
        cancel: (): void => this.dismissPendingFullChatLevel(),
        primaryButton: {
          value: s.cancel,
          action: (): void => this.dismissPendingFullChatLevel(),
        },
        secondaryButton: {
          value: s.grantFullAccessAction,
          fontColor: this.palette.dangerStrong,
          action: (): void => {
            if (!current()) this.dismissPendingFullChatLevel();
            else void this.confirmPendingFullChatLevel(expectedHostId);
          },
        },
      }, (): boolean => !this.closed && this.pendingFullChatLevel, (): void => this.finishFullAccessConfirm());
      return;
    }
    if (this.pendingFullGrants.length === 0) return;
    const target = this.pendingFullGrants[0];
    this.fullConfirmDialogOpen = true;
    const ssh = target.kind === 'ssh' ? sshExecutionTarget(target, this.store.sshServersForHost(expectedHostId)) : undefined;
    if (target.kind === 'ssh' && ssh === undefined) {
      // Keep the unverified selection editable while the server list is unavailable.
      this.verifiedFullGrantIds.delete(botGrantId(target));
      this.verifiedSsh.delete(botGrantId(target));
      this.grants = mergeBotGrants([target], this.grants);
      this.createError = sshServerChangedText(this.lang());
      this.dismissPendingFullGrant();
      return;
    }
    showAppAlert(this.getUIContext(), {
      title: ssh !== undefined ? s.sshLevelLabel : s.fullAccessConfirmTitle,
      message: ssh !== undefined ? sshExecutionMessage(this.lang(), bot, home, [ssh.label]) :
        reconfirmFullAccessGrantMessage(this.lang(), bot, this.grantLabel(target)),
      cancel: (): void => this.dismissPendingFullGrant(),
      primaryButton: {
        value: s.cancel,
        action: (): void => this.dismissPendingFullGrant(),
      },
      secondaryButton: {
        value: ssh !== undefined ? sshExecutionAction(this.lang()) : s.grantFullAccessAction,
        fontColor: this.palette.dangerStrong,
        action: (): void => {
          if (!current() || ssh?.key !== this.sshKey(target)) this.dismissPendingFullGrant();
          else void this.confirmPendingFullGrant(target, expectedHostId);
        },
      },
    }, (): boolean => !this.closed && this.pendingFullGrants[0] === target,
      (): void => this.finishFullAccessConfirm());
  }

  private lang(): AppLanguage {
    return this.strings.language;
  }

  private onlineHosts(): HostSummary[] {
    return this.store.hosts.filter((h: HostSummary): boolean => isPairedBotHomeHost(h) && this.store.isHostConnected(h.id));
  }

  private hostAgents(): LiveAgent[] {
    return this.store.hostAgentsByHost[this.hostId] ?? [];
  }

  private applyExample(spec: BotExampleSpec): void {
    this.startDraft();
    this.name = botExampleTitle(spec.id, this.lang());
    this.handle = uniqueBotHandle(spec.defaultHandle, this.takenHandlesOnHost());
    this.autoDerivedHandle = '';
    this.handleEditedManually = true;
    this.description = yuyuBotExampleDescription(spec.id, this.lang());
    this.avatar = spec.avatar;
    this.chatLevel = spec.defaultChatLevel;
    this.limits = {
      maxConcurrent: spec.limits.maxConcurrent,
      maxDaily: spec.limits.maxDaily,
      timeLimitMinutes: spec.limits.timeLimitMinutes,
      maxUnattendedRounds: spec.limits.maxUnattendedRounds,
    };
    this.roleMarkdown = yuyuBotExampleRoleMarkdown(spec.id, this.lang());
    this.step = 'form';
  }

  private startBlank(): void {
    this.startDraft();
    this.name = '';
    this.handle = '';
    this.autoDerivedHandle = '';
    this.handleEditedManually = false;
    this.description = '';
    this.avatar = defaultBotAvatar();
    this.chatLevel = BOT_DEFAULT_CHAT_LEVEL;
    this.limits = standardBotLimits();
    this.roleMarkdown = '';
    this.step = 'form';
  }

  private agentOpt(): AgentStartOptions | undefined {
    return (this.store.agentOptionsByHost[this.hostId] ?? [])
      .find((o: AgentStartOptions): boolean => o.agentId === this.agentId);
  }

  private modelChoices(): ConfigChoice[] {
    return this.store.selectableModelChoices(this.hostId, this.agentId, this.model);
  }

  private effortChoices(): ConfigChoice[] {
    const opt = this.agentOpt();
    const modelOpt = opt?.config.find((c): boolean => c.category === 'model');
    const defaultModel = typeof modelOpt?.value === 'string' ? modelOpt.value : undefined;
    const activeModel = this.model.length > 0 ? this.model : defaultModel;
    const choices = this.store.selectableEffortOption(this.hostId, this.agentId, activeModel)?.choices ?? [];
    return choices.filter((c: ConfigChoice): boolean => !isDefaultChoice(c));
  }

  private currentModelWords(): ModelWords {
    if (this.model.length === 0) return modelNameOnly(botV2Strings(this.lang()).agentDefault);
    return this.store.modelWordsFor(this.hostId, this.agentId, this.model);
  }

  private currentEffortLabel(): string {
    if (this.effort.length === 0) return botV2Strings(this.lang()).agentDefault;
    return this.store.formatEffortChoiceLabel(this.hostId, this.agentId, this.model, this.effort) ?? this.effort;
  }

  private canCreate(): boolean {
    return !this.closed && !this.created && !this.creating && !this.creationUncertain && !this.fullConfirmDialogOpen &&
      this.hostId.length > 0 && isPairedBotHomeHost(this.store.hostById(this.hostId)) &&
      this.store.isHostConnected(this.hostId) &&
      this.name.trim().length > 0 &&
      isValidBotHandle(this.draftHandle()) &&
      this.agentId.length > 0;
  }

  private hasUnverifiedFullAccess(): boolean {
    return this.grants.some((g: BotGrant): boolean =>
      botGrantIsFullAccess(g) && !this.verifiedFullGrantIds.has(botGrantId(g)),
    );
  }

  private async submitCreate(): Promise<void> {
    if (!this.canCreate()) return;
    const identity = this.syncApprovals();
    const missingServer = (): boolean => this.grants.some((grant: BotGrant): boolean =>
      grant.kind === 'ssh' && grant.level === 'exec' && this.sshKey(grant) === undefined);
    if (missingServer()) {
      const grants = JSON.stringify(this.grants);
      this.creating = true;
      try {
        await this.store.refreshSshServers(this.hostId);
      } finally {
        this.creating = false;
      }
      if (!this.canCreate() || securityLock.isLocked || identity !== this.approvalIdentity() ||
        grants !== JSON.stringify(this.grants)) return;
      if (missingServer()) {
        this.createError = sshServerChangedText(this.lang());
        return;
      }
    }
    this.createError = '';
    if (this.chatLevel === 'full' && !this.verifiedFullChatLevel) {
      this.chatLevel = BOT_DEFAULT_CHAT_LEVEL;
      this.pendingFullChatLevel = true;
    }
    const unconfirmed = this.grants.filter((g: BotGrant): boolean => g.kind === 'ssh' && g.level === 'exec' &&
      (!this.verifiedSsh.has(botGrantId(g)) || this.verifiedSsh.get(botGrantId(g)) !== this.sshKey(g)));
    if (unconfirmed.length > 0 || this.pendingFullChatLevel) {
      this.pendingFullGrants = unconfirmed;
      this.grants = this.grants.filter((g: BotGrant): boolean => !unconfirmed.includes(g));
      this.presentNextFullAccessConfirm();
      return;
    }
    const targetHostId = this.hostId;
    const locks = securityLock.lockCount;
    const targetHostName = this.store.hostById(targetHostId)?.name;
    const originHostId = this.originHostId;
    const prefill = this.prefill;
    const store = this.store;
    const proposal = prefill !== null && this.fromProposal()
      ? new NewBotProposal(store, prefill, originHostId) : undefined;
    const setAsPersonal = this.setAsPersonal;
    const trimmedName = this.name.trim();
    const needsAuth = this.hasUnverifiedFullAccess();
    const draft: BotDraft = {
      name: trimmedName,
      handle: this.draftHandle(),
      description: this.description.trim(),
      avatar: this.avatar,
      agentId: this.agentId,
      model: this.model.length > 0 ? this.model : undefined,
      effort: this.effort.length > 0 && this.effortChoices().length > 0 ? this.effort : undefined,
      grants: this.grants.slice(),
      limits: {
        maxConcurrent: this.limits.maxConcurrent,
        maxDaily: this.limits.maxDaily,
        timeLimitMinutes: this.limits.timeLimitMinutes,
        maxUnattendedRounds: this.limits.maxUnattendedRounds,
      },
      roleMarkdown: this.roleMarkdown,
      chatLevel: this.chatLevel,
    };
    const grantsKey = JSON.stringify(draft.grants);
    let submitted = false;
    this.creating = true;
    try {
      const home = store.botWriteGuard(targetHostId);
      const stillOwned = (): boolean => home() && !securityLock.isLocked && securityLock.lockCount === locks;
      if (proposal !== undefined) {
        const full = draft.chatLevel === 'full' || draft.grants?.some(botGrantIsFullAccess) === true;
        if (!await store.mayApproveBotChange(full, true)) return;
      } else if (needsAuth && !await securityLock.confirmRoutineFullAccess(fullAccessVerifyPrompt(this.lang()))) {
        return;
      }
      if (this.closed || this.hostId !== targetHostId || !stillOwned()) return;
      const exec = this.grants.filter((g: BotGrant): boolean => g.kind === 'ssh' && g.level === 'exec');
      if (exec.length > 0) {
        const vault = await store.getSshVault(targetHostId);
        if (exec.some((g: BotGrant): boolean =>
          sshExecutionTarget(g, vault.servers)?.key !== this.verifiedSsh.get(botGrantId(g)))) {
          this.createError = sshServerChangedText(this.lang());
          return;
        }
      }
      const projectError = await checkBotProjects(store, targetHostId, draft.grants ?? [], this.lang());
      if (projectError) {
        this.createError = projectError;
        return;
      }
      let answerOrigin = false;
      if (proposal !== undefined) {
        try {
          const action = await proposal.check();
          if (action === 'block') {
            this.createError = proposalErrorText(this.lang(), false);
            return;
          }
          answerOrigin = action === 'createAndAnswer';
        } catch {
          this.createError = proposalErrorText(this.lang(), true);
          return;
        }
      }
      const current = (): boolean => !this.closed && stillOwned() &&
        this.hostId === targetHostId && isPairedBotHomeHost(store.hostById(targetHostId)) &&
        identity === this.approvalIdentity() && this.chatLevel === draft.chatLevel &&
        exec.every((g: BotGrant): boolean => this.sshKey(g) === this.verifiedSsh.get(botGrantId(g))) &&
        JSON.stringify(this.grants) === grantsKey && proposal?.currentAction() !== 'block';
      if (!current()) return;
      submitted = true;
      const created: BotView = await store.createBot(targetHostId, draft, current);
      this.created = true;
      if (shouldSetCreatedBotAsPersonal(setAsPersonal, store.hostSupportsPersonalAgent(targetHostId))) {
        const failed = personalAgentCopy(this.lang()).personalSetupSetPersonalFailed;
        void finishInBackground(async (): Promise<void> => {
          if (!stillOwned()) {
            store.showToast(failed, '', undefined, 'alert');
            return;
          }
          await store.setPersonalBot(targetHostId, created.id, undefined, stillOwned);
        }).catch((): void => { store.showToast(failed, '', undefined, 'alert'); });
      }
      if (proposal?.unreachable && stillOwned()) {
        store.showToast(proposalNotMarkedText(this.lang()));
      } else if (answerOrigin && proposal !== undefined && stillOwned()) {
        const answer = resolveBotChangeOriginAnswer(
          proposal.sessionId, proposal.entryId, originHostId, targetHostId, created.id,
        );
        if (answer !== null) {
          void finishInBackground(async (): Promise<void> => {
            if (!stillOwned() || await proposal.check() !== 'createAndAnswer' || !stillOwned()) {
              if (proposal.unreachable && stillOwned()) store.showToast(proposalNotMarkedText(this.lang()));
              return;
            }
            await store.answerBotChange(answer.sessionId, answer.entryId, answer.decision, undefined,
              answer.createdBotId, undefined, undefined, (): boolean => stillOwned() && proposal.currentAction() === 'createAndAnswer');
          }).catch((): void => { /* The Bot already exists even if the card has expired. */ });
        }
      }
      if (!this.closed) this.onCreated(targetHostId, created.id);
    } catch (error) {
      if (submitted && !this.created && !botCreationRefused(error as Error)) {
        this.creationUncertain = true;
        this.createError = botCreationUnknown(this.lang(), trimmedName, targetHostName || targetHostId);
        store.showToast(this.createError, '', undefined, 'alert');
        return;
      }
      this.createError = setAsPersonal
        ? botActionErrorWords(error as Error, trimmedName, personalAgentCopy(this.lang()).jobActionFailed,
          this.lang(), targetHostName)
        : friendlyErrorWords(error, this.lang());
    } finally {
      this.creating = false;
    }
  }

  @Builder
  private ExamplesMenu() {
    Menu() {
      ForEach(BOT_EXAMPLE_SPECS, (spec: BotExampleSpec) => {
        MenuItem({ content: botExampleTitle(spec.id, this.lang()) })
          .onClick((): void => this.applyExample(spec));
      }, (s: BotExampleSpec): string => s.id);
    }
  }

  private hostMenuItems(): ChoiceMenuItem[] {
    return this.onlineHosts().map((h: HostSummary): ChoiceMenuItem => ({
      key: `nh-${h.id}`,
      label: visibleInlineText(h.name),
      selected: this.hostId === h.id,
      action: (): void => {
        if (this.store.isHostConnected(h.id)) this.selectHomeHost(h);
      },
    }));
  }

  private homeHostDisplayName(hostId: string): string {
    return visibleInlineText(this.store.hostById(hostId)?.name ?? hostId);
  }

  @Builder
  private HostMenu() {
    ChoiceMenu({ items: this.hostMenuItems(), lang: this.lang() });
  }

  private agentMenuItems(): ChoiceMenuItem[] {
    return this.hostAgents().map((a: LiveAgent): ChoiceMenuItem => ({
      key: `na-${a.id}`,
      label: visibleInlineText(a.name),
      selected: this.agentId === a.id,
      action: (): void => {
        if (this.creating || !this.hostAgents().some((agent: LiveAgent): boolean => agent.id === a.id)) return;
        this.agentId = a.id;
        this.model = '';
        this.effort = '';
      },
    }));
  }

  @Builder
  private AgentMenu() {
    ChoiceMenu({ items: this.agentMenuItems(), lang: this.lang() });
  }

  @Builder
  private ModelMenu() {
    Menu() {
      MenuItem(ModelMenuItem('', modelNameOnly(botV2Strings(this.lang()).agentDefault),
        this.model.length === 0, this.palette))
        .onClick((): void => {
          this.model = '';
          this.effort = '';
        });
      ForEach(this.store.startModelWords(this.hostId, this.agentId), (c: NamedModelChoice) => {
        MenuItem(ModelMenuItem('', c.words, this.model === c.value, this.palette))
          .onClick((): void => {
            this.model = c.value;
            const nextEffort = this.store.selectableEffortOption(this.hostId, this.agentId, c.value);
            if (
              this.effort.length > 0 &&
              (nextEffort === undefined ||
                !nextEffort.choices.some((ch: ConfigChoice): boolean => ch.value === this.effort))
            ) {
              this.effort = '';
            }
          });
      }, (c: NamedModelChoice): string => `nm-${c.value}`);
    }
  }

  private effortMenuItems(): ChoiceMenuItem[] {
    const items: ChoiceMenuItem[] = [{
      key: 'ne-default',
      label: botV2Strings(this.lang()).agentDefault,
      selected: this.effort.length === 0,
      action: (): void => { this.effort = ''; },
    }];
    const choices = this.effortChoices();
    for (let i = 0; i < choices.length; i++) {
      const c = choices[i];
      items.push({
        key: `ne-${c.value}`,
        label: c.name,
        selected: this.effort === c.value,
        action: (): void => { this.effort = c.value; },
      });
    }
    return items;
  }

  @Builder
  private EffortMenu() {
    ChoiceMenu({ items: this.effortMenuItems(), lang: this.lang() });
  }

  private grantLabel(g: BotGrant): string {
    return botGrantDisplayLabel(g, this.store, this.hostId, this.lang(), botV2Strings(this.lang()).wholeComputer);
  }

  @Builder
  private ResourceSheet(expectedHostId: string) {
    BotAddResourceSheet({
      store: this.store,
      hostId: expectedHostId,
      existingGrants: this.grants,
      palette: this.palette,
      lang: this.lang(),
      onDismiss: (): void => {
        if (this.hostId === expectedHostId) this.addResourceOpen = false;
      },
      onAddGrants: (added: BotGrant[]): void => {
        if (!this.addResourceOpen || this.hostId !== expectedHostId || this.closed || this.creating ||
          this.fullConfirmDialogOpen || !this.store.isHostConnected(expectedHostId)) return;
        const exec = added.filter((g: BotGrant): boolean => g.kind === 'ssh' && g.level === 'exec');
        this.grants = mergeBotGrants(this.grants, added.filter((g: BotGrant): boolean => !exec.includes(g)));
        if (exec.length > 0) {
          this.pendingFullGrants = exec;
          this.presentNextFullAccessConfirm();
        }
      },
    });
  }

  build() {
    Stack({ alignContent: Alignment.Bottom }) {
      Column({ space: 0 }) {
        // Top bar
        Row({ space: 10 }) {
          if (this.step === 'form' && this.prefill === null && !this.creationUncertain) {
            Row({ space: 4 }) {
              BackArrow({ iconSize: 16, tint: this.palette.ink, onBack: (): void => { this.step = 'pick'; } });
              Text(botV2Strings(this.lang()).templatesBackLabel)
                .fontSize(scaledFont(13.5, this.store.textSizeIndex))
                .fontWeight(FontWeight.Medium)
                .fontColor(this.palette.ink);
            }
            .height(36)
            .padding({ left: 10, right: 12 })
            .backgroundColor(this.palette.card)
            .borderRadius(18)
            .border({ width: 0.5, color: this.palette.line })
            .onClick((): void => { this.step = 'pick'; });
          } else {
            Button() {
              BackArrow({ iconSize: 19, tint: this.palette.ink, onBack: (): void => this.onBack() });
            }
            .type(ButtonType.Circle)
            .width(38)
            .height(38)
            .backgroundColor(this.palette.card)
            .border({ width: 0.5, color: this.palette.line })
            .responseRegion({ x: -5, y: -5, width: 48, height: 48 })
            .accessibilityGroup(true)
            .accessibilityRole(AccessibilityRoleType.BUTTON)
            .accessibilityText(this.strings.back)
            .onClick((): void => this.onBack());
          }

          Text(botStrings(this.lang()).newBot)
            .fontSize(scaledFont(16.5, this.store.textSizeIndex))
            .fontWeight(FontWeight.Medium)
            .fontColor(this.palette.ink)
            .layoutWeight(1);

          if (this.step === 'form') {
            Button({ type: ButtonType.Normal }) {
              Row({ space: 5 }) {
                if (this.creating) {
                  TurnDots({ phase: 'chase', color: this.palette.primaryInk, dotGridSize: 12, reduceMotion: this.store.reduceMotion });
                }
                Text(botStrings(this.lang()).createAction)
                  .fontSize(scaledFont(13.5, this.store.textSizeIndex))
                  .fontWeight(FontWeight.Medium)
                  .fontColor(this.palette.primaryInk);
              }
            }
            .height(34)
            .padding({ left: 14, right: 14 })
            .backgroundColor(this.palette.primaryBg)
            .borderRadius(999)
            .enabled(this.canCreate())
            .opacity(this.canCreate() ? 1 : 0.45)
            .onClick((): void => { void this.submitCreate(); });
          }
        }
        .width('100%')
        .padding({ left: 14, right: 14, top: Math.max(10, this.topInset + 6), bottom: 8 })
        .alignItems(VerticalAlign.Center);

        if (this.step === 'pick') {
          // Step 1: Lives on + 3 Template cards + Start blank
          List({ space: 10 }) {
            ListItem() {
              Row({ space: 8 }) {
                YuyuIcon({ icon: 'computer', iconSize: 16, tint: this.palette.ink2 });
                Text(botV2Strings(this.lang()).livesOn)
                  .fontSize(scaledFont(14, this.store.textSizeIndex))
                  .fontColor(this.palette.ink)
                  .layoutWeight(1);
                Text(this.homeHostDisplayName(this.hostId))
                  .fontSize(scaledFont(13.5, this.store.textSizeIndex))
                  .fontColor(this.palette.ink3)
                  .textAlign(TextAlign.End)
                  .maxLines(1)
                  .textOverflow({ overflow: TextOverflow.Ellipsis })
                  .layoutWeight(1);
                YuyuIcon({ icon: 'chevron-down', iconSize: 12, tint: this.palette.faint });
              }
              .width('100%')
              .padding({ left: 14, right: 14, top: 13, bottom: 13 })
              .backgroundColor(this.palette.card)
              .borderRadius(15)
              .border({ width: 0.5, color: this.palette.line })
              .enabled(!this.creating)
              .bindMenu(this.HostMenu);
            }

            if (this.hostId.length > 0 && !this.store.isHostConnected(this.hostId)) {
              ListItem() {
                Row({ space: 8 }) {
                  YuyuIcon({ icon: 'alert', iconSize: 15, tint: this.palette.ink3 });
                  Text(botV2Strings(this.lang()).hostOfflineTitle.replace(
                    '{host}',
                    this.homeHostDisplayName(this.hostId),
                  ))
                    .fontSize(scaledFont(12.5, this.store.textSizeIndex))
                    .fontColor(this.palette.ink3)
                    .layoutWeight(1);
                }
                .width('100%')
                .padding(12)
                .backgroundColor(this.palette.card)
                .borderRadius(12)
                .border({ width: 0.5, color: this.palette.line });
              }
            }

            if (this.homeSwitchedNotice.length > 0) {
              ListItem() {
                Row({ space: 8 }) {
                  YuyuIcon({ icon: 'alert', iconSize: 15, tint: this.palette.warning });
                  Text(this.homeSwitchedNotice)
                    .fontSize(scaledFont(12.5, this.store.textSizeIndex))
                    .fontColor(this.palette.ink)
                    .layoutWeight(1);
                }
                .width('100%')
                .padding(12)
                .backgroundColor(this.palette.warningTint)
                .borderRadius(12)
                .border({ width: 0.5, color: withAlpha(this.palette.warning, 0.3) });
              }
            }

            ListItem() {
              Text(botStrings(this.lang()).startFromTemplate)
                .fontSize(scaledFont(12.5, this.store.textSizeIndex))
                .fontWeight(FontWeight.Medium)
                .fontColor(this.palette.ink3)
                .padding({ left: 4, top: 4 });
            }

            ForEach(BOT_EXAMPLE_SPECS, (spec: BotExampleSpec) => {
              ListItem() {
                Row({ space: 12 }) {
                  BotAvatarView({
                    avatar: spec.avatar,
                    avatarSize: 44,
                    fallbackName: botExampleTitle(spec.id, this.lang()),
                    palette: this.palette,
                    isDark: this.isDark,
                    quiet: true,
                    reduceMotion: this.store.reduceMotion,
                  });
                  Column({ space: 4 }) {
                    Text(botExampleTitle(spec.id, this.lang()))
                      .fontSize(scaledFont(15, this.store.textSizeIndex))
                      .fontWeight(FontWeight.Medium)
                      .fontColor(this.palette.ink);
                    Text(yuyuBotExampleDescription(spec.id, this.lang()))
                      .fontSize(scaledFont(12.5, this.store.textSizeIndex))
                      .fontColor(this.palette.ink3)
                      .maxLines(2)
                      .textOverflow({ overflow: TextOverflow.Ellipsis });
                    Row({ space: 6 }) {
                      BotMiniTag({
                        text: grantLevelShort(spec.defaultChatLevel, this.lang()),
                        palette: this.palette,
                        textSizeIndex: this.store.textSizeIndex,
                      });
                      BotMiniTag({
                        text: `@${spec.defaultHandle}`,
                        palette: this.palette,
                        textSizeIndex: this.store.textSizeIndex,
                      });
                    }
                    .margin({ top: 2 });
                  }
                  .layoutWeight(1)
                  .alignItems(HorizontalAlign.Start);

                  YuyuIcon({ icon: 'chevron-right', iconSize: 12, tint: this.palette.faint });
                }
                .width('100%')
                .padding(14)
                .backgroundColor(this.palette.card)
                .borderRadius(15)
                .border({ width: 0.5, color: this.palette.line })
                .alignItems(VerticalAlign.Center)
                .onClick((): void => this.applyExample(spec));
              }
            }, (spec: BotExampleSpec): string => `tpl-${spec.id}`);

            ListItem() {
              Button({ type: ButtonType.Normal }) {
                Row({ space: 6 }) {
                  YuyuIcon({ icon: 'plus', iconSize: 15, tint: this.palette.ink });
                  Text(botV2Strings(this.lang()).startBlankAction)
                    .fontSize(scaledFont(14.5, this.store.textSizeIndex))
                    .fontWeight(FontWeight.Medium)
                    .fontColor(this.palette.ink);
                }
              }
              .width('100%')
              .height(46)
              .backgroundColor(this.palette.card)
              .border({ width: 0.5, color: this.palette.line })
              .borderRadius(14)
              .margin({ top: 4 })
              .onClick((): void => this.startBlank());
            }

            ListItem() { Column().height(28 + this.bottomInset); }
          }
          .layoutWeight(1)
          .width('100%')
          .padding({ left: 14, right: 14 })
          .scrollBar(BarState.Off)
          .edgeEffect(EdgeEffect.Spring);
        } else {
        List({ space: 10 }) {
          // Identity card
          ListItem() {
            Column({ space: 12 }) {
              Row({ space: 14 }) {
                Stack({ alignContent: Alignment.BottomEnd }) {
                  BotAvatarView({
                    avatar: this.avatar,
                    avatarSize: 58,
                    fallbackName: this.name || 'Bot',
                    palette: this.palette,
                    isDark: this.isDark,
                    quiet: true,
                    reduceMotion: this.store.reduceMotion,
                  });
                  Stack({ alignContent: Alignment.Center }) {
                    YuyuIcon({ icon: 'edit', iconSize: 11, tint: this.palette.onFill });
                  }
                  .width(22)
                  .height(22)
                  .borderRadius(11)
                  .backgroundColor(this.palette.control);
                }
                .onClick((): void => { this.avatarPickerOpen = true; });

                Column({ space: 6 }) {
                  TextInput({ text: this.name, placeholder: botStrings(this.lang()).namePlaceholder })
                    .placeholderColor(this.palette.faint)
                    .fontSize(scaledFont(15, this.store.textSizeIndex))
                    .fontWeight(FontWeight.Medium)
                    .fontColor(this.palette.ink)
                    .backgroundColor(this.palette.subtle)
                    .borderRadius(10)
                    .constraintSize({ minHeight: 40 })
                    .padding({ left: 10, right: 10, top: 6, bottom: 6 })
                    .onChange((v: string): void => {
                      this.name = v;
                      this.syncAutoHandle();
                    });

                  Row({ space: 4 }) {
                    Text('@')
                      .fontSize(scaledFont(13.5, this.store.textSizeIndex))
                      .fontColor(this.palette.ink3);
                    TextInput({ text: this.handle, placeholder: 'handle' })
                      .placeholderColor(this.palette.faint)
                      .fontSize(scaledFont(13.5, this.store.textSizeIndex))
                      .fontFamily(MONO_FONT_FAMILY)
                      .fontColor(this.palette.ink)
                      .backgroundColor(Color.Transparent)
                      .layoutWeight(1)
                      .constraintSize({ minHeight: 38 })
                      .padding({ top: 6, bottom: 6 })
                      .onChange((v: string): void => {
                        const next = sanitizeBotHandleInput(v);
                        if (next === this.handle) return;
                        this.handle = next;
                        this.autoDerivedHandle = '';
                        this.handleEditedManually = true;
                      });
                  }
                  .width('100%')
                  .padding({ left: 10, right: 10 })
                  .backgroundColor(this.palette.subtle)
                  .borderRadius(10);
                }
                .layoutWeight(1);
              }
              .width('100%')
              .alignItems(VerticalAlign.Center);

              TextInput({ text: this.description, placeholder: botStrings(this.lang()).oneLineRolePlaceholder })
                .placeholderColor(this.palette.faint)
                .fontSize(scaledFont(14, this.store.textSizeIndex))
                .fontColor(this.palette.ink)
                .backgroundColor(this.palette.subtle)
                .borderRadius(10)
                .height(40)
                .onChange((v: string): void => { this.description = v; });
            }
            .width('100%')
            .padding(14)
            .backgroundColor(this.palette.card)
            .borderRadius(15)
            .border({ width: 0.5, color: this.palette.line });
          }

          // Home computer + Agent / Model / Effort
          ListItem() {
            Column({ space: 0 }) {
              Row({ space: 8 }) {
                Text(botV2Strings(this.lang()).homeComputerLabel)
                  .fontSize(scaledFont(14, this.store.textSizeIndex))
                  .fontColor(this.palette.ink)
                  .layoutWeight(1);
                Text(this.homeHostDisplayName(this.hostId))
                  .fontSize(scaledFont(13.5, this.store.textSizeIndex))
                  .fontColor(this.palette.ink3)
                  .textAlign(TextAlign.End)
                  .maxLines(1)
                  .textOverflow({ overflow: TextOverflow.Ellipsis })
                  .layoutWeight(1);
                YuyuIcon({ icon: 'chevron-down', iconSize: 12, tint: this.palette.faint });
              }
              .width('100%')
              .padding({ left: 14, right: 14, top: 13, bottom: 13 })
              .enabled(!this.creating)
              .bindMenu(this.HostMenu);

              Divider().color(this.palette.lineSubtle).strokeWidth(0.5).margin({ left: 14 });

              Row({ space: 8 }) {
                Text(botV2Strings(this.lang()).agentLabel)
                  .fontSize(scaledFont(14, this.store.textSizeIndex))
                  .fontColor(this.palette.ink);
                Text(this.store.agentNameForHost(this.hostId, this.agentId))
                  .fontSize(scaledFont(13.5, this.store.textSizeIndex))
                  .fontColor(this.palette.ink3)
                  .textAlign(TextAlign.End)
                  .maxLines(1)
                  .textOverflow({ overflow: TextOverflow.Ellipsis })
                  .layoutWeight(1);
                YuyuIcon({ icon: 'chevron-down', iconSize: 12, tint: this.palette.faint });
              }
              .width('100%')
              .padding({ left: 14, right: 14, top: 13, bottom: 13 })
              .bindMenu(this.AgentMenu);

              if (this.modelChoices().length > 0) {
                Divider().color(this.palette.lineSubtle).strokeWidth(0.5).margin({ left: 14 });
                Flex({ alignItems: ItemAlign.Center, space: { main: LengthMetrics.vp(8) } }) {
                  Text(botV2Strings(this.lang()).modelLabel)
                    .fontSize(scaledFont(14, this.store.textSizeIndex))
                    .fontColor(this.palette.ink)
                    .flexGrow(1)
                    .flexShrink(0);
                  ModelNameLine({
                    words: this.currentModelWords(),
                    textSize: scaledFont(13.5, this.store.textSizeIndex),
                    nameColor: this.palette.ink2,
                    originColor: this.palette.ink3,
                  }).flexShrink(1);
                  YuyuIcon({ icon: 'chevron-down', iconSize: 12, tint: this.palette.faint }).flexShrink(0);
                }
                .width('100%')
                .padding({ left: 14, right: 14, top: 13, bottom: 13 })
                .bindMenu(this.ModelMenu);
              }

              if (this.effortChoices().length > 0) {
                Divider().color(this.palette.lineSubtle).strokeWidth(0.5).margin({ left: 14 });
                Row({ space: 8 }) {
                  Text(botV2Strings(this.lang()).effortLabel)
                    .fontSize(scaledFont(14, this.store.textSizeIndex))
                    .fontColor(this.palette.ink);
                  Text(this.currentEffortLabel())
                    .fontSize(scaledFont(13.5, this.store.textSizeIndex))
                    .fontColor(this.palette.ink3)
                    .textAlign(TextAlign.End)
                    .maxLines(1)
                    .textOverflow({ overflow: TextOverflow.Ellipsis })
                    .layoutWeight(1);
                  YuyuIcon({ icon: 'chevron-down', iconSize: 12, tint: this.palette.faint });
                }
                .width('100%')
                .padding({ left: 14, right: 14, top: 13, bottom: 13 })
                .bindMenu(this.EffortMenu);
              }
            }
            .width('100%')
            .backgroundColor(this.palette.card)
            .borderRadius(15)
            .border({ width: 0.5, color: this.palette.line });
          }

          if (this.hostId.length > 0 && !this.store.isHostConnected(this.hostId)) {
            ListItem() {
              Row({ space: 8 }) {
                YuyuIcon({ icon: 'alert', iconSize: 15, tint: this.palette.ink3 });
                Text(botV2Strings(this.lang()).hostOfflineTitle.replace(
                  '{host}',
                  this.homeHostDisplayName(this.hostId),
                ))
                  .fontSize(scaledFont(12.5, this.store.textSizeIndex))
                  .fontColor(this.palette.ink3)
                  .layoutWeight(1);
              }
              .width('100%')
              .padding(12)
              .backgroundColor(this.palette.card)
              .borderRadius(12)
              .border({ width: 0.5, color: this.palette.line });
            }
          }

          if (this.homeSwitchedNotice.length > 0) {
            ListItem() {
              Row({ space: 8 }) {
                YuyuIcon({ icon: 'alert', iconSize: 15, tint: this.palette.warning });
                Text(this.homeSwitchedNotice)
                  .fontSize(scaledFont(12.5, this.store.textSizeIndex))
                  .fontColor(this.palette.ink)
                  .layoutWeight(1);
              }
              .width('100%')
              .padding(12)
              .backgroundColor(this.palette.warningTint)
              .borderRadius(12)
              .border({ width: 0.5, color: withAlpha(this.palette.warning, 0.3) });
            }
          }

          ListItem() {
            Column({ space: 8 }) {
              Text(botV2Strings(this.lang()).defaultChatLevel)
                .fontSize(scaledFont(13.5, this.store.textSizeIndex))
                .fontColor(this.palette.ink)
                .width('100%');
              Row({ space: 6 }) {
                ForEach(BOT_GRANT_LEVELS, (level: BotGrantLevel) => {
                  Text(grantLevelShort(level, this.lang()))
                    .layoutWeight(1)
                    .textAlign(TextAlign.Center)
                    .fontSize(scaledFont(12, this.store.textSizeIndex))
                    .fontColor(this.chatLevel === level
                      ? (level === 'full' ? this.palette.dangerStrong : this.palette.primaryInk) : this.palette.ink2)
                    .backgroundColor(this.chatLevel === level
                      ? (level === 'full' ? this.palette.dangerTint : this.palette.primaryBg) : this.palette.subtle)
                    .padding({ top: 7, bottom: 7 })
                    .borderRadius(9)
                    .accessibilitySelected(this.chatLevel === level)
                    .enabled(!this.creating && this.store.isHostConnected(this.hostId))
                    .onClick((): void => this.chooseChatLevel(level));
                }, (level: BotGrantLevel): string => `chat-${level}-${this.chatLevel === level}`);
              }
              .width('100%');
            }
            .width('100%')
            .padding(14)
            .backgroundColor(this.palette.card)
            .borderRadius(15)
            .border({ width: 0.5, color: this.palette.line });
          }

          // Initial resources
          ListItem() {
            Column({ space: 8 }) {
              Row() {
                Text(botV2Strings(this.lang()).resources)
                  .fontSize(scaledFont(14, this.store.textSizeIndex))
                  .fontWeight(FontWeight.Medium)
                  .fontColor(this.palette.ink)
                  .layoutWeight(1);
                Row({ space: 4 }) {
                  YuyuIcon({ icon: 'plus', iconSize: 13, tint: this.palette.control });
                  Text(botV2Strings(this.lang()).addAction)
                    .fontSize(scaledFont(13, this.store.textSizeIndex))
                    .fontWeight(FontWeight.Medium)
                    .fontColor(this.palette.control);
                }
                .onClick((): void => { this.addResourceOpen = true; });
              }
              .width('100%');

              if (this.grants.length === 0) {
                Text(botV2Strings(this.lang()).newBotResourcesOptional)
                  .fontSize(scaledFont(12.5, this.store.textSizeIndex))
                  .fontColor(this.palette.ink3)
                  .width('100%');
              } else {
                ForEach(this.grants, (g: BotGrant) => {
                  Row({ space: 8 }) {
                    YuyuIcon({
                      icon: g.kind === 'mcp_tool'
                        ? 'mcp'
                        : (g.kind === 'ssh' ? 'terminal' : (g.kind === 'computer' ? 'computer' : 'folder')),
                      iconSize: 14,
                      tint: this.palette.ink2,
                    });
                    Text(this.grantLabel(g))
                      .fontSize(scaledFont(13.5, this.store.textSizeIndex))
                      .fontColor(this.palette.ink)
                      .wordBreak(WordBreak.BREAK_ALL)
                      .layoutWeight(1);
                    if (g.kind === 'mcp_tool') {
                      Text(botV2Strings(this.lang()).alwaysAllowedBadge)
                        .fontSize(scaledFont(10.5, this.store.textSizeIndex))
                        .fontWeight(FontWeight.Medium)
                        .fontColor(this.palette.ink2)
                        .padding({ left: 6, right: 6, top: 2, bottom: 2 })
                        .backgroundColor(this.palette.subtle)
                        .borderRadius(999);
                    } else if (g.kind === 'ssh') {
                      BotSshLevelPill({
                        level: g.level,
                        palette: this.palette,
                        lang: this.lang(),
                        textSizeIndex: this.store.textSizeIndex,
                      });
                    } else {
                      BotGrantLevelPill({
                        level: g.level,
                        palette: this.palette,
                        lang: this.lang(),
                        textSizeIndex: this.store.textSizeIndex,
                      });
                    }
                    Stack({ alignContent: Alignment.Center }) {
                      YuyuIcon({ icon: 'close', iconSize: 12, tint: this.palette.ink3 })
                        .accessibilityLevel('no-hide-descendants');
                    }
                    .width(28)
                    .height(28)
                    .responseRegion({ x: -10, y: -10, width: 48, height: 48 })
                    .accessibilityRole(AccessibilityRoleType.BUTTON)
                    .accessibilityText(this.strings.nsClose)
                    .onClick((): void => {
                      const gid = botGrantId(g);
                      this.verifiedFullGrantIds.delete(gid);
                      this.verifiedSsh.delete(gid);
                      this.grants = this.grants.filter((x: BotGrant): boolean => botGrantId(x) !== gid);
                    });
                  }
                  .width('100%')
                  .padding({ top: 4, bottom: 4 });
                }, (g: BotGrant): string => `ng-${botGrantId(g)}`);
              }
            }
            .width('100%')
            .padding(14)
            .backgroundColor(this.palette.card)
            .borderRadius(15)
            .border({ width: 0.5, color: this.palette.line });
          }

          // ROLE.md
          ListItem() {
            Column({ space: 6 }) {
              Text('ROLE.md')
                .fontSize(scaledFont(12, this.store.textSizeIndex))
                .fontFamily(MONO_FONT_FAMILY)
                .fontWeight(FontWeight.Medium)
                .fontColor(this.palette.ink3);
              TextArea({ text: this.roleMarkdown, placeholder: botV2Strings(this.lang()).roleMarkdownPlaceholder })
                .placeholderColor(this.palette.faint)
                .fontSize(scaledFont(13.5, this.store.textSizeIndex))
                .fontColor(this.palette.ink)
                .backgroundColor(this.palette.subtle)
                .borderRadius(11)
                .constraintSize({ minHeight: 110, maxHeight: 220 })
                .onChange((v: string): void => { this.roleMarkdown = v; });
            }
            .width('100%')
            .alignItems(HorizontalAlign.Start)
            .padding(14)
            .backgroundColor(this.palette.card)
            .borderRadius(15)
            .border({ width: 0.5, color: this.palette.line });
          }

          if (this.createError.length > 0) {
            ListItem() {
              Text(this.createError)
                .fontSize(scaledFont(12.5, this.store.textSizeIndex))
                .fontColor(this.palette.danger)
                .padding(12)
                .width('100%')
                .backgroundColor(this.palette.dangerTint)
                .borderRadius(12);
            }
          }

          ListItem() {
            Button({ type: ButtonType.Normal }) {
              Row({ space: 6 }) {
                if (this.creating) {
                  TurnDots({ phase: 'chase', color: this.palette.primaryInk, dotGridSize: 13, reduceMotion: this.store.reduceMotion });
                }
                Text(botStrings(this.lang()).createAction)
                  .fontSize(scaledFont(15, this.store.textSizeIndex))
                  .fontWeight(FontWeight.Medium)
                  .fontColor(this.palette.primaryInk);
              }
            }
            .width('100%')
            .height(46)
            .backgroundColor(this.palette.primaryBg)
            .borderRadius(14)
            .enabled(this.canCreate())
            .opacity(this.canCreate() ? 1 : 0.45)
            .onClick((): void => { void this.submitCreate(); });
          }

          ListItem() { Column().height(28 + this.bottomInset); }
        }
        .layoutWeight(1)
        .width('100%')
        .padding({ left: 14, right: 14 })
        .scrollBar(BarState.Off)
        .edgeEffect(EdgeEffect.Spring);
        }
      }
      .width('100%')
      .height('100%')
      .enabled(!this.creating);

      if (this.avatarPickerOpen) {
        BotAvatarPickerSheet({
          store: this.store,
          hostId: this.hostId,
          botId: '',
          botName: this.name || 'Bot',
          initialAvatar: this.avatar,
          palette: this.palette,
          lang: this.lang(),
          isDark: this.isDark,
          onDismiss: (): void => { this.avatarPickerOpen = false; },
          onPickAvatar: (av: BotAvatar): void => { this.avatar = av; },
          onPhotoUploaded: (): void => {},
        });
      }

      if (this.addResourceOpen && this.hostId.length > 0) {
        this.ResourceSheet(this.hostId);
      }
    }
    .width('100%')
    .height('100%')
    .backgroundColor(this.palette.desk);
  }
}
