// Single-Page 8-Section Bot Settings — 1:1 port of Kettu for iOS BotSettingsView.swift (PR #222):
// - Identity card (52vp avatar + edit badge, Name @handle · on <Host>, summary -> Edit identity sheet).
// - Pinned horizontal 8-chip quick-jump bar (Role · Model · Access · Who can call it · Notifications ·
//   Limits · Computer · Pause or delete) synced with a single scrollable List.
// - Preserves ALL PR #120 capabilities: persistent Default chat level, pending grantAsks, place/SSH grants
//   preserving MCP tool grants, Bot-scoped MCP tool grants with Revoke, flexible webhook auth modes,
//   channel entries, routines, Private mode & handoff collaboration rules/exceptions, notifications,
//   guardrails & limits, Move home computer, Export .zip, Reset default chat, and BotDeleteSheet.

import { showAppAlert } from '../state/AppAlert';
import { securityLock } from '../state/SecurityLockStore';
import {
  fullAccessVerifyPrompt,
  reconfirmFullChatLevelMessage,
  sshExecutionAction,
  sshExecutionMessage,
  sshExecutionTarget,
  sshServerChangedText,
} from '../yuyu/YuyuNewBotText';
import { common } from '@kit.AbilityKit';
import {
  allBotChats,
  BOT_DEFAULT_CHAT_LEVEL,
  BOT_GRANT_LEVELS,
  BOT_MOVE_KEEPS_CHATS_FEATURE,
  BOT_ROUTING_MAX_SPECIALTIES,
  BOT_ROUTING_SPECIALTY_CHARS,
  BOT_SSH_GRANT_LEVELS,
  botChannelConnectionFor,
  botChannelEffectiveMode,
  botChannelTitle,
  botGrantDisplayLabel,
  botGrantId,
  botGrantIsFullAccess,
  botGrantKey,
  botGrantWithLevel,
  botGrantWithSshLevel,
  botMemoryScope,
  botSpaceTotalFileCount,
  buildRoutingProfileForAutoRouteToggle,
  buildRoutingProfileForSpecialtiesSave,
  effectiveAcceptAutoRoute,
  effectiveBotGrants,
  isBotDefaultChat,
  isBotMcpToolGrant,
  isDefaultChoice,
  mcpToolGrantsOf,
  MEMORY_DRAFT_BODY_CHARS,
  MEMORY_DRAFT_DESCRIPTION_CHARS,
  MEMORY_DRAFT_TITLE_CHARS,
  mergeBotGrants,
  normalizeBotSettingsTab,
  parseMarkdown,
  preservingMcpToolGrants,
  removeBotMcpToolGrant,
  sanitizeBotHandleInput,
  standardBotCollab,
  standardBotNotify,
} from '@yuyu/kit';
import type {
  BotAvatar,
  BotChanges,
  BotChannelView,
  BotChat,
  BotCollab,
  BotGrant,
  BotGrantAsk,
  BotGrantLevel,
  BotGrantMcpTool,
  BotHandoffView,
  BotLimits,
  BotMemoryProposal,
  BotNotify,
  BotRoutingMode,
  BotRoutingProfile,
  BotSshGrantLevel,
  BotView,
  BotWebhook,
  BotWebhookAuthMode,
  BotWebhookSecretResult,
  ConfigChoice,
  HostSummary,
  MemoryDraft,
  Routine,
} from '@yuyu/kit';
import type { AppStore } from '../state/AppStore';
import { botHandoffState } from '../state/BotHelpers';
import type { AgentStartOptions, LiveAgent } from '../state/LiveSessions';
import type { ThemePalette } from '../theme/Palette';
import type { AppLanguage, YuyuStrings } from '../theme/Strings';
import { botStrings } from '../theme/BotStrings';
import { routineCopy } from '../theme/RoutineStrings';
import {
  botChatDisplayTitle,
  botV2Strings,
  byteSizeText,
  grantLevelShort,
  grantLevelTitle,
  relativeTimeText,
  sshLevelTitle,
  webhookAuthModeBadge,
} from '../theme/BotV2Strings';
import type { BotPanelTab, BotSettingsTab } from '../theme/BotV2Strings';
import { MONO_FONT_FAMILY, scaledFont } from '../theme/Typography';
import { BotAddResourceSheet } from '../components/BotAddResourceSheet';
import { BotAvatarPickerSheet } from '../components/BotAvatarPickerSheet';
import { BotAvatarView } from '../components/BotAvatarView';
import { BotPluginIconTile, botHasDeliveryRules } from '../components/BotBadges';
import { BotDeleteSheet } from '../components/BotDeleteSheet';
import {
  BotGrantLevelPill,
  BotSshLevelPill,
  saveBotExportZip,
} from '../components/BotV2Parts';
import { botRemovalSummary, botRemovalTitle } from '../yuyu/YuyuBotRemovalText';
import { YuyuIcon } from '../components/YuyuIcon';
import { HostSwitch } from '../components/HostSwitch';
import { MarkdownText } from '../components/MarkdownText';
import { TurnDots } from '../components/TurnDots';
import { movedBotChatsText } from '../yuyu/YuyuBotMoveText';
import { botActionErrorWords } from '../yuyu/YuyuBotRefusalText';
import { personalAgentCopy, YuyuPersonalAgentCopy } from '../yuyu/YuyuPersonalAgentText';
import { BotNewWebhookSheet, BotWebhookSecretSheet } from './BotWebhookDetailPage';
import { BOTTOM_INSET_KEY } from '../entryability/EntryAbility';
import { BackArrow, BackStep } from '../components/BackStep';
import { Scrim } from '../components/Scrim';

type BotLimitField = 'concurrent' | 'daily' | 'time' | 'rounds';
type BotSettingsSectionKey =
  | 'role'
  | 'model'
  | 'access'
  | 'whoCanCall'
  | 'notifications'
  | 'limits'
  | 'computer'
  | 'pauseOrDelete';

const SETTINGS_SECTION_KEYS: BotSettingsSectionKey[] = [
  'role',
  'model',
  'access',
  'whoCanCall',
  'notifications',
  'limits',
  'computer',
  'pauseOrDelete',
];

const CONCURRENT_LIMIT_CHOICES: number[] = [1, 2, 3, 4, 5, 6, 8, 10];
const DAILY_LIMIT_CHOICES: number[] = [10, 20, 50, 100, 200, 500];
const TIME_LIMIT_CHOICES: number[] = [15, 30, 60, 120, 240];
const UNATTENDED_ROUND_CHOICES: number[] = [5, 10, 20, 50];
const ROUTING_MODES: BotRoutingMode[] = ['auto', 'confirm'];

@Component
export struct BotSettingsPage {
  private closed: boolean = false;
  @ObjectLink store: AppStore;
  @Prop hostId: string;
  @Prop botId: string;
  @Prop initialTab: BotSettingsTab = 'brain';
  @Prop palette: ThemePalette;
  @Prop strings: YuyuStrings;
  @Prop isDark: boolean = false;
  @Prop topInset: number = 0;
  @StorageProp(BOTTOM_INSET_KEY) bottomInset: number = 0;

  onBack: () => void = () => {};
  onDeleted: () => void = () => {};
  onOpenChannel: (hostId: string, botId: string, channelKey: string) => void = () => {};
  onOpenWebhook: (hostId: string, botId: string, webhookId: string) => void = () => {};
  onOpenPanel: (hostId: string, botId: string, tab: BotPanelTab) => void = () => {};
  onOpenChat: (hostId: string, botId: string, chatId: string) => void = () => {};
  onOpenSession: (fullSessionId: string) => void = () => {};
  onOpenRoutine: (hostId: string, routineId: string) => void = () => {};
  onOpenMarketplace?: (hostId: string) => void;

  @State activeSection: BotSettingsSectionKey = 'role';
  // Identity & ROLE.md editor states
  @State identitySheetOpen: boolean = false;
  @State nameDraft: string = '';
  @State handleDraft: string = '';
  @State descDraft: string = '';
  @State savingIdentity: boolean = false;

  @State roleEditorOpen: boolean = false;
  @State roleEditMode: boolean = false;
  @State roleDraft: string = '';
  @State savingRole: boolean = false;
  @State specialtiesDraft: string = '';
  @State savingPersonal: boolean = false;
  @State savingGrants: boolean = false;
  @State savingRouting: boolean = false;

  @State exporting: boolean = false;
  @State movingHome: boolean = false;

  // Auxiliary stats
  @State memoryCount: number = 0;
  @State spaceFileCount: number = 0;
  @State spaceTotalBytes: number = 0;

  // Quick-add Bot memory sheet state
  @State addMemoryOpen: boolean = false;
  @State memDraftTitle: string = '';
  @State memDraftDesc: string = '';
  @State memDraftBody: string = '';
  @State savingMemory: boolean = false;
  @State memError: string = '';

  // Modals / Sheets
  @State avatarPickerOpen: boolean = false;
  @State addResourceOpen: boolean = false;
  @State deleteSheetOpen: boolean = false;
  @State newWebhookOpen: boolean = false;
  @State createdWebhookSecret: BotWebhookSecretResult | null = null;
  @State createdWebhookAuthMode: BotWebhookAuthMode = 'signature';

  private listScroller: ListScroller = new ListScroller();
  private pillScroller: Scroller = new Scroller();
  private initScrollTimer: number = -1;

  aboutToAppear(): void {
    const normalized = normalizeBotSettingsTab(this.initialTab);
    this.activeSection = this.sectionForInitialTab(normalized);
    this.syncDraftsFromBot();
    void this.store.refreshAgentOptions(this.hostId);
    void this.store.refreshBotTargets(this.hostId);
    void this.store.refreshSshServers(this.hostId);
    void this.store.refreshRoutines(this.hostId);
    void this.loadAuxiliaryStats();
    if (this.activeSection !== 'role') {
      const target = this.activeSection;
      this.initScrollTimer = setTimeout((): void => {
        this.jumpToSection(target, false);
      }, 120);
    }
  }

  aboutToDisappear(): void {
    this.closed = true;
    if (this.initScrollTimer >= 0) {
      clearTimeout(this.initScrollTimer);
      this.initScrollTimer = -1;
    }
  }

  private sectionForInitialTab(tab: BotSettingsTab): BotSettingsSectionKey {
    switch (tab) {
      case 'access': return 'access';
      case 'triggers': return 'whoCanCall';
      case 'system': return 'computer';
      default: return 'role';
    }
  }

  private jumpToSection(key: BotSettingsSectionKey, smooth: boolean = true): void {
    this.activeSection = key;
    const idx = SETTINGS_SECTION_KEYS.indexOf(key);
    if (idx >= 0) {
      // List item 0 is Identity Card; sections start at ListItem index 1.
      this.listScroller.scrollToIndex(idx + 1, smooth, ScrollAlign.START);
    }
  }

  private async loadAuxiliaryStats(): Promise<void> {
    if (!this.online()) return;
    try {
      const mem = await this.store.listMemory(this.hostId, botMemoryScope(this.botId));
      this.memoryCount = mem.length;
    } catch { /* ignore */ }
    try {
      await this.store.botMemoryProposals(this.hostId, this.botId);
    } catch { /* ignore */ }
    try {
      const space = await this.store.botSpaceList(this.hostId, this.botId);
      this.spaceFileCount = botSpaceTotalFileCount(space);
      this.spaceTotalBytes = space.totalBytes;
    } catch { /* ignore */ }
  }

  private lang(): AppLanguage {
    return this.strings.language;
  }

  private online(): boolean {
    return this.store.isHostConnected(this.hostId);
  }

  private bot(): BotView | undefined {
    return this.store.botById(this.hostId, this.botId);
  }

  // Menu builders get a snapshot when opened. Check the target again on selection.
  private menuBot(shown: BotView): BotView | undefined {
    const live = this.bot();
    if (this.closed || !this.online() || live === undefined || live.id !== shown.id || live.hostId !== shown.hostId) {
      return undefined;
    }
    return live;
  }

  private menuGrantsCurrent(shown: BotView): boolean {
    const live = this.menuBot(shown);
    return live !== undefined && JSON.stringify(this.grants(live)) === JSON.stringify(this.grants(shown));
  }

  private hostName(): string {
    return this.store.hostById(this.hostId)?.name ?? this.hostId;
  }

  private glassBorder(): string {
    return this.isDark ? '#30FFFFFF' : this.palette.line;
  }

  private glassShadow(): ShadowOptions {
    return { radius: 8, color: this.isDark ? '#38000000' : '#14000000', offsetY: 2 };
  }

  private proposals(): BotMemoryProposal[] {
    return this.store.botMemoryProposalsFor(this.hostId, this.botId);
  }

  private syncDraftsFromBot(): void {
    const b = this.bot();
    if (b === undefined) return;
    this.syncIdentityDrafts(b);
    this.roleDraft = b.roleMarkdown;
    this.specialtiesDraft = (b.routing?.specialties ?? []).join(this.lang() === 'zh-CN' ? '、' : ', ');
  }

  private syncIdentityDrafts(b: BotView): void {
    this.nameDraft = b.name;
    this.handleDraft = b.handle;
    this.descDraft = b.description;
  }

  private personalCopy(): YuyuPersonalAgentCopy {
    return personalAgentCopy(this.lang());
  }

  private parseSpecialtiesInput(raw: string): string[] {
    const parts = raw.split(/[,，、;\n]+/);
    const out: string[] = [];
    for (let i = 0; i < parts.length && out.length < BOT_ROUTING_MAX_SPECIALTIES; i++) {
      const cleaned = parts[i].trim().slice(0, BOT_ROUTING_SPECIALTY_CHARS);
      if (cleaned.length > 0 && !out.includes(cleaned)) {
        out.push(cleaned);
      }
    }
    return out;
  }

  private async togglePersonalAssistant(bot: BotView, enable: boolean): Promise<void> {
    if (!this.online() || this.savingPersonal) return;
    this.savingPersonal = true;
    const c = this.personalCopy();
    try {
      await this.store.setPersonalBot(this.hostId, enable ? bot.id : null);
      this.store.showToast(
        enable ? c.personalBotUpdatedToast.replace('{name}', bot.name) : c.personalBotClearedToast,
        '',
        undefined,
        'check-circle',
      );
    } catch (error) {
      this.showPersonalError(error as Error, bot);
    } finally {
      this.savingPersonal = false;
    }
  }

  /** Undefined until the computer has said which one it uses. */
  private routingMode(): BotRoutingMode | undefined {
    return this.store.personalRoutingModeByHost[this.hostId];
  }

  private routingModeName(mode: BotRoutingMode): string {
    return mode === 'confirm'
      ? this.personalCopy().settingsRoutingModeConfirm : this.personalCopy().settingsRoutingModeAuto;
  }

  private async saveRoutingMode(bot: BotView, mode: BotRoutingMode): Promise<void> {
    const live = this.menuBot(bot);
    if (live === undefined || !this.store.isPersonalBot(live) || this.savingPersonal || mode === this.routingMode()) return;
    this.savingPersonal = true;
    try {
      await this.store.setPersonalBot(this.hostId, live.id, mode);
    } catch (error) {
      this.showPersonalError(error as Error, live);
    } finally {
      this.savingPersonal = false;
    }
  }

  private showPersonalError(error: Error, bot: BotView): void {
    this.store.showToast(botActionErrorWords(
      error, bot.name, this.personalCopy().jobActionFailed, this.lang(), this.store.hostById(this.hostId)?.name),
      '', undefined, 'alert');
  }

  private async saveRouting(bot: BotView, routing: BotRoutingProfile): Promise<boolean> {
    if (!this.online() || this.savingRouting) return false;
    this.savingRouting = true;
    try {
      await this.store.updateBot(this.hostId, this.botId, { routing });
      return true;
    } catch (error) {
      this.showPersonalError(error as Error, bot);
      return false;
    } finally {
      this.savingRouting = false;
    }
  }

  private async saveAutoRoute(bot: BotView, accept: boolean): Promise<void> {
    await this.saveRouting(bot, buildRoutingProfileForAutoRouteToggle(bot, accept));
  }

  private async saveSpecialties(bot: BotView): Promise<void> {
    const parsed = this.parseSpecialtiesInput(this.specialtiesDraft);
    if (!await this.saveRouting(bot, buildRoutingProfileForSpecialtiesSave(bot, parsed))) return;
    this.specialtiesDraft = parsed.join(this.lang() === 'zh-CN' ? '、' : ', ');
    this.store.showToast(botV2Strings(this.lang()).savedToast, '', undefined, 'check-circle');
  }

  private specialtiesDirty(bot: BotView): boolean {
    const saved = (bot.routing?.specialties ?? []).join('|');
    const draft = this.parseSpecialtiesInput(this.specialtiesDraft).join('|');
    return saved !== draft;
  }

  private async patchBot(changes: BotChanges): Promise<void> {
    const editsGrants = changes.grants !== undefined;
    if (!this.online() || (editsGrants && this.savingGrants)) return;
    let writingGrants = false;
    try {
      const bot = this.bot();
      if (bot === undefined) return;
      const grants = changes.grants !== undefined ? this.grants(bot) : [];
      let canSend: (() => boolean) | undefined;
      const elevated = (changes.grants ?? []).filter((next: BotGrant): boolean =>
        botGrantIsFullAccess(next) && !grants.some((old: BotGrant): boolean =>
          botGrantId(old) === botGrantId(next) && botGrantIsFullAccess(old)));
      if (changes.grants !== undefined || changes.chatLevel !== undefined) {
        const hostId = this.hostId;
        const generation = this.store.hostConnectionGeneration(hostId);
        const locks = securityLock.lockCount;
        const before = JSON.stringify(grants);
        const name = bot.name;
        const home = this.hostName();
        const level = bot.chatLevel;
        const current = (): boolean => {
          const live = this.bot();
          return !this.closed && this.online() && !securityLock.isLocked && locks === securityLock.lockCount &&
            hostId === this.hostId && generation === this.store.hostConnectionGeneration(hostId) &&
            home === this.hostName() && live !== undefined && live.id === bot.id && live.name === name &&
            live.chatLevel === level && (changes.grants === undefined || JSON.stringify(this.grants(live)) === before);
        };
        const ssh = elevated.filter((g: BotGrant): boolean => g.kind === 'ssh');
        const keys: string[] = [];
        const labels: string[] = [];
        for (const grant of ssh) {
          const target = sshExecutionTarget(grant, this.store.sshServersForHost(hostId));
          if (target === undefined) {
            this.store.showToast(sshServerChangedText(this.lang()), '', undefined, 'alert');
            return;
          }
          keys.push(target.key);
          labels.push(target.label);
        }
        const sameTargets = (): boolean => ssh.every((g: BotGrant, index: number): boolean =>
          sshExecutionTarget(g, this.store.sshServersForHost(hostId))?.key === keys[index]);
        if (ssh.length > 0) {
          const accepted = await new Promise<boolean>((resolve) => {
            const s = botV2Strings(this.lang());
            showAppAlert(this.getUIContext(), {
              title: s.sshLevelLabel,
              message: sshExecutionMessage(this.lang(), name, home, labels),
              primaryButton: { value: s.cancel, action: (): void => resolve(false) },
              secondaryButton: {
                value: sshExecutionAction(this.lang()),
                fontColor: this.palette.dangerStrong,
                action: (): void => resolve(true),
              },
            }, (): boolean => current() && sameTargets(), (): void => resolve(false));
          });
          if (!accepted || !current() || !sameTargets()) return;
        }
        const needsAuth = elevated.length > 0 || (changes.chatLevel === 'full' && bot.chatLevel !== 'full');
        if (needsAuth && !await securityLock.mayChooseFullAccess(fullAccessVerifyPrompt(this.lang()))) return;
        if (!current() || !sameTargets()) return;
        if (ssh.length > 0) {
          const vault = await this.store.getSshVault(hostId);
          if (!current() || !sameTargets() || ssh.some((g: BotGrant, index: number): boolean =>
            sshExecutionTarget(g, vault.servers)?.key !== keys[index])) {
            this.store.showToast(sshServerChangedText(this.lang()), '', undefined, 'alert');
            return;
          }
        }
        canSend = (): boolean => current() && sameTargets();
      }
      // Grants replace the whole list. Recheck after any confirmation and wait for the saved list.
      if (editsGrants) {
        if (this.savingGrants) return;
        this.savingGrants = true;
        writingGrants = true;
      }
      await this.store.updateBot(this.hostId, this.botId, changes, canSend);
    } catch (error) {
      this.store.showToast((error as Error).message, '', undefined, 'alert');
    } finally {
      if (writingGrants) this.savingGrants = false;
    }
  }

  private async saveIdentity(): Promise<void> {
    const b = this.bot();
    if (b === undefined || !this.online() || this.savingIdentity) return;
    const trimmedName = this.nameDraft.trim();
    if (trimmedName.length === 0) return;
    this.savingIdentity = true;
    try {
      await this.store.updateBot(this.hostId, this.botId, {
        name: trimmedName,
        handle: sanitizeBotHandleInput(this.handleDraft),
        description: this.descDraft.trim(),
      });
      this.identitySheetOpen = false;
      this.store.showToast(botV2Strings(this.lang()).savedToast, '', undefined, 'check-circle');
    } catch (error) {
      this.store.showToast((error as Error).message, '', undefined, 'alert');
    } finally {
      this.savingIdentity = false;
    }
  }

  private async saveRoleMarkdown(): Promise<void> {
    const b = this.bot();
    if (b === undefined || !this.online() || this.savingRole) return;
    this.savingRole = true;
    try {
      await this.store.updateBot(this.hostId, this.botId, {
        roleMarkdown: this.roleDraft,
      });
      this.roleEditMode = false;
      this.store.showToast(botV2Strings(this.lang()).savedToast, '', undefined, 'check-circle');
    } catch (error) {
      this.store.showToast((error as Error).message, '', undefined, 'alert');
    } finally {
      this.savingRole = false;
    }
  }

  private async saveQuickMemory(): Promise<void> {
    const title = this.memDraftTitle.trim();
    if (title.length === 0 || !this.online() || this.savingMemory) return;
    this.savingMemory = true;
    this.memError = '';
    try {
      const draft: MemoryDraft = {
        title: title.slice(0, MEMORY_DRAFT_TITLE_CHARS),
        description: this.memDraftDesc.trim().slice(0, MEMORY_DRAFT_DESCRIPTION_CHARS),
        body: this.memDraftBody.trim().slice(0, MEMORY_DRAFT_BODY_CHARS),
      };
      await this.store.saveMemory(this.hostId, botMemoryScope(this.botId), null, draft);
      this.memoryCount += 1;
      this.addMemoryOpen = false;
      this.memDraftTitle = '';
      this.memDraftDesc = '';
      this.memDraftBody = '';
      this.store.showToast(botV2Strings(this.lang()).savedToast, '', undefined, 'check-circle');
    } catch (error) {
      this.memError = (error as Error).message;
    } finally {
      this.savingMemory = false;
    }
  }

  private sectionLabel(key: BotSettingsSectionKey): string {
    const s = botV2Strings(this.lang());
    switch (key) {
      case 'role': return s.settingsJumpRole;
      case 'model': return s.settingsJumpModel;
      case 'access': return s.settingsJumpAccess;
      case 'whoCanCall': return s.settingsJumpWhoCanCall;
      case 'notifications': return s.settingsJumpNotifications;
      case 'limits': return s.settingsJumpLimits;
      case 'computer': return s.settingsJumpComputer;
      case 'pauseOrDelete': return s.settingsJumpPauseOrDelete;
    }
  }

  private sectionHasAttention(key: BotSettingsSectionKey, bot: BotView | undefined): boolean {
    if (bot === undefined) return false;
    if (key === 'role') return this.proposals().length > 0;
    if (key === 'access') return (bot.grantAsks?.length ?? 0) > 0;
    return false;
  }

  private roleLineCount(bot: BotView): number {
    const trimmed = bot.roleMarkdown.trim();
    if (trimmed.length === 0) return 0;
    return trimmed.split(/\r?\n/).length;
  }

  private agentOptionsFor(agentId: string): AgentStartOptions | undefined {
    return (this.store.agentOptionsByHost[this.hostId] ?? [])
      .find((o: AgentStartOptions): boolean => o.agentId === agentId);
  }

  private modelChoices(bot: BotView): ConfigChoice[] {
    return this.store.selectableModelChoices(this.hostId, bot.agentId, bot.model);
  }

  private effortChoices(bot: BotView): ConfigChoice[] {
    const opt = this.agentOptionsFor(bot.agentId);
    const modelOpt = opt?.config.find((c): boolean => c.category === 'model');
    const defaultModel = typeof modelOpt?.value === 'string' ? modelOpt.value : undefined;
    const activeModel = bot.model !== undefined && bot.model.length > 0 ? bot.model : defaultModel;
    const choices = this.store.selectableEffortOption(this.hostId, bot.agentId, activeModel)?.choices ?? [];
    return choices.filter((c: ConfigChoice): boolean => !isDefaultChoice(c));
  }

  private currentModelLabel(bot: BotView): string {
    if (bot.model === undefined || bot.model.length === 0) return botV2Strings(this.lang()).agentDefault;
    return this.store.formatModelChoiceLabel(this.hostId, bot.agentId, bot.model) ?? bot.model;
  }

  private currentEffortLabel(bot: BotView): string {
    if (bot.effort === undefined || bot.effort.length === 0) return botV2Strings(this.lang()).agentDefault;
    return this.store.formatEffortChoiceLabel(this.hostId, bot.agentId, bot.model, bot.effort) ?? bot.effort;
  }

  private grants(bot: BotView): BotGrant[] {
    return effectiveBotGrants(bot);
  }

  private grantLabel(g: BotGrant): string {
    return botGrantDisplayLabel(g, this.store, this.hostId, this.lang());
  }

  private placeAndSshGrants(bot: BotView): BotGrant[] {
    return this.grants(bot).filter((g: BotGrant): boolean => !isBotMcpToolGrant(g));
  }

  private mcpToolGrants(bot: BotView): BotGrantMcpTool[] {
    return mcpToolGrantsOf(this.grants(bot));
  }

  private confirmFullChatLevel(): void {
    const bot = this.bot();
    if (bot === undefined || bot.chatLevel === 'full') return;
    const s = botV2Strings(this.lang());
    const hostId = this.hostId;
    const botId = this.botId;
    const name = bot.name;
    const home = this.hostName();
    const level = bot.chatLevel;
    showAppAlert(this.getUIContext(), {
      title: s.fullAccessConfirmTitle,
      message: reconfirmFullChatLevelMessage(this.lang(), name, home),
      primaryButton: { value: s.cancel, action: (): void => {} },
      secondaryButton: {
        value: s.grantFullAccessAction,
        fontColor: this.palette.dangerStrong,
        action: (): void => { void this.patchBot({ chatLevel: 'full' }); },
      },
    }, (): boolean => !this.closed && this.online() && this.hostId === hostId && this.bot()?.id === botId &&
      this.bot()?.name === name && this.hostName() === home && this.bot()?.chatLevel === level,
      (): void => this.confirmFullChatLevel());
  }

  private updateGrantLevel(bot: BotView, grant: BotGrant, nextLevel: BotGrantLevel): void {
    if (!this.menuGrantsCurrent(bot) || (botGrantIsFullAccess(grant) && nextLevel === 'full')) return;
    const apply = (): void => {
      if (!this.menuGrantsCurrent(bot)) return;
      const all = this.grants(bot);
      const targetId = botGrantId(grant);
      const edited = this.placeAndSshGrants(bot).map((g: BotGrant): BotGrant =>
        botGrantId(g) === targetId ? botGrantWithLevel(g, nextLevel) : g);
      void this.patchBot({ grants: preservingMcpToolGrants(edited, all) });
    };
    if (nextLevel === 'full') {
      const s = botV2Strings(this.lang());
      const hostId = this.hostId;
      const botId = this.botId;
      const before = JSON.stringify(this.grants(bot));
      showAppAlert(this.getUIContext(), {
        title: s.fullAccessConfirmTitle,
        message: s.fullAccessConfirmBody,
        primaryButton: { value: s.cancel, action: (): void => {} },
        secondaryButton: {
          value: s.grantFullAccessAction,
          fontColor: this.palette.dangerStrong,
          action: (): void => apply(),
        },
      }, (): boolean => !this.closed && this.hostId === hostId && this.bot()?.id === botId &&
        JSON.stringify(this.grants(this.bot()!)) === before,
        (): void => this.updateGrantLevel(bot, grant, nextLevel));
      return;
    }
    apply();
  }

  private updateGrantSshLevel(bot: BotView, grant: BotGrant, nextLevel: BotSshGrantLevel): void {
    if (grant.kind !== 'ssh' || grant.level === nextLevel || !this.menuGrantsCurrent(bot)) return;
    const all = this.grants(bot);
    const targetId = botGrantId(grant);
    const edited = this.placeAndSshGrants(bot).map((g: BotGrant): BotGrant =>
      botGrantId(g) === targetId ? botGrantWithSshLevel(g, nextLevel) : g);
    void this.patchBot({ grants: preservingMcpToolGrants(edited, all) });
  }

  private removeGrant(bot: BotView, grant: BotGrant): void {
    if (!this.menuGrantsCurrent(bot)) return;
    const all = this.grants(bot);
    const targetId = botGrantId(grant);
    const edited = this.placeAndSshGrants(bot).filter((g: BotGrant): boolean => botGrantId(g) !== targetId);
    void this.patchBot({ grants: preservingMcpToolGrants(edited, all) });
  }

  private addGrants(bot: BotView, added: BotGrant[]): void {
    const all = this.grants(bot);
    const merged = mergeBotGrants(this.placeAndSshGrants(bot), added);
    void this.patchBot({ grants: preservingMcpToolGrants(merged, all) });
  }

  private revokeMcpToolGrant(bot: BotView, server: string, tool: string): void {
    if (!this.online()) return;
    const next = removeBotMcpToolGrant(this.grants(bot), server, tool);
    void this.patchBot({ grants: next });
  }

  private collab(bot: BotView): BotCollab {
    return bot.collab ?? standardBotCollab();
  }

  private notify(bot: BotView): BotNotify {
    return bot.notify ?? standardBotNotify();
  }

  private handoffStatusText(ho: BotHandoffView): string {
    const lang = this.lang();
    if (ho.reassignedTo !== undefined) {
      const targetName = ho.reassignedTo.botName ?? this.store.botById(this.hostId, ho.reassignedTo.botId)?.name ?? '';
      return personalAgentCopy(lang).statusReassignedTo.replace('{name}', targetName.length > 0 ? targetName : 'Bot');
    }
    const s = botStrings(lang);
    if (ho.status === 'completed') return s.completed;
    const status = botHandoffState(this.hostId, ho, this.store.botRequests).status;
    switch (status) {
      case 'waiting_user': return s.needsApproval;
      case 'waiting_host': return s.waitingHost;
      case 'queued': return s.queued;
      case 'delivered': return s.done;
      case 'failed': return s.failed;
      case 'cancelled': return s.cancelled;
      case 'expired': return s.expired;
      default: return s.running;
    }
  }

  private handoffStatusInk(ho: BotHandoffView): string {
    if (ho.reassignedTo !== undefined) return this.palette.ink3;
    if (ho.status === 'completed') return this.palette.success;
    switch (botHandoffState(this.hostId, ho, this.store.botRequests).status) {
      case 'waiting_user': return this.palette.att;
      case 'waiting_host': return this.palette.warning;
      case 'queued':
      case 'cancelled':
      case 'expired':
        return this.palette.ink3;
      case 'failed':
        return this.palette.dangerStrong;
      default: return this.palette.success;
    }
  }

  private handoffStatusTint(ho: BotHandoffView): string {
    if (ho.reassignedTo !== undefined) return this.palette.subtle;
    if (ho.status === 'completed') return this.palette.successTint;
    switch (botHandoffState(this.hostId, ho, this.store.botRequests).status) {
      case 'waiting_user': return this.palette.attTint;
      case 'waiting_host': return this.palette.warningTint;
      case 'queued':
      case 'cancelled':
      case 'expired':
        return this.palette.subtle;
      case 'failed':
        return this.palette.dangerTint;
      default: return this.palette.successTint;
    }
  }

  private updateCollab(bot: BotView, patchAccept?: boolean, patchPrivate?: boolean, patchExceptions?: string[]): Promise<void> {
    const cur = this.collab(bot);
    const next: BotCollab = {
      acceptHandoffs: patchAccept !== undefined ? patchAccept : cur.acceptHandoffs,
      isPrivate: patchPrivate !== undefined ? patchPrivate : cur.isPrivate,
      exceptions: patchExceptions !== undefined ? patchExceptions : cur.exceptions.slice(),
    };
    return this.patchBot({ collab: next });
  }

  private toggleCollabException(bot: BotView, otherBotId: string): void {
    const cur = this.collab(bot).exceptions;
    const next = cur.includes(otherBotId)
      ? cur.filter((id: string): boolean => id !== otherBotId)
      : cur.concat([otherBotId]);
    void this.updateCollab(bot, undefined, undefined, next);
  }

  private updateNotify(bot: BotView, waiting?: boolean, done?: boolean, failed?: boolean): Promise<void> {
    const cur = this.notify(bot);
    const next: BotNotify = {
      waiting: waiting !== undefined ? waiting : cur.waiting,
      done: done !== undefined ? done : cur.done,
      failed: failed !== undefined ? failed : cur.failed,
    };
    return this.patchBot({ notify: next });
  }

  private directChats(bot: BotView): BotChat[] {
    return allBotChats(bot).filter((c: BotChat): boolean => !c.archived && c.kind !== 'channel');
  }

  private botRoutines(bot: BotView): Routine[] {
    return this.store.routines.filter((r: Routine): boolean => r.hostId === this.hostId && r.botId === bot.id);
  }

  private chatTitle(chat: BotChat): string {
    const sessTitle = chat.sessionId !== undefined
      ? this.store.findSession(`${this.hostId}/${chat.sessionId}`)?.title
      : undefined;
    return botChatDisplayTitle(chat, sessTitle, this.lang());
  }

  private limitValueOf(bot: BotView, field: BotLimitField): number | null {
    switch (field) {
      case 'concurrent': return bot.limits.maxConcurrent;
      case 'daily': return bot.limits.maxDaily;
      case 'time': return bot.limits.timeLimitMinutes;
      default: return bot.limits.maxUnattendedRounds;
    }
  }

  private limitChoices(field: BotLimitField, current: number | null): number[] {
    let base: number[];
    switch (field) {
      case 'concurrent': base = CONCURRENT_LIMIT_CHOICES; break;
      case 'daily': base = DAILY_LIMIT_CHOICES; break;
      case 'time': base = TIME_LIMIT_CHOICES; break;
      default: base = UNATTENDED_ROUND_CHOICES; break;
    }
    if (current === null || base.includes(current)) {
      return base;
    }
    const merged: number[] = base.slice();
    merged.push(current);
    merged.sort((a: number, b: number): number => a - b);
    return merged;
  }

  private formatLimitChoice(field: BotLimitField, value: number | null): string {
    if (value === null) return botV2Strings(this.lang()).unlimitedLabel;
    const zh = this.lang() === 'zh-CN';
    switch (field) {
      case 'concurrent':
        return zh ? `${value} 段` : `${value} ${value === 1 ? 'session' : 'sessions'}`;
      case 'daily':
        return zh ? `${value} 段会话` : `${value} ${value === 1 ? 'session' : 'sessions'}`;
      case 'time':
        if (value >= 60 && value % 60 === 0) {
          const hrs = value / 60;
          return zh ? `${hrs} 小时` : `${hrs} hr`;
        }
        return zh ? `${value} 分钟` : `${value} min`;
      default:
        return zh ? `${value} 轮` : `${value} ${value === 1 ? 'round' : 'rounds'}`;
    }
  }

  private setLimit(bot: BotView, field: BotLimitField, value: number | null): void {
    const live = this.menuBot(bot);
    if (live === undefined) return;
    const cur = live.limits;
    const next: BotLimits = {
      maxConcurrent: field === 'concurrent' ? value : cur.maxConcurrent,
      maxDaily: field === 'daily' ? value : cur.maxDaily,
      timeLimitMinutes: field === 'time' ? value : cur.timeLimitMinutes,
      maxUnattendedRounds: field === 'rounds' ? value : cur.maxUnattendedRounds,
    };
    void this.patchBot({ limits: next });
  }

  private otherOnlineHosts(): HostSummary[] {
    return this.store.hosts.filter((h: HostSummary): boolean => h.id !== this.hostId && this.store.isHostConnected(h.id));
  }

  private peerBots(): BotView[] {
    return this.store.bots.filter((b: BotView): boolean => b.hostId === this.hostId && b.id !== this.botId);
  }

  private hostChannels(): BotChannelView[] {
    return this.store.botChannels.filter((c: BotChannelView): boolean => c.hostId === this.hostId);
  }

  private async exportZip(): Promise<void> {
    if (!this.online() || this.exporting) return;
    this.exporting = true;
    try {
      const res = await this.store.exportBot(this.hostId, this.botId);
      const ctx = this.getUIContext().getHostContext() as common.UIAbilityContext;
      const saved = await saveBotExportZip(ctx, res);
      if (saved.length > 0) {
        this.store.showToast(botV2Strings(this.lang()).exportedZipToast.replace('{file}', res.fileName), '', undefined, 'download');
      }
    } catch (error) {
      this.store.showToast((error as Error).message, '', undefined, 'alert');
    } finally {
      this.exporting = false;
    }
  }

  private confirmMoveHome(targetHost: HostSummary): void {
    const b = this.bot();
    if (b === undefined) return;
    const s = botV2Strings(this.lang());
    let message = s.moveHomeConfirmBody;
    // A chat has a session from its first message on.
    if (allBotChats(b).some((c: BotChat): boolean => (c.sessionId ?? '').length > 0)) {
      const kept = this.store.hostWelcomeFeatures(this.hostId).includes(BOT_MOVE_KEEPS_CHATS_FEATURE);
      message += `\n\n${movedBotChatsText(this.lang(), this.hostName(), kept)}`;
    }
    const hostId = this.hostId;
    const botId = this.botId;
    const targetId = targetHost.id;
    showAppAlert(this.getUIContext(), {
      title: s.moveHomeConfirmTitle.replace('{name}', b.name).replace('{host}', targetHost.name),
      message,
      primaryButton: { value: s.cancel, action: (): void => {} },
      secondaryButton: {
        value: s.moveAction,
        fontColor: this.palette.control,
        action: (): void => { void this.performMoveHome(hostId, botId, targetId); },
      },
    }, (): boolean => !this.closed && this.hostId === hostId && this.bot()?.id === botId &&
      this.store.hostById(targetId) !== undefined,
      (): void => {
        const next = this.store.hostById(targetId);
        if (next !== undefined) this.confirmMoveHome(next);
      });
  }

  private async performMoveHome(hostId: string, botId: string, targetHostId: string): Promise<void> {
    if (this.movingHome) return;
    this.movingHome = true;
    try {
      await this.store.moveBotHome(hostId, botId, targetHostId);
      this.store.showToast(botV2Strings(this.lang()).movedHomeToast, '', undefined, 'check-circle');
      this.onDeleted();
    } catch (error) {
      this.store.showToast((error as Error).message, '', undefined, 'alert');
    } finally {
      this.movingHome = false;
    }
  }

  private confirmResetDefaultChat(): void {
    const b = this.bot();
    if (b === undefined) return;
    const s = botV2Strings(this.lang());
    const hostId = this.hostId;
    const botId = this.botId;
    showAppAlert(this.getUIContext(), {
      title: s.resetDefaultChatTitle,
      message: s.resetDefaultChatBody.replace('{name}', b.name),
      primaryButton: { value: s.cancel, action: (): void => {} },
      secondaryButton: {
        value: s.resetAction,
        fontColor: this.palette.dangerStrong,
        action: (): void => {
          void this.store.resetBotMain(hostId, botId).then((): void => {
            this.store.showToast(s.resetDefaultChatToast, '', undefined, 'refresh');
          }).catch((error: Error): void => this.showPersonalError(error, b));
        },
      },
    }, (): boolean => !this.closed && this.hostId === hostId && this.bot()?.id === botId,
      (): void => this.confirmResetDefaultChat());
  }

  private grantAskTitle(ask: BotGrantAsk): string {
    const s = botV2Strings(this.lang());
    if (ask.unregisterProjectOnly === true) return botRemovalTitle(this.lang());
    if (ask.ssh !== undefined) return s.sshAccessAskTitle;
    if (ask.registerProjectOnly === true) {
      const target = (ask.projectName ?? '').length > 0 ? ask.projectName! : ask.hostName;
      return `${s.registerProjectAskTitle} · ${target}`;
    }
    return (ask.projectName ?? '').length > 0 ? ask.projectName! : ask.hostName;
  }

  private grantAskSubtitle(ask: BotGrantAsk): string {
    if (ask.unregisterProjectOnly === true) return botRemovalSummary(ask, this.lang());
    const s = botV2Strings(this.lang());
    if (ask.ssh !== undefined) {
      return `${ask.ssh.alias} · ${sshLevelTitle(ask.ssh.level, this.lang())}`;
    }
    return s.requestingGrantOn
      .replace('{host}', ask.hostName)
      .replace('{level}', grantLevelShort(ask.level, this.lang()));
  }

  // MARK: Menus

  @Builder
  private AgentMenu(bot: BotView) {
    Menu() {
      ForEach(this.store.hostAgentsByHost[this.hostId] ?? [], (agent: LiveAgent) => {
        MenuItem({ content: (bot.agentId === agent.id ? '✓ ' : '') + agent.name })
          .onClick((): void => {
            if (this.menuBot(bot) === undefined) return;
            void this.patchBot({ agentId: agent.id, clearModel: true, clearEffort: true });
          });
      }, (a: LiveAgent): string => a.id);
    }
  }

  @Builder
  private RoutingModeMenu(bot: BotView) {
    Menu() {
      ForEach(ROUTING_MODES, (mode: BotRoutingMode) => {
        MenuItem({ content: (this.routingMode() === mode ? '✓ ' : '') + this.routingModeName(mode) })
          .onClick((): void => { void this.saveRoutingMode(bot, mode); });
      }, (mode: BotRoutingMode): string => `rm-${mode}`);
    }
  }

  @Builder
  private ModelMenu(bot: BotView) {
    Menu() {
      MenuItem({ content: ((bot.model?.length ?? 0) === 0 ? '✓ ' : '') + botV2Strings(this.lang()).agentDefault })
        .onClick((): void => {
          if (this.menuBot(bot)?.agentId !== bot.agentId) return;
          void this.patchBot({ clearModel: true, clearEffort: true });
        });
      ForEach(this.modelChoices(bot), (choice: ConfigChoice) => {
        MenuItem({ content: (bot.model === choice.value ? '✓ ' : '') + choice.name })
          .onClick((): void => {
            const live = this.menuBot(bot);
            if (live === undefined || live.agentId !== bot.agentId) return;
            const nextEffort = this.store.selectableEffortOption(this.hostId, live.agentId, choice.value);
            const currentEffort = live.effort ?? '';
            const keepEffort =
              currentEffort.length > 0 &&
              nextEffort !== undefined &&
              nextEffort.choices.some((c: ConfigChoice): boolean => c.value === currentEffort);
            void this.patchBot({
              model: choice.value,
              clearEffort: currentEffort.length > 0 && !keepEffort ? true : undefined,
            });
          });
      }, (c: ConfigChoice): string => `sm-${c.value}`);
    }
  }

  private setMenuEffort(bot: BotView, effort?: string): void {
    const live = this.menuBot(bot);
    if (live === undefined || live.agentId !== bot.agentId || live.model !== bot.model) return;
    if (effort === undefined) {
      void this.patchBot({ clearEffort: true });
    } else {
      void this.patchBot({ effort });
    }
  }

  @Builder
  private EffortMenu(bot: BotView) {
    Menu() {
      MenuItem({ content: ((bot.effort ?? '').length === 0 || bot.effort === 'default' ? '✓ ' : '') + botV2Strings(this.lang()).agentDefault })
        .onClick((): void => this.setMenuEffort(bot));
      ForEach(this.effortChoices(bot), (choice: ConfigChoice) => {
        MenuItem({ content: (bot.effort === choice.value ? '✓ ' : '') + choice.name })
          .onClick((): void => this.setMenuEffort(bot, choice.value));
      }, (c: ConfigChoice): string => `se-${c.value}`);
    }
  }

  @Builder
  private GrantLevelMenu(bot: BotView, grant: BotGrant) {
    Menu() {
      if (grant.kind === 'ssh') {
        ForEach(BOT_SSH_GRANT_LEVELS, (lvl: BotSshGrantLevel) => {
          MenuItem({ content: (grant.level === lvl ? '✓ ' : '') + sshLevelTitle(lvl, this.lang()) })
            .onClick((): void => this.updateGrantSshLevel(bot, grant, lvl));
        }, (lvl: BotSshGrantLevel): string => `gl-s-${lvl}`);
      } else if (grant.kind !== 'mcp_tool') {
        ForEach(BOT_GRANT_LEVELS, (lvl: BotGrantLevel) => {
          MenuItem({ content: (grant.level === lvl ? '✓ ' : '') + grantLevelTitle(lvl, this.lang()) })
            .onClick((): void => this.updateGrantLevel(bot, grant, lvl));
        }, (lvl: BotGrantLevel): string => `gl-l-${lvl}`);
      }
      MenuItemGroup() {
        MenuItem({ content: botV2Strings(this.lang()).removeAction })
          .onClick((): void => this.removeGrant(bot, grant));
      }
    }
  }

  @Builder
  private MoveHomeMenu() {
    Menu() {
      ForEach(this.otherOnlineHosts(), (h: HostSummary) => {
        MenuItem({ content: h.name })
          .onClick((): void => this.confirmMoveHome(h));
      }, (h: HostSummary): string => `mh-${h.id}`);
    }
  }

  @Builder
  private LimitMenu(bot: BotView, field: BotLimitField) {
    Menu() {
      MenuItem({
        content: (this.limitValueOf(bot, field) === null ? '✓ ' : '') + botV2Strings(this.lang()).unlimitedLabel,
      })
        .onClick((): void => this.setLimit(bot, field, null));
      ForEach(this.limitChoices(field, this.limitValueOf(bot, field)), (n: number) => {
        MenuItem({
          content: (this.limitValueOf(bot, field) === n ? '✓ ' : '') + this.formatLimitChoice(field, n),
        })
          .onClick((): void => this.setLimit(bot, field, n));
      }, (n: number): string => `lim-${field}-${n}`);
    }
  }

  @Builder
  private LimitOptionRow(field: BotLimitField, label: string, hint: string) {
    Row({ space: 10 }) {
      Column({ space: 2 }) {
        Text(label)
          .fontSize(scaledFont(14, this.store.textSizeIndex))
          .fontColor(this.palette.ink);
        Text(hint)
          .fontSize(scaledFont(12, this.store.textSizeIndex))
          .fontColor(this.palette.ink3);
      }
      .layoutWeight(1)
      .alignItems(HorizontalAlign.Start);

      Row({ space: 4 }) {
        Text(this.formatLimitChoice(field, this.limitValueOf(this.bot()!, field)))
          .fontSize(scaledFont(13.5, this.store.textSizeIndex))
          .fontWeight(this.limitValueOf(this.bot()!, field) !== null ? FontWeight.Medium : FontWeight.Normal)
          .fontColor(this.limitValueOf(this.bot()!, field) !== null ? this.palette.ink : this.palette.ink3);
        YuyuIcon({ icon: 'chevron-down', iconSize: 12, tint: this.palette.faint });
      }
    }
    .width('100%')
    .padding({ left: 14, right: 14, top: 12, bottom: 12 })
    .alignItems(VerticalAlign.Center)
    .enabled(this.online())
    .bindMenu(this.LimitMenu(this.bot()!, field));
  }

  @Builder
  private SectionHeading(title: string, trailingAction?: string, onAction?: () => void) {
    Row({ space: 8 }) {
      Text(title)
        .fontSize(scaledFont(12.5, this.store.textSizeIndex))
        .fontWeight(FontWeight.Medium)
        .fontColor(this.palette.ink3)
        .layoutWeight(1);
      if (trailingAction !== undefined && trailingAction.length > 0 && onAction !== undefined && this.online()) {
        Row({ space: 3 }) {
          YuyuIcon({ icon: 'plus', iconSize: 12, tint: this.palette.control });
          Text(trailingAction)
            .fontSize(scaledFont(12.5, this.store.textSizeIndex))
            .fontWeight(FontWeight.Medium)
            .fontColor(this.palette.control);
        }
        .enabled(!this.savingGrants)
        .onClick((): void => onAction());
      }
    }
    .width('100%')
    .padding({ left: 4, right: 4, top: 8, bottom: 4 });
  }

  // MARK: Modals (Edit Identity, ROLE.md Reader/Editor, Quick Add Memory)

  @Builder
  private IdentityEditorModal() {
    if (this.identitySheetOpen) {
      Stack({ alignContent: Alignment.Bottom }) {
        Scrim({ tint: '#55000000', onBack: (): void => { if (!this.savingIdentity) this.identitySheetOpen = false; } });

        Column({ space: 12 }) {
          Column().width(36).height(4).borderRadius(2).backgroundColor(this.palette.faint).margin({ top: 10 });

          Row() {
            Text(botV2Strings(this.lang()).editIdentityTitle)
              .fontSize(scaledFont(16.5, this.store.textSizeIndex))
              .fontWeight(FontWeight.Medium)
              .fontColor(this.palette.ink)
              .layoutWeight(1);
            Stack({ alignContent: Alignment.Center }) {
              YuyuIcon({ icon: 'close', iconSize: 14, tint: this.palette.ink2 });
            }
            .width(30)
            .height(30)
            .borderRadius(15)
            .backgroundColor(this.palette.subtle)
            .onClick((): void => { if (!this.savingIdentity) this.identitySheetOpen = false; });
          }
          .width('100%')
          .padding({ left: 18, right: 16 });

          Column({ space: 10 }) {
            TextInput({ text: this.nameDraft, placeholder: botStrings(this.lang()).namePlaceholder })
              .placeholderColor(this.palette.faint)
              .fontSize(scaledFont(15, this.store.textSizeIndex))
              .fontWeight(FontWeight.Medium)
              .fontColor(this.palette.ink)
              .backgroundColor(this.palette.subtle)
              .borderRadius(11)
              .height(42)
              .onChange((v: string): void => { this.nameDraft = v; });

            Row({ space: 4 }) {
              Text('@').fontSize(scaledFont(14, this.store.textSizeIndex)).fontColor(this.palette.ink3);
              TextInput({ text: this.handleDraft, placeholder: 'handle' })
                .placeholderColor(this.palette.faint)
                .fontSize(scaledFont(14, this.store.textSizeIndex))
                .fontFamily(MONO_FONT_FAMILY)
                .fontColor(this.palette.ink)
                .backgroundColor(Color.Transparent)
                .layoutWeight(1)
                .height(38)
                .padding(0)
                .onChange((v: string): void => { this.handleDraft = sanitizeBotHandleInput(v); });
            }
            .width('100%')
            .padding({ left: 12, right: 12 })
            .backgroundColor(this.palette.subtle)
            .borderRadius(11);

            TextInput({ text: this.descDraft, placeholder: botStrings(this.lang()).oneLineRolePlaceholder })
              .placeholderColor(this.palette.faint)
              .fontSize(scaledFont(14, this.store.textSizeIndex))
              .fontColor(this.palette.ink)
              .backgroundColor(this.palette.subtle)
              .borderRadius(11)
              .height(42)
              .onChange((v: string): void => { this.descDraft = v; });

            Row({ space: 10 }) {
              Button(botV2Strings(this.lang()).cancel, { type: ButtonType.Normal })
                .layoutWeight(1)
                .height(42)
                .fontSize(scaledFont(14, this.store.textSizeIndex))
                .fontColor(this.palette.ink)
                .backgroundColor(this.palette.subtle)
                .borderRadius(12)
                .enabled(!this.savingIdentity)
                .onClick((): void => { this.identitySheetOpen = false; });

              Button({ type: ButtonType.Normal }) {
                Row({ space: 6 }) {
                  if (this.savingIdentity) {
                    TurnDots({ phase: 'chase', color: this.palette.primaryInk, dotGridSize: 12, reduceMotion: this.store.reduceMotion });
                  }
                  Text(botV2Strings(this.lang()).save)
                    .fontSize(scaledFont(14, this.store.textSizeIndex))
                    .fontWeight(FontWeight.Medium)
                    .fontColor(this.palette.primaryInk);
                }
              }
              .layoutWeight(1)
              .height(42)
              .backgroundColor(this.palette.primaryBg)
              .borderRadius(12)
              .enabled(this.nameDraft.trim().length > 0 && !this.savingIdentity && this.online())
              .onClick((): void => { void this.saveIdentity(); });
            }
            .width('100%')
            .padding({ top: 4 });
          }
          .width('100%')
          .padding({ left: 16, right: 16, bottom: 26 + this.bottomInset });
        }
        .width('100%')
        .backgroundColor(this.palette.card)
        .borderRadius({ topLeft: 24, topRight: 24 })
        .border({ width: { top: 0.5 }, color: this.palette.line });
      }
      .width('100%')
      .height('100%');
    }
  }

  @Builder
  private RoleEditorOverlay() {
    if (this.roleEditorOpen) {
      Column({ space: 0 }) {
        // Full-screen ROLE.md header
        Row({ space: 10 }) {
          Stack({ alignContent: Alignment.Center }) {
            YuyuIcon({ icon: 'close', iconSize: 16, tint: this.palette.ink });
            BackStep({ over: false, onBack: (): void => { this.roleEditorOpen = false; } });
          }
          .width(36)
          .height(36)
          .borderRadius(18)
          .backgroundColor(this.palette.card)
          .border({ width: 0.5, color: this.palette.line })
          .onClick((): void => { this.roleEditorOpen = false; });

          Text('ROLE.md')
            .fontSize(scaledFont(15.5, this.store.textSizeIndex))
            .fontFamily(MONO_FONT_FAMILY)
            .fontWeight(FontWeight.Medium)
            .fontColor(this.palette.ink)
            .layoutWeight(1);

          // Preview / Edit pill toggle
          Row({ space: 2 }) {
            Text(botV2Strings(this.lang()).previewMode)
              .fontSize(scaledFont(12, this.store.textSizeIndex))
              .fontWeight(!this.roleEditMode ? FontWeight.Medium : FontWeight.Normal)
              .fontColor(!this.roleEditMode ? this.palette.ink : this.palette.ink3)
              .padding({ left: 10, right: 10, top: 5, bottom: 5 })
              .backgroundColor(!this.roleEditMode ? this.palette.card : Color.Transparent)
              .borderRadius(8)
              .onClick((): void => { this.roleEditMode = false; });
            Text(botV2Strings(this.lang()).editMode)
              .fontSize(scaledFont(12, this.store.textSizeIndex))
              .fontWeight(this.roleEditMode ? FontWeight.Medium : FontWeight.Normal)
              .fontColor(this.roleEditMode ? this.palette.ink : this.palette.ink3)
              .padding({ left: 10, right: 10, top: 5, bottom: 5 })
              .backgroundColor(this.roleEditMode ? this.palette.card : Color.Transparent)
              .borderRadius(8)
              .onClick((): void => { this.roleEditMode = true; });
          }
          .padding(2.5)
          .backgroundColor(this.palette.subtle)
          .borderRadius(10);

          if (this.roleEditMode) {
            Button({ type: ButtonType.Normal }) {
              Row({ space: 4 }) {
                if (this.savingRole) {
                  TurnDots({ phase: 'chase', color: this.palette.primaryInk, dotGridSize: 11, reduceMotion: this.store.reduceMotion });
                }
                Text(botV2Strings(this.lang()).save)
                  .fontSize(scaledFont(13, this.store.textSizeIndex))
                  .fontWeight(FontWeight.Medium)
                  .fontColor(this.palette.primaryInk);
              }
            }
            .height(34)
            .padding({ left: 12, right: 12 })
            .backgroundColor(this.palette.primaryBg)
            .borderRadius(999)
            .enabled(this.online() && !this.savingRole)
            .onClick((): void => { void this.saveRoleMarkdown(); });
          }
        }
        .width('100%')
        .padding({ left: 14, right: 14, top: Math.max(10, this.topInset + 6), bottom: 10 })
        .alignItems(VerticalAlign.Center);

        if (this.roleEditMode) {
          Column() {
            TextArea({
              text: this.roleDraft,
              placeholder: botV2Strings(this.lang()).roleMarkdownPlaceholder,
            })
              .placeholderColor(this.palette.faint)
              .fontSize(scaledFont(14, this.store.textSizeIndex))
              .fontFamily(MONO_FONT_FAMILY)
              .fontColor(this.palette.ink)
              .backgroundColor(this.palette.card)
              .borderRadius(14)
              .border({ width: 0.5, color: this.palette.line })
              .width('100%')
              .height('100%')
              .padding(14)
              .onChange((v: string): void => { this.roleDraft = v; });
          }
          .layoutWeight(1)
          .width('100%')
          .padding({ left: 14, right: 14, bottom: 16 + this.bottomInset });
        } else {
          Scroll() {
            Column() {
              if (this.roleDraft.trim().length === 0) {
                Text(botV2Strings(this.lang()).roleMarkdownPlaceholder)
                  .fontSize(scaledFont(14, this.store.textSizeIndex))
                  .fontColor(this.palette.ink3)
                  .width('100%');
              } else {
                MarkdownText({
                  blocks: parseMarkdown(this.roleDraft),
                  palette: this.palette,
                  language: this.lang(),
                  textSizeIndex: this.store.textSizeIndex,
                  isDark: this.isDark,
                });
              }
            }
            .width('100%')
            .alignItems(HorizontalAlign.Start)
            .padding({ left: 16, right: 16, top: 14, bottom: 28 + this.bottomInset })
            .backgroundColor(this.palette.card)
            .borderRadius(16)
            .border({ width: 0.5, color: this.palette.line });
          }
          .align(Alignment.Top)
          .layoutWeight(1)
          .width('100%')
          .padding({ left: 14, right: 14, bottom: 12 })
          .scrollBar(BarState.Off);
        }
      }
      .width('100%')
      .height('100%')
      .backgroundColor(this.palette.desk);
    }
  }

  @Builder
  private QuickAddMemoryModal() {
    if (this.addMemoryOpen) {
      Stack({ alignContent: Alignment.Bottom }) {
        Scrim({ tint: '#55000000', onBack: (): void => { if (!this.savingMemory) this.addMemoryOpen = false; } });

        Column({ space: 10 }) {
          Column().width(36).height(4).borderRadius(2).backgroundColor(this.palette.faint).margin({ top: 10 });

          Row() {
            Text(botV2Strings(this.lang()).addMemory)
              .fontSize(scaledFont(16.5, this.store.textSizeIndex))
              .fontWeight(FontWeight.Medium)
              .fontColor(this.palette.ink)
              .layoutWeight(1);
            Stack({ alignContent: Alignment.Center }) {
              YuyuIcon({ icon: 'close', iconSize: 14, tint: this.palette.ink2 });
            }
            .width(30)
            .height(30)
            .borderRadius(15)
            .backgroundColor(this.palette.subtle)
            .onClick((): void => { if (!this.savingMemory) this.addMemoryOpen = false; });
          }
          .width('100%')
          .padding({ left: 18, right: 16 });

          Column({ space: 10 }) {
            TextInput({
              text: this.memDraftTitle,
              placeholder: botV2Strings(this.lang()).memoryTitlePlaceholder,
            })
              .placeholderColor(this.palette.faint)
              .fontSize(scaledFont(14.5, this.store.textSizeIndex))
              .fontColor(this.palette.ink)
              .backgroundColor(this.palette.subtle)
              .borderRadius(11)
              .height(42)
              .maxLength(MEMORY_DRAFT_TITLE_CHARS)
              .onChange((v: string): void => { this.memDraftTitle = v; });

            TextInput({
              text: this.memDraftDesc,
              placeholder: botV2Strings(this.lang()).memoryDescPlaceholder,
            })
              .placeholderColor(this.palette.faint)
              .fontSize(scaledFont(13.5, this.store.textSizeIndex))
              .fontColor(this.palette.ink)
              .backgroundColor(this.palette.subtle)
              .borderRadius(11)
              .height(40)
              .maxLength(MEMORY_DRAFT_DESCRIPTION_CHARS)
              .onChange((v: string): void => { this.memDraftDesc = v; });

            TextArea({
              text: this.memDraftBody,
              placeholder: botV2Strings(this.lang()).memoryBodyPlaceholder,
            })
              .placeholderColor(this.palette.faint)
              .fontSize(scaledFont(13.5, this.store.textSizeIndex))
              .fontColor(this.palette.ink)
              .backgroundColor(this.palette.subtle)
              .borderRadius(11)
              .constraintSize({ minHeight: 96, maxHeight: 180 })
              .maxLength(MEMORY_DRAFT_BODY_CHARS)
              .onChange((v: string): void => { this.memDraftBody = v; });

            if (this.memError.length > 0) {
              Text(this.memError)
                .fontSize(scaledFont(12, this.store.textSizeIndex))
                .fontColor(this.palette.dangerStrong)
                .width('100%');
            }

            Row({ space: 10 }) {
              Button(botV2Strings(this.lang()).cancel, { type: ButtonType.Normal })
                .layoutWeight(1)
                .height(42)
                .fontSize(scaledFont(14, this.store.textSizeIndex))
                .fontColor(this.palette.ink)
                .backgroundColor(this.palette.subtle)
                .borderRadius(12)
                .enabled(!this.savingMemory)
                .onClick((): void => { this.addMemoryOpen = false; });

              Button(botV2Strings(this.lang()).save, { type: ButtonType.Normal })
                .layoutWeight(1)
                .height(42)
                .fontSize(scaledFont(14, this.store.textSizeIndex))
                .fontWeight(FontWeight.Medium)
                .fontColor(this.palette.primaryInk)
                .backgroundColor(this.palette.primaryBg)
                .borderRadius(12)
                .enabled(this.memDraftTitle.trim().length > 0 && !this.savingMemory && this.online())
                .onClick((): void => { void this.saveQuickMemory(); });
            }
            .width('100%')
            .padding({ top: 4 });
          }
          .width('100%')
          .padding({ left: 16, right: 16, bottom: 26 + this.bottomInset });
        }
        .width('100%')
        .backgroundColor(this.palette.card)
        .borderRadius({ topLeft: 24, topRight: 24 })
        .border({ width: { top: 0.5 }, color: this.palette.line });
      }
      .width('100%')
      .height('100%');
    }
  }

  // MARK: Single-Page 8 Sections

  @Builder
  private IdentityCard() {
    Row({ space: 13 }) {
      Stack({ alignContent: Alignment.BottomEnd }) {
        BotAvatarView({
          avatar: this.bot()!.avatar,
          avatarSize: 52,
          fallbackName: this.bot()!.name,
          botHostId: this.hostId,
          botId: this.bot()!.id,
          botUpdatedAt: this.bot()!.updatedAt,
          customImageUrl: this.store.botAvatarUrl(this.hostId, this.bot()!.id),
          palette: this.palette,
          isDark: this.isDark,
          quiet: true,
          reduceMotion: this.store.reduceMotion,
        });
        Stack({ alignContent: Alignment.Center }) {
          YuyuIcon({ icon: 'edit', iconSize: 10, tint: '#FFFFFF' });
        }
        .width(20)
        .height(20)
        .borderRadius(10)
        .backgroundColor(this.palette.control);
      }
      .enabled(this.online())
      .onClick((): void => { this.avatarPickerOpen = true; });

      Column({ space: 2 }) {
        Text(this.bot()!.name)
          .fontSize(scaledFont(16.5, this.store.textSizeIndex))
          .fontWeight(FontWeight.Bold)
          .fontColor(this.palette.ink)
          .maxLines(1)
          .textOverflow({ overflow: TextOverflow.Ellipsis });
        Text(this.bot()!.handle.length > 0 ? `@${this.bot()!.handle} · ${this.hostName()}` : this.hostName())
          .fontSize(scaledFont(12.5, this.store.textSizeIndex))
          .fontFamily(MONO_FONT_FAMILY)
          .fontColor(this.palette.ink3)
          .maxLines(1)
          .textOverflow({ overflow: TextOverflow.Ellipsis });
        if (this.bot()!.description.length > 0) {
          Text(this.bot()!.description)
            .fontSize(scaledFont(12.5, this.store.textSizeIndex))
            .fontColor(this.palette.ink2)
            .maxLines(1)
            .textOverflow({ overflow: TextOverflow.Ellipsis });
        }
      }
      .layoutWeight(1)
      .alignItems(HorizontalAlign.Start)
      .enabled(this.online())
      .onClick((): void => {
        this.syncIdentityDrafts(this.bot()!);
        this.identitySheetOpen = true;
      });

      YuyuIcon({ icon: 'chevron-right', iconSize: 12, tint: this.palette.faint });
    }
    .width('100%')
    .padding(14)
    .backgroundColor(this.palette.card)
    .borderRadius(16)
    .border({ width: 0.5, color: this.palette.line })
    .alignItems(VerticalAlign.Center);
  }

  // Section 1: Role (ROLE.md summary row + Bot Memory summary)
  @Builder
  private RoleSection() {
    Column({ space: 8 }) {
      this.SectionHeading(botV2Strings(this.lang()).settingsJumpRole);

      Column({ space: 0 }) {
        Row({ space: 10 }) {
          Stack({ alignContent: Alignment.Center }) {
            YuyuIcon({ icon: 'doc', iconSize: 15, tint: this.palette.ink2 });
          }
          .width(30)
          .height(30)
          .borderRadius(9)
          .backgroundColor(this.palette.subtle);

          Column({ space: 2 }) {
            Row({ space: 6 }) {
              Text('ROLE.md')
                .fontSize(scaledFont(14, this.store.textSizeIndex))
                .fontFamily(MONO_FONT_FAMILY)
                .fontWeight(FontWeight.Medium)
                .fontColor(this.palette.ink);
              if (botHasDeliveryRules(this.bot()!.roleMarkdown)) {
                Text(botV2Strings(this.lang()).deliveryRulesBadge)
                  .fontSize(scaledFont(10.5, this.store.textSizeIndex))
                  .fontWeight(FontWeight.Medium)
                  .fontColor(this.palette.control)
                  .padding({ left: 6, right: 6, top: 2, bottom: 2 })
                  .backgroundColor(this.palette.controlTint)
                  .borderRadius(999);
              }
            }
            .alignItems(VerticalAlign.Center);

            Text(botV2Strings(this.lang()).roleLinesCount.replace('{n}', String(this.roleLineCount(this.bot()!))) +
              ((this.bot()!.roleChangedAt ?? 0) > 0
                ? ` · ${relativeTimeText(this.bot()!.roleChangedAt ?? 0, this.lang())}`
                : ''))
              .fontSize(scaledFont(12, this.store.textSizeIndex))
              .fontColor(this.palette.ink3);
          }
          .layoutWeight(1)
          .alignItems(HorizontalAlign.Start);

          YuyuIcon({ icon: 'chevron-right', iconSize: 12, tint: this.palette.faint });
        }
        .width('100%')
        .padding(13)
        .alignItems(VerticalAlign.Center)
        .onClick((): void => {
          this.roleDraft = this.bot()!.roleMarkdown;
          this.roleEditMode = false;
          this.roleEditorOpen = true;
        });

        Divider().color(this.palette.lineSubtle).strokeWidth(0.5).margin({ left: 53 });

        // Bot memory compact row + quick add
        Row({ space: 10 }) {
          Stack({ alignContent: Alignment.Center }) {
            YuyuIcon({
              icon: 'brain',
              iconSize: 15,
              tint: this.proposals().length > 0 ? this.palette.att : this.palette.ink2,
            });
          }
          .width(30)
          .height(30)
          .borderRadius(9)
          .backgroundColor(this.proposals().length > 0 ? this.palette.attTint : this.palette.subtle);

          Column({ space: 1 }) {
            Text(botV2Strings(this.lang()).memorySummaryHeader)
              .fontSize(scaledFont(14, this.store.textSizeIndex))
              .fontWeight(FontWeight.Medium)
              .fontColor(this.palette.ink);
            Text(botV2Strings(this.lang()).memoriesCount
              .replace('{n}', String(Math.max(this.memoryCount, this.bot()!.memoryCount))))
              .fontSize(scaledFont(12, this.store.textSizeIndex))
              .fontColor(this.palette.ink3);
          }
          .layoutWeight(1)
          .alignItems(HorizontalAlign.Start)
          .onClick((): void => this.onOpenPanel(this.hostId, this.bot()!.id, 'memory'));

          if (this.proposals().length > 0) {
            Text(botV2Strings(this.lang()).pendingProposalsBadge.replace('{n}', String(this.proposals().length)))
              .fontSize(scaledFont(11, this.store.textSizeIndex))
              .fontWeight(FontWeight.Medium)
              .fontColor(this.palette.att)
              .padding({ left: 7, right: 7, top: 2.5, bottom: 2.5 })
              .backgroundColor(this.palette.attTint)
              .borderRadius(999);
          } else if (this.online()) {
            Text(botV2Strings(this.lang()).addAction)
              .fontSize(scaledFont(12, this.store.textSizeIndex))
              .fontWeight(FontWeight.Medium)
              .fontColor(this.palette.control)
              .padding({ left: 8, right: 8, top: 4, bottom: 4 })
              .backgroundColor(this.palette.controlTint)
              .borderRadius(999)
              .onClick((): void => {
                this.memDraftTitle = '';
                this.memDraftDesc = '';
                this.memDraftBody = '';
                this.memError = '';
                this.addMemoryOpen = true;
              });
          }
          YuyuIcon({ icon: 'chevron-right', iconSize: 12, tint: this.palette.faint });
        }
        .width('100%')
        .padding(13)
        .alignItems(VerticalAlign.Center)
        .onClick((): void => this.onOpenPanel(this.hostId, this.bot()!.id, 'memory'));
      }
      .width('100%')
      .backgroundColor(this.palette.card)
      .borderRadius(15)
      .border({ width: 0.5, color: this.palette.line });

      // Hidden while the computer does not offer a personal assistant.
      if (this.store.hostSupportsPersonalAgent(this.hostId)) {
        Column({ space: 0 }) {
          Row({ space: 12 }) {
            Column({ space: 2 }) {
              Text(this.personalCopy().settingsPersonalToggleTitle)
                .fontSize(scaledFont(14, this.store.textSizeIndex))
                .fontWeight(FontWeight.Medium)
                .fontColor(this.palette.ink);
              Text(this.personalCopy().settingsPersonalToggleDesc)
                .fontSize(scaledFont(12, this.store.textSizeIndex))
                .fontColor(this.palette.ink3);
            }
            .layoutWeight(1)
            .alignItems(HorizontalAlign.Start);

            HostSwitch({
              on: this.store.isPersonalBot(this.bot()!),
              usable: this.online() && !this.savingPersonal,
              tint: this.palette.control,
              label: this.personalCopy().settingsPersonalToggleTitle,
              palette: this.palette,
              language: this.lang(),
              current: (): boolean => this.store.isPersonalBot(this.bot()!),
              change: (on: boolean): Promise<void> => this.togglePersonalAssistant(this.bot()!, on),
            });
          }
          .width('100%')
          .padding(14)
          .alignItems(VerticalAlign.Center);

          if (this.store.isPersonalBot(this.bot()!)) {
            if (this.routingMode() !== undefined) {
              Divider().color(this.palette.lineSubtle).strokeWidth(0.5).margin({ left: 14 });

              Row({ space: 8 }) {
                Column({ space: 2 }) {
                  Text(this.personalCopy().settingsRoutingModeTitle)
                    .fontSize(scaledFont(14, this.store.textSizeIndex))
                    .fontWeight(FontWeight.Medium)
                    .fontColor(this.palette.ink);
                  Text(this.routingMode() === 'confirm'
                    ? this.personalCopy().settingsRoutingModeConfirmDesc
                    : this.personalCopy().settingsRoutingModeAutoDesc)
                    .fontSize(scaledFont(12, this.store.textSizeIndex))
                    .fontColor(this.palette.ink3);
                }
                .layoutWeight(1)
                .alignItems(HorizontalAlign.Start);
                Text(this.routingModeName(this.routingMode()!))
                  .fontSize(scaledFont(13.5, this.store.textSizeIndex))
                  .fontColor(this.palette.ink3);
                YuyuIcon({ icon: 'chevron-down', iconSize: 12, tint: this.palette.faint });
              }
              .width('100%')
              .padding(14)
              .alignItems(VerticalAlign.Center)
              .enabled(this.online() && !this.savingPersonal)
              .bindMenu(this.RoutingModeMenu(this.bot()!));
            }
          } else {
            Divider().color(this.palette.lineSubtle).strokeWidth(0.5).margin({ left: 14 });

            Row({ space: 12 }) {
              Column({ space: 2 }) {
                Text(this.personalCopy().settingsAutoRouteTitle)
                  .fontSize(scaledFont(14, this.store.textSizeIndex))
                  .fontWeight(FontWeight.Medium)
                  .fontColor(this.palette.ink);
                Text(this.personalCopy().settingsAutoRouteDesc)
                  .fontSize(scaledFont(12, this.store.textSizeIndex))
                  .fontColor(this.palette.ink3);
              }
              .layoutWeight(1)
              .alignItems(HorizontalAlign.Start);

              HostSwitch({
                on: effectiveAcceptAutoRoute(this.bot()!),
                usable: this.online() && !this.savingRouting,
                tint: this.palette.control,
                label: this.personalCopy().settingsAutoRouteTitle,
                palette: this.palette,
                language: this.lang(),
                current: (): boolean => effectiveAcceptAutoRoute(this.bot()!),
                change: (on: boolean): Promise<void> => this.saveAutoRoute(this.bot()!, on),
              });
            }
            .width('100%')
            .padding(14)
            .alignItems(VerticalAlign.Center);

            Divider().color(this.palette.lineSubtle).strokeWidth(0.5).margin({ left: 14 });

            Column({ space: 7 }) {
              Row({ space: 8 }) {
                Text(this.personalCopy().settingsSpecialtiesTitle)
                  .fontSize(scaledFont(13.5, this.store.textSizeIndex))
                  .fontWeight(FontWeight.Medium)
                  .fontColor(this.palette.ink)
                  .layoutWeight(1);
                if (this.specialtiesDirty(this.bot()!)) {
                  Text(botV2Strings(this.lang()).save)
                    .fontSize(scaledFont(12.5, this.store.textSizeIndex))
                    .fontWeight(FontWeight.Medium)
                    .fontColor(this.palette.control)
                    .padding({ left: 10, right: 10, top: 4, bottom: 4 })
                    .backgroundColor(this.palette.controlTint)
                    .borderRadius(999)
                    .enabled(this.online())
                    .onClick((): void => { void this.saveSpecialties(this.bot()!); });
                }
              }
              .width('100%')
              .alignItems(VerticalAlign.Center);

              TextInput({
                text: this.specialtiesDraft,
                placeholder: this.personalCopy().settingsSpecialtiesPlaceholder,
              })
                .fontSize(scaledFont(13.5, this.store.textSizeIndex))
                .fontColor(this.palette.ink)
                .placeholderColor(this.palette.faint)
                .backgroundColor(this.palette.subtle)
                .borderRadius(10)
                .padding({ left: 11, right: 11, top: 9, bottom: 9 })
                .enabled(this.online() && !this.savingRouting)
                .onChange((v: string): void => { this.specialtiesDraft = v; });

              Text(this.personalCopy().settingsSpecialtiesHint)
                .fontSize(scaledFont(11.5, this.store.textSizeIndex))
                .fontColor(this.palette.ink3)
                .width('100%');
            }
            .width('100%')
            .padding(14)
            .alignItems(HorizontalAlign.Start);
          }
        }
        .width('100%')
        .backgroundColor(this.palette.card)
        .borderRadius(15)
        .border({ width: 0.5, color: this.palette.line });
      }
    }
    .width('100%');
  }

  // Section 2: Model (Agent / Model / Effort + persistent Default chat level)
  @Builder
  private ModelSection() {
    Column({ space: 6 }) {
      this.SectionHeading(botV2Strings(this.lang()).settingsJumpModel);

      Column({ space: 0 }) {
        Row({ space: 8 }) {
          Text(botV2Strings(this.lang()).agentLabel)
            .fontSize(scaledFont(14, this.store.textSizeIndex))
            .fontColor(this.palette.ink)
            .layoutWeight(1);
          Text(this.store.agentNameForHost(this.hostId, this.bot()!.agentId))
            .fontSize(scaledFont(13.5, this.store.textSizeIndex))
            .fontColor(this.palette.ink3);
          YuyuIcon({ icon: 'chevron-down', iconSize: 12, tint: this.palette.faint });
        }
        .width('100%')
        .padding({ left: 14, right: 14, top: 13, bottom: 13 })
        .enabled(this.online())
        .bindMenu(this.AgentMenu(this.bot()!));

        if (this.modelChoices(this.bot()!).length > 0) {
          Divider().color(this.palette.lineSubtle).strokeWidth(0.5).margin({ left: 14 });
          Row({ space: 8 }) {
            Text(botV2Strings(this.lang()).modelLabel)
              .fontSize(scaledFont(14, this.store.textSizeIndex))
              .fontColor(this.palette.ink)
              .layoutWeight(1);
            Text(this.currentModelLabel(this.bot()!))
              .fontSize(scaledFont(13.5, this.store.textSizeIndex))
              .fontColor(this.palette.ink3);
            YuyuIcon({ icon: 'chevron-down', iconSize: 12, tint: this.palette.faint });
          }
          .width('100%')
          .padding({ left: 14, right: 14, top: 13, bottom: 13 })
          .enabled(this.online())
          .bindMenu(this.ModelMenu(this.bot()!));
        }

        if (this.effortChoices(this.bot()!).length > 0) {
          Divider().color(this.palette.lineSubtle).strokeWidth(0.5).margin({ left: 14 });
          Row({ space: 8 }) {
            Text(botV2Strings(this.lang()).effortLabel)
              .fontSize(scaledFont(14, this.store.textSizeIndex))
              .fontColor(this.palette.ink)
              .layoutWeight(1);
            Text(this.currentEffortLabel(this.bot()!))
              .fontSize(scaledFont(13.5, this.store.textSizeIndex))
              .fontColor(this.palette.ink3);
            YuyuIcon({ icon: 'chevron-down', iconSize: 12, tint: this.palette.faint });
          }
          .width('100%')
          .padding({ left: 14, right: 14, top: 13, bottom: 13 })
          .enabled(this.online())
          .bindMenu(this.EffortMenu(this.bot()!));
        }

        Divider().color(this.palette.lineSubtle).strokeWidth(0.5).margin({ left: 14 });

        Column({ space: 8 }) {
          Text(botV2Strings(this.lang()).defaultChatLevel)
            .fontSize(scaledFont(13.5, this.store.textSizeIndex))
            .fontWeight(FontWeight.Medium)
            .fontColor(this.palette.ink)
            .width('100%');
          Row({ space: 6 }) {
            ForEach(BOT_GRANT_LEVELS, (lvl: BotGrantLevel) => {
              Text(grantLevelShort(lvl, this.lang()))
                .layoutWeight(1)
                .textAlign(TextAlign.Center)
                .fontSize(scaledFont(12, this.store.textSizeIndex))
                .fontWeight((this.bot()!.chatLevel ?? BOT_DEFAULT_CHAT_LEVEL) === lvl ? FontWeight.Medium : FontWeight.Normal)
                .fontColor((this.bot()!.chatLevel ?? BOT_DEFAULT_CHAT_LEVEL) === lvl
                  ? (lvl === 'full' ? this.palette.dangerStrong : this.palette.primaryInk)
                  : this.palette.ink2)
                .padding({ top: 7, bottom: 7 })
                .backgroundColor((this.bot()!.chatLevel ?? BOT_DEFAULT_CHAT_LEVEL) === lvl
                  ? (lvl === 'full' ? this.palette.dangerTint : this.palette.primaryBg)
                  : this.palette.subtle)
                .borderRadius(9)
                .enabled(this.online())
                .onClick((): void => {
                  if (lvl === 'full') this.confirmFullChatLevel();
                  else void this.patchBot({ chatLevel: lvl });
                });
            }, (lvl: BotGrantLevel): string => `dcl-${lvl}`);
          }
          .width('100%');
        }
        .width('100%')
        .padding(14);
      }
      .width('100%')
      .backgroundColor(this.palette.card)
      .borderRadius(15)
      .border({ width: 0.5, color: this.palette.line });
    }
    .width('100%');
  }

  // Section 3: Access (pending grantAsks, place/SSH grants, MCP tool grants, <Bot>'s files)
  @Builder
  private AccessSection() {
    Column({ space: 8 }) {
      this.SectionHeading(
        botV2Strings(this.lang()).settingsJumpAccess,
        botV2Strings(this.lang()).addResourceTitle,
        (): void => { this.addResourceOpen = true; },
      );

      // Pending grantAsks banners
      if ((this.bot()!.grantAsks ?? []).length > 0) {
        ForEach(this.bot()!.grantAsks ?? [], (ask: BotGrantAsk) => {
          Row({ space: 10 }) {
            Column().width(8).height(8).borderRadius(4).backgroundColor(this.palette.attDot);
            Column({ space: 2 }) {
              Text(this.grantAskTitle(ask))
                .fontSize(scaledFont(14, this.store.textSizeIndex))
                .fontWeight(FontWeight.Medium)
                .fontColor(this.palette.ink)
                .maxLines(1)
                .textOverflow({ overflow: TextOverflow.Ellipsis });
              Text(this.grantAskSubtitle(ask))
                .fontSize(scaledFont(12, this.store.textSizeIndex))
                .fontColor(this.palette.att)
                .maxLines(ask.unregisterProjectOnly === true ? 5 : 1)
                .textOverflow({ overflow: TextOverflow.Ellipsis });
            }
            .layoutWeight(1)
            .alignItems(HorizontalAlign.Start);

            Row({ space: 3 }) {
              Text(botV2Strings(this.lang()).reviewAction)
                .fontSize(scaledFont(12.5, this.store.textSizeIndex))
                .fontWeight(FontWeight.Medium)
                .fontColor(this.palette.att);
              YuyuIcon({ icon: 'chevron-right', iconSize: 11, tint: this.palette.att });
            }
          }
          .width('100%')
          .padding({ left: 13, right: 13, top: 11, bottom: 11 })
          .backgroundColor(this.palette.attTint)
          .borderRadius(14)
          .border({ width: 0.5, color: this.palette.attRing })
          .onClick((): void => this.onOpenSession(`${this.hostId}/${ask.sessionId}`));
        }, (ask: BotGrantAsk): string => `ga-${ask.id}:${ask.unregisterProjectOnly === true}:${ask.hostName}:${ask.projectName ?? ''}`);
      }

      // Place & SSH grants card
      if (this.placeAndSshGrants(this.bot()!).length === 0) {
        Column({ space: 8 }) {
          Text(botV2Strings(this.lang()).noResourcesGranted)
            .fontSize(scaledFont(14, this.store.textSizeIndex))
            .fontWeight(FontWeight.Medium)
            .fontColor(this.palette.ink);
          Text(botV2Strings(this.lang()).noResourcesGrantedBody.replace('{name}', this.bot()!.name))
            .fontSize(scaledFont(12.5, this.store.textSizeIndex))
            .fontColor(this.palette.ink3)
            .textAlign(TextAlign.Center);
          if (this.online()) {
            Button(botV2Strings(this.lang()).addResourceTitle, { type: ButtonType.Normal })
              .height(36)
              .padding({ left: 14, right: 14 })
              .fontSize(scaledFont(13, this.store.textSizeIndex))
              .fontWeight(FontWeight.Medium)
              .fontColor(this.palette.primaryInk)
              .backgroundColor(this.palette.primaryBg)
              .borderRadius(10)
              .enabled(!this.savingGrants)
              .onClick((): void => { this.addResourceOpen = true; });
          }
        }
        .width('100%')
        .padding(16)
        .backgroundColor(this.palette.card)
        .borderRadius(15)
        .border({ width: 0.5, color: this.palette.line });
      } else {
        Column({ space: 0 }) {
          ForEach(this.placeAndSshGrants(this.bot()!), (grant: BotGrant, idx: number) => {
            if (idx > 0) Divider().color(this.palette.lineSubtle).strokeWidth(0.5).margin({ left: 40 });
            Row({ space: 10 }) {
              YuyuIcon({
                icon: grant.kind === 'ssh' ? 'terminal' : (grant.kind === 'computer' ? 'computer' : 'folder'),
                iconSize: 16,
                tint: grant.kind === 'folder' || grant.kind === 'project' ? this.palette.folder : this.palette.ink2,
              });
              Column({ space: 2 }) {
                Text(this.grantLabel(grant))
                  .fontSize(scaledFont(14, this.store.textSizeIndex))
                  .fontWeight(FontWeight.Medium)
                  .fontColor(this.palette.ink)
                  .wordBreak(WordBreak.BREAK_ALL);
              }
              .layoutWeight(1)
              .alignItems(HorizontalAlign.Start);

              Row({ space: 4 }) {
                if (grant.kind === 'ssh') {
                  BotSshLevelPill({
                    level: grant.level,
                    palette: this.palette,
                    lang: this.lang(),
                    textSizeIndex: this.store.textSizeIndex,
                  });
                } else if (grant.kind !== 'mcp_tool') {
                  BotGrantLevelPill({
                    level: grant.level,
                    palette: this.palette,
                    lang: this.lang(),
                    textSizeIndex: this.store.textSizeIndex,
                  });
                }
                YuyuIcon({ icon: 'chevron-down', iconSize: 11, tint: this.palette.faint });
              }
              .enabled(this.online() && !this.savingGrants)
              .bindMenu(this.GrantLevelMenu(this.bot()!, grant));
            }
            .width('100%')
            .padding({ left: 13, right: 13, top: 11, bottom: 11 });
          }, (g: BotGrant): string => botGrantKey(g));
        }
        .width('100%')
        .backgroundColor(this.palette.card)
        .borderRadius(15)
        .border({ width: 0.5, color: this.palette.line });
      }

      // Bot-scoped MCP tool grants (PR #120)
      Column({ space: 6 }) {
        Text(botV2Strings(this.lang()).mcpToolGrantsHeader)
          .fontSize(scaledFont(12, this.store.textSizeIndex))
          .fontWeight(FontWeight.Medium)
          .fontColor(this.palette.ink3)
          .padding({ left: 4 });

        if (this.mcpToolGrants(this.bot()!).length === 0) {
          Text(botV2Strings(this.lang()).noMcpToolGrants)
            .fontSize(scaledFont(12.5, this.store.textSizeIndex))
            .fontColor(this.palette.ink3)
            .width('100%')
            .padding(13)
            .backgroundColor(this.palette.card)
            .borderRadius(14)
            .border({ width: 0.5, color: this.palette.line });
        } else {
          Column({ space: 0 }) {
            ForEach(this.mcpToolGrants(this.bot()!), (grant: BotGrantMcpTool, idx: number) => {
              if (idx > 0) Divider().color(this.palette.lineSubtle).strokeWidth(0.5).margin({ left: 53 });
              Row({ space: 10 }) {
                Stack({ alignContent: Alignment.Center }) {
                  YuyuIcon({ icon: 'mcp', iconSize: 15, tint: this.palette.control });
                }
                .width(30)
                .height(30)
                .borderRadius(9)
                .backgroundColor(this.palette.controlTint);

                Column({ space: 1 }) {
                  Text(grant.tool)
                    .fontSize(scaledFont(13.5, this.store.textSizeIndex))
                    .fontFamily(MONO_FONT_FAMILY)
                    .fontWeight(FontWeight.Medium)
                    .fontColor(this.palette.ink)
                    .maxLines(1)
                    .textOverflow({ overflow: TextOverflow.Ellipsis });
                  Text(grant.server)
                    .fontSize(scaledFont(11.5, this.store.textSizeIndex))
                    .fontColor(this.palette.ink3)
                    .maxLines(1);
                }
                .layoutWeight(1)
                .alignItems(HorizontalAlign.Start);

                Button(botV2Strings(this.lang()).revokeAction, { type: ButtonType.Normal })
                  .height(30)
                  .padding({ left: 10, right: 10 })
                  .fontSize(scaledFont(12, this.store.textSizeIndex))
                  .fontWeight(FontWeight.Medium)
                  .fontColor(this.palette.dangerStrong)
                  .backgroundColor(this.palette.dangerTint)
                  .borderRadius(8)
                  .enabled(this.online() && !this.savingGrants)
                  .onClick((): void => this.revokeMcpToolGrant(this.bot()!, grant.server, grant.tool));
              }
              .width('100%')
              .padding({ left: 13, right: 13, top: 10, bottom: 10 });
            }, (g: BotGrantMcpTool): string => `mcp-${g.server}\0${g.tool}`);
          }
          .width('100%')
          .backgroundColor(this.palette.card)
          .borderRadius(14)
          .border({ width: 0.5, color: this.palette.line });
        }
      }
      .width('100%')
      .alignItems(HorizontalAlign.Start);

      // <Bot>'s files row
      Row({ space: 10 }) {
        Stack({ alignContent: Alignment.Center }) {
          YuyuIcon({ icon: 'folder', iconSize: 15, tint: this.palette.folder });
        }
        .width(30)
        .height(30)
        .borderRadius(9)
        .backgroundColor(this.palette.subtle);

        Column({ space: 1 }) {
          Text(botV2Strings(this.lang()).filesTab)
            .fontSize(scaledFont(14, this.store.textSizeIndex))
            .fontWeight(FontWeight.Medium)
            .fontColor(this.palette.ink);
          Text(this.spaceTotalBytes > 0
            ? `${this.spaceFileCount} · ${byteSizeText(this.spaceTotalBytes)}`
            : botV2Strings(this.lang()).workspaceQuickSubtitle)
            .fontSize(scaledFont(12, this.store.textSizeIndex))
            .fontColor(this.palette.ink3);
        }
        .layoutWeight(1)
        .alignItems(HorizontalAlign.Start);

        YuyuIcon({ icon: 'chevron-right', iconSize: 12, tint: this.palette.faint });
      }
      .width('100%')
      .padding({ left: 13, right: 13, top: 11, bottom: 11 })
      .backgroundColor(this.palette.card)
      .borderRadius(14)
      .border({ width: 0.5, color: this.palette.line })
      .alignItems(VerticalAlign.Center)
      .onClick((): void => this.onOpenPanel(this.hostId, this.bot()!.id, 'space'));
    }
    .width('100%');
  }

  // Section 4: Who can call it (Direct chats, Channels, Webhooks w/ PR #120 auth badges, Routines, Private & Handoffs)
  @Builder
  private WhoCanCallSection() {
    Column({ space: 8 }) {
      this.SectionHeading(botV2Strings(this.lang()).settingsJumpWhoCanCall);

      // Direct chats
      Column({ space: 0 }) {
        Text(botV2Strings(this.lang()).directChatsHeader)
          .fontSize(scaledFont(11.5, this.store.textSizeIndex))
          .fontWeight(FontWeight.Medium)
          .fontColor(this.palette.ink3)
          .padding({ left: 14, right: 14, top: 11, bottom: 6 })
          .width('100%');

        if (this.directChats(this.bot()!).length === 0) {
          Text(botV2Strings(this.lang()).noDirectChats)
            .fontSize(scaledFont(13, this.store.textSizeIndex))
            .fontColor(this.palette.ink3)
            .padding({ left: 14, right: 14, bottom: 12 })
            .width('100%');
        } else {
          ForEach(this.directChats(this.bot()!).slice(0, 6), (chat: BotChat, idx: number) => {
            if (idx > 0) Divider().color(this.palette.lineSubtle).strokeWidth(0.5).margin({ left: 46 });
            Row({ space: 10 }) {
              YuyuIcon({
                icon: isBotDefaultChat(this.bot()!, chat) ? 'star-filled' : 'chat',
                iconSize: 14,
                tint: isBotDefaultChat(this.bot()!, chat) ? this.palette.fox : this.palette.ink3,
              });
              Text(this.chatTitle(chat))
                .fontSize(scaledFont(14, this.store.textSizeIndex))
                .fontWeight(FontWeight.Medium)
                .fontColor(this.palette.ink)
                .maxLines(1)
                .textOverflow({ overflow: TextOverflow.Ellipsis })
                .layoutWeight(1);
              YuyuIcon({ icon: 'chevron-right', iconSize: 12, tint: this.palette.faint });
            }
            .width('100%')
            .padding({ left: 14, right: 14, top: 10, bottom: 10 })
            .onClick((): void => this.onOpenChat(this.hostId, this.bot()!.id, chat.id));
          }, (chat: BotChat): string => `dc-${chat.id}-${chat.title}`);
        }
      }
      .width('100%')
      .backgroundColor(this.palette.card)
      .borderRadius(15)
      .border({ width: 0.5, color: this.palette.line });

      // Installed chat channels
      Column({ space: 0 }) {
        Text(botV2Strings(this.lang()).channelsSection)
          .fontSize(scaledFont(11.5, this.store.textSizeIndex))
          .fontWeight(FontWeight.Medium)
          .fontColor(this.palette.ink3)
          .padding({ left: 14, right: 14, top: 11, bottom: 6 })
          .width('100%');

        if (this.hostChannels().length === 0) {
          Column({ space: 7 }) {
            Text(botV2Strings(this.lang()).noChannelsInstalled)
              .fontSize(scaledFont(13, this.store.textSizeIndex))
              .fontColor(this.palette.ink2);
            Text(botV2Strings(this.lang()).channelPluginMarketplaceHint)
              .fontSize(scaledFont(12, this.store.textSizeIndex))
              .fontColor(this.palette.ink3);
            if (this.onOpenMarketplace !== undefined) {
              Row({ space: 5 }) {
                YuyuIcon({ icon: 'marketplace', iconSize: 13.5, tint: this.palette.control });
                Text(botStrings(this.lang()).openMarketplacePlugins)
                  .fontSize(scaledFont(12.5, this.store.textSizeIndex))
                  .fontWeight(FontWeight.Medium)
                  .fontColor(this.palette.control);
                YuyuIcon({ icon: 'chevron-right', iconSize: 12, tint: this.palette.control });
              }
              .padding({ left: 10, right: 10, top: 6, bottom: 6 })
              .borderRadius(9)
              .backgroundColor(this.palette.controlTint)
              .onClick((): void => {
                if (this.onOpenMarketplace !== undefined) {
                  this.onOpenMarketplace(this.hostId);
                }
              });
            }
          }
          .width('100%')
          .alignItems(HorizontalAlign.Start)
          .padding({ left: 14, right: 14, bottom: 12 });
        } else {
          ForEach(this.hostChannels(), (ch: BotChannelView, idx: number) => {
            if (idx > 0) Divider().color(this.palette.lineSubtle).strokeWidth(0.5).margin({ left: 58 });
            Row({ space: 10 }) {
              BotPluginIconTile({
                channel: ch,
                tileSize: 32,
                radius: 8,
                palette: this.palette,
                lang: this.lang(),
                isDark: this.isDark,
              });
              Column({ space: 1 }) {
                Text(botChannelTitle(ch, this.lang()))
                  .fontSize(scaledFont(14, this.store.textSizeIndex))
                  .fontWeight(FontWeight.Medium)
                  .fontColor(this.palette.ink);
                Text(botChannelEffectiveMode(ch) === 'connections'
                  ? (botChannelConnectionFor(ch, this.bot()!.id)?.identity?.label ??
                    (botChannelConnectionFor(ch, this.bot()!.id) !== undefined
                      ? botV2Strings(this.lang()).channelConnectedStatus
                      : botV2Strings(this.lang()).channelNotConnectedStatus))
                  : (ch.state === 'connected'
                    ? botV2Strings(this.lang()).channelConnectedStatus
                    : botV2Strings(this.lang()).channelNotConnectedStatus))
                  .fontSize(scaledFont(12, this.store.textSizeIndex))
                  .fontColor(this.palette.ink3);
              }
              .layoutWeight(1)
              .alignItems(HorizontalAlign.Start);
              YuyuIcon({ icon: 'chevron-right', iconSize: 12, tint: this.palette.faint });
            }
            .width('100%')
            .padding({ left: 14, right: 14, top: 10, bottom: 10 })
            .onClick((): void => this.onOpenChannel(this.hostId, this.bot()!.id, ch.channelKey));
          }, (ch: BotChannelView): string => `ch-${ch.channelKey}-${ch.state}`);
        }
      }
      .width('100%')
      .backgroundColor(this.palette.card)
      .borderRadius(15)
      .border({ width: 0.5, color: this.palette.line });

      // Webhooks (PR #120 flexible auth modes)
      Column({ space: 0 }) {
        Row() {
          Text(botV2Strings(this.lang()).webhooksHeader)
            .fontSize(scaledFont(11.5, this.store.textSizeIndex))
            .fontWeight(FontWeight.Medium)
            .fontColor(this.palette.ink3)
            .layoutWeight(1);
          if (this.online() && !this.collab(this.bot()!).isPrivate) {
            Row({ space: 3 }) {
              YuyuIcon({ icon: 'plus', iconSize: 12, tint: this.palette.control });
              Text(botV2Strings(this.lang()).newWebhookAction)
                .fontSize(scaledFont(12, this.store.textSizeIndex))
                .fontWeight(FontWeight.Medium)
                .fontColor(this.palette.control);
            }
            .onClick((): void => { this.newWebhookOpen = true; });
          }
        }
        .width('100%')
        .padding({ left: 14, right: 14, top: 11, bottom: 6 });

        if (this.collab(this.bot()!).isPrivate) {
          Text(botV2Strings(this.lang()).privateNoWebhooksFooter)
            .fontSize(scaledFont(12.5, this.store.textSizeIndex))
            .fontColor(this.palette.ink3)
            .padding({ left: 14, right: 14, bottom: 12 })
            .width('100%');
        } else if ((this.bot()!.webhooks ?? []).length === 0) {
          Text(botV2Strings(this.lang()).noWebhooksYet)
            .fontSize(scaledFont(13, this.store.textSizeIndex))
            .fontColor(this.palette.ink3)
            .padding({ left: 14, right: 14, bottom: 12 })
            .width('100%');
        } else {
          ForEach(this.bot()!.webhooks ?? [], (wh: BotWebhook, idx: number) => {
            if (idx > 0) Divider().color(this.palette.lineSubtle).strokeWidth(0.5).margin({ left: 14 });
            Row({ space: 8 }) {
              Column({ space: 2 }) {
                Text(wh.name)
                  .fontSize(scaledFont(14, this.store.textSizeIndex))
                  .fontWeight(FontWeight.Medium)
                  .fontColor(this.palette.ink)
                  .maxLines(1)
                  .textOverflow({ overflow: TextOverflow.Ellipsis });
                Text(`${grantLevelShort(wh.maxLevel, this.lang())}${wh.project !== undefined ? ` · ${wh.project.name}` : ''}`)
                  .fontSize(scaledFont(12, this.store.textSizeIndex))
                  .fontColor(this.palette.ink3)
                  .maxLines(1);
              }
              .layoutWeight(1)
              .alignItems(HorizontalAlign.Start);

              Text(wh.enabled ? botV2Strings(this.lang()).webhookEnabled : botStrings(this.lang()).paused)
                .fontSize(scaledFont(11, this.store.textSizeIndex))
                .fontWeight(FontWeight.Medium)
                .fontColor(wh.enabled ? this.palette.success : this.palette.ink3)
                .padding({ left: 7, right: 7, top: 2.5, bottom: 2.5 })
                .backgroundColor(wh.enabled ? this.palette.successTint : this.palette.subtle)
                .borderRadius(999)
                .maxLines(1);

              Text(webhookAuthModeBadge(wh.authMode, this.lang()))
                .fontSize(scaledFont(11, this.store.textSizeIndex))
                .fontWeight(FontWeight.Medium)
                .fontColor(wh.authMode === 'none'
                  ? this.palette.warning
                  : (wh.authMode === 'token' ? this.palette.control : this.palette.ink3))
                .padding({ left: 7, right: 7, top: 2.5, bottom: 2.5 })
                .backgroundColor(wh.authMode === 'none'
                  ? this.palette.warningTint
                  : (wh.authMode === 'token' ? this.palette.controlTint : this.palette.subtle))
                .borderRadius(999);

              YuyuIcon({ icon: 'chevron-right', iconSize: 12, tint: this.palette.faint });
            }
            .width('100%')
            .padding({ left: 14, right: 14, top: 10, bottom: 10 })
            .onClick((): void => this.onOpenWebhook(this.hostId, this.bot()!.id, wh.id));
          }, (wh: BotWebhook): string => `wh-${wh.id}-${wh.enabled}-${wh.name}-${wh.authMode}`);
        }
      }
      .width('100%')
      .backgroundColor(this.palette.card)
      .borderRadius(15)
      .border({ width: 0.5, color: this.palette.line });

      // Bot Routines
      if (this.botRoutines(this.bot()!).length > 0) {
        Column({ space: 0 }) {
          Text(botV2Strings(this.lang()).botRoutinesHeader)
            .fontSize(scaledFont(11.5, this.store.textSizeIndex))
            .fontWeight(FontWeight.Medium)
            .fontColor(this.palette.ink3)
            .padding({ left: 14, right: 14, top: 11, bottom: 6 })
            .width('100%');

          ForEach(this.botRoutines(this.bot()!), (routine: Routine, idx: number) => {
            if (idx > 0) Divider().color(this.palette.lineSubtle).strokeWidth(0.5).margin({ left: 40 });
            Row({ space: 10 }) {
              YuyuIcon({ icon: 'routines', iconSize: 15, tint: routine.enabled ? this.palette.control : this.palette.ink3 });
              Text(routine.name)
                .fontSize(scaledFont(14, this.store.textSizeIndex))
                .fontWeight(FontWeight.Medium)
                .fontColor(this.palette.ink)
                .maxLines(1)
                .textOverflow({ overflow: TextOverflow.Ellipsis })
                .layoutWeight(1);
              Text(routine.enabled ? botV2Strings(this.lang()).webhookEnabled : routineCopy(this.lang()).sectionOff)
                .fontSize(scaledFont(11, this.store.textSizeIndex))
                .fontWeight(FontWeight.Medium)
                .fontColor(routine.enabled ? this.palette.success : this.palette.ink3)
                .padding({ left: 7, right: 7, top: 2.5, bottom: 2.5 })
                .backgroundColor(routine.enabled ? this.palette.successTint : this.palette.subtle)
                .borderRadius(999)
                .maxLines(1);
              YuyuIcon({ icon: 'chevron-right', iconSize: 12, tint: this.palette.faint });
            }
            .width('100%')
            .padding({ left: 14, right: 14, top: 10, bottom: 10 })
            .onClick((): void => this.onOpenRoutine(this.hostId, routine.id));
          }, (r: Routine): string => `br-${r.id}-${r.enabled}-${r.name}`);
        }
        .width('100%')
        .backgroundColor(this.palette.card)
        .borderRadius(15)
        .border({ width: 0.5, color: this.palette.line });
      }

      // Collaboration & Private mode card
      Column({ space: 0 }) {
        Row({ space: 10 }) {
          Column({ space: 2 }) {
            Text(botV2Strings(this.lang()).acceptHandoffsLabel)
              .fontSize(scaledFont(14, this.store.textSizeIndex))
              .fontColor(this.palette.ink);
            Text(botV2Strings(this.lang()).acceptHandoffsBody)
              .fontSize(scaledFont(12, this.store.textSizeIndex))
              .fontColor(this.palette.ink3);
          }
          .layoutWeight(1)
          .alignItems(HorizontalAlign.Start);
          HostSwitch({
            on: this.collab(this.bot()!).acceptHandoffs,
            usable: this.online(),
            palette: this.palette,
            language: this.lang(),
            current: (): boolean => this.collab(this.bot()!).acceptHandoffs,
            change: (on: boolean): Promise<void> => this.updateCollab(this.bot()!, on, undefined, undefined),
          });
        }
        .width('100%')
        .padding(14);

        Divider().color(this.palette.lineSubtle).strokeWidth(0.5).margin({ left: 14 });

        Row({ space: 10 }) {
          Column({ space: 2 }) {
            Text(botV2Strings(this.lang()).privateBotLabel)
              .fontSize(scaledFont(14, this.store.textSizeIndex))
              .fontColor(this.palette.ink);
            Text(botV2Strings(this.lang()).privateBotBody)
              .fontSize(scaledFont(12, this.store.textSizeIndex))
              .fontColor(this.palette.ink3);
          }
          .layoutWeight(1)
          .alignItems(HorizontalAlign.Start);
          HostSwitch({
            on: this.collab(this.bot()!).isPrivate,
            usable: this.online(),
            palette: this.palette,
            language: this.lang(),
            current: (): boolean => this.collab(this.bot()!).isPrivate,
            change: (on: boolean): Promise<void> => this.updateCollab(this.bot()!, undefined, on, undefined),
          });
        }
        .width('100%')
        .padding(14);

        if (this.collab(this.bot()!).isPrivate) {
          Row({ space: 7 }) {
            YuyuIcon({ icon: 'alert', iconSize: 13, tint: this.palette.warning });
            Text(botV2Strings(this.lang()).privateModeActiveNote)
              .fontSize(scaledFont(11.5, this.store.textSizeIndex))
              .fontColor(this.palette.warning)
              .layoutWeight(1);
          }
          .width('100%')
          .padding({ left: 14, right: 14, bottom: 12 })
          .alignItems(VerticalAlign.Top);
        }

        if (this.peerBots().length > 0) {
          Divider().color(this.palette.lineSubtle).strokeWidth(0.5).margin({ left: 14 });
          Column({ space: 8 }) {
            Text(this.collab(this.bot()!).isPrivate
              ? botV2Strings(this.lang()).collabAllowExceptions
              : botV2Strings(this.lang()).collabBlockExceptions)
              .fontSize(scaledFont(12, this.store.textSizeIndex))
              .fontColor(this.palette.ink3)
              .width('100%');
            Flex({ wrap: FlexWrap.Wrap }) {
              ForEach(this.peerBots(), (peer: BotView) => {
                Text(peer.name)
                  .fontSize(scaledFont(12.5, this.store.textSizeIndex))
                  .fontWeight(this.collab(this.bot()!).exceptions.includes(peer.id) ? FontWeight.Medium : FontWeight.Normal)
                  .fontColor(this.collab(this.bot()!).exceptions.includes(peer.id) ? this.palette.primaryInk : this.palette.ink2)
                  .padding({ left: 10, right: 10, top: 5, bottom: 5 })
                  .margin({ right: 6, bottom: 6 })
                  .backgroundColor(this.collab(this.bot()!).exceptions.includes(peer.id) ? this.palette.primaryBg : this.palette.subtle)
                  .borderRadius(999)
                  .enabled(this.online())
                  .onClick((): void => this.toggleCollabException(this.bot()!, peer.id));
              }, (p: BotView): string => `peer-${p.id}`);
            }
            .width('100%');
          }
          .width('100%')
          .padding(14);
        }
      }
      .width('100%')
      .backgroundColor(this.palette.card)
      .borderRadius(15)
      .border({ width: 0.5, color: this.palette.line });

      // Recent handoffs
      if ((this.bot()!.handoffs ?? []).length > 0) {
        Column({ space: 8 }) {
          Text(botV2Strings(this.lang()).recentHandoffsHeader)
            .fontSize(scaledFont(12, this.store.textSizeIndex))
            .fontWeight(FontWeight.Medium)
            .fontColor(this.palette.ink3)
            .width('100%');
          ForEach((this.bot()!.handoffs ?? []).slice(0, 10), (ho: BotHandoffView) => {
            Row({ space: 8 }) {
              Column({ space: 1 }) {
                Text(ho.title)
                  .fontSize(scaledFont(13.5, this.store.textSizeIndex))
                  .fontColor(this.palette.ink)
                  .maxLines(1);
                Text(relativeTimeText(ho.createdAt, this.lang()))
                  .fontSize(scaledFont(11.5, this.store.textSizeIndex))
                  .fontColor(this.palette.ink3);
              }
              .layoutWeight(1)
              .alignItems(HorizontalAlign.Start);

              Text(this.handoffStatusText(ho))
                .fontSize(scaledFont(11, this.store.textSizeIndex))
                .fontWeight(FontWeight.Medium)
                .fontColor(this.handoffStatusInk(ho))
                .padding({ left: 7, right: 7, top: 2.5, bottom: 2.5 })
                .backgroundColor(this.handoffStatusTint(ho))
                .borderRadius(999)
                .maxLines(1);
            }
            .width('100%')
            .alignItems(VerticalAlign.Center);
          }, (ho: BotHandoffView): string => `${ho.id}:${this.handoffStatusText(ho)}:${this.handoffStatusInk(ho)}`);
        }
        .width('100%')
        .padding(14)
        .backgroundColor(this.palette.card)
        .borderRadius(15)
        .border({ width: 0.5, color: this.palette.line });
      }
    }
    .width('100%');
  }

  // Section 5: Notifications
  @Builder
  private NotificationsSection() {
    Column({ space: 6 }) {
      this.SectionHeading(botV2Strings(this.lang()).settingsJumpNotifications);

      Column({ space: 0 }) {
        Row() {
          Text(botV2Strings(this.lang()).notifyWhenWaiting)
            .fontSize(scaledFont(14, this.store.textSizeIndex))
            .fontColor(this.palette.ink)
            .layoutWeight(1);
          HostSwitch({
            on: this.notify(this.bot()!).waiting,
            usable: this.online(),
            palette: this.palette,
            language: this.lang(),
            current: (): boolean => this.notify(this.bot()!).waiting,
            change: (on: boolean): Promise<void> => this.updateNotify(this.bot()!, on, undefined, undefined),
          });
        }
        .width('100%')
        .padding({ left: 14, right: 14, top: 10, bottom: 10 });

        Divider().color(this.palette.lineSubtle).strokeWidth(0.5).margin({ left: 14 });

        Row() {
          Text(botV2Strings(this.lang()).notifyWhenDone)
            .fontSize(scaledFont(14, this.store.textSizeIndex))
            .fontColor(this.palette.ink)
            .layoutWeight(1);
          HostSwitch({
            on: this.notify(this.bot()!).done,
            usable: this.online(),
            palette: this.palette,
            language: this.lang(),
            current: (): boolean => this.notify(this.bot()!).done,
            change: (on: boolean): Promise<void> => this.updateNotify(this.bot()!, undefined, on, undefined),
          });
        }
        .width('100%')
        .padding({ left: 14, right: 14, top: 10, bottom: 10 });

        Divider().color(this.palette.lineSubtle).strokeWidth(0.5).margin({ left: 14 });

        Row() {
          Text(botV2Strings(this.lang()).notifyWhenFailed)
            .fontSize(scaledFont(14, this.store.textSizeIndex))
            .fontColor(this.palette.ink)
            .layoutWeight(1);
          HostSwitch({
            on: this.notify(this.bot()!).failed,
            usable: this.online(),
            palette: this.palette,
            language: this.lang(),
            current: (): boolean => this.notify(this.bot()!).failed,
            change: (on: boolean): Promise<void> => this.updateNotify(this.bot()!, undefined, undefined, on),
          });
        }
        .width('100%')
        .padding({ left: 14, right: 14, top: 10, bottom: 10 });
      }
      .width('100%')
      .backgroundColor(this.palette.card)
      .borderRadius(15)
      .border({ width: 0.5, color: this.palette.line });
    }
    .width('100%');
  }

  // Section 6: Limits
  @Builder
  private LimitsSection() {
    Column({ space: 6 }) {
      this.SectionHeading(botV2Strings(this.lang()).settingsJumpLimits);

      Column({ space: 0 }) {
        this.LimitOptionRow(
          'concurrent',
          botV2Strings(this.lang()).maxConcurrentLabel,
          botV2Strings(this.lang()).maxConcurrentHint,
        );
        Divider().color(this.palette.lineSubtle).strokeWidth(0.5).margin({ left: 14 });
        this.LimitOptionRow(
          'daily',
          botV2Strings(this.lang()).maxDailyLabel,
          botV2Strings(this.lang()).maxDailyHint,
        );
        Divider().color(this.palette.lineSubtle).strokeWidth(0.5).margin({ left: 14 });
        this.LimitOptionRow(
          'time',
          botV2Strings(this.lang()).timeLimitLabel,
          botV2Strings(this.lang()).timeLimitHint,
        );
        Divider().color(this.palette.lineSubtle).strokeWidth(0.5).margin({ left: 14 });
        this.LimitOptionRow(
          'rounds',
          botV2Strings(this.lang()).unattendedRoundsLabel,
          botV2Strings(this.lang()).unattendedRoundsHint,
        );
      }
      .width('100%')
      .backgroundColor(this.palette.card)
      .borderRadius(15)
      .border({ width: 0.5, color: this.palette.line });
    }
    .width('100%');
  }

  // Section 7: Computer
  @Builder
  private ComputerSection() {
    Column({ space: 6 }) {
      this.SectionHeading(botV2Strings(this.lang()).settingsJumpComputer);

      Column({ space: 0 }) {
        Row({ space: 10 }) {
          YuyuIcon({ icon: 'computer', iconSize: 16, tint: this.palette.ink2 });
          Text(botV2Strings(this.lang()).livesOn)
            .fontSize(scaledFont(14, this.store.textSizeIndex))
            .fontColor(this.palette.ink)
            .layoutWeight(1);
          Text(this.hostName())
            .fontSize(scaledFont(13.5, this.store.textSizeIndex))
            .fontColor(this.palette.ink3);
        }
        .width('100%')
        .padding({ left: 14, right: 14, top: 12, bottom: 12 });

        if (this.otherOnlineHosts().length > 0) {
          Divider().color(this.palette.lineSubtle).strokeWidth(0.5).margin({ left: 14 });
          Row({ space: 10 }) {
            YuyuIcon({ icon: 'computer', iconSize: 16, tint: this.palette.control });
            Text(botV2Strings(this.lang()).moveHomeComputerAction)
              .fontSize(scaledFont(14, this.store.textSizeIndex))
              .fontColor(this.palette.control)
              .layoutWeight(1);
            YuyuIcon({ icon: 'chevron-down', iconSize: 12, tint: this.palette.faint });
          }
          .width('100%')
          .padding(14)
          .enabled(this.online())
          .bindMenu(this.MoveHomeMenu);
        }
      }
      .width('100%')
      .backgroundColor(this.palette.card)
      .borderRadius(15)
      .border({ width: 0.5, color: this.palette.line });
    }
    .width('100%');
  }

  // Section 8: Pause or delete
  @Builder
  private PauseOrDeleteSection() {
    Column({ space: 8 }) {
      this.SectionHeading(botV2Strings(this.lang()).settingsJumpPauseOrDelete);

      Column({ space: 0 }) {
        Row({ space: 10 }) {
          YuyuIcon({ icon: this.bot()!.paused ? 'play' : 'pause', iconSize: 16, tint: this.palette.ink2 });
          Text(this.bot()!.paused
            ? botV2Strings(this.lang()).resumeNamedBot.replace('{name}', this.bot()!.name)
            : botV2Strings(this.lang()).pauseNamedBot.replace('{name}', this.bot()!.name))
            .fontSize(scaledFont(14, this.store.textSizeIndex))
            .fontColor(this.palette.ink)
            .layoutWeight(1);
        }
        .width('100%')
        .padding(14)
        .enabled(this.online())
        .onClick((): void => {
          this.store.setBotPaused(this.hostId, this.botId, !this.bot()!.paused)
            .catch((error: Error): void => this.showPersonalError(error, this.bot()!));
        });

        Divider().color(this.palette.lineSubtle).strokeWidth(0.5).margin({ left: 14 });

        Row({ space: 10 }) {
          YuyuIcon({ icon: 'refresh', iconSize: 16, tint: this.palette.warning });
          Text(botV2Strings(this.lang()).resetDefaultChatAction)
            .fontSize(scaledFont(14, this.store.textSizeIndex))
            .fontColor(this.palette.warning)
            .layoutWeight(1);
        }
        .width('100%')
        .padding(14)
        .enabled(this.online())
        .onClick((): void => this.confirmResetDefaultChat());

        Divider().color(this.palette.lineSubtle).strokeWidth(0.5).margin({ left: 14 });

        Row({ space: 10 }) {
          YuyuIcon({ icon: 'download', iconSize: 16, tint: this.palette.ink2 });
          Text(this.exporting ? '...' : botV2Strings(this.lang()).exportBotZipAction)
            .fontSize(scaledFont(14, this.store.textSizeIndex))
            .fontColor(this.palette.ink)
            .layoutWeight(1);
        }
        .width('100%')
        .padding(14)
        .enabled(this.online())
        .onClick((): void => { void this.exportZip(); });
      }
      .width('100%')
      .backgroundColor(this.palette.card)
      .borderRadius(15)
      .border({ width: 0.5, color: this.palette.line });

      Button(botV2Strings(this.lang()).deleteNamedBotAction.replace('{name}', this.bot()!.name), { type: ButtonType.Normal })
        .width('100%')
        .height(44)
        .fontSize(scaledFont(14.5, this.store.textSizeIndex))
        .fontWeight(FontWeight.Medium)
        .fontColor(this.palette.dangerStrong)
        .backgroundColor(this.palette.dangerTint)
        .borderRadius(14)
        .enabled(this.online())
        .onClick((): void => { this.deleteSheetOpen = true; });
    }
    .width('100%');
  }

  build() {
    Stack({ alignContent: Alignment.Bottom }) {
      Column({ space: 0 }) {
        // Top bar
        Row({ space: 10 }) {
          Stack({ alignContent: Alignment.Center }) {
            Column()
              .width(38)
              .height(38)
              .borderRadius(19)
              .backgroundBlurStyle(BlurStyle.COMPONENT_REGULAR, {
                policy: BlurStyleActivePolicy.ALWAYS_ACTIVE,
                colorMode: this.isDark ? ThemeColorMode.DARK : ThemeColorMode.LIGHT,
                inactiveColor: this.palette.card,
              });
            BackArrow({ iconSize: 18, tint: this.palette.ink, onBack: (): void => this.onBack() });
          }
          .width(38)
          .height(38)
          .borderRadius(19)
          .border({ width: 0.5, color: this.glassBorder() })
          .shadow(this.glassShadow())
          .onClick((): void => this.onBack());

          Column({ space: 1 }) {
            Text(botV2Strings(this.lang()).botSettings)
              .fontSize(scaledFont(16, this.store.textSizeIndex))
              .fontWeight(FontWeight.Medium)
              .fontColor(this.palette.ink);
            if (this.bot() !== undefined) {
              Text(this.bot()!.name)
                .fontSize(scaledFont(12, this.store.textSizeIndex))
                .fontColor(this.palette.ink3);
            }
          }
          .layoutWeight(1)
          .alignItems(HorizontalAlign.Start);
        }
        .width('100%')
        .padding({ left: 14, right: 14, top: Math.max(10, this.topInset + 6), bottom: 8 });

        // Pinned horizontal 8-chip quick-jump bar
        if (this.bot() !== undefined) {
          Scroll(this.pillScroller) {
            Row({ space: 6 }) {
              ForEach(SETTINGS_SECTION_KEYS, (key: BotSettingsSectionKey) => {
                Row({ space: 5 }) {
                  Text(this.sectionLabel(key))
                    .fontSize(scaledFont(12.5, this.store.textSizeIndex))
                    .fontWeight(this.activeSection === key ? FontWeight.Medium : FontWeight.Normal)
                    .fontColor(this.activeSection === key ? this.palette.primaryInk : this.palette.ink2)
                    .maxLines(1);
                  if (this.sectionHasAttention(key, this.bot())) {
                    Column()
                      .width(6)
                      .height(6)
                      .borderRadius(3)
                      .backgroundColor(this.activeSection === key ? this.palette.primaryInk : this.palette.attDot);
                  }
                }
                .padding({ left: 11, right: 11, top: 6.5, bottom: 6.5 })
                .backgroundColor(this.activeSection === key ? this.palette.primaryBg : this.palette.card)
                .borderRadius(999)
                .border({ width: 0.5, color: this.activeSection === key ? this.palette.primaryBg : this.palette.line })
                .onClick((): void => this.jumpToSection(key, true));
              }, (k: BotSettingsSectionKey): string => `jmp-${k}-${this.activeSection === k ? 'on' : 'off'}`);
            }
            .padding({ left: 14, right: 14 });
          }
          .scrollable(ScrollDirection.Horizontal)
          .scrollBar(BarState.Off)
          .width('100%')
          .padding({ bottom: 8 });
        }

        if (this.bot() === undefined) {
          Column({ space: 8 }) {
            YuyuIcon({ icon: 'bot', iconSize: 36, tint: this.palette.ink3 });
            Text(botStrings(this.lang()).botNotFound)
              .fontSize(scaledFont(17, this.store.textSizeIndex))
              .fontColor(this.palette.ink);
          }
          .layoutWeight(1)
          .width('100%')
          .justifyContent(FlexAlign.Center);
        } else {
          List({ space: 12, scroller: this.listScroller }) {
            // Index 0: Identity card
            ListItem() {
              this.IdentityCard();
            }
            // Index 1: Section 1 — Role
            ListItem() {
              this.RoleSection();
            }
            // Index 2: Section 2 — Model
            ListItem() {
              this.ModelSection();
            }
            // Index 3: Section 3 — Access
            ListItem() {
              this.AccessSection();
            }
            // Index 4: Section 4 — Who can call it
            ListItem() {
              this.WhoCanCallSection();
            }
            // Index 5: Section 5 — Notifications
            ListItem() {
              this.NotificationsSection();
            }
            // Index 6: Section 6 — Limits
            ListItem() {
              this.LimitsSection();
            }
            // Index 7: Section 7 — Computer
            ListItem() {
              this.ComputerSection();
            }
            // Index 8: Section 8 — Pause or delete
            ListItem() {
              this.PauseOrDeleteSection();
            }
            // Index 9: Bottom safe-area padding
            ListItem() {
              Column().height(36 + this.bottomInset);
            }
          }
          .layoutWeight(1)
          .width('100%')
          .padding({ left: 14, right: 14, top: 4 })
          .scrollBar(BarState.Off)
          .edgeEffect(EdgeEffect.Spring)
          .onScrollIndex((firstIndex: number): void => {
            if (firstIndex >= 1 && firstIndex <= SETTINGS_SECTION_KEYS.length) {
              const key = SETTINGS_SECTION_KEYS[firstIndex - 1];
              if (key !== this.activeSection) {
                this.activeSection = key;
              }
            }
          });
        }
      }
      .width('100%')
      .height('100%');

      if (this.avatarPickerOpen && this.bot() !== undefined) {
        BotAvatarPickerSheet({
          store: this.store,
          hostId: this.hostId,
          botId: this.botId,
          botName: this.bot()!.name,
          initialAvatar: this.bot()!.avatar,
          currentCustomImageUrl: this.store.botAvatarUrl(this.hostId, this.botId),
          palette: this.palette,
          lang: this.lang(),
          isDark: this.isDark,
          onDismiss: (): void => { this.avatarPickerOpen = false; },
          onPickAvatar: (avatar: BotAvatar): void => { void this.patchBot({ avatar }); },
          onPhotoUploaded: (): void => {},
        });
      }

      if (this.addResourceOpen && this.bot() !== undefined) {
        BotAddResourceSheet({
          store: this.store,
          hostId: this.hostId,
          existingGrants: this.grants(this.bot()!),
          palette: this.palette,
          lang: this.lang(),
          onDismiss: (): void => { this.addResourceOpen = false; },
          onAddGrants: (added: BotGrant[]): void => this.addGrants(this.bot()!, added),
        });
      }

      if (this.deleteSheetOpen && this.bot() !== undefined) {
        BotDeleteSheet({
          store: this.store,
          hostId: this.hostId,
          bot: this.bot()!,
          palette: this.palette,
          lang: this.lang(),
          isDark: this.isDark,
          onDismiss: (): void => { this.deleteSheetOpen = false; },
          onDeleted: (): void => this.onDeleted(),
        });
      }

      if (this.newWebhookOpen) {
        BotNewWebhookSheet({
          store: this.store,
          hostId: this.hostId,
          botId: this.botId,
          palette: this.palette,
          lang: this.lang(),
          onDismiss: (): void => { this.newWebhookOpen = false; },
          onCreated: (res: BotWebhookSecretResult): void => {
            const matched = (res.bot.webhooks ?? []).find((w: BotWebhook): boolean => w.id === res.webhookId);
            const authMode: BotWebhookAuthMode = matched?.authMode ?? 'signature';
            this.createdWebhookAuthMode = authMode;
            if (authMode === 'none' && res.secret.length === 0) {
              this.store.showToast(botV2Strings(this.lang()).savedToast, '', undefined, 'check-circle');
            } else {
              this.createdWebhookSecret = res;
            }
          },
        });
      }

      if (this.createdWebhookSecret !== null) {
        BotWebhookSecretSheet({
          url: this.createdWebhookSecret.url,
          secret: this.createdWebhookSecret.secret,
          authMode: this.createdWebhookAuthMode,
          palette: this.palette,
          lang: this.lang(),
          textSizeIndex: this.store.textSizeIndex,
          onDismiss: (): void => { this.createdWebhookSecret = null; },
          onCopied: (msg: string): void => this.store.showToast(msg, '', undefined, 'copy'),
        });
      }

      this.IdentityEditorModal();
      this.QuickAddMemoryModal();
      this.RoleEditorOverlay();
    }
    .width('100%')
    .height('100%')
    .backgroundColor(this.palette.desk);
  }
}
